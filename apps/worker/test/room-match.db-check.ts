import { MATCHER_VERSION, roomMatchJobId } from '@keyif/jobs';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { claimRun, ensureRun, failRun, finishWithProposal, getRoom, getRun, listCrops, reopenRun, stuckRuns, supersedeOlder } from '../src/room-match/db.js';
import { runMatch, type RunMatch } from '../src/room-match/engine.js';
import { processMatchJob } from '../src/room-match/run.js';
import { sweepStuckRuns } from '../src/room-match/sweep.js';

/** Runs only through test/run-room-match.cjs (it pins the isolated e2e database). */
if (process.env.KEYIF_ROOM_MATCH_DB_CHECK !== '1') throw new Error('run this through test/run-room-match.cjs');

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const userId = randomUUID();
const document = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: [[0, 0], [4, 0], [4, 4], [0, 4]], ceilingHeight: 2.6 });
const log = { info: vi.fn(), warn: vi.fn() };
const rooms: string[] = [];

async function newRoom(opts: { source?: string } = {}): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO rooms (id, user_id, name, source, floor_polygon, ceiling_height, document, updated_at) VALUES ($1, $2, 'db-check', $3::"RoomSource", '[]', 2.6, $4::jsonb, now())`,
    [id, userId, opts.source ?? 'CAPTURE', JSON.stringify(document)],
  );
  rooms.push(id);
  return id;
}
const key = async (roomId: string, over: Record<string, string> = {}) => ({
  id: randomUUID(), roomId, userId, pass: 'SIZE' as const, docHash: (await getRoom(pool, roomId))!.doc_hash, cropHash: 'none', version: MATCHER_VERSION, ...over,
});
const status = async (id: string) => (await getRun(pool, id))!.status;
const ok: RunMatch = async () => ({ kind: 'proposal', proposal: { version: 1, entries: [] }, counts: { objects: 0 }, params: {} });
const deps = (runMatch: RunMatch) => ({ db: pool, runMatch, ctx: { crops: undefined }, log });

beforeAll(async () => {
  const db = (await pool.query('SELECT current_database() AS db')).rows[0].db as string;
  if (!db.endsWith('_e2e')) throw new Error(`refusing: ${db} is not an e2e database`);
  await pool.query(`INSERT INTO users (id, email, password_hash, role, name, updated_at) VALUES ($1, $2, 'x', 'END_USER', 'db-check', now())`, [userId, `${userId}@room-match.test`]);
});
afterAll(async () => {
  await pool.query('DELETE FROM users WHERE id = $1', [userId]); // rooms and runs cascade
  await pool.end();
});

describe('room-match SQL against the real schema', () => {
  it('ensureRun is idempotent on the run identity; claim, finish and the 256 KB / READY CHECKs hold', async () => {
    const roomId = await newRoom();
    const a = await ensureRun(pool, await key(roomId));
    const b = await ensureRun(pool, await key(roomId));
    expect(b.id).toBe(a.id);
    expect(a.status).toBe('QUEUED');
    expect(await claimRun(pool, a.id)).toBe(true);
    expect(await claimRun(pool, a.id)).toBe(true); // RUNNING may be claimed again (a retry)
    expect(await finishWithProposal(pool, a.id, { status: 'READY', proposal: { version: 1, entries: [] }, counts: { objects: 0 }, params: { t: 0.6 }, catalogueVersion: 'cat-1' })).toBe(true);
    expect(await getRun(pool, a.id)).toMatchObject({ status: 'READY' });
    expect(await claimRun(pool, a.id)).toBe(false); // final
    expect(await failRun(pool, a.id, 'STUCK')).toBe(false);
    const row = (await pool.query('SELECT proposal, counts, params, catalogue_version, finished_at, error_code FROM room_match_runs WHERE id = $1', [a.id])).rows[0];
    expect(row).toMatchObject({ proposal: { version: 1, entries: [] }, counts: { objects: 0 }, params: { t: 0.6 }, catalogue_version: 'cat-1', error_code: null });
    expect(row.finished_at).toBeInstanceOf(Date);
    const c = await ensureRun(pool, await key(roomId, { pass: 'PHOTO', cropHash: 'c1' }));
    await claimRun(pool, c.id);
    await expect(finishWithProposal(pool, c.id, { status: 'READY', proposal: { blob: 'x'.repeat(262_200) }, counts: {}, params: {}, catalogueVersion: null })).rejects.toThrow(/proposal_size/);
  });
  it('supersedeOlder replaces older READY/PARTIAL runs of the room and nothing created later', async () => {
    const roomId = await newRoom();
    const oldRun = await ensureRun(pool, await key(roomId, { docHash: 'd1' }));
    await claimRun(pool, oldRun.id);
    await finishWithProposal(pool, oldRun.id, { status: 'PARTIAL', proposal: {}, counts: {}, params: {}, catalogueVersion: null });
    await new Promise((r) => setTimeout(r, 15));
    const newRun = await ensureRun(pool, await key(roomId, { docHash: 'd2' }));
    await claimRun(pool, newRun.id);
    await finishWithProposal(pool, newRun.id, { status: 'READY', proposal: {}, counts: {}, params: {}, catalogueVersion: null });
    expect(await supersedeOlder(pool, roomId, newRun.id)).toBe(1);
    expect(await status(oldRun.id)).toBe('SUPERSEDED');
    expect(await status(newRun.id)).toBe('READY');
    expect(await supersedeOlder(pool, roomId, oldRun.id)).toBe(0); // an older run never supersedes a newer one
    expect(await status(newRun.id)).toBe('READY');
  });
  it('the doc hash is Postgres md5(document::text), the value the API wrote, and crops list is empty without rows', async () => {
    const roomId = await newRoom();
    expect((await getRoom(pool, roomId))!.doc_hash).toBe((await pool.query('SELECT md5(document::text) h FROM rooms WHERE id = $1', [roomId])).rows[0].h);
    expect(await listCrops(pool, roomId)).toEqual([]);
  });
});

describe('processMatchJob and the sweep against the real schema', () => {
  it('the P1a stub ends the run FAILED / NOT_IMPLEMENTED; a real engine ends READY; a changed document supersedes', async () => {
    const roomId = await newRoom();
    const run = await ensureRun(pool, await key(roomId));
    const job = { type: 'match-room' as const, roomId, pass: 'SIZE' as const, runId: run.id };
    expect(await processMatchJob(job, deps(runMatch))).toBe('FAILED');
    expect((await pool.query('SELECT status, error_code FROM room_match_runs WHERE id = $1', [run.id])).rows[0]).toEqual({ status: 'FAILED', error_code: 'NOT_IMPLEMENTED' });
    expect(await processMatchJob(job, deps(ok))).toBe('SKIPPED'); // a duplicate job for a final run

    const run2 = await ensureRun(pool, await key(roomId, { docHash: 'e'.repeat(32) })); // a run for a document that is no longer the room's
    expect(await processMatchJob({ ...job, runId: run2.id }, deps(ok))).toBe('SUPERSEDED');

    const room2 = await newRoom();
    const run3 = await ensureRun(pool, await key(room2));
    expect(await processMatchJob({ type: 'match-room', roomId: room2, pass: 'SIZE', runId: run3.id }, deps(ok))).toBe('READY');
    await pool.query(`UPDATE rooms SET deleted_at = now() WHERE id = $1`, [room2]);
    const run4 = await ensureRun(pool, await key(room2, { docHash: 'f'.repeat(32) }));
    expect(await processMatchJob({ type: 'match-room', roomId: room2, pass: 'SIZE', runId: run4.id }, deps(ok))).toBe('FAILED');
    expect((await getRun(pool, run4.id))!.status).toBe('FAILED');
  });
  it('the sweep opens stuck runs again, ends exhausted ones STUCK, and leaves fresh runs alone', async () => {
    const roomId = await newRoom();
    const stuck = await ensureRun(pool, await key(roomId, { docHash: 's1' }));
    const exhausted = await ensureRun(pool, await key(roomId, { docHash: 's2' }));
    const fresh = await ensureRun(pool, await key(roomId, { docHash: 's3' }));
    await pool.query(`UPDATE room_match_runs SET status = 'RUNNING', updated_at = now() - interval '20 minutes' WHERE id = $1`, [stuck.id]);
    await pool.query(`UPDATE room_match_runs SET updated_at = now() - interval '20 minutes', attempts = 3 WHERE id = $1`, [exhausted.id]);
    expect((await stuckRuns(pool, MATCHER_VERSION, 15 * 60_000)).map((r) => r.id)).toEqual(expect.arrayContaining([stuck.id, exhausted.id]));
    const queue = { getJob: vi.fn(async () => undefined), add: vi.fn(async () => ({})) };
    await sweepStuckRuns(pool, queue as never);
    const stuckJobId = roomMatchJobId({ roomId, pass: 'SIZE', docHash: 's1', cropHash: 'none' });
    expect(queue.add).toHaveBeenCalledWith('match-room', { type: 'match-room', roomId, pass: 'SIZE', runId: stuck.id }, expect.objectContaining({ jobId: stuckJobId }));
    expect((await pool.query('SELECT status, attempts FROM room_match_runs WHERE id = $1', [stuck.id])).rows[0]).toEqual({ status: 'QUEUED', attempts: 1 });
    expect((await pool.query('SELECT status, error_code FROM room_match_runs WHERE id = $1', [exhausted.id])).rows[0]).toEqual({ status: 'FAILED', error_code: 'STUCK' });
    expect(await status(fresh.id)).toBe('QUEUED');
    expect(await reopenRun(pool, exhausted.id)).toBe(false); // FAILED stays failed
  });
});
