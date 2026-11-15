import { getQueueToken } from '@nestjs/bullmq';
import { MATCHER_VERSION, ROOM_MATCH_PHOTO_FALLBACK_DELAY_MS, ROOM_MATCH_QUEUE, roomMatchCropSetHash, roomMatchFallbackJobId, roomMatchJobId } from '@keyif/jobs';
import { type Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { tinyJpeg } from '../src/capture/object-crops.fixtures';
import { RoomMatchEnqueuer, RUN_KEEP_PER_ROOM } from '../src/capture/room-match/room-match-enqueuer';
import { sweepDeletedRoomMatchData } from '../src/capture/room-match/surface-purge';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';
import { grantConsents } from './helpers/consents';

// The flag is read when the app module is imported, so it is set before any import (the off case is test/room-match-off.e2e.ts).
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
  process.env.ROOM_MATCH_ENABLED = 'true';
});

/**
 * M9-4 P1a against the real database and Redis (node test/run-e2e-m9.cjs test/room-match.e2e.ts): the enqueue points write QUEUED run rows
 * and deterministic jobs, the read route is owner-only and flag-gated, and the table's own CHECKs refuse malformed rows. No matcher process
 * runs here (P1a has no engine); the queue is emptied at the end.
 */
const capture = {
  name: 'M9-4 match',
  consent: true,
  consentVersion: 3,
  floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]],
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [{ category: 'seating.armchair', source: 'DETECTOR', anchor: 'FLOOR', width: 0.8, depth: 0.8, height: 0.9, position: { x: 1, y: 0, z: 2 }, rotationY: 0, visible: true }],
};

async function account(t: TestApp, opts: { flagged?: boolean } = {}) {
  const u = await registerUser(t);
  const row = await t.prisma.user.update({ where: { email: u.email }, data: opts.flagged === false ? {} : { features: ['ROOM_DETECTOR'] } });
  await t.http().post('/api/v1/users/me/plan').set(bearer(u.accessToken)).send({ planCode: 'user_premium_monthly' }).expect(201);
  if (opts.flagged !== false) await grantConsents(t, u.accessToken);
  return { token: u.accessToken, id: row.id };
}
const save = async (t: TestApp, token: string) => (await t.http().post('/api/v1/rooms/capture').set(bearer(token)).send(capture).expect(201)).body.id as string;
const docHash = async (t: TestApp, roomId: string) => (await t.prisma.$queryRaw<{ h: string }[]>`SELECT md5(document::text) h FROM rooms WHERE id = ${roomId}`)[0]!.h;
const runs = (t: TestApp, roomId: string) => t.prisma.roomMatchRun.findMany({ where: { roomId }, orderBy: [{ pass: 'asc' }, { createdAt: 'asc' }] });

describe('M9-4 matcher enqueue and read route, ROOM_MATCH_ENABLED=true', () => {
  let t: TestApp;
  let queue: Queue;
  beforeAll(async () => {
    t = await createTestApp();
    queue = t.app.get(getQueueToken(ROOM_MATCH_QUEUE));
  });
  afterAll(async () => {
    await queue.obliterate({ force: true }).catch(() => undefined);
    await t.close();
  });

  it('Save queues SIZE with its deterministic job and the delayed PHOTO fallback; the owner reads a QUEUED run without a proposal', async () => {
    const a = await account(t);
    const roomId = await save(t, a.token);
    const hash = await docHash(t, roomId);
    const rows = await runs(t, roomId);
    expect(rows.map((r) => [r.pass, r.status, r.cropHash, r.matcherVersion, r.userId])).toEqual([['SIZE', 'QUEUED', 'none', MATCHER_VERSION, a.id]]);
    expect(rows[0]!.docHash).toBe(hash);

    const job = await queue.getJob(roomMatchJobId({ roomId, pass: 'SIZE', docHash: hash, cropHash: 'none' }));
    expect(job?.data).toEqual({ type: 'match-room', roomId, pass: 'SIZE', runId: rows[0]!.id });
    expect(job?.opts.attempts).toBe(3);
    const fallback = await queue.getJob(roomMatchFallbackJobId({ roomId, docHash: hash }));
    expect(fallback?.opts.delay).toBe(ROOM_MATCH_PHOTO_FALLBACK_DELAY_MS);
    expect(fallback?.data).toEqual({ type: 'match-room', roomId, pass: 'PHOTO' });

    const read = await t.http().get(`/api/v1/rooms/${roomId}/match`).set(bearer(a.token)).expect(200);
    expect(read.headers['cache-control']).toBe('no-store');
    expect(read.body.run).toMatchObject({ id: rows[0]!.id, pass: 'SIZE', status: 'QUEUED', proposal: null, errorCode: null, decisions: {} });
    expect(read.body.stale).toBe(false);
    expect(JSON.stringify(read.body)).not.toContain(hash);
  });

  it('the crop manifest PUT queues PHOTO for the stored crops, once per crop set; a geometry edit and a retype queue a new run per document', async () => {
    const a = await account(t);
    const roomId = await save(t, a.token);
    const objectRef = randomUUID();
    await t.http().put(`/api/v1/capture/rooms/${roomId}/object-crops/${objectRef}/0`).set(bearer(a.token)).set('content-type', 'image/jpeg').set('x-crop-azimuth-bin', '1').send(tinyJpeg()).expect(200);
    expect(await runs(t, roomId)).toHaveLength(1); // a crop PUT alone queues nothing: the manifest is the signal
    const manifest = { objects: [{ objectRef, crops: [{ index: 0, meta: { score: 0.9 } }] }] };
    await t.http().put(`/api/v1/capture/rooms/${roomId}/object-crops/manifest`).set(bearer(a.token)).send(manifest).expect(200);
    await t.http().put(`/api/v1/capture/rooms/${roomId}/object-crops/manifest`).set(bearer(a.token)).send(manifest).expect(200);
    const stored = await t.prisma.roomObjectCrop.findMany({ where: { roomId }, select: { storageKey: true, sha256: true, azimuthBin: true, meta: true } });
    const hash = await docHash(t, roomId);
    const photo = (await runs(t, roomId)).filter((r) => r.pass === 'PHOTO');
    expect(photo.map((r) => r.cropHash)).toEqual([roomMatchCropSetHash(stored)]);
    expect(await queue.getJob(roomMatchJobId({ roomId, pass: 'PHOTO', docHash: hash, cropHash: roomMatchCropSetHash(stored) }))).toBeTruthy();

    // A geometry edit changes the document: a new SIZE run and a new PHOTO run (the crops are still there); the old rows stay.
    await t.http().patch(`/api/v1/rooms/${roomId}`).set(bearer(a.token)).send({ ceilingHeight: 2.9 }).expect(200);
    const after = await runs(t, roomId);
    expect(after.filter((r) => r.pass === 'SIZE')).toHaveLength(2);
    expect(after.filter((r) => r.pass === 'PHOTO')).toHaveLength(2);
    expect(new Set(after.map((r) => r.docHash)).size).toBe(2);

    // The read route answers with the latest run only.
    const read = await t.http().get(`/api/v1/rooms/${roomId}/match`).set(bearer(a.token)).expect(200);
    expect(after.map((r) => r.id)).toContain(read.body.run.id);
    expect(read.body.run.createdAt >= after[0]!.createdAt.toISOString()).toBe(true);

    // A retype changes the document again.
    const objectId = (await t.http().get(`/api/v1/rooms/${roomId}`).set(bearer(a.token)).expect(200)).body.document.capturedObjects[0].id as string;
    await t.http().patch(`/api/v1/rooms/${roomId}/captured-objects/${objectId}`).set(bearer(a.token)).send({ category: 'seating.chair' }).expect(200);
    expect(new Set((await runs(t, roomId)).map((r) => r.docHash)).size).toBe(3);
  });

  it('is owner only and hidden from accounts without ROOM_DETECTOR; those accounts never get runs', async () => {
    const owner = await account(t);
    const other = await account(t);
    const plain = await account(t, { flagged: false });
    const roomId = await save(t, owner.token);
    await t.http().get(`/api/v1/rooms/${roomId}/match`).set(bearer(other.token)).expect(404).expect((r) => expect(r.body.code ?? r.body.error?.code).toBe('NOT_FOUND'));
    await t.http().get(`/api/v1/rooms/${roomId}/match`).set(bearer(plain.token)).expect(404).expect((r) => expect(r.body.code ?? r.body.error?.code).toBe('MATCH_DISABLED'));
    await t.http().get(`/api/v1/rooms/${roomId}/match`).expect(401);
    const plainRoom = await save(t, plain.token);
    expect(await runs(t, plainRoom)).toHaveLength(0);
    await t.http().get(`/api/v1/rooms/${randomUUID()}/match`).set(bearer(owner.token)).expect(404);
    await t.http().get(`/api/v1/rooms/not-a-uuid/match`).set(bearer(owner.token)).expect(400);
  });

  it('hides the proposal of a run that is not READY or PARTIAL, shows it for READY, and skips SUPERSEDED runs', async () => {
    const a = await account(t);
    const roomId = await save(t, a.token);
    const [size] = await runs(t, roomId);
    const proposal = { version: 1, entries: [] };
    await t.prisma.roomMatchRun.update({ where: { id: size!.id }, data: { status: 'READY', proposal, counts: { objects: 1 }, finishedAt: new Date() } });
    expect((await t.http().get(`/api/v1/rooms/${roomId}/match`).set(bearer(a.token)).expect(200)).body.run).toMatchObject({ status: 'READY', proposal, counts: { objects: 1 } });
    await t.prisma.roomMatchRun.update({ where: { id: size!.id }, data: { status: 'SUPERSEDED' } });
    expect((await t.http().get(`/api/v1/rooms/${roomId}/match`).set(bearer(a.token)).expect(200)).body).toEqual({ run: null, stale: false, designs: {} });
  });

  it('the table refuses malformed rows (status, pass, SIZE with crops, oversized or missing proposal, free-text error, duplicate identity)', async () => {
    const a = await account(t);
    const roomId = await save(t, a.token);
    const [size] = await runs(t, roomId);
    const insert = (over: Partial<Record<string, unknown>>) =>
      t.prisma.roomMatchRun.create({ data: { roomId, userId: a.id, pass: 'PHOTO', docHash: 'd', cropHash: 'c', matcherVersion: 'v', ...over } as never });
    await expect(insert({ status: 'DONE' })).rejects.toThrow();
    await expect(insert({ pass: 'DEEP' })).rejects.toThrow();
    await expect(insert({ pass: 'SIZE', cropHash: 'abc' })).rejects.toThrow();
    await expect(insert({ status: 'READY' })).rejects.toThrow(); // a READY run needs its proposal
    await expect(insert({ status: 'READY', proposal: { blob: 'x'.repeat(262_200) } })).rejects.toThrow();
    await expect(insert({ errorCode: 'boom at /var/x' })).rejects.toThrow();
    await expect(insert({ decisions: [] })).rejects.toThrow();
    await expect(insert({ pass: 'SIZE', docHash: size!.docHash, cropHash: 'none', matcherVersion: size!.matcherVersion })).rejects.toThrow(); // same identity
    await expect(insert({ status: 'READY', proposal: { ok: true }, errorCode: null })).resolves.toBeTruthy();
  });

  it('crop deletion drops the PHOTO runs, a room delete drops all runs, and the old SIZE proposal survives a newer failed PHOTO run', async () => {
    const a = await account(t);
    const roomId = await save(t, a.token);
    const objectRef = randomUUID();
    await t.http().put(`/api/v1/capture/rooms/${roomId}/object-crops/${objectRef}/0`).set(bearer(a.token)).set('content-type', 'image/jpeg').set('x-crop-azimuth-bin', '1').send(tinyJpeg()).expect(200);
    await t.http().put(`/api/v1/capture/rooms/${roomId}/object-crops/manifest`).set(bearer(a.token)).send({ objects: [{ objectRef, crops: [{ index: 0, meta: { score: 0.9 } }] }] }).expect(200);
    // A late manifest revision changes the crop set (meta is part of it): a second PHOTO run.
    await t.http().put(`/api/v1/capture/rooms/${roomId}/object-crops/manifest`).set(bearer(a.token)).send({ objects: [{ objectRef, crops: [{ index: 0, meta: { score: 0.5 } }] }] }).expect(200);
    expect((await runs(t, roomId)).filter((r) => r.pass === 'PHOTO')).toHaveLength(2);
    // The READY SIZE proposal stays visible while the newer PHOTO run failed.
    const [size] = (await runs(t, roomId)).filter((r) => r.pass === 'SIZE');
    await t.prisma.roomMatchRun.update({ where: { id: size!.id }, data: { status: 'READY', proposal: { version: 1, entries: [] }, finishedAt: new Date() } });
    await t.prisma.roomMatchRun.updateMany({ where: { roomId, pass: 'PHOTO' }, data: { status: 'FAILED', errorCode: 'RETRIES_EXHAUSTED' } });
    expect((await t.http().get(`/api/v1/rooms/${roomId}/match`).set(bearer(a.token)).expect(200)).body.run).toMatchObject({ id: size!.id, status: 'READY' });
    await t.http().delete(`/api/v1/capture/rooms/${roomId}/object-crops`).set(bearer(a.token)).expect(200);
    expect((await runs(t, roomId)).map((r) => r.pass)).toEqual(['SIZE']);
    await t.http().delete(`/api/v1/rooms/${roomId}`).set(bearer(a.token)).expect(204);
    expect(await runs(t, roomId)).toHaveLength(0);
  });

  it('runs follow the room and the account: deleting the room (hard) cascades the run rows', async () => {
    const a = await account(t);
    const roomId = await save(t, a.token);
    expect(await runs(t, roomId)).toHaveLength(1);
    await t.prisma.$executeRaw`DELETE FROM rooms WHERE id = ${roomId}`;
    expect(await runs(t, roomId)).toHaveLength(0);
  });

  it('run retention keeps the newest rows, every proposal and every run in flight, and prunes old FAILED and SUPERSEDED rows', async () => {
    const a = await account(t);
    const roomId = await save(t, a.token);
    const base = { roomId, userId: a.id, pass: 'SIZE', cropHash: 'none', matcherVersion: 'old.0' };
    const day = 24 * 3600_000;
    const make = (n: number, status: string, ageMs: number) =>
      t.prisma.roomMatchRun.create({ data: { ...base, docHash: `${String(n).padStart(3, '0')}`.padEnd(32, 'a'), status, createdAt: new Date(Date.now() - ageMs), ...(status === 'READY' || status === 'PARTIAL' ? { proposal: {}, finishedAt: new Date() } : status === 'FAILED' ? { errorCode: 'STUCK', finishedAt: new Date() } : {}) } as never });
    const ready = await make(0, 'READY', 40 * day);
    const agedPartial = await make(90, 'PARTIAL', 50 * day);
    const agedRunning = await make(91, 'RUNNING', 60 * day);
    const agedQueued = await make(92, 'QUEUED', 70 * day);
    const ancient = await make(1, 'SUPERSEDED', 45 * day);
    for (let n = 2; n < 2 + RUN_KEEP_PER_ROOM + 4; n++) await make(n, n % 2 ? 'FAILED' : 'SUPERSEDED', (n + 1) * 60_000);
    const enqueuer = t.app.get(RoomMatchEnqueuer);
    try {
    const deleted = await enqueuer.pruneRoomRuns(roomId);
    const left = await runs(t, roomId);
    expect(deleted).toBe(6); // the 45-day SUPERSEDED row and the five of the 12 recent rows that fall outside the newest 8
    expect(left.map((r) => r.id)).toContain(ready.id); // a proposal is never pruned, however old
    expect(left.map((r) => r.id)).not.toContain(ancient.id);
    for (const kept of [agedPartial, agedRunning, agedQueued]) expect(left.map((r) => r.id)).toContain(kept.id); // proposals and runs in flight are never pruned, however old
    expect(left.filter((r) => r.status === 'QUEUED').length).toBe(2); // the Save's own SIZE run and the aged one
    expect(left.filter((r) => ['FAILED', 'SUPERSEDED'].includes(r.status)).length).toBeLessThanOrEqual(RUN_KEEP_PER_ROOM);
    expect(await enqueuer.pruneRoomRuns(roomId)).toBe(0); // idempotent
    } finally {
      await t.prisma.roomMatchRun.deleteMany({ where: { roomId } }); // the aged QUEUED/RUNNING rows would look stuck to the matcher's own db-check
    }
  });
  it('audit S3: only MATCH crops keep a PHOTO proposal alive; a room that holds GEN photos only loses its PHOTO runs and the choices made from them, one with a MATCH crop keeps both', async () => {
    const a = await account(t);
    const genOnly = await save(t, a.token);
    const withMatch = await save(t, a.token);
    const crop = (roomId: string, kind: 'GEN' | 'MATCH') => { const objectRef = randomUUID(); return t.prisma.roomObjectCrop.create({ data: { roomId, userId: a.id, objectRef, kind, index: 0, sha256: 'a'.repeat(64), bytes: 10, width: 10, height: 10, azimuthBin: 0, storageKey: `u/${a.id}/rooms/${roomId}/crops/${objectRef}/${kind === 'GEN' ? 'gen-' : ''}0.jpg` } }); };
    await crop(genOnly, 'GEN');
    await crop(withMatch, 'MATCH');
    for (const roomId of [genOnly, withMatch]) {
      await t.prisma.roomMatchRun.create({ data: { roomId, userId: a.id, pass: 'PHOTO', docHash: await docHash(t, roomId), cropHash: 'c'.repeat(32), matcherVersion: MATCHER_VERSION, status: 'READY', proposal: {}, finishedAt: new Date() } });
      const design = await t.prisma.design.create({ data: { roomId, userId: a.id, name: 'd', scene: {} } });
      await t.prisma.roomMatchDesignState.create({ data: { designId: design.id, roomId, userId: a.id, entries: { x: { state: 'kept' } } } });
    }
    const dropped = await t.app.get(RoomMatchEnqueuer).dropPhotoRunsWithoutCrops({ userId: a.id });
    expect(dropped).toBe(1);
    expect((await runs(t, genOnly)).filter((r) => r.pass === 'PHOTO')).toHaveLength(0);
    expect((await runs(t, withMatch)).filter((r) => r.pass === 'PHOTO')).toHaveLength(1);
    expect((await t.prisma.roomMatchDesignState.findFirstOrThrow({ where: { roomId: genOnly } })).entries).toEqual({});
    expect((await t.prisma.roomMatchDesignState.findFirstOrThrow({ where: { roomId: withMatch } })).entries).toEqual({ x: { state: 'kept' } });
  });

  it('audit LOW: a SIZE and a PHOTO proposal created in the same millisecond - the PHOTO one is read (not a random id order)', async () => {
    const a = await account(t);
    const roomId = await save(t, a.token);
    const at = new Date();
    const hash = await docHash(t, roomId);
    await t.prisma.roomMatchRun.deleteMany({ where: { roomId } });
    const make = (pass: string, cropHash: string, id: string) => t.prisma.roomMatchRun.create({ data: { id, roomId, userId: a.id, pass, docHash: hash, cropHash, matcherVersion: MATCHER_VERSION, status: 'READY', proposal: { version: 1, entries: [] }, createdAt: at, finishedAt: at } });
    // ids chosen so that `id desc` alone would pick the SIZE run
    const tail = randomUUID().slice(-12);
    await make('PHOTO', 'c'.repeat(32), `00000000-0000-7000-8000-${tail}`);
    await make('SIZE', 'none', `ffffffff-ffff-7fff-8fff-${tail}`);
    const read = await t.http().get(`/api/v1/rooms/${roomId}/match`).set(bearer(a.token)).expect(200);
    expect(read.body.run).toMatchObject({ pass: 'PHOTO', status: 'READY' });
  });

  it('audit LOW: the retention sweep deletes the runs and review state a failed best-effort drop left behind for a soft-deleted room, and only those', async () => {
    const a = await account(t);
    const gone = await save(t, a.token);
    const alive = await save(t, a.token);
    for (const roomId of [gone, alive]) {
      const design = await t.prisma.design.create({ data: { roomId, userId: a.id, name: 'd', scene: {} } });
      await t.prisma.roomMatchDesignState.create({ data: { designId: design.id, roomId, userId: a.id } });
    }
    await t.prisma.room.update({ where: { id: gone }, data: { deletedAt: new Date() } }); // soft delete without dropRoomRuns
    expect(await runs(t, gone)).toHaveLength(1);
    const swept = await t.prisma.$transaction((tx) => sweepDeletedRoomMatchData(tx));
    expect(swept.runs).toBeGreaterThanOrEqual(1);
    expect(await runs(t, gone)).toHaveLength(0);
    expect(await t.prisma.roomMatchDesignState.count({ where: { roomId: gone } })).toBe(0);
    expect(await runs(t, alive)).toHaveLength(1);
    expect(await t.prisma.roomMatchDesignState.count({ where: { roomId: alive } })).toBe(1);
  });

  // M9-4 P3: the capture's detection summary (spec M9-4-P3-surface-lights-spec.md section 2). Needs the migration 20261114160000.
  describe('detection summary column', () => {
    const itemId = '0198f1a2-0000-4000-8000-0000000000a1';
    const summary = { version: 1, lane: [{ cls: 'cushion', key: 'textiles.cushion', count: 1, approx: false, items: [{ id: itemId, size: [0.4, 0.4], carrierIndex: 0, local: [0.2, 0.1] }] }] };
    const sofa = { category: 'seating.sofa', rawCategory: 'sofa', source: 'ROOMPLAN', anchor: 'FLOOR', width: 2, depth: 0.9, height: 0.9, position: { x: 2, y: 0, z: 2 }, rotationY: 0, visible: true };
    const withSummary = (detectionSummary: unknown) => ({ ...capture, capturedObjects: [sofa], detectionSummary });
    const stored = async (roomId: string) => (await t.prisma.$queryRaw<{ s: unknown; u: Date }[]>`SELECT detection_summary AS s, updated_at AS u FROM rooms WHERE id = ${roomId}`)[0]!;

    it('stores the resolved form (carrier id, not index), exposes it in no response, and leaves updated_at as the response says', async () => {
      const a = await account(t);
      const res = await t.http().post('/api/v1/rooms/capture').set(bearer(a.token)).send(withSummary(summary)).expect(201);
      const row = await stored(res.body.id);
      const carrierId = res.body.document.capturedObjects[0].id as string;
      expect(row.s).toEqual({ version: 1, lane: [{ cls: 'cushion', key: 'textiles.cushion', items: [{ id: itemId, size: [0.4, 0.4], carrierId, local: [0.2, 0.1] }] }] });
      expect(row.u.toISOString()).toBe(res.body.updatedAt);
      for (const path of [`/api/v1/rooms/${res.body.id}`, '/api/v1/rooms']) {
        const body = JSON.stringify((await t.http().get(path).set(bearer(a.token)).expect(200)).body);
        expect(body).not.toMatch(/detection|textiles\.cushion/);
        expect(body).not.toContain(itemId);
      }
      expect(JSON.stringify(res.body)).not.toContain(itemId);
      await t.http().delete(`/api/v1/rooms/${res.body.id}`).set(bearer(a.token)).expect(204);
      expect((await stored(res.body.id)).s).toBeNull(); // a delete clears it
    });

    it('a malformed, oversized or ungated summary never fails the scan: the room saves and the column stays NULL', async () => {
      const a = await account(t);
      const six = { version: 1, lane: [{ cls: 'cushion', key: 'textiles.cushion', count: 6, approx: false, items: Array.from({ length: 6 }, (_, i) => ({ id: `0198f1a2-0000-4000-8000-0000000001${i}0`, size: [0.4, 0.4] })) }] };
      const tooMany = { ...six, lane: [{ ...six.lane[0]!, items: [...six.lane[0]!.items, six.lane[0]!.items[0]] }] };
      const first = await t.http().post('/api/v1/rooms/capture').set(bearer(a.token)).send(withSummary('not an object')).expect(201);
      const second = await t.http().post('/api/v1/rooms/capture').set(bearer(a.token)).send(withSummary(tooMany)).expect(201);
      const ok = await t.http().post('/api/v1/rooms/capture').set(bearer(a.token)).send(withSummary(six)).expect(201); // six cushions is valid
      expect((await stored(first.body.id)).s).toBeNull();
      expect((await stored(second.body.id)).s).toBeNull();
      expect((await stored(ok.body.id)).s).not.toBeNull();
      const plain = await account(t, { flagged: false }); // no ROOM_DETECTOR: dropped, and the scan still saves
      const dropped = await t.http().post('/api/v1/rooms/capture').set(bearer(plain.token)).send({ ...withSummary(summary), consent: true }).expect(201);
      expect((await stored(dropped.body.id)).s).toBeNull();
    });

    it('the table refuses a value over 16 KB (octet_length of the jsonb text)', async () => {
      const a = await account(t);
      const res = await t.http().post('/api/v1/rooms/capture').set(bearer(a.token)).send(withSummary(summary)).expect(201);
      expect((await stored(res.body.id)).s).not.toBeNull();
      await expect(t.prisma.$executeRaw`UPDATE rooms SET detection_summary = ${JSON.stringify({ pad: 'x'.repeat(17_000) })}::jsonb WHERE id = ${res.body.id}`).rejects.toThrow();
    });
  });
});
