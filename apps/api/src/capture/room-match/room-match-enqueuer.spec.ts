import { MATCHER_VERSION, ROOM_MATCH_JOB_OPTIONS, ROOM_MATCH_PHOTO_FALLBACK_DELAY_MS, roomMatchCropSetHash, roomMatchFallbackJobId, roomMatchJobId } from '@keyif/jobs';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { RoomMatchEnqueuer } from './room-match-enqueuer';

const USER = '0198f1a2-0000-7000-8000-000000000001';
const ROOM = '0198f1a2-0000-7000-8000-000000000002';
const DOC = 'a'.repeat(32);
const CROPS: { storageKey: string; sha256: string; azimuthBin: number; meta: unknown }[] = [{ storageKey: `u/${USER}/rooms/${ROOM}/crops/x/0.jpg`, sha256: 'b'.repeat(64), azimuthBin: 1, meta: { score: 0.9 } }];

interface Row { id: string; roomId: string; pass: string; docHash: string; cropHash: string; matcherVersion: string; userId: string; status: string; errorCode: string | null }

/** In-memory run table (unique on the run identity) and queue; the SQL hash comes from `state.docHash`. */
function harness(opts: { enabled?: boolean; flagged?: boolean } = {}) {
  const state = { enabled: opts.enabled ?? true, flagged: opts.flagged ?? true, docHash: DOC, room: true, crops: [...CROPS], queueDown: false, sizeFails: false, consent: true, retained: undefined as string | undefined };
  const runs = new Map<string, Row>();
  const key = (k: { roomId: string; pass: string; docHash: string; cropHash: string; matcherVersion: string }) => [k.roomId, k.pass, k.docHash, k.cropHash, k.matcherVersion].join('|');
  const prisma = {
    $queryRaw: vi.fn(async (sql: TemplateStringsArray) => (!state.room ? [] : sql.join('?').includes('md5') ? [{ doc_hash: state.docHash }] : [{ user_id: USER }])),
    $executeRaw: vi.fn(async () => 2),
    roomMatchDesignState: { deleteMany: vi.fn(async (_: unknown) => ({ count: 1 })) },
    roomObjectCrop: { findMany: vi.fn(async (_: unknown) => state.crops) },
    roomMatchRun: {
      createMany: vi.fn(async ({ data }: { data: Omit<Row, 'id' | 'status'>[] }) => {
        let count = 0;
        for (const d of data) if (!runs.has(key(d))) { runs.set(key(d), { ...d, id: `run-${runs.size + 1}`, status: 'QUEUED', errorCode: null }); count++; }
        return { count };
      }),
      findUnique: vi.fn(async ({ where }: { where: { roomId_pass_docHash_cropHash_matcherVersion: Row } }) => runs.get(key(where.roomId_pass_docHash_cropHash_matcherVersion)) ?? null),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string; status: string }; data: Partial<Row> }) => {
        const row = [...runs.values()].find((r) => r.id === where.id && r.status === where.status);
        if (row) Object.assign(row, data);
        return { count: row ? 1 : 0 };
      }),
      deleteMany: vi.fn(async () => ({ count: 1 })),
    },
  };
  const retainedJob = { getState: vi.fn(async () => state.retained ?? 'completed'), remove: vi.fn(async () => undefined) };
  const queue = {
    getJob: vi.fn(async () => (state.retained ? retainedJob : undefined)),
    add: vi.fn(async (_n: string, data: { pass: string }) => { if (state.queueDown || (state.sizeFails && data.pass === 'SIZE')) throw new Error('redis down'); return {}; }),
  };
  const config = { get: vi.fn(() => state.enabled) };
  const gate = { isFlagged: vi.fn(async () => state.flagged), assertConsent: vi.fn(async () => { if (!state.consent) throw new Error('403'); }) };
  const enqueuer = new RoomMatchEnqueuer(prisma as never, config as never, gate as never, queue as never);
  return { enqueuer, prisma, queue, runs, state, gate, retainedJob };
}
const jobs = (h: ReturnType<typeof harness>) => h.queue.add.mock.calls as unknown as [string, Record<string, unknown>, Record<string, unknown>][];

describe('RoomMatchEnqueuer (M9-4 §3.2)', () => {
  let h: ReturnType<typeof harness>;
  beforeEach(() => { h = harness(); });

  it('summaryGate (M9-4 P3): open only while the matcher is on and the account holds ROOM_DETECTOR; never throws', async () => {
    expect(await h.enqueuer.summaryGate(USER)).toBeNull();
    h.state.flagged = false;
    expect(await h.enqueuer.summaryGate(USER)).toBe('not_flagged');
    h.gate.isFlagged.mockRejectedValueOnce(new Error('db'));
    expect(await h.enqueuer.summaryGate(USER)).toBe('not_flagged');
    h = harness({ enabled: false });
    expect(await h.enqueuer.summaryGate(USER)).toBe('matcher_off');
    expect(h.gate.isFlagged).not.toHaveBeenCalled(); // the flag is not even read while the matcher is off
  });

  it('does nothing while ROOM_MATCH_ENABLED is off: no query, no run, no job', async () => {
    h = harness({ enabled: false });
    await h.enqueuer.onRoomSaved(ROOM, { photoFallback: true });
    await h.enqueuer.onCropManifest(ROOM);
    expect(h.prisma.$queryRaw).not.toHaveBeenCalled();
    expect(h.runs.size).toBe(0);
    expect(h.queue.add).not.toHaveBeenCalled();
  });
  it('does nothing for an account without ROOM_DETECTOR, and for a room that is gone or not a capture room', async () => {
    h = harness({ flagged: false });
    await h.enqueuer.onRoomSaved(ROOM);
    h.state.flagged = true;
    h.state.room = false;
    await h.enqueuer.onRoomSaved(ROOM);
    expect(h.runs.size).toBe(0);
    expect(h.queue.add).not.toHaveBeenCalled();
  });
  it('Save queues SIZE with the deterministic id, plus PHOTO for the stored crops and the delayed PHOTO fallback', async () => {
    await h.enqueuer.onRoomSaved(ROOM, { photoFallback: true });
    const cropHash = roomMatchCropSetHash(CROPS);
    expect([...h.runs.values()].map((r) => [r.pass, r.cropHash, r.status, r.matcherVersion]).sort()).toEqual([
      ['PHOTO', cropHash, 'QUEUED', MATCHER_VERSION],
      ['SIZE', 'none', 'QUEUED', MATCHER_VERSION],
    ]);
    const byPass = (pass: string, delayed = false) => jobs(h).find((j) => j[1].pass === pass && (j[2].delay !== undefined) === delayed)!;
    const [size, photo, fallback] = [byPass('SIZE'), byPass('PHOTO'), byPass('PHOTO', true)];
    expect(size![2]).toMatchObject({ jobId: roomMatchJobId({ roomId: ROOM, pass: 'SIZE', docHash: DOC, cropHash: 'none' }), attempts: ROOM_MATCH_JOB_OPTIONS.attempts });
    expect(size![1]).toMatchObject({ type: 'match-room', roomId: ROOM, pass: 'SIZE', runId: 'run-1' });
    expect(photo![2]).toMatchObject({ jobId: roomMatchJobId({ roomId: ROOM, pass: 'PHOTO', docHash: DOC, cropHash }) });
    expect(fallback![2]).toMatchObject({ jobId: roomMatchFallbackJobId({ roomId: ROOM, docHash: DOC }), delay: ROOM_MATCH_PHOTO_FALLBACK_DELAY_MS });
    expect(fallback![1]).toEqual({ type: 'match-room', roomId: ROOM, pass: 'PHOTO' });
    for (const [, , opts] of jobs(h)) expect(String(opts.jobId)).not.toContain(':');
  });
  it('a room without crops queues only SIZE (a doc change or a first Save never queues an empty PHOTO run)', async () => {
    h.state.crops = [];
    await h.enqueuer.onRoomSaved(ROOM);
    expect([...h.runs.values()].map((r) => r.pass)).toEqual(['SIZE']);
    await h.enqueuer.onCropManifest(ROOM);
    expect(h.runs.size).toBe(1);
  });
  it('the crop manifest queues PHOTO for the crops stored now', async () => {
    await h.enqueuer.onCropManifest(ROOM);
    expect([...h.runs.values()].map((r) => r.pass)).toEqual(['PHOTO']);
    expect(jobs(h)).toHaveLength(1);
  });
  it('is idempotent: the same document and crops queue one job; a run that left QUEUED gets none', async () => {
    await h.enqueuer.onRoomSaved(ROOM);
    await h.enqueuer.onRoomSaved(ROOM);
    expect(h.runs.size).toBe(2);
    const queuedAfterTwo = jobs(h).length;
    for (const run of h.runs.values()) run.status = 'READY';
    await h.enqueuer.onRoomSaved(ROOM);
    expect(jobs(h)).toHaveLength(queuedAfterTwo); // READY runs are not queued again
    // Two calls while QUEUED hand BullMQ the same ids, which it dedupes.
    expect(new Set(jobs(h).map((j) => j[2].jobId)).size).toBe(2);
  });
  it('a changed document or crop set is a new run with a new id', async () => {
    await h.enqueuer.onRoomSaved(ROOM);
    h.state.docHash = 'c'.repeat(32);
    await h.enqueuer.onRoomSaved(ROOM);
    h.state.crops = [...CROPS, { storageKey: `u/${USER}/rooms/${ROOM}/crops/y/0.jpg`, sha256: 'd'.repeat(64), azimuthBin: 2, meta: null }];
    await h.enqueuer.onCropManifest(ROOM);
    expect(h.runs.size).toBe(5);
    expect(new Set(jobs(h).map((j) => j[2].jobId)).size).toBe(5);
  });
  it('never throws when Redis or the database is down; the QUEUED run row stays for the matcher sweep', async () => {
    h.state.queueDown = true;
    await expect(h.enqueuer.onRoomSaved(ROOM, { photoFallback: true })).resolves.toBeUndefined();
    expect(h.runs.size).toBeGreaterThan(0);
    expect([...h.runs.values()].every((r) => r.status === 'QUEUED')).toBe(true);
    h.prisma.$queryRaw.mockRejectedValueOnce(new Error('db down'));
    await expect(h.enqueuer.onCropManifest(ROOM)).resolves.toBeUndefined();
  });
  it('one failed pass does not stop the others: SIZE add fails, the PHOTO run and the fallback are still written and queued', async () => {
    h.state.sizeFails = true;
    await expect(h.enqueuer.onRoomSaved(ROOM, { photoFallback: true })).resolves.toBeUndefined();
    expect([...h.runs.values()].map((r) => r.pass).sort()).toEqual(['PHOTO', 'SIZE']);
    expect(jobs(h).map((j) => j[1].pass)).toEqual(expect.arrayContaining(['PHOTO']));
    expect(jobs(h).some((j) => j[2].delay === ROOM_MATCH_PHOTO_FALLBACK_DELAY_MS)).toBe(true);
  });
  it('an undo (the room is back at a SUPERSEDED input) and an infrastructure failure open the run again; a deterministic failure does not', async () => {
    await h.enqueuer.onRoomSaved(ROOM);
    const [size, photo] = [...h.runs.values()];
    size!.status = 'SUPERSEDED';
    photo!.status = 'FAILED'; photo!.errorCode = 'RETRIES_EXHAUSTED';
    h.queue.add.mockClear();
    await h.enqueuer.onRoomSaved(ROOM);
    expect([size!.status, photo!.status, photo!.errorCode]).toEqual(['QUEUED', 'QUEUED', null]);
    expect(h.queue.add).toHaveBeenCalledTimes(2);
    size!.status = 'READY';
    photo!.status = 'FAILED'; photo!.errorCode = 'NOT_IMPLEMENTED';
    h.queue.add.mockClear();
    await h.enqueuer.onRoomSaved(ROOM);
    expect(photo!.status).toBe('FAILED');
    expect(h.queue.add).not.toHaveBeenCalled();
  });
  it('removes a retained completed or failed job before adding (BullMQ ignores a second add of the same id) and leaves a waiting one', async () => {
    h.state.retained = 'completed';
    await h.enqueuer.onCropManifest(ROOM);
    expect(h.retainedJob.remove).toHaveBeenCalled();
    expect(h.queue.add).toHaveBeenCalledTimes(1);
    h.queue.add.mockClear(); h.retainedJob.remove.mockClear();
    h.state.retained = 'waiting';
    await h.enqueuer.onCropManifest(ROOM);
    expect(h.retainedJob.remove).not.toHaveBeenCalled();
    expect(h.queue.add).not.toHaveBeenCalled();
  });
  it('queues no PHOTO run for a room whose owner withdrew the photo consent, and reads MATCH crops only', async () => {
    h.state.consent = false;
    await h.enqueuer.onRoomSaved(ROOM);
    expect([...h.runs.values()].map((r) => r.pass)).toEqual(['SIZE']);
    h.state.consent = true;
    await h.enqueuer.onCropManifest(ROOM);
    expect(h.prisma.roomObjectCrop.findMany.mock.calls.at(-1)![0]).toMatchObject({ where: { roomId: ROOM, kind: 'MATCH' } });
  });
  it('a revised manifest (meta) is a new PHOTO run', async () => {
    await h.enqueuer.onCropManifest(ROOM);
    h.state.crops = [{ ...CROPS[0]!, meta: { score: 0.5 } }];
    await h.enqueuer.onCropManifest(ROOM);
    expect(h.runs.size).toBe(2);
  });
  it('does not even hash the document of an unflagged account', async () => {
    h = harness({ flagged: false });
    await h.enqueuer.onRoomSaved(ROOM);
    expect(h.prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });
  it('drops PHOTO runs of rooms without crops and all runs of a deleted room, never throwing', async () => {
    expect(await h.enqueuer.dropPhotoRunsWithoutCrops({ roomId: ROOM, userId: USER })).toBe(2);
    h.prisma.$executeRaw.mockRejectedValueOnce(new Error('db'));
    expect(await h.enqueuer.dropPhotoRunsWithoutCrops()).toBe(0);
    await h.enqueuer.dropRoomRuns(ROOM);
    expect(h.prisma.roomMatchRun.deleteMany).toHaveBeenCalledWith({ where: { roomId: ROOM } });
    expect(h.prisma.roomMatchDesignState.deleteMany).toHaveBeenCalledWith({ where: { roomId: ROOM } });
    const sqls = h.prisma.$executeRaw.mock.calls.map((c) => (c as unknown as [string[]])[0]!.join('?'));
    // The review choices made from photos are cleared first (the claim stays), then the PHOTO runs go.
    expect(sqls[0]).toContain('UPDATE room_match_design_state');
    expect(sqls[0]).toContain("entries = '{}'");
    expect(sqls[1]).toContain("pass = 'PHOTO'");
    expect(sqls[1]).toContain('NOT EXISTS');
    // audit S3: only MATCH crops count as "the photos are still there" (a GEN photo is another consent's), in both statements
    expect(sqls[0]).toContain("c.kind = 'MATCH'");
    expect(sqls[1]).toContain("c.kind = 'MATCH'");
  });
  it('keeps the hash of the document from Postgres (md5(document::text)), never a client-side digest', async () => {
    await h.enqueuer.onRoomSaved(ROOM);
    const sqls = h.prisma.$queryRaw.mock.calls.map((c) => (c[0] as unknown as string[]).join('?')).join(' | ');
    expect(sqls).toContain('md5(document::text)');
    expect(sqls).toContain("source = 'CAPTURE'");
    expect(sqls).toContain('deleted_at IS NULL');
  });

  it('prunes the room\'s old FAILED and SUPERSEDED runs after it queues one, and never fails the save when the prune does', async () => {
    await h.enqueuer.onRoomSaved(ROOM);
    const prune = (h.prisma.$executeRaw.mock.calls as unknown as unknown[][]).find(([sql]) => (sql as TemplateStringsArray).join('?').includes('DELETE FROM room_match_runs r\n        WHERE r.room_id'));
    expect(prune).toBeDefined();
    const text = (prune![0] as TemplateStringsArray).join('?');
    expect(text).toContain("r.status IN ('FAILED', 'SUPERSEDED')"); // a proposal or a run in flight is never in the statement's reach
    expect(prune!.slice(1)).toContain(ROOM);
    h.prisma.$executeRaw.mockRejectedValue(new Error('db down'));
    await expect(h.enqueuer.pruneRoomRuns(ROOM)).resolves.toBe(0);
    await expect(h.enqueuer.onCropManifest(ROOM)).resolves.toBeUndefined();
  });
});
