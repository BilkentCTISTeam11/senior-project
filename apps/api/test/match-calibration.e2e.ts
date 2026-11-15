import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MATCHER_VERSION, parseApprovedThresholds, resolveThresholds, roomMatchCropSetHash } from '@keyif/jobs';
import { RoomMatchCalibrationService } from '../src/admin/match-calibration/room-match-calibration.service';
import { AppConfigService } from '../src/config/app-config.service';
import { adminToken, bearer, createTestApp, registerUser, type TestApp } from './helpers/app';
import { E2E_ADMIN_EMAIL } from './helpers/e2e-admin';
import { grantConsents } from './helpers/consents';

vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

/**
 * M9-4 P1d against the real database (node test/run-e2e-m9.cjs test/match-calibration.e2e.ts): the owner-only calibration routes. READY runs and crops are
 * inserted through Prisma (the matcher does not run here). The flags are set through a spy on the config service.
 */
const capture = (n: number) => ({
  name: 'M9-4 P1d',
  consent: true,
  consentVersion: 3,
  floorPolygon: [[0, 0], [8, 0], [8, 6], [0, 6]],
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: Array.from({ length: n }, (_, i) => ({ category: 'seating.chair', source: 'DETECTOR', anchor: 'FLOOR', width: 0.5, depth: 0.5, height: 0.9, position: { x: 1 + i * 0.7, y: 0, z: 2 }, rotationY: 0, visible: true })),
});
const SIZE = { w: 1, d: 2, h: 3 };
const REV = 'siglip2-base@r1';

describe('M9-4 P1d calibration routes', () => {
  let t: TestApp;
  let adminId: string;
  let token: string;
  const flags: Record<string, unknown> = {};
  const docHash = async (roomId: string) => (await t.prisma.$queryRaw<{ h: string }[]>`SELECT md5(document::text) h FROM rooms WHERE id = ${roomId}`)[0]!.h;
  const code = (r: { body: { code?: string; error?: { code?: string } } }) => r.body.code ?? r.body.error?.code;
  const get = (path: string, tk = token) => t.http().get(`/api/v1/admin/match-calibration${path}`).set(bearer(tk));
  const post = (path: string, body: object = {}, tk = token) => t.http().post(`/api/v1/admin/match-calibration${path}`).set(bearer(tk)).send(body);
  const put = (path: string, body: object, tk = token) => t.http().put(`/api/v1/admin/match-calibration${path}`).set(bearer(tk)).send(body);

  async function sourceAccount() {
    const u = await registerUser(t);
    const row = await t.prisma.user.update({ where: { email: u.email }, data: { features: ['ROOM_DETECTOR'] } });
    await t.http().post('/api/v1/users/me/plan').set(bearer(u.accessToken)).send({ planCode: 'user_premium_monthly' }).expect(201);
    await grantConsents(t, u.accessToken);
    return { token: u.accessToken, id: row.id };
  }

  /** A source room with `n` chairs, a PHOTO run (READY) whose entries have candidates p1..p3, and a MATCH crop per object. */
  async function scenario(userId: string, tk: string, n = 3, opts: { pass?: 'PHOTO' | 'SIZE'; basis?: 'photo' | 'size'; withCrops?: boolean } = {}) {
    const pass = opts.pass ?? 'PHOTO';
    const roomId = (await t.http().post('/api/v1/rooms/capture').set(bearer(tk)).send(capture(n)).expect(201)).body.id as string;
    const ids = ((await t.http().get(`/api/v1/rooms/${roomId}`).set(bearer(tk)).expect(200)).body.document.capturedObjects as { id: string }[]).map((o) => o.id);
    const crops = [];
    if (opts.withCrops !== false) {
      for (const id of ids) {
        crops.push(await t.prisma.roomObjectCrop.create({ data: { roomId, userId, objectRef: id, kind: 'MATCH', index: 0, sha256: 'a'.repeat(64), bytes: 10, width: 10, height: 10, azimuthBin: 0, storageKey: `u/${userId}/rooms/${roomId}/crops/${id}/0.jpg` } }));
      }
    }
    const cand = (pid: string, score: number, appearance: number | null = 0.7) => ({ productId: pid, score, components: { category: 1, appearance, colour: 0.5, size: 0.9, material: null }, sizeDeltaCm: SIZE, fits: true });
    const proposal = {
      version: 1, roomId, pass,
      entries: ids.map((id, i) => ({ capturedId: id, groupId: null, kind: 'replace', tier: 'CHOOSE', basis: opts.basis ?? 'photo', candidates: [cand('p1', 0.8 + i * 0.01), cand('p2', 0.6), cand('p3', 0.5)], reasonCode: 'MATCH', reasonTr: 'x' })),
    };
    const run = await t.prisma.roomMatchRun.create({
      data: {
        roomId, userId, pass, status: 'READY', docHash: await docHash(roomId), cropHash: pass === 'SIZE' || !crops.length ? 'none' : roomMatchCropSetHash(crops.map((c) => ({ storageKey: c.storageKey, sha256: c.sha256, azimuthBin: c.azimuthBin, meta: c.meta }))),
        matcherVersion: MATCHER_VERSION, params: { embedding: { model: 'siglip2-base', revision: 'r1' } }, proposal, counts: {}, finishedAt: new Date(),
      },
    });
    return { roomId, ids, run, crops };
  }

  const seedLabels = (roomId: string, userId: string, specs: { score: number; label: string; family?: string; capturedId?: string; embedder?: string; basis?: string }[]) =>
    t.prisma.roomMatchCalibrationLabel.createMany({
      data: specs.map((s, i) => ({
        roomId, userId, runId: randomUUID(), matcherVersion: MATCHER_VERSION, embedder: s.embedder ?? REV, pass: 'PHOTO', capturedId: s.capturedId ?? `obj-${randomUUID()}`, category: 'seating.chair', family: s.family ?? 'seating',
        productId: 'p1', rank: 1, score: s.score, basis: s.basis ?? 'photo', appearanceScored: true, fits: true, approximate: false, tier: 'CHOOSE', label: s.label, labelledAt: new Date(Date.now() + i),
      })),
    });

  beforeAll(async () => {
    t = await createTestApp();
    token = await adminToken(t);
    adminId = (await t.prisma.user.findUniqueOrThrow({ where: { email: E2E_ADMIN_EMAIL } })).id;
    const config = t.app.get(AppConfigService);
    const original = config.get.bind(config);
    vi.spyOn(config, 'get').mockImplementation(((key: string) => (key in flags ? flags[key] : original(key as never))) as never);
  });
  afterAll(async () => {
    await t.prisma.roomMatchThresholdConfig.deleteMany({});
    await t.close();
  });
  beforeEach(() => {
    for (const k of Object.keys(flags)) delete flags[k];
  });
  const open = (userIds: string[]) => Object.assign(flags, { ROOM_MATCH_CALIBRATION_ENABLED: true, ROOM_MATCH_CALIBRATION_ADMIN_IDS: adminId, ROOM_MATCH_CALIBRATION_USER_IDS: userIds.join(',') });

  it('is closed by default, for an empty or malformed list, for another admin, and 403 for a customer', async () => {
    const a = await sourceAccount();
    expect(code(await get('/status').expect(404))).toBe('CALIBRATION_DISABLED');
    Object.assign(flags, { ROOM_MATCH_CALIBRATION_ENABLED: true, ROOM_MATCH_CALIBRATION_ADMIN_IDS: adminId });
    await get('/status').expect(404); // no user allowlist
    open(['not-a-uuid']);
    await get('/status').expect(404); // malformed
    Object.assign(flags, { ROOM_MATCH_CALIBRATION_ADMIN_IDS: randomUUID(), ROOM_MATCH_CALIBRATION_USER_IDS: a.id });
    // the console's SUPER_ADMIN is "another admin" now: every route is 404, crop-url and export included
    const s = await scenario(a.id, a.token, 1);
    await get('/status').expect(404);
    await get('/tasks').expect(404);
    await put('/labels', { runId: s.run.id, capturedId: s.ids[0], labels: [{ productId: 'p1', label: 'SAME' }] }).expect(404);
    await post('/crop-url', { runId: s.run.id, capturedId: s.ids[0] }).expect(404);
    await get('/export').expect(404);
    await get('/thresholds').expect(404);
    await post('/thresholds/propose', { matcherVersion: MATCHER_VERSION }).expect(404);
    await get('/tuning').expect(404);
    open([a.id]);
    await get('/status', a.token).expect(403); // RolesGuard first
    await get('/status').expect(200);
  });

  it('lists only the owner\'s own rooms: PHOTO tasks by default, SIZE behind a filter, stale crops and rooms of other accounts never', async () => {
    const owner = await sourceAccount();
    const other = await sourceAccount();
    const mine = await scenario(owner.id, owner.token, 2);
    await scenario(other.id, other.token, 2); // not allowlisted
    const sizeOnly = await scenario(owner.id, owner.token, 1, { pass: 'SIZE', basis: 'size', withCrops: false });
    open([owner.id]);
    const res = await get('/tasks').expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.items.map((i: { capturedId: string }) => i.capturedId).sort()).toEqual([...mine.ids].sort());
    expect(res.body.items.every((i: { roomId: string }) => i.roomId === mine.roomId)).toBe(true);
    expect(res.body.items[0]).toMatchObject({ family: 'seating', basis: 'photo', cropCount: 1, matchOnly: false });
    expect(res.body.items[0].candidates).toHaveLength(3);
    expect(res.body.progress).toMatchObject({ total: 2, remaining: 2 });
    const size = await get('/tasks?basis=size&state=all').expect(200);
    expect(size.body.items.map((i: { runId: string }) => i.runId)).toEqual([sizeOnly.run.id]);
    // a crop re-upload changes the crop set: the run is stale for PHOTO and its tasks disappear
    await t.prisma.roomObjectCrop.update({ where: { id: mine.crops[0]!.id }, data: { sha256: 'b'.repeat(64) } });
    expect((await get('/tasks').expect(200)).body.items).toHaveLength(0);
    await put('/labels', { runId: mine.run.id, capturedId: mine.ids[0], labels: [{ productId: 'p1', label: 'SAME' }] }).expect(409);
  });

  it('labels: upsert, CLEAR, skip, snapshot from the proposal (a forged score is not stored), candidate validation, other accounts 404', async () => {
    const owner = await sourceAccount();
    const other = await sourceAccount();
    const s = await scenario(owner.id, owner.token, 2);
    const foreign = await scenario(other.id, other.token, 1);
    open([owner.id]);
    const id = s.ids[0]!;
    const res = await put('/labels', { runId: s.run.id, capturedId: id, labels: [{ productId: 'p1', label: 'SAME' }, { productId: 'p2', label: 'DIFFERENT' }, { productId: 'p3', label: 'SKIP' }] }).expect(200);
    expect(res.body).toEqual({ saved: 3, cleared: 0 });
    const row = await t.prisma.roomMatchCalibrationLabel.findFirstOrThrow({ where: { runId: s.run.id, capturedId: id, productId: 'p1' } });
    expect(row).toMatchObject({ rank: 1, basis: 'photo', appearanceScored: true, fits: true, approximate: false, tier: 'CHOOSE', family: 'seating', category: 'seating.chair', matcherVersion: MATCHER_VERSION, embedder: REV, pass: 'PHOTO', label: 'SAME', labellerId: adminId, userId: owner.id });
    expect(row.score).toBeCloseTo(0.8, 5);
    // forged snapshot fields in the body are ignored or refused, never stored
    const forged = await put('/labels', { runId: s.run.id, capturedId: id, labels: [{ productId: 'p1', label: 'SIMILAR', score: 0.99, basis: 'size' }] });
    expect([200, 400]).toContain(forged.status);
    expect((await t.prisma.roomMatchCalibrationLabel.findFirstOrThrow({ where: { runId: s.run.id, capturedId: id, productId: 'p1' } })).score).toBeCloseTo(0.8, 5);
    await put('/labels', { runId: s.run.id, capturedId: id, labels: [{ productId: 'p1', label: 'DIFFERENT' }] }).expect(200); // upsert
    expect(await t.prisma.roomMatchCalibrationLabel.count({ where: { runId: s.run.id, capturedId: id, productId: 'p1' } })).toBe(1);
    expect((await put('/labels', { runId: s.run.id, capturedId: id, labels: [{ productId: 'p1', label: 'CLEAR' }, { productId: 'p3', label: 'CLEAR' }] }).expect(200)).body).toEqual({ saved: 0, cleared: 2 });
    expect(code(await put('/labels', { runId: s.run.id, capturedId: id, labels: [{ productId: 'nope', label: 'SAME' }] }).expect(400))).toBe('LABEL_INVALID');
    await put('/labels', { runId: foreign.run.id, capturedId: foreign.ids[0], labels: [{ productId: 'p1', label: 'SAME' }] }).expect(404);
    const tasks = (await get('/tasks?state=all').expect(200)).body;
    expect(tasks.items.find((i: { capturedId: string }) => i.capturedId === id).candidates.map((c: { label: string | null }) => c.label)).toEqual([null, 'DIFFERENT', null]);
  });

  it('crop-url: a 60 s presigned URL for the owner\'s own MATCH crop; GEN, missing consent, an object outside the proposal and other accounts are refused', async () => {
    const owner = await sourceAccount();
    const other = await sourceAccount();
    const s = await scenario(owner.id, owner.token, 1);
    const foreign = await scenario(other.id, other.token, 1);
    open([owner.id]);
    const ok = await post('/crop-url', { runId: s.run.id, capturedId: s.ids[0] }).expect(200);
    expect(ok.headers['cache-control']).toBe('no-store');
    expect(ok.body).toMatchObject({ index: 0, count: 1 });
    expect(new URL(ok.body.url).searchParams.get('X-Amz-Expires')).toBe('60');
    expect(ok.body.url).toContain(`u/${owner.id}/rooms/${s.roomId}/crops/${s.ids[0]}/0.jpg`);
    await post('/crop-url', { runId: s.run.id, capturedId: s.ids[0], index: 1 }).expect(404); // no such crop
    await post('/crop-url', { runId: s.run.id, capturedId: randomUUID() }).expect(404); // not an entry of the proposal
    await post('/crop-url', { runId: foreign.run.id, capturedId: foreign.ids[0] }).expect(404); // not allowlisted
    // a GEN crop is never served
    await t.prisma.roomObjectCrop.create({ data: { roomId: s.roomId, userId: owner.id, objectRef: s.ids[0]!, kind: 'GEN', index: 0, sha256: 'c'.repeat(64), bytes: 10, width: 10, height: 10, azimuthBin: 0, storageKey: `u/${owner.id}/rooms/${s.roomId}/crops/${s.ids[0]}/gen-0.jpg` } });
    await post('/crop-url', { runId: s.run.id, capturedId: s.ids[0], index: 0 }).expect(200); // MATCH index 0 only
    // withdrawn consent closes it even with DETECTOR_CONSENT_ENFORCED off (isCurrent, not assertConsent)
    flags.DETECTOR_CONSENT_ENFORCED = false;
    await t.prisma.userConsent.updateMany({ where: { userId: owner.id, type: 'OBJECT_PHOTOS' }, data: { withdrawnAt: new Date() } });
    await post('/crop-url', { runId: s.run.id, capturedId: s.ids[0] }).expect(404);
  });

  it('export: CSV with a BOM and no URL or key, JSON with the same columns, audit-logged; labels vanish with the room', async () => {
    const owner = await sourceAccount();
    const s = await scenario(owner.id, owner.token, 1);
    open([owner.id]);
    await put('/labels', { runId: s.run.id, capturedId: s.ids[0], labels: [{ productId: 'p1', label: 'SAME' }] }).expect(200);
    const csv = await get('/export?format=csv').expect(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toContain('attachment');
    const text = csv.text;
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(text).toContain('labelId,matcherVersion');
    expect(text).not.toMatch(/https?:|crops\/|X-Amz/);
    const json = await get('/export?format=json').expect(200);
    expect(json.body.rows).toHaveLength(1);
    expect(json.body.rows[0]).toMatchObject({ label: 'SAME', family: 'seating', score: expect.any(Number) });
    expect(await t.prisma.adminAuditLog.count({ where: { actorId: adminId, action: 'match-calibration.export' } })).toBeGreaterThanOrEqual(2);
    await t.prisma.room.delete({ where: { id: s.roomId } });
    expect((await get('/export?format=json').expect(200)).body.rows).toHaveLength(0);
  });

  it('hardening: soft-deleted rooms and dropped source accounts count nowhere, a GEN-only object has no crop URL, a stale crop hash refuses the URL, negative deltas export as numbers, duplicate products are refused', async () => {
    const owner = await sourceAccount();
    const s = await scenario(owner.id, owner.token, 2);
    open([owner.id]);
    // a GEN-only object: no MATCH crop row -> 404 even though a GEN crop exists
    await t.prisma.roomObjectCrop.deleteMany({ where: { roomId: s.roomId, objectRef: s.ids[1]!, kind: 'MATCH' } });
    await t.prisma.roomObjectCrop.create({ data: { roomId: s.roomId, userId: owner.id, objectRef: s.ids[1]!, kind: 'GEN', index: 0, sha256: 'd'.repeat(64), bytes: 10, width: 10, height: 10, azimuthBin: 0, storageKey: `u/${owner.id}/rooms/${s.roomId}/crops/${s.ids[1]}/gen-0.jpg` } });
    // (the crop set changed, so the PHOTO run is stale now: the refusal is the stale-hash 409, never a URL)
    expect([404, 409]).toContain((await post('/crop-url', { runId: s.run.id, capturedId: s.ids[1] })).status);
    expect((await post('/crop-url', { runId: s.run.id, capturedId: s.ids[0] })).status).toBe(409);
    // duplicates in one request
    const fresh = await scenario(owner.id, owner.token, 1);
    expect(code(await put('/labels', { runId: fresh.run.id, capturedId: fresh.ids[0], labels: [{ productId: 'p1', label: 'SAME' }, { productId: 'p1', label: 'CLEAR' }] }).expect(400))).toBe('LABEL_INVALID');
    // a negative size delta is a number in the CSV, not a text with an apostrophe
    await t.prisma.roomMatchCalibrationLabel.create({ data: { roomId: fresh.roomId, userId: owner.id, runId: fresh.run.id, matcherVersion: MATCHER_VERSION, pass: 'PHOTO', capturedId: fresh.ids[0]!, category: 'seating.chair', family: 'seating', productId: 'p1', rank: 1, score: 0.8, basis: 'photo', appearanceScored: true, fits: true, approximate: false, tier: 'CHOOSE', label: 'SAME', sizeDeltaCm: { w: -3.2, d: 1, h: 0 } } });
    const csv = (await get('/export?format=csv').expect(200)).text;
    expect(csv).toContain(',-3.2,');
    expect(csv).not.toContain("'-3.2");
    // soft delete: the room's labels leave every report at once (no hard delete, no cascade)
    expect((await get('/export?format=json').expect(200)).body.rows.length).toBe(1);
    await t.prisma.room.update({ where: { id: fresh.roomId }, data: { deletedAt: new Date() } });
    expect((await get('/export?format=json').expect(200)).body.rows).toHaveLength(0);
    expect((await get('/thresholds').expect(200)).body.photoRows).toBe(0);
    // an allowlisted account that lost ROOM_DETECTOR is dropped from the tasks
    await t.prisma.user.update({ where: { id: owner.id }, data: { features: [] } });
    expect((await get('/tasks?state=all').expect(200)).body.items).toHaveLength(0);
    expect((await get('/status').expect(200)).body.sourceAccounts).toBe(0);
  });

  it('threshold report counts only the AUTO population: rank 1, photo basis, own appearance, fits, not approximate, one per object across runs, never mixed versions', async () => {
    const owner = await sourceAccount();
    const s = await scenario(owner.id, owner.token, 1);
    open([owner.id]);
    const base = (over: Record<string, unknown>) => ({ roomId: s.roomId, userId: owner.id, runId: randomUUID(), matcherVersion: MATCHER_VERSION, embedder: REV, pass: 'PHOTO', capturedId: 'x', category: 'seating.chair', family: 'seating', productId: 'p1', rank: 1, score: 0.8, basis: 'photo', appearanceScored: true, fits: true, approximate: false, tier: 'CHOOSE', label: 'SAME', ...over });
    await t.prisma.roomMatchCalibrationLabel.createMany({
      data: [
        base({ capturedId: 'a1' }), base({ capturedId: 'a2' }), base({ capturedId: 'a3' }), base({ capturedId: 'a4' }), base({ capturedId: 'a5' }), base({ capturedId: 'a6' }),
        base({ capturedId: 'a6', runId: randomUUID(), score: 0.81 }), // the same object in a second run: one sample
        base({ capturedId: 'b1', basis: 'size' }), base({ capturedId: 'b2', appearanceScored: false }), base({ capturedId: 'b3', approximate: true }), base({ capturedId: 'b4', rank: 2 }),
        base({ capturedId: 'b5', fits: false }), base({ capturedId: 'b6', matcherVersion: 'old' }), base({ capturedId: 'b7', label: 'SKIP' }), base({ capturedId: 'b8', category: 'kitchen.sink', family: 'kitchen' }),
      ],
    });
    const rep = (await get('/thresholds').expect(200)).body;
    expect(rep.overall.n).toBe(6);
    expect(rep.families).toHaveLength(2); // seating and kitchen (kitchen has no population)
    expect(rep.families.find((f: { family: string }) => f.family === 'seating')).toMatchObject({ n: 6, status: 'ok', tAuto: 0.8 });
    expect(rep.excluded).toMatchObject({ sizeBasis: 1, approximate: 1, lowerRanks: 1 });
  });

  it('propose, Onayla and reject: derived server-side, stale digest 409, one APPROVED, audit, parallel calls do not 500', async () => {
    const owner = await sourceAccount();
    const s = await scenario(owner.id, owner.token, 1);
    open([owner.id]);
    await t.prisma.roomMatchThresholdConfig.deleteMany({});
    expect(code(await post('/thresholds/propose', { matcherVersion: MATCHER_VERSION }).expect(422))).toBe('NOTHING_TO_PROPOSE');
    expect(code(await post('/thresholds/propose', { matcherVersion: 'other' }).expect(409))).toBe('VERSION_MISMATCH');
    await t.prisma.roomMatchCalibrationLabel.deleteMany({ where: { userId: owner.id } });
    await seedLabels(s.roomId, owner.id, [0.7, 0.72, 0.74, 0.76, 0.78, 0.8, 0.82].map((score) => ({ score, label: 'SAME' })));
    // mixed embedders are refused
    await seedLabels(s.roomId, owner.id, [{ score: 0.9, label: 'SAME', embedder: 'siglip2-base@r2' }]);
    expect(code(await post('/thresholds/propose', { matcherVersion: MATCHER_VERSION }).expect(422))).toBe('MIXED_SCORING');
    await t.prisma.roomMatchCalibrationLabel.deleteMany({ where: { embedder: 'siglip2-base@r2' } });

    const both = await Promise.all([post('/thresholds/propose', { matcherVersion: MATCHER_VERSION }), post('/thresholds/propose', { matcherVersion: MATCHER_VERSION })]);
    expect(both.map((r) => r.status).every((x) => x === 200 || x === 409)).toBe(true);
    const proposed = (await get('/status').expect(200)).body.proposed;
    expect(proposed).toMatchObject({ status: 'PROPOSED', params: { tAuto: { seating: 0.7 }, minN: 5, embedder: REV } });
    expect(await t.prisma.roomMatchThresholdConfig.count({ where: { status: 'PROPOSED' } })).toBe(1);

    await post(`/thresholds/configs/${proposed.id}/approve`, { digest: proposed.digest, confirm: false }).expect(400);
    await post(`/thresholds/configs/${proposed.id}/approve`, { digest: 'f'.repeat(64), confirm: true }).expect(409);
    // a label changes after the proposal: the owner approves something he did not see -> stale
    await seedLabels(s.roomId, owner.id, [{ score: 0.9, label: 'DIFFERENT' }]);
    expect(code(await post(`/thresholds/configs/${proposed.id}/approve`, { digest: proposed.digest, confirm: true }).expect(409))).toBe('CONFIG_STALE');
    await t.prisma.roomMatchCalibrationLabel.deleteMany({ where: { label: 'DIFFERENT', userId: owner.id } });

    const approvals = await Promise.all([post(`/thresholds/configs/${proposed.id}/approve`, { digest: proposed.digest, confirm: true }), post(`/thresholds/configs/${proposed.id}/approve`, { digest: proposed.digest, confirm: true })]);
    expect(approvals.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await t.prisma.roomMatchThresholdConfig.count({ where: { status: 'APPROVED' } })).toBe(1);
    expect(await t.prisma.adminAuditLog.count({ where: { actorId: adminId, action: 'match-calibration.approve', targetId: proposed.id } })).toBe(1);
    expect((await get('/status').expect(200)).body.approved).toMatchObject({ id: proposed.id, status: 'APPROVED' });

    // a new proposal + approval supersedes the old one; reject works only on PROPOSED
    await seedLabels(s.roomId, owner.id, [{ score: 0.84, label: 'SAME' }]);
    const second = (await post('/thresholds/propose', { matcherVersion: MATCHER_VERSION }).expect(200)).body;
    // a record-only approval is never live for the matcher; one with autoApply carries the owner's source accounts and the embedder
    const recordOnly = (await post(`/thresholds/configs/${second.id}/approve`, { digest: second.digest, confirm: true }).expect(200)).body;
    expect(parseApprovedThresholds(recordOnly.params)).toBeNull();
    expect(resolveThresholds([{ id: recordOnly.id, matcher_version: recordOnly.matcherVersion, params: recordOnly.params }], MATCHER_VERSION, REV)).toEqual({ kind: 'none', reason: 'not-live' });
    await seedLabels(s.roomId, owner.id, [{ score: 0.86, label: 'SAME' }]);
    const live = (await post('/thresholds/propose', { matcherVersion: MATCHER_VERSION }).expect(200)).body;
    const liveApproved = (await post(`/thresholds/configs/${live.id}/approve`, { digest: live.digest, confirm: true, autoApply: true }).expect(200)).body;
    expect(parseApprovedThresholds(liveApproved.params)).toMatchObject({ embedder: REV, sourceUserIds: [owner.id], tAuto: { seating: expect.any(Number) }, autoApply: true });
    expect(resolveThresholds([{ id: liveApproved.id, matcher_version: liveApproved.matcherVersion, params: liveApproved.params }], MATCHER_VERSION, REV)).toMatchObject({ kind: 'use' });
    expect(resolveThresholds([{ id: liveApproved.id, matcher_version: liveApproved.matcherVersion, params: liveApproved.params }], MATCHER_VERSION, 'siglip2-base@other')).toEqual({ kind: 'none', reason: 'other-embedder' });
    expect((await t.prisma.adminAuditLog.findFirstOrThrow({ where: { action: 'match-calibration.approve', targetId: live.id } })).metadata).toMatchObject({ autoApply: true, sourceAccounts: 1 });
    // a record-only approval may not silently switch the live table off; revoke is the explicit way, and it is audited
    await seedLabels(s.roomId, owner.id, [{ score: 0.87, label: 'SAME' }]);
    const again = (await post('/thresholds/propose', { matcherVersion: MATCHER_VERSION }).expect(200)).body;
    expect(code(await post(`/thresholds/configs/${again.id}/approve`, { digest: again.digest, confirm: true }).expect(409))).toBe('LIVE_TABLE_ACTIVE');
    expect((await post(`/thresholds/configs/${liveApproved.id}/revoke`).expect(200)).body.status).toBe('SUPERSEDED');
    expect(code(await post(`/thresholds/configs/${liveApproved.id}/revoke`).expect(409))).toBe('CONFIG_NOT_APPROVED');
    expect(await t.prisma.roomMatchThresholdConfig.count({ where: { status: 'APPROVED' } })).toBe(0);
    expect(await t.prisma.adminAuditLog.count({ where: { action: 'match-calibration.revoke', targetId: liveApproved.id } })).toBe(1);
    await post(`/thresholds/configs/${again.id}/approve`, { digest: again.digest, confirm: true, autoApply: true }).expect(200);
    // the owner's room read never carries the run's params (tAuto, source account ids)
    await t.prisma.roomMatchRun.update({ where: { id: s.run.id }, data: { params: { tAuto: { seating: 0.7 }, autoConfigId: liveApproved.id, sourceUserIds: [owner.id] } } });
    flags.ROOM_MATCH_ENABLED = true;
    const mine = await t.http().get(`/api/v1/rooms/${s.roomId}/match`).set(bearer(owner.token)).expect(200);
    expect(JSON.stringify(mine.body)).not.toContain(owner.id);
    expect(mine.body.run).not.toHaveProperty('params');
    // the next proposal for the second table below starts from here
    expect((await t.prisma.roomMatchThresholdConfig.findUniqueOrThrow({ where: { id: proposed.id } })).status).toBe('SUPERSEDED');
    expect((await t.prisma.roomMatchThresholdConfig.findUniqueOrThrow({ where: { id: second.id } })).status).toBe('SUPERSEDED');
    expect(await t.prisma.roomMatchThresholdConfig.count({ where: { status: 'APPROVED' } })).toBe(1);
    await post(`/thresholds/configs/${live.id}/reject`).expect(409);
    const third = (await post('/thresholds/propose', { matcherVersion: MATCHER_VERSION }).expect(200)).body;
    expect((await post(`/thresholds/configs/${third.id}/reject`).expect(200)).body.status).toBe('REJECTED');
    expect((await get('/thresholds/configs').expect(200)).body.length).toBeGreaterThanOrEqual(3);
  });

  it('audit LOW: the room list is newest first (with more rooms than the page holds, the newest scan is never the one cut off)', async () => {
    const owner = await sourceAccount();
    const newest = await scenario(owner.id, owner.token, 1); // created now: the 101st of 101 by age (the plan's room quota stops a customer long before that, so the fillers are inserted directly, dated 2020)
    const document = (await t.prisma.room.findUniqueOrThrow({ where: { id: newest.roomId } })).document;
    await t.prisma.room.createMany({ data: Array.from({ length: 100 }, (_, i) => ({ userId: owner.id, name: `older ${i}`, source: 'CAPTURE' as const, floorPolygon: [], ceilingHeight: 2.6, document: document as never, createdAt: new Date(Date.UTC(2020, 0, 1, 0, 0, i)) })) });
    open([owner.id]);
    const items = (await get('/tasks').expect(200)).body.items as { roomId: string }[];
    expect(items.some((i) => i.roomId === newest.roomId)).toBe(true);
  });

  it('audit LOW: an allowlist change revokes an approved live table that names an account no longer on the list (on the next read and at start); an unchanged list keeps it', async () => {
    const a = randomUUID();
    const b = randomUUID();
    await t.prisma.roomMatchThresholdConfig.deleteMany({});
    const approved = await t.prisma.roomMatchThresholdConfig.create({
      data: { status: 'APPROVED', matcherVersion: MATCHER_VERSION, digest: 'd'.repeat(64), createdById: adminId, decidedAt: new Date(), evidence: {}, params: { version: 1, tAuto: { seating: 0.7 }, basis: 'photo', embedder: REV, autoApply: true, sourceUserIds: [a, b] } },
    });
    open([a, b]);
    await get('/thresholds/configs').expect(200);
    expect((await t.prisma.roomMatchThresholdConfig.findUniqueOrThrow({ where: { id: approved.id } })).status).toBe('APPROVED'); // the list still names both
    open([a]); // b was removed from the allowlist
    await get('/thresholds/configs').expect(200);
    expect((await t.prisma.roomMatchThresholdConfig.findUniqueOrThrow({ where: { id: approved.id } })).status).toBe('SUPERSEDED');
    // and at start: a stale approval left over from before the restart is revoked by the bootstrap hook
    const again = await t.prisma.roomMatchThresholdConfig.create({
      data: { status: 'APPROVED', matcherVersion: MATCHER_VERSION, digest: 'e'.repeat(64), createdById: adminId, decidedAt: new Date(), evidence: {}, params: { version: 1, tAuto: { seating: 0.7 }, basis: 'photo', embedder: REV, autoApply: true, sourceUserIds: [b] } },
    });
    await t.app.get(RoomMatchCalibrationService).onApplicationBootstrap();
    expect((await t.prisma.roomMatchThresholdConfig.findUniqueOrThrow({ where: { id: again.id } })).status).toBe('SUPERSEDED');
    await t.prisma.roomMatchThresholdConfig.deleteMany({});
  });

  it('tuning is read-only statistics', async () => {
    const owner = await sourceAccount();
    open([owner.id]);
    const res = (await get('/tuning').expect(200)).body;
    expect(res).toMatchObject({ matcherVersion: MATCHER_VERSION, reference: { r1DecideMargin: 3 }, r1: { answered: 0 } });
    expect(res.r1.sweep).toHaveLength(9);
    expect(res.ranking.bands.length).toBeGreaterThan(0);
  });
});
