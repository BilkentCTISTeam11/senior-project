import { MATCHER_VERSION, roomMatchJobId } from '@keyif/jobs';
import { describe, expect, it, vi } from 'vitest';
import type { StuckRun } from './db.js';
import { backfillRoomsWithoutRun, RERUN_MAX_WAITING, RERUN_PER_TICK, RERUN_PRIORITY, rerunAfterVersionBump, SWEEP_MAX_REOPENS, sweepStuckRuns } from './sweep.js';

const run = (over: Partial<StuckRun> = {}): StuckRun => ({
  id: 'run-1', room_id: 'room-1', user_id: 'u', pass: 'SIZE', status: 'RUNNING', doc_hash: 'd'.repeat(32), crop_hash: 'none', matcher_version: MATCHER_VERSION, attempts: 0, created_at: new Date(0), updated_at: new Date(0), ...over,
});
const JOB_ID = roomMatchJobId({ roomId: 'room-1', pass: 'SIZE', docHash: 'd'.repeat(32), cropHash: 'none' });

/** A db whose queries are answered by the SQL's shape: the stuck list, then one UPDATE per call. */
function fake(stuck: StuckRun[], opts: { reopened?: boolean } = {}) {
  const updates: { sql: string; values: unknown[] }[] = [];
  const db = {
    query: vi.fn(async (sql: string, values: unknown[] = []) => {
      if (sql.includes('SELECT')) return { rows: stuck, rowCount: stuck.length };
      updates.push({ sql, values });
      return { rows: [], rowCount: opts.reopened === false ? 0 : 1 };
    }),
  };
  return { db, updates };
}
const queue = (existing?: { state: string }) => {
  const job = existing && { getState: vi.fn(async () => existing.state), retry: vi.fn(async () => undefined), remove: vi.fn(async () => undefined) };
  return { job, q: { getJob: vi.fn(async () => job), add: vi.fn(async () => ({})), getJobCounts: vi.fn(async () => ({ wait: 0, prioritized: 0 })) } };
};

describe('sweepStuckRuns (M9-4 §3.2)', () => {
  it('asks for runs of this matcher version stuck longer than the limit', async () => {
    const { db } = fake([]);
    await sweepStuckRuns(db, queue().q as never, { stuckAfterMs: 900_000 });
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining("status IN ('QUEUED', 'RUNNING')"), [MATCHER_VERSION, 900_000, 50]);
  });
  it('opens a stuck run again (QUEUED, attempts + 1) and adds its job with the deterministic id and the run id', async () => {
    const { db, updates } = fake([run()]);
    const { q } = queue();
    expect(await sweepStuckRuns(db, q as never)).toBe(1);
    expect(updates[0]!.sql).toContain("SET status = 'QUEUED', attempts = attempts + 1");
    expect(q.add).toHaveBeenCalledWith('match-room', { type: 'match-room', roomId: 'room-1', pass: 'SIZE', runId: 'run-1' }, expect.objectContaining({ jobId: JOB_ID, attempts: 3 }));
  });
  it('retries a retained failed job and removes a retained completed one before adding (BullMQ ignores a second add of the same id)', async () => {
    const failed = queue({ state: 'failed' });
    await sweepStuckRuns(fake([run()]).db, failed.q as never);
    expect(failed.job!.retry).toHaveBeenCalledWith('failed', { resetAttemptsMade: true });
    expect(failed.q.add).not.toHaveBeenCalled();
    const completed = queue({ state: 'completed' });
    await sweepStuckRuns(fake([run()]).db, completed.q as never);
    expect(completed.job!.remove).toHaveBeenCalled();
    expect(completed.q.add).toHaveBeenCalledTimes(1);
  });
  it('leaves a run whose job is still waiting, delayed or active alone: not re-opened, not counted, never ended STUCK', async () => {
    for (const state of ['waiting', 'delayed', 'active']) {
      const { q, job } = queue({ state });
      const { db, updates } = fake([run(), run({ id: 'run-2', attempts: SWEEP_MAX_REOPENS })]);
      expect(await sweepStuckRuns(db, q as never)).toBe(0);
      expect(updates).toEqual([]);
      expect(q.add).not.toHaveBeenCalled();
      expect(job!.retry).not.toHaveBeenCalled();
      expect(job!.remove).not.toHaveBeenCalled();
    }
  });
  it('ends a run FAILED / STUCK after the maximum number of re-opens instead of looping', async () => {
    const { db, updates } = fake([run({ attempts: SWEEP_MAX_REOPENS })]);
    const { q } = queue();
    expect(await sweepStuckRuns(db, q as never)).toBe(0);
    expect(updates[0]!.sql).toContain("SET status = 'FAILED'");
    expect(updates[0]!.values).toEqual(['run-1', 'STUCK']);
    expect(q.add).not.toHaveBeenCalled();
  });
  it('skips a run that moved on between the list and the update', async () => {
    const { q } = queue();
    expect(await sweepStuckRuns(fake([run()], { reopened: false }).db, q as never)).toBe(0);
    expect(q.add).not.toHaveBeenCalled();
  });
});

describe('rerunAfterVersionBump (M9-4 P1b)', () => {
  it('asks only for rooms that already have runs of an older version, capped per tick, and does nothing when there are none', async () => {
    const db = { query: vi.fn(async () => ({ rows: [], rowCount: 0 })) };
    const q = queue().q;
    expect(await rerunAfterVersionBump(db, q as never)).toBe(0);
    const [sql, values] = db.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain('r.matcher_version <> $1');
    expect(sql).toContain('NOT EXISTS (SELECT 1 FROM room_match_runs n');
    expect(sql).toContain('rm.deleted_at IS NULL'); // a deleted room is never selected, so no pair can starve the tick
    expect(sql).toContain("r.pass = 'SIZE' OR EXISTS (SELECT 1 FROM room_object_crops"); // a PHOTO pass needs crops
    expect(values).toEqual([MATCHER_VERSION, RERUN_PER_TICK]);
    expect(q.add).not.toHaveBeenCalled();
  });
  it('queues nothing while a backlog waits (back-pressure) and never more than once per tick', async () => {
    const db = { query: vi.fn(async () => ({ rows: [], rowCount: 0 })) };
    const q = queue().q;
    q.getJobCounts.mockResolvedValue({ wait: RERUN_MAX_WAITING + 1, prioritized: 0 });
    expect(await rerunAfterVersionBump(db, q as never)).toBe(0);
    // the re-runs themselves are prioritized jobs: a backlog of them counts too
    q.getJobCounts.mockResolvedValue({ wait: 0, prioritized: RERUN_MAX_WAITING + 1 });
    expect(await rerunAfterVersionBump(db, q as never)).toBe(0);
    expect(db.query).not.toHaveBeenCalled();
  });
  it('adds re-run jobs at a lower priority than a user job, and one failing pair does not stop the others', async () => {
    const room = (id: string) => ({ user_id: 'u', source: 'CAPTURE', deleted_at: null, doc_hash: 'd'.repeat(32), document: {} , id });
    let inserted = 0;
    const db = {
      query: vi.fn(async (sql: string, values: unknown[] = []) => {
        if (sql.includes('matcher_room_allowed($1)')) return { rows: [{ ok: true }], rowCount: 1 };
        if (sql.includes('FROM room_match_runs r')) return { rows: [{ room_id: 'room-1', pass: 'SIZE' }, { room_id: 'room-2', pass: 'SIZE' }], rowCount: 2 };
        if (sql.includes('FROM rooms WHERE')) return { rows: [room(String(values[0]))], rowCount: 1 };
        if (sql.includes('INSERT INTO room_match_runs')) { inserted++; return { rows: [], rowCount: 1 }; }
        if (sql.includes('FROM room_match_runs') && sql.includes('WHERE room_id')) return { rows: [run({ id: `run-${inserted}`, room_id: String(values[0]), status: 'QUEUED' as never, doc_hash: 'd'.repeat(32) })], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      }),
    };
    const q = queue().q;
    q.add.mockRejectedValueOnce(new Error('redis blip'));
    expect(await rerunAfterVersionBump(db as never, q as never)).toBe(1); // the first add fails, the second pair still goes
    expect(q.add).toHaveBeenCalledTimes(2);
    expect(q.add).toHaveBeenLastCalledWith('match-room', expect.objectContaining({ pass: 'SIZE' }), expect.objectContaining({ priority: RERUN_PRIORITY }));
  });
});

describe('backfillRoomsWithoutRun (audit 2026-11-15 S5)', () => {
  const room = (id: string) => ({ user_id: 'u', source: 'CAPTURE', deleted_at: null, doc_hash: 'd'.repeat(32), document: {}, id });
  function backfillDb(ids: string[]) {
    let inserted = 0;
    return {
      query: vi.fn(async (sql: string, values: unknown[] = []) => {
        if (sql.includes('matcher_room_allowed($1)')) return { rows: [{ ok: true }], rowCount: 1 }; // the gate of openRunForCurrentRoom
        if (sql.includes('FROM rooms rm')) return { rows: ids.map((room_id) => ({ room_id })), rowCount: ids.length };
        if (sql.includes('FROM rooms WHERE')) return { rows: [room(String(values[0]))], rowCount: 1 };
        if (sql.includes('INSERT INTO room_match_runs')) { inserted++; return { rows: [], rowCount: 1 }; }
        if (sql.includes('FROM room_match_runs') && sql.includes('WHERE room_id')) return { rows: [run({ id: `run-${inserted}`, room_id: String(values[0]), status: 'QUEUED' as never, doc_hash: 'd'.repeat(32) })], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      }),
    };
  }
  it('asks for live CAPTURE rooms of allowed accounts with no SIZE run of this version for their current document, bounded, and queues each at the re-run priority', async () => {
    const db = backfillDb(['room-1', 'room-2']);
    const q = queue().q;
    expect(await backfillRoomsWithoutRun(db as never, q as never)).toBe(2);
    const [sql, values] = db.query.mock.calls.find(([s]) => String(s).includes('FROM rooms rm'))! as [string, unknown[]];
    expect(sql).toContain("rm.deleted_at IS NULL AND rm.source = 'CAPTURE'");
    expect(sql).toContain('md5(rm.document::text)');
    expect(sql).toContain('matcher_room_allowed(rm.user_id)');
    expect(values).toEqual([MATCHER_VERSION, RERUN_PER_TICK]);
    expect(q.add).toHaveBeenCalledTimes(2);
    expect(q.add).toHaveBeenLastCalledWith('match-room', expect.objectContaining({ pass: 'SIZE' }), expect.objectContaining({ priority: RERUN_PRIORITY }));
  });
  it('queues nothing under a backlog and does not even query; one failing room does not stop the rest', async () => {
    const full = queue().q;
    full.getJobCounts.mockResolvedValue({ wait: RERUN_MAX_WAITING + 1, prioritized: 0 });
    const idle = backfillDb(['room-1']);
    expect(await backfillRoomsWithoutRun(idle as never, full as never)).toBe(0);
    expect(idle.query).not.toHaveBeenCalled();
    const q = queue().q;
    q.add.mockRejectedValueOnce(new Error('redis blip'));
    expect(await backfillRoomsWithoutRun(backfillDb(['room-1', 'room-2']) as never, q as never, { limit: 5 })).toBe(1);
  });
});
