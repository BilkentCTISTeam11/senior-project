/**
 * OC-17 part B1 (spec §5.6b) against a real PostgreSQL: the build job's four statements (`src/photo-model/sculpt-job.ts`)
 * as `pg` binds them, with the wait predicate evaluated by the database: a late write-back or give-back of build k-1
 * (its own `waitMs`, try 1) changes 0 rows while the row waits for build k at try 1.
 *
 * The migration that adds the step AGENT_BUILD is part A1 and not in this tree yet, so the check does not use the real
 * table: it creates a TEMPORARY `photo_model_runs` (the columns the statements name, with the types of migration
 * 20261214160300_photo_model_runs) in its own session, which shadows nothing for anyone else and is gone when the session ends. Any
 * PostgreSQL will do; a disposable one is asked for all the same:
 *   SCULPT_DB_CHECK_URL=postgresql://postgres:…@127.0.0.1:<port>/postgres pnpm --filter @keyif/worker test:sculpt-db:reviewed
 */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EXPIRE_SCULPT_DEADLINE_SQL, RECORD_SCULPT_RESULT_SQL, SCULPT_MAY_WRITE_SQL, SCULPT_TARGET_SQL } from '../src/photo-model/sculpt-job.js';

const url = process.env.SCULPT_DB_CHECK_URL;
if (!url) throw new Error('SCULPT_DB_CHECK_URL is not set (see the header of this file)');

const RUN = '0b8f6d0e-6c1e-4d0a-9d55-0c5a3f1f2a01';
const ROUND = '7a4d1c22-93b5-4a59-8f0e-5b1d6e7c8f02';
const client = new pg.Client({ connectionString: url });

/** `waitForWorker` of the API: a new wait at try 1, and its deadline in whole milliseconds as the nonce's number. */
async function startWait(seconds: number): Promise<number> {
  const { rows } = await client.query(`
    UPDATE photo_model_runs SET status = 'WAITING_WORKER', step = 'AGENT_BUILD', worker_tries = 1, worker_result_at = NULL, worker_failure_code = NULL,
      worker_deadline_at = now() + ($1::int * interval '1 second')
    WHERE id = $2 RETURNING (EXTRACT(EPOCH FROM worker_deadline_at) * 1000)::bigint AS wait_ms`, [seconds, RUN]);
  return Number(rows[0].wait_ms);
}
const row = async () => (await client.query('SELECT * FROM photo_model_runs WHERE id = $1', [RUN])).rows[0];

beforeAll(async () => {
  await client.connect();
  await client.query(`CREATE TEMPORARY TABLE photo_model_runs (
    "id" TEXT NOT NULL PRIMARY KEY, "status" TEXT NOT NULL, "step" TEXT NOT NULL, "round_id" TEXT, "worker_tries" INTEGER NOT NULL DEFAULT 0,
    "worker_deadline_at" TIMESTAMPTZ(6), "worker_result_at" TIMESTAMPTZ(6), "worker_failure_code" TEXT)`);
});
beforeEach(async () => {
  await client.query('DELETE FROM photo_model_runs');
  await client.query(`INSERT INTO photo_model_runs (id, status, step, round_id) VALUES ($1, 'RUNNING', 'AGENT', $2)`, [RUN, ROUND]);
});
afterAll(async () => { await client.end(); });

describe('the wait is part of every guard', () => {
  it('the job of the row\'s own wait reads its time left, may write, and writes once', async () => {
    const waitMs = await startWait(180);
    const guard = [RUN, ROUND, 1, waitMs];
    const target = await client.query(SCULPT_TARGET_SQL, guard);
    expect(target.rows).toHaveLength(1);
    expect(target.rows[0].deadline_ms).toBeGreaterThan(170_000);
    expect(target.rows[0].deadline_ms).toBeLessThanOrEqual(180_000);
    expect((await client.query(SCULPT_MAY_WRITE_SQL, guard)).rows).toHaveLength(1);
    expect((await client.query(RECORD_SCULPT_RESULT_SQL, [...guard, null])).rowCount).toBe(1);
    expect(await row()).toMatchObject({ worker_failure_code: null });
    expect((await row()).worker_result_at).not.toBeNull();
    // Doubled: nothing.
    expect((await client.query(RECORD_SCULPT_RESULT_SQL, [...guard, 'SCULPT_UNAVAILABLE'])).rowCount).toBe(0);
    expect((await client.query(SCULPT_MAY_WRITE_SQL, guard)).rows).toHaveLength(0);
    expect((await row()).worker_failure_code).toBeNull();
  });

  it('a late write of the previous build (its waitMs, try 1) is 0 rows on all four while the row waits for the next build at try 1', async () => {
    const previous = await startWait(180);
    // Build k-1 was answered and read; build k waits: the same step, round and try, another deadline.
    await client.query(`UPDATE photo_model_runs SET status = 'RUNNING', step = 'AGENT', worker_tries = 0, worker_deadline_at = NULL`);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const current = await startWait(180);
    expect(current).not.toBe(previous);
    const late = [RUN, ROUND, 1, previous];
    expect((await client.query(SCULPT_TARGET_SQL, late)).rows).toHaveLength(0);
    expect((await client.query(SCULPT_MAY_WRITE_SQL, late)).rows).toHaveLength(0);
    expect((await client.query(RECORD_SCULPT_RESULT_SQL, [...late, null])).rowCount).toBe(0);
    expect((await client.query(RECORD_SCULPT_RESULT_SQL, [...late, 'SCULPT_UNAVAILABLE'])).rowCount).toBe(0);
    expect((await client.query(EXPIRE_SCULPT_DEADLINE_SQL, late)).rowCount).toBe(0);
    const after = await row();
    expect(after).toMatchObject({ worker_result_at: null, worker_failure_code: null, worker_tries: 1 });
    // The deadline is untouched (the cast rounds to the millisecond, as the API's nonce does; compared the same way).
    expect(Number((await client.query(`SELECT (EXTRACT(EPOCH FROM worker_deadline_at) * 1000)::bigint AS wait_ms FROM photo_model_runs`)).rows[0].wait_ms)).toBe(current);
    // And build k's own job still writes.
    expect((await client.query(RECORD_SCULPT_RESULT_SQL, [RUN, ROUND, 1, current, null])).rowCount).toBe(1);
  });

  it('a deadline with microseconds is matched by its whole milliseconds, one millisecond off is not', async () => {
    await client.query(`UPDATE photo_model_runs SET status = 'WAITING_WORKER', step = 'AGENT_BUILD', worker_tries = 1, worker_deadline_at = '2030-01-01T00:00:00.123456Z'`);
    const exact = (await client.query(`SELECT (EXTRACT(EPOCH FROM worker_deadline_at) * 1000)::bigint AS wait_ms FROM photo_model_runs`)).rows[0].wait_ms;
    for (const [waitMs, rows] of [[Number(exact), 1], [Number(exact) + 1, 0], [Number(exact) - 1, 0]] as const) {
      expect((await client.query(SCULPT_MAY_WRITE_SQL, [RUN, ROUND, 1, waitMs])).rows).toHaveLength(rows);
    }
  });

  it('another round, another try, another step, a cancelled run: 0 rows', async () => {
    const waitMs = await startWait(180);
    expect((await client.query(RECORD_SCULPT_RESULT_SQL, [RUN, '11111111-2222-4333-8444-555555555555', 1, waitMs, null])).rowCount).toBe(0);
    expect((await client.query(RECORD_SCULPT_RESULT_SQL, [RUN, ROUND, 2, waitMs, null])).rowCount).toBe(0);
    await client.query(`UPDATE photo_model_runs SET step = 'RENDER'`);
    expect((await client.query(RECORD_SCULPT_RESULT_SQL, [RUN, ROUND, 1, waitMs, null])).rowCount).toBe(0);
    await client.query(`UPDATE photo_model_runs SET step = 'AGENT_BUILD', status = 'CANCELLED'`);
    expect((await client.query(RECORD_SCULPT_RESULT_SQL, [RUN, ROUND, 1, waitMs, null])).rowCount).toBe(0);
    expect((await row()).worker_result_at).toBeNull();
  });

  it('the give-back moves this wait\'s deadline to now, once, and after it the old wait matches nothing', async () => {
    const waitMs = await startWait(180);
    const guard = [RUN, ROUND, 1, waitMs];
    expect((await client.query(EXPIRE_SCULPT_DEADLINE_SQL, guard)).rowCount).toBe(1);
    expect((await row()).worker_deadline_at.getTime()).toBeLessThanOrEqual(Date.now() + 1_000);
    expect((await client.query(EXPIRE_SCULPT_DEADLINE_SQL, guard)).rowCount).toBe(0);
    expect((await client.query(RECORD_SCULPT_RESULT_SQL, [...guard, null])).rowCount).toBe(0);
  });
});
