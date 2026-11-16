import { embedderKey, MATCHER_EMBEDDING, MATCHER_VERSION, roomMatchCropSetHash, type RoomMatchJob, type RoomMatchStatus } from '@keyif/jobs';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CropRow, RoomRow, RunRow } from './db.js';
import type { MatchContext, MatchInput, MatchResult } from './engine.js';
import { markExhausted, processMatchJob, PROPOSAL_MAX_BYTES, readAutoThresholds, resetAutoLog, resetDetectionWarnings } from './run.js';

// An in-memory run table and room store behind the same functions db.ts exports (their SQL is covered by test/room-match.db-check.ts).
const store = vi.hoisted(() => ({
  runs: new Map<string, Record<string, unknown>>(),
  room: undefined as Record<string, unknown> | undefined,
  crops: [] as Record<string, unknown>[],
  calls: [] as string[],
  ensured: 0,
  summary: null as unknown,
  summaryError: undefined as unknown,
  summaryReads: 0,
  approved: [] as { id: string; matcher_version: string; params: unknown }[],
  approvedError: undefined as unknown,
  roomOk: true,
  photoOk: true,
  cropListed: 0,
}));
vi.mock('./db.js', () => ({
  getRun: async (_db: unknown, id: string) => store.runs.get(id),
  getRoom: async () => store.room,
  getDetectionSummary: async () => { store.summaryReads++; if (store.summaryError) throw store.summaryError; return store.summary; },
  findRun: async (_db: unknown, key: Record<string, string>) => [...store.runs.values()].find((r) => r.room_id === key.roomId && r.pass === key.pass && r.doc_hash === key.docHash && r.crop_hash === key.cropHash && r.matcher_version === key.version),
  listCrops: async () => { store.cropListed++; return store.crops; },
  roomAllowed: async () => store.roomOk,
  photoAllowed: async () => store.photoOk,
  listApprovedConfigs: async () => { if (store.approvedError) throw store.approvedError; return store.approved; },
  ensureRun: async (_db: unknown, key: Record<string, string>) => {
    store.ensured++;
    const found = [...store.runs.values()].find((r) => r.room_id === key.roomId && r.pass === key.pass && r.doc_hash === key.docHash && r.crop_hash === key.cropHash && r.matcher_version === key.version);
    if (found) return found;
    const row = { id: key.id, room_id: key.roomId, user_id: key.userId, pass: key.pass, status: 'QUEUED', doc_hash: key.docHash, crop_hash: key.cropHash, matcher_version: key.version, attempts: 0, created_at: new Date(1) };
    store.runs.set(key.id as string, row);
    return row;
  },
  claimRun: async (_db: unknown, id: string) => {
    const r = store.runs.get(id);
    if (!r || (r.status !== 'QUEUED' && r.status !== 'RUNNING')) return false;
    r.status = 'RUNNING'; store.calls.push('claim'); return true;
  },
  finishWithProposal: async (_db: unknown, id: string, done: { status: string; proposal: unknown; counts: unknown }) => {
    const r = store.runs.get(id);
    if (!r || r.status !== 'RUNNING') return false;
    Object.assign(r, { status: done.status, proposal: done.proposal, counts: done.counts, error_code: null }); return true;
  },
  failRun: async (_db: unknown, id: string, code: string) => {
    const r = store.runs.get(id);
    if (!r || (r.status !== 'QUEUED' && r.status !== 'RUNNING')) return false;
    Object.assign(r, { status: 'FAILED', error_code: code }); return true;
  },
  supersedeRun: async (_db: unknown, id: string) => {
    const r = store.runs.get(id);
    if (r && (r.status === 'QUEUED' || r.status === 'RUNNING')) r.status = 'SUPERSEDED';
  },
  supersedeOlder: async (_db: unknown, roomId: string, id: string) => {
    const n = store.runs.get(id)!;
    for (const o of store.runs.values()) if (o.room_id === roomId && o.id !== id && (o.status === 'READY' || o.status === 'PARTIAL') && (o.created_at as Date) < (n.created_at as Date)) o.status = 'SUPERSEDED';
    return 0;
  },
}));

const USER = 'user-1';
const ROOM = 'room-1';
const DOC = 'a'.repeat(32);
const document = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: [[0, 0], [4, 0], [4, 4], [0, 4]], ceilingHeight: 2.6 });
const crop = (n: number): CropRow & Record<string, unknown> => ({ object_ref: 'o', kind: 'MATCH', index: n, storage_key: `u/${USER}/rooms/${ROOM}/crops/o/${n}.jpg`, sha256: `${n}`.repeat(64), bytes: 1, width: 1, height: 1, azimuth_bin: 0, meta: null });
const cropHash = (rows: CropRow[]) => roomMatchCropSetHash(rows.map((c) => ({ storageKey: c.storage_key, sha256: c.sha256, azimuthBin: c.azimuth_bin, meta: c.meta })));

const run = (over: Partial<RunRow> & Record<string, unknown> = {}): RunRow & Record<string, unknown> => ({
  id: 'run-1', room_id: ROOM, user_id: USER, pass: 'SIZE', status: 'QUEUED' as RoomMatchStatus, doc_hash: DOC, crop_hash: 'none', matcher_version: MATCHER_VERSION, attempts: 0, created_at: new Date(10), ...over,
});
const put = (r: Record<string, unknown>) => { store.runs.set(r.id as string, r); return r; };
const job = (over: Partial<RoomMatchJob> = {}): RoomMatchJob => ({ type: 'match-room', roomId: ROOM, pass: 'SIZE', runId: 'run-1', ...over });
const ok: MatchResult = { kind: 'proposal', proposal: { version: 1, entries: [] }, counts: { objects: 0 }, params: { t: 0.6 } };
const log = { info: vi.fn(), warn: vi.fn() };
const ctx: MatchContext = { crops: undefined };
const go = (j: RoomMatchJob, runMatch: (i: MatchInput) => Promise<MatchResult>) => processMatchJob(j, { db: {} as never, runMatch: runMatch as never, ctx, log });
const status = (id = 'run-1') => store.runs.get(id)?.status;

beforeEach(() => {
  store.runs.clear(); store.calls.length = 0; store.crops = []; store.ensured = 0; store.summary = null; store.summaryError = undefined; store.summaryReads = 0; store.approved = []; store.approvedError = undefined; store.roomOk = true; store.photoOk = true; store.cropListed = 0;
  store.room = { user_id: USER, source: 'CAPTURE', deleted_at: null, doc_hash: DOC, document } satisfies RoomRow;
  vi.clearAllMocks();
  resetDetectionWarnings();
  resetAutoLog();
});

describe('processMatchJob status transitions (M9-4 §3.3)', () => {
  it('QUEUED -> RUNNING -> READY with the proposal, counts and no error code', async () => {
    put(run());
    const seen: unknown[] = [];
    expect(await go(job(), async (input) => { seen.push(status()); expect(input.room.floorPolygon).toHaveLength(4); expect(input.crops).toEqual([]); return ok; })).toBe('READY');
    expect(seen).toEqual(['RUNNING']);
    expect(store.runs.get('run-1')).toMatchObject({ status: 'READY', proposal: ok.kind === 'proposal' ? ok.proposal : null, error_code: null });
  });
  it('a partial result ends PARTIAL', async () => {
    put(run());
    expect(await go(job(), async () => ({ ...ok, partial: true } as MatchResult))).toBe('PARTIAL');
    expect(status()).toBe('PARTIAL');
  });
  it('the P1a stub outcome NOT_IMPLEMENTED ends FAILED with that code and returns normally (no retry)', async () => {
    put(run());
    expect(await go(job(), async () => ({ kind: 'failed', errorCode: 'NOT_IMPLEMENTED' }))).toBe('FAILED');
    expect(store.runs.get('run-1')).toMatchObject({ status: 'FAILED', error_code: 'NOT_IMPLEMENTED' });
  });
  it('an engine that throws leaves the run RUNNING for the retry; a retry may claim a RUNNING run', async () => {
    put(run());
    await expect(go(job(), async () => { throw new Error('db down'); })).rejects.toThrow('db down');
    expect(status()).toBe('RUNNING');
    expect(await go(job(), async () => ok)).toBe('READY');
  });
  it('final runs are never touched again: READY, PARTIAL, FAILED and SUPERSEDED are skipped without calling the engine', async () => {
    for (const s of ['READY', 'PARTIAL', 'FAILED', 'SUPERSEDED'] as const) {
      put(run({ status: s }));
      const engine = vi.fn(async () => ok);
      expect(await go(job(), engine)).toBe('SKIPPED');
      expect(engine).not.toHaveBeenCalled();
      expect(status()).toBe(s);
    }
  });
  it('a job for an unknown run, another room, another pass or another matcher version does nothing or supersedes', async () => {
    const engine = vi.fn(async () => ok);
    expect(await go(job({ runId: 'nope' }), engine)).toBe('SKIPPED');
    put(run());
    expect(await go(job({ roomId: 'other' }), engine)).toBe('SKIPPED');
    expect(await go(job({ pass: 'PHOTO' }), engine)).toBe('SKIPPED');
    store.runs.set('run-2', run({ id: 'run-2', matcher_version: 'old.0' }));
    expect(await go(job({ runId: 'run-2' }), engine)).toBe('SUPERSEDED');
    expect(status('run-2')).toBe('SUPERSEDED');
    expect(engine).not.toHaveBeenCalled();
  });
  it('a room that changed under the run supersedes it (document hash), without calling the engine', async () => {
    put(run());
    store.room = { ...store.room!, doc_hash: 'b'.repeat(32) };
    const engine = vi.fn(async () => ok);
    expect(await go(job(), engine)).toBe('SUPERSEDED');
    expect(status()).toBe('SUPERSEDED');
    expect(engine).not.toHaveBeenCalled();
  });
  it('a superseded run leaves a QUEUED run for the document the room holds now (the sweep queues it)', async () => {
    put(run());
    store.room = { ...store.room!, doc_hash: 'b'.repeat(32) };
    expect(await go(job(), async () => ok)).toBe('SUPERSEDED');
    const current = [...store.runs.values()].find((r) => r.doc_hash === 'b'.repeat(32));
    expect(current).toMatchObject({ pass: 'SIZE', status: 'QUEUED', matcher_version: MATCHER_VERSION });
  });
  it('a room or crop set that changed while the engine worked supersedes the run instead of writing its proposal', async () => {
    put(run());
    expect(await go(job(), async () => { store.room = { ...store.room!, doc_hash: 'c'.repeat(32) }; return ok; })).toBe('SUPERSEDED');
    expect(status()).toBe('SUPERSEDED');
    store.runs.clear(); store.room = { ...store.room!, doc_hash: DOC }; store.crops = [crop(0)];
    put(run({ pass: 'PHOTO', crop_hash: cropHash([crop(0)] as never) }));
    expect(await go(job({ pass: 'PHOTO' }), async () => { store.crops = []; return ok; })).toBe('SUPERSEDED'); // the crops were purged meanwhile
    expect(status()).toBe('SUPERSEDED');
  });
  it('an engine that returns no proposal ends FAILED / INVALID_INPUT instead of violating the READY CHECK', async () => {
    put(run());
    expect(await go(job(), async () => ({ ...ok, proposal: undefined } as never))).toBe('FAILED');
    expect(store.runs.get('run-1')).toMatchObject({ error_code: 'INVALID_INPUT' });
  });
  it('a deleted room, a non-capture room or another owner ends FAILED / ROOM_GONE', async () => {
    for (const room of [{ deleted_at: new Date() }, { source: 'CONFIGURATOR_RECT' }, { user_id: 'someone-else' }]) {
      store.runs.clear(); put(run());
      store.room = { user_id: USER, source: 'CAPTURE', deleted_at: null, doc_hash: DOC, document, ...room };
      expect(await go(job(), async () => ok)).toBe('FAILED');
      expect(store.runs.get('run-1')).toMatchObject({ status: 'FAILED', error_code: 'ROOM_GONE' });
    }
    store.runs.clear(); put(run()); store.room = undefined;
    expect(await go(job(), async () => ok)).toBe('FAILED');
  });
  it('an invalid stored document ends FAILED / INVALID_INPUT', async () => {
    put(run());
    store.room = { ...store.room!, document: { schemaVersion: 1 } };
    expect(await go(job(), async () => ok)).toBe('FAILED');
    expect(store.runs.get('run-1')).toMatchObject({ error_code: 'INVALID_INPUT' });
  });
  it('a proposal over 256 KB ends FAILED / PROPOSAL_TOO_LARGE instead of violating the CHECK', async () => {
    put(run());
    expect(await go(job(), async () => ({ ...ok, proposal: { blob: 'x'.repeat(PROPOSAL_MAX_BYTES) } } as MatchResult))).toBe('FAILED');
    expect(store.runs.get('run-1')).toMatchObject({ status: 'FAILED', error_code: 'PROPOSAL_TOO_LARGE' });
  });
  it('a run superseded while the engine works drops its result', async () => {
    put(run());
    expect(await go(job(), async () => { store.runs.get('run-1')!.status = 'SUPERSEDED'; return ok; })).toBe('DROPPED');
    expect(status()).toBe('SUPERSEDED');
  });
  it('a newer READY run supersedes the older READY/PARTIAL runs of the room, never a newer one', async () => {
    put(run({ id: 'old', status: 'READY', created_at: new Date(1) }));
    put(run({ id: 'newer', status: 'READY', created_at: new Date(99) }));
    put(run());
    await go(job(), async () => ok);
    expect(status('old')).toBe('SUPERSEDED');
    expect(status('newer')).toBe('READY');
    expect(status()).toBe('READY');
  });
});

describe('PHOTO pass and the delayed fallback', () => {
  it('hands the crop metadata to the engine and checks the crop set hash', async () => {
    store.crops = [crop(0), crop(1)];
    put(run({ pass: 'PHOTO', crop_hash: cropHash(store.crops as unknown as CropRow[]) }));
    let seen = 0;
    expect(await go(job({ pass: 'PHOTO' }), async (i) => { seen = i.crops.length; return ok; })).toBe('READY');
    expect(seen).toBe(2);
  });
  it('a crop set that changed (a crop added or replaced) supersedes the run', async () => {
    put(run({ pass: 'PHOTO', crop_hash: cropHash([crop(0)]) }));
    store.crops = [crop(0), crop(1)];
    expect(await go(job({ pass: 'PHOTO' }), async () => ok)).toBe('SUPERSEDED');
  });
  it('the fallback (no runId) opens the run for the current document and crops once, and is a no-op when that run is already READY', async () => {
    store.crops = [crop(0)];
    const fallback = job({ pass: 'PHOTO', runId: undefined });
    expect(await go(fallback, async () => ok)).toBe('READY');
    expect(store.runs.size).toBe(1);
    expect([...store.runs.values()][0]).toMatchObject({ pass: 'PHOTO', doc_hash: DOC, crop_hash: cropHash(store.crops as unknown as CropRow[]) });
    const engine = vi.fn(async () => ok);
    expect(await go(fallback, engine)).toBe('SKIPPED');
    expect(store.runs.size).toBe(1);
    expect(engine).not.toHaveBeenCalled();
  });
  it('the fallback does nothing without crops, for a deleted room or for a non-capture room', async () => {
    const engine = vi.fn(async () => ok);
    expect(await go(job({ pass: 'PHOTO', runId: undefined }), engine)).toBe('SKIPPED');
    store.crops = [crop(0)];
    store.room = { ...store.room!, deleted_at: new Date() };
    expect(await go(job({ pass: 'PHOTO', runId: undefined }), engine)).toBe('SKIPPED');
    expect(store.runs.size).toBe(0);
    expect(engine).not.toHaveBeenCalled();
  });
});

describe('retry policy', () => {
  const failed = (attemptsMade: number, attempts = 3, runId: string | undefined = 'run-1') => ({ data: job({ runId }), attemptsMade, opts: { attempts } });
  it('marks the run FAILED / RETRIES_EXHAUSTED only after the last attempt', async () => {
    put(run({ status: 'RUNNING' }));
    expect(await markExhausted({} as never, failed(1))).toBe(false);
    expect(await markExhausted({} as never, failed(2))).toBe(false);
    expect(status()).toBe('RUNNING');
    expect(await markExhausted({} as never, failed(3))).toBe(true);
    expect(store.runs.get('run-1')).toMatchObject({ status: 'FAILED', error_code: 'RETRIES_EXHAUSTED' });
  });
  it('a fallback job (no run id) ends the run of the room\'s current document and crops', async () => {
    store.crops = [crop(0)];
    put(run({ pass: 'PHOTO', status: 'RUNNING', crop_hash: cropHash([crop(0)] as never) }));
    expect(await markExhausted({} as never, { ...failed(3, 3, undefined), data: job({ pass: 'PHOTO', runId: undefined }) })).toBe(true);
    expect(store.runs.get('run-1')).toMatchObject({ status: 'FAILED', error_code: 'RETRIES_EXHAUSTED' });
    expect(await markExhausted({} as never, { ...failed(3, 3, undefined), data: job({ pass: 'SIZE', runId: undefined }) })).toBe(false); // no such run
  });
});

describe('the detection summary read (M9-4 P3)', () => {
  const uuid = '0198f1a2-0000-4000-8000-0000000000a1';
  const valid = { version: 1, lane: [{ cls: 'cushion', key: 'textiles.cushion', count: 1, approx: false, items: [{ id: uuid, size: [0.4, 0.4] }] }] };
  const seen = async (): Promise<MatchInput> => { let input: MatchInput | undefined; put(run()); await go(job(), async (i) => { input = i; return ok; }); return input!; };

  it('no stored summary: the engine input has no `detection` key at all (the run is what it was before P3)', async () => {
    const input = await seen();
    expect(input).not.toHaveProperty('detection');
    expect(store.summaryReads).toBe(1);
  });
  it('a valid summary reaches the engine, validated with the shared schema', async () => {
    store.summary = valid;
    expect((await seen()).detection).toEqual({ kind: 'ok', summary: valid });
  });
  it('an invalid stored summary becomes `invalid` (no summary used) and the run still ends READY', async () => {
    store.summary = { version: 1, lane: [{ cls: 'cushion', key: 'wrong', count: 1, approx: false, items: [] }] };
    expect((await seen()).detection).toEqual({ kind: 'invalid' });
    expect(status()).toBe('READY');
  });
  it('only a missing privilege, table or column degrades (`unreadable`, logged); the engine still runs', async () => {
    for (const code of ['42501', '42703', '42P01']) {
      store.runs.clear(); store.summaryError = Object.assign(new Error('permission denied'), { code });
      expect((await seen()).detection).toEqual({ kind: 'unreadable', code });
    }
    expect(log.warn).toHaveBeenCalledTimes(3); // one per SQLSTATE
    // S5: the same code again (every further job of the process) is not logged again
    for (const code of ['42501', '42703', '42P01']) {
      store.runs.clear(); store.summaryError = Object.assign(new Error('permission denied'), { code });
      expect((await seen()).detection).toEqual({ kind: 'unreadable', code });
    }
    expect(log.warn).toHaveBeenCalledTimes(3);
  });
  it('any other database error is infrastructure: the job throws and retries, the run stays RUNNING', async () => {
    store.summaryError = Object.assign(new Error('connection terminated'), { code: '57P01' });
    put(run());
    await expect(go(job(), async () => ok)).rejects.toThrow('connection terminated');
    expect(status()).toBe('RUNNING');
    store.summaryError = new Error('timeout'); // no SQLSTATE
    await expect(go(job(), async () => ok)).rejects.toThrow('timeout');
  });
  it('the summary is not read for a run that is skipped, superseded or whose room is gone', async () => {
    put(run({ status: 'READY' }));
    await go(job(), async () => ok);
    store.runs.clear(); put(run()); store.room = { ...store.room!, doc_hash: 'b'.repeat(32) };
    await go(job(), async () => ok);
    store.runs.clear(); put(run()); store.room = undefined;
    await go(job(), async () => ok);
    expect(store.summaryReads).toBe(0);
  });
});

describe('the approved thresholds (M9-4 P1d-2, spec 8.4)', () => {
  const OWNER = '0198a000-0000-7000-8000-0000000000a1';
  const params = (over: Record<string, unknown> = {}) => ({ version: 1, basis: 'photo', autoApply: true, embedder: embedderKey(MATCHER_EMBEDDING), tAuto: { seating: 0.7 }, sourceUserIds: [OWNER], ...over });
  const row = (id: string, version: string, p: unknown) => ({ id, matcher_version: version, params: p });
  const photo = (id = 'run-1') => { store.crops = [crop(0)]; return put(run({ id, pass: 'PHOTO', crop_hash: cropHash([crop(0)]) })); };
  const pjob = (id = 'run-1') => job({ pass: 'PHOTO', runId: id });

  it('hands the matching approved table to the engine, and records nothing else', async () => {
    store.approved = [row('cfg-1', MATCHER_VERSION, params())];
    photo();
    let seen: MatchInput | undefined;
    await go(pjob(), async (input) => { seen = input; return ok; });
    expect(seen?.auto).toMatchObject({ configId: 'cfg-1', thresholds: { tAuto: { seating: 0.7 }, sourceUserIds: [OWNER] } });
  });

  it('two approved rows: the newest decision for this version wins; a SIZE run reads no table at all', async () => {
    store.approved = [row('newest', MATCHER_VERSION, params({ tAuto: { seating: 0.9 } })), row('older-version', 'old', params())];
    put(run());
    let size: MatchInput | undefined;
    await go(job(), async (input) => { size = input; return ok; });
    expect(size?.auto).toBeUndefined(); // SIZE pass
    store.crops = [crop(0)];
    put(run({ id: 'run-p', pass: 'PHOTO', crop_hash: cropHash([crop(0)]) }));
    let photo: MatchInput | undefined;
    await go(job({ pass: 'PHOTO', runId: 'run-p' }), async (input) => { photo = input; return ok; });
    expect(photo?.auto).toMatchObject({ configId: 'newest', thresholds: { tAuto: { seating: 0.9 } } });
  });

  it('no approved row: no auto, and no log line', async () => {
    photo();
    let seen: MatchInput | undefined;
    await go(pjob(), async (input) => { seen = input; return ok; });
    expect(seen?.auto).toBeUndefined();
    expect(log.info).not.toHaveBeenCalledWith(expect.anything(), expect.stringContaining('approved threshold table'));
  });

  it.each([
    ['another matcher version', row('c', 'old-version', params()), 'other-version'],
    ['another embedder', row('c', MATCHER_VERSION, params({ embedder: 'siglip2-base@other' })), 'other-embedder'],
    ['a record-only approval', row('c', MATCHER_VERSION, params({ autoApply: false })), 'not-live'],
    ['an invalid row', row('c', MATCHER_VERSION, params({ tAuto: {} })), 'invalid'],
  ])('ignores %s with one log line per process', async (_n, r, reason) => {
    store.approved = [r];
    photo();
    let seen: MatchInput | undefined;
    await go(pjob(), async (input) => { seen = input; return ok; });
    expect(seen?.auto).toBeUndefined();
    expect(log.info).toHaveBeenCalledWith(expect.objectContaining({ reason }), expect.stringContaining('approved threshold table'));
    photo('run-2');
    log.info.mockClear();
    await go(pjob('run-2'), async () => ok);
    expect(log.info).not.toHaveBeenCalledWith(expect.anything(), expect.stringContaining('approved threshold table')); // once per reason
  });

  it('a missing grant or table costs the AUTO tier only, with one warning; another database error throws (the job retries)', async () => {
    store.approvedError = Object.assign(new Error('denied'), { code: '42501' });
    photo();
    expect(await go(pjob(), async () => ok)).toBe('READY');
    expect(log.warn).toHaveBeenCalledWith({ sqlState: '42501' }, expect.stringContaining('matcher role grant'));
    store.approvedError = Object.assign(new Error('boom'), { code: '57014' });
    await expect(readAutoThresholds({} as never, MATCHER_VERSION, log)).rejects.toThrow('boom');
  });
});

describe('the worker repeats the API\'s flag and consent gate, the follow-up job and the deadline (audit 2026-11-15)', () => {
  const photoRun = () => { store.crops = [crop(0)]; return put(run({ id: 'run-p', pass: 'PHOTO', crop_hash: cropHash([crop(0)] as never) })); };
  const pj = (): RoomMatchJob => job({ pass: 'PHOTO', runId: 'run-p' });

  it('S4: a PHOTO run of an account that withdrew OBJECT_PHOTOS (crops still stored: the purge is pending) is superseded before any crop is listed or any engine call', async () => {
    photoRun();
    store.photoOk = false;
    const engine = vi.fn(async () => ok);
    expect(await go(pj(), engine)).toBe('SUPERSEDED');
    expect(status('run-p')).toBe('SUPERSEDED');
    expect(engine).not.toHaveBeenCalled();
    expect(store.cropListed).toBe(0); // not even the metadata was read
    // the same account still gets its SIZE run (only the photo consent is gone)
    put(run());
    expect(await go(job(), async () => ok)).toBe('READY');
  });
  it('S4: a SIZE run of an account that lost ROOM_DETECTOR is superseded without calling the engine', async () => {
    put(run());
    store.roomOk = false;
    const engine = vi.fn(async () => ok);
    expect(await go(job(), engine)).toBe('SUPERSEDED');
    expect(engine).not.toHaveBeenCalled();
  });
  it('S4: a consent withdrawn WHILE the engine works drops the PHOTO result (no proposal made from photos the account took back)', async () => {
    photoRun();
    expect(await go(pj(), async () => { store.photoOk = false; return ok; })).toBe('SUPERSEDED');
    expect(status('run-p')).toBe('SUPERSEDED');
  });
  it('S4: the delayed PHOTO fallback (no run id) opens no run for an account without the photo consent, and the follow-up of a superseded run neither', async () => {
    store.crops = [crop(0)];
    store.photoOk = false;
    expect(await go(job({ pass: 'PHOTO', runId: undefined }), async () => ok)).toBe('SKIPPED');
    expect(store.ensured).toBe(0);
    store.photoOk = true;
    expect(await go(job({ pass: 'PHOTO', runId: undefined }), async () => ok)).toBe('READY'); // with the consent it opens the run and works
    expect(store.ensured).toBe(1);
  });
  it('LOW: the follow-up run of a superseded run gets its job at once (no wait for the sweep)', async () => {
    put(run());
    store.room = { ...store.room!, doc_hash: 'b'.repeat(32) };
    const queue = { getJob: vi.fn(async () => undefined), add: vi.fn(async () => ({})) };
    expect(await processMatchJob(job(), { db: {} as never, runMatch: (async () => ok) as never, ctx, log, queue: queue as never })).toBe('SUPERSEDED');
    expect(queue.add).toHaveBeenCalledWith('match-room', { type: 'match-room', roomId: ROOM, pass: 'SIZE', runId: expect.any(String) }, expect.objectContaining({ jobId: expect.stringContaining('b'.repeat(32)) }));
    queue.add.mockClear();
    store.room = { ...store.room!, doc_hash: 'c'.repeat(32) };
    put(run({ id: 'run-2', doc_hash: 'b'.repeat(32) }));
    queue.add.mockRejectedValueOnce(new Error('redis blip')); // a failed add never fails the job: the QUEUED row is the sweep's
    expect(await processMatchJob(job({ runId: 'run-2' }), { db: {} as never, runMatch: (async () => ok) as never, ctx, log, queue: queue as never })).toBe('SUPERSEDED');
  });
  it('LOW: a run stopped by the per-job deadline ends FAILED / DEADLINE (deterministic, not retried), any other error still throws', async () => {
    put(run());
    const signal = AbortSignal.abort();
    expect(await processMatchJob(job(), { db: {} as never, runMatch: (async () => { throw new Error('aborted'); }) as never, ctx: { crops: undefined, signal }, log })).toBe('FAILED');
    expect(store.runs.get('run-1')).toMatchObject({ status: 'FAILED', error_code: 'DEADLINE' });
    store.runs.clear(); put(run());
    await expect(go(job(), async () => { throw new Error('db down'); })).rejects.toThrow('db down'); // no abort signal: infrastructure, retried
  });
  it('ROOM_MATCH_SIZE_AUTO is passed to the engine only when on', async () => {
    put(run());
    let seen: MatchInput | undefined;
    await processMatchJob(job(), { db: {} as never, runMatch: (async (i: MatchInput) => { seen = i; return ok; }) as never, ctx, log, sizeAuto: true });
    expect(seen?.sizeAuto).toBe(true);
    store.runs.clear(); put(run());
    await go(job(), async (i) => { seen = i; return ok; });
    expect(seen?.sizeAuto).toBeUndefined();
  });
  it('ROOM_MATCH_SIZE_AUTO_AMBIGUOUS is passed only together with ROOM_MATCH_SIZE_AUTO', async () => {
    let seen: MatchInput | undefined;
    const both = { db: {} as never, runMatch: (async (i: MatchInput) => { seen = i; return ok; }) as never, ctx, log };
    put(run());
    await processMatchJob(job(), { ...both, sizeAuto: true, sizeAutoAmbiguous: true });
    expect(seen).toMatchObject({ sizeAuto: true, sizeAutoAmbiguous: true });
    store.runs.clear(); put(run());
    await processMatchJob(job(), { ...both, sizeAuto: true });
    expect(seen?.sizeAutoAmbiguous).toBeUndefined();
    store.runs.clear(); put(run());
    await processMatchJob(job(), { ...both, sizeAutoAmbiguous: true });
    expect(seen?.sizeAuto).toBeUndefined();
    expect(seen?.sizeAutoAmbiguous).toBeUndefined();
  });
  it('ROOM_MATCH_SIZE_AUTO_MODE=fits reaches the engine as sizeAutoFits, only with sizeAuto', async () => {
    let seen: MatchInput | undefined;
    const both = { db: {} as never, runMatch: (async (i: MatchInput) => { seen = i; return ok; }) as never, ctx, log };
    put(run());
    await processMatchJob(job(), { ...both, sizeAuto: true, sizeAutoAmbiguous: true, sizeAutoFits: true });
    expect(seen).toMatchObject({ sizeAuto: true, sizeAutoAmbiguous: true, sizeAutoFits: true });
    store.runs.clear(); put(run());
    await processMatchJob(job(), { ...both, sizeAutoFits: true });
    expect(seen?.sizeAutoFits).toBeUndefined();
  });
});
