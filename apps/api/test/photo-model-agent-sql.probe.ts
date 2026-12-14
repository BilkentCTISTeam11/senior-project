/**
 * OC-17 part A2: a probe of the statements this part adds to `PhotoModelRunStore`, on PostgreSQL: the transcript's
 * compare-and-set (`WorkGuard` on `saveWork`, `advance` and a build's `waitForWorker`), `work.lastBuild` as the wait writes
 * it, and the sculpt write-back's mirror (`recordSculptResult`). The store's own statements are run as they are (their
 * text and values, through `pg`) against a table that holds the columns they touch.
 *
 * It creates a database of its own on the server `PROBE_ADMIN_URL` names, uses nothing else, and drops it at the end:
 *
 *   PROBE_ADMIN_URL=postgresql://…@127.0.0.1:5443/postgres pnpm exec tsx test/photo-model-agent-sql.probe.ts
 *
 * Not part of any test run (no `.spec`, no `.db-check` config): the full schema's checks are `photo-model-runs.db-check.ts`.
 */
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { Prisma } from '../src/generated/prisma/client';
import type { PrismaService } from '../src/prisma/prisma.service';
import { PhotoModelRunStore, waitMsOf, type ClaimedRun } from '../src/photo-model/run-store';
import { NoCharge } from '../src/photo-model/charge';

const admin = process.env.PROBE_ADMIN_URL;
if (!admin) throw new Error('STOP: PROBE_ADMIN_URL is not set');
const name = `oc17_a2_probe_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

let passed = 0;
let failed = 0;
function check(what: string, ok: boolean): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
}

async function main(): Promise<void> {
  const root = new Client({ connectionString: admin });
  await root.connect();
  await root.query(`CREATE DATABASE ${name}`);
  const url = new URL(admin!);
  url.pathname = `/${name}`;
  const db = new Client({ connectionString: url.toString() });
  try {
    await db.connect();
    await db.query(`CREATE TABLE photo_model_runs (
      id TEXT PRIMARY KEY, status TEXT NOT NULL, step TEXT NOT NULL, engine TEXT NOT NULL DEFAULT 'DETAILED', lease_token TEXT, lease_until TIMESTAMP(3) WITH TIME ZONE,
      attempts INT NOT NULL DEFAULT 1, next_attempt_at TIMESTAMP(3) WITH TIME ZONE, resume_at TIMESTAMP(3) WITH TIME ZONE, round_id TEXT, round_calls INT NOT NULL DEFAULT 0,
      work JSONB, worker_tries INT NOT NULL DEFAULT 0, worker_deadline_at TIMESTAMP(3) WITH TIME ZONE, worker_result_at TIMESTAMP(3) WITH TIME ZONE, worker_failure_code TEXT,
      product_id TEXT, vendor_id TEXT, evidence_id TEXT, scan_asset_id TEXT, round_origin TEXT NOT NULL DEFAULT 'FIRST', round_layer TEXT, round_base_version_id TEXT,
      round_tasks JSONB NOT NULL DEFAULT '[]', scan_measure JSONB, prompt_version TEXT NOT NULL DEFAULT 'sc-1', operation_id TEXT NOT NULL DEFAULT 'pm-x',
      purge_due_at TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT now(), created_at TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT now())`);

    const run = (kind: 'query' | 'execute') => async (first: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => {
      const query = Array.isArray(first) ? Prisma.sql(first as unknown as TemplateStringsArray, ...values) : (first as Prisma.Sql);
      const result = await db.query(query.text, query.values as unknown[]);
      return kind === 'query' ? result.rows : result.rowCount;
    };
    const store = new PhotoModelRunStore({ $queryRaw: run('query'), $executeRaw: run('execute') } as unknown as PrismaService, new NoCharge());

    // claim(exclude) (spec §5.1, fairness): a row the runner gave back in this run is passed over, however old it is.
    const older = randomUUID();
    const younger = randomUUID();
    await db.query(`INSERT INTO photo_model_runs (id, status, step, attempts, round_id, created_at) VALUES ($1, 'PENDING', 'AGENT', 0, $3, now() - interval '1 hour'), ($2, 'PENDING', 'PREPARE', 0, $3, now())`,
      [older, younger, randomUUID()]);
    check('claim(exclude): the older row named in the list is passed over; the younger one is claimed', (await store.claim([older]))?.id === younger);
    check('claim(): with an empty list the oldest due row is claimed, as always', (await store.claim())?.id === older);
    check('claim(exclude): nothing else is due: null', (await store.claim([randomUUID()])) === null);
    await db.query('DELETE FROM photo_model_runs');

    const SHA = 'ab'.repeat(32);
    const OTHER = 'cd'.repeat(32);
    const row = async (work: Record<string, unknown> | null, step = 'AGENT'): Promise<ClaimedRun> => {
      const id = randomUUID();
      const roundId = randomUUID();
      await db.query(`INSERT INTO photo_model_runs (id, status, step, lease_token, lease_until, round_id, work) VALUES ($1, 'RUNNING', $2, 'token', now() + interval '480 seconds', $3, $4::jsonb)`,
        [id, step, roundId, work === null ? null : JSON.stringify(work)]);
      return {
        id, productId: 'p', vendorId: 'v', evidenceId: 'e', scanAssetId: null, step: step as ClaimedRun['step'], engine: 'DETAILED', attempts: 1, leaseToken: 'token',
        round: { id: roundId, origin: 'FIRST', layer: null, baseVersionId: null }, roundTasks: [], roundCalls: 0, work, scanMeasure: null,
        worker: { tries: 0, done: false, failureCode: null, deadlinePassed: false }, promptVersion: 'sc-1', operationId: `pm-${id}`, purgeDueAt: new Date(), createdAt: new Date(), claimedAt: new Date(),
      };
    };
    const read = async (id: string) => (await db.query('SELECT status, step, work, worker_tries, (EXTRACT(EPOCH FROM worker_deadline_at) * 1000)::bigint AS wait_ms, worker_result_at, worker_failure_code FROM photo_model_runs WHERE id = $1', [id])).rows[0];

    // saveWork: the compare-and-set on seq and sha.
    const a = await row({ seq: 3, transcriptSha: SHA });
    check('saveWork: the transcript the caller read is still the row\'s: written', await store.saveWork(a, { seq: 4, transcriptSha: OTHER }, { expect: { seq: 3, transcriptSha: SHA } }));
    check('saveWork: the same write again finds seq 4: not written', !(await store.saveWork(a, { seq: 4, transcriptSha: OTHER }, { expect: { seq: 3, transcriptSha: SHA } })));
    check('saveWork: the right seq with another sha: not written', !(await store.saveWork(a, { seq: 5 }, { expect: { seq: 4, transcriptSha: SHA } })));
    check('saveWork: `check: null` holds while the row has no reviewer conversation', await store.saveWork(a, { seq: 5, transcriptSha: SHA }, { expect: { seq: 4, transcriptSha: OTHER, check: null } }));
    check('saveWork: without a guard the write is the lease\'s alone', await store.saveWork(a, { seq: 5, transcriptSha: SHA, check: { seq: 1, transcriptSha: OTHER } }));
    check('saveWork: `check: null` fails once a reviewer conversation is under way', !(await store.saveWork(a, { seq: 6 }, { expect: { seq: 5, transcriptSha: SHA, check: null } })));
    check('saveWork: the reviewer\'s own seq and sha are compared', await store.saveWork(a, { seq: 5, transcriptSha: SHA, check: { seq: 2, transcriptSha: SHA } }, { expect: { seq: 5, transcriptSha: SHA, check: { seq: 1, transcriptSha: OTHER } } }));
    check('saveWork: a stale reviewer seq: not written', !(await store.saveWork(a, { seq: 5 }, { expect: { seq: 5, transcriptSha: SHA, check: { seq: 1, transcriptSha: OTHER } } })));
    check('saveWork: a guard without `check` ignores the reviewer conversation', await store.saveWork(a, { seq: 6, transcriptSha: OTHER }, { expect: { seq: 5, transcriptSha: SHA } }));

    // A row whose work has no sha yet (null compares with IS NOT DISTINCT FROM).
    const b = await row({ seq: 0 });
    check('saveWork: a null sha is compared as null', await store.saveWork(b, { seq: 1, transcriptSha: SHA }, { expect: { seq: 0, transcriptSha: null, check: null } }));
    const none = await row(null);
    check('saveWork: a row without work never matches a guard', !(await store.saveWork(none, { seq: 1 }, { expect: { seq: 0, transcriptSha: null } })));

    // advance: AGENT -> AGENT with the guard; the step's claims start again.
    const c = await row({ seq: 7, transcriptSha: SHA });
    check('advance AGENT -> AGENT with the transcript read: written', await store.advance(c, 'AGENT', { seq: 8, transcriptSha: OTHER }, { seq: 7, transcriptSha: SHA, check: null }));
    check('advance: a second claim that read seq 7 changes nothing', !(await store.advance(c, 'AGENT', { seq: 8, transcriptSha: SHA }, { seq: 7, transcriptSha: SHA, check: null })));
    check('advance: the row holds the first writer\'s transcript', (await read(c.id)).work.transcriptSha === OTHER);
    check('advance AGENT -> FINISH with the guard', await store.advance(c, 'FINISH', { seq: 8, transcriptSha: OTHER, finish: { build: 1 } }, { seq: 8, transcriptSha: OTHER }));

    // A build's wait: the guard, and `work.lastBuild` written with the wait itself.
    const d = await row({ seq: 2, transcriptSha: SHA, builds: 0 });
    check('waitForWorker(AGENT_BUILD): a stale transcript starts no wait', (await store.waitForWorker(d, 'AGENT_BUILD', 180, { build: 1, work: { seq: 2, transcriptSha: SHA, builds: 1 }, expect: { seq: 1, transcriptSha: SHA } })) === null);
    check('…and the row still runs', (await read(d.id)).status === 'RUNNING');
    const wait = await store.waitForWorker(d, 'AGENT_BUILD', 180, { build: 1, work: { seq: 2, transcriptSha: SHA, builds: 1 }, expect: { seq: 2, transcriptSha: SHA, check: null } });
    const waiting = await read(d.id);
    check('waitForWorker(AGENT_BUILD): the wait starts', wait !== null && waiting.status === 'WAITING_WORKER' && waiting.step === 'AGENT_BUILD' && waiting.worker_tries === 1);
    check('work.lastBuild names the build, try 1 and the row\'s own deadline in milliseconds', waiting.work.lastBuild.build === 1 && waiting.work.lastBuild.tries === 1
      && String(waiting.work.lastBuild.waitMs) === String(waiting.wait_ms) && waitMsOf(wait!) === Number(waiting.wait_ms));
    check('work keeps what the caller gave', waiting.work.builds === 1 && waiting.work.transcriptSha === SHA);

    // The write-back's mirror: the round, the try and the wait itself.
    const waitMs = Number(waiting.wait_ms);
    check('recordSculptResult: the wait of build k-1 (the same try): no row', !(await store.recordSculptResult({ runId: d.id, roundId: d.round.id, tries: 1, waitMs: waitMs - 180_000 })));
    check('recordSculptResult: another round: no row', !(await store.recordSculptResult({ runId: d.id, roundId: randomUUID(), tries: 1, waitMs })));
    check('recordSculptResult: another try: no row', !(await store.recordSculptResult({ runId: d.id, roundId: d.round.id, tries: 2, waitMs })));
    check('…and nothing was written', (await read(d.id)).worker_result_at === null);
    check('recordSculptResult: this wait and try: written', await store.recordSculptResult({ runId: d.id, roundId: d.round.id, tries: 1, waitMs }));
    check('recordSculptResult: once', !(await store.recordSculptResult({ runId: d.id, roundId: d.round.id, tries: 1, waitMs })));
    const done = await read(d.id);
    check('the result has a time and no failure code', done.worker_result_at !== null && done.worker_failure_code === null);

    // The second try: a new wait, and `lastBuild` follows it.
    const e = await row({ seq: 2, transcriptSha: SHA });
    const first = await store.waitForWorker(e, 'AGENT_BUILD', 180, { build: 4, work: { seq: 2, transcriptSha: SHA } });
    await db.query(`UPDATE photo_model_runs SET status = 'RUNNING', lease_token = 'token', lease_until = now() + interval '480 seconds' WHERE id = $1`, [e.id]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const again = await store.enqueueAgain({ ...e, step: 'AGENT_BUILD' }, 180);
    const second = await read(e.id);
    check('enqueueAgain(AGENT_BUILD): try 2 under a new wait', again !== null && again.tries === 2 && again.wait !== first);
    check('work.lastBuild follows the new wait and keeps its build', second.work.lastBuild.build === 4 && second.work.lastBuild.tries === 2 && String(second.work.lastBuild.waitMs) === String(second.wait_ms)
      && waitMsOf(again!.wait) === Number(second.wait_ms));
    check('recordSculptResult: the first try\'s late result (its own wait): no row', !(await store.recordSculptResult({ runId: e.id, roundId: e.round.id, tries: 1, waitMs: waitMsOf(first!)! })));
    check('recordSculptResult: a failure code is written with the result', await store.recordSculptResult({ runId: e.id, roundId: e.round.id, tries: 2, waitMs: Number(second.wait_ms), failureCode: 'SCULPT_UNAVAILABLE' })
      && (await read(e.id)).worker_failure_code === 'SCULPT_UNAVAILABLE');
  } finally {
    await db.end().catch(() => undefined);
    await root.query(`DROP DATABASE IF EXISTS ${name}`);
    await root.end();
  }
  console.log(`${passed} passed, ${failed} failed; database ${name} dropped`);
  if (failed > 0) process.exitCode = 1;
}

void main();
