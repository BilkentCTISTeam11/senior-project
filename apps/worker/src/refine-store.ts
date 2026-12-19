/**
 * OC-11 slice 2a: the worker's statements on `capture_refine_runs` / `capture_refine_steps` and on a refine child. Every write
 * is guarded: PREPARE's by the child's repair lease token, a job's by the run's `worker_nonce` (the run must still wait for
 * exactly this job), so a late or doubled delivery changes nothing. Plain SQL on the worker's pool, as `db.ts`.
 */
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { pool, refineTablesPresent, type AssetUpdate } from './db.js';

export type RefineWorkerKind = 'APPLY' | 'FINALISE';

export interface RefineRunRow {
  id: string;
  root_asset_id: string;
  child_asset_id: string;
  product_id: string;
  status: string;
  mode: string | null;
  end_reason: string | null;
  root_sha256: string;
  base_sha256: string;
  accepted_sha256: string;
  final_sha256: string | null;
  step: number;
  worker_kind: RefineWorkerKind | null;
  worker_nonce: string | null;
  child_status: string;
  child_metadata: Record<string, unknown> | null;
}

export interface RefineStepRow {
  id: string;
  n: number;
  kind: 'PREPARE' | 'INSPECT' | 'APPLY';
  in_sha256: string | null;
  out_sha256: string | null;
  answer: unknown;
  plan: unknown;
  result: unknown;
  renders: unknown;
  verdict: 'ACCEPTED' | 'REJECTED' | 'NONE';
}

export { refineTablesPresent };

/** How many times a FINALISE (an APPLY) is enqueued in all when it is lost. */
export const REFINE_FINALISE_MAX_TRIES = 4;
export const REFINE_APPLY_MAX_TRIES = 2;
/**
 * A started job is lost once its lease ran out (`worker_lease_until`: this worker's REPAIR_TASK_TIMEOUT_MS plus
 * `REFINE_JOB_LEASE_MARGIN_MS`, written when it starts). A job that never started (still in the queue, or behind asset jobs
 * at the gate) is not working, and an early replacement would only queue behind it and cost a try: it counts as lost only
 * after `REFINE_NEVER_STARTED_MINUTES` (a backstop for a job Redis lost). The API's runner uses the same rule
 * (`apps/api/src/capture-ai/refine-store.ts`).
 */
export const REFINE_JOB_LEASE_MARGIN_MS = 5 * 60_000;
export const REFINE_NEVER_STARTED_MINUTES = 240;
/** A worker wait whose enqueue did not succeed (worker_enqueued_at NULL) is enqueued again after this long, same nonce. */
export const REFINE_UNENQUEUED_GRACE_MINUTES = 2;
/**
 * "Now" as the refine tables store it: TIMESTAMP(3) without a zone holding UTC (as Prisma writes them). Every write to and
 * comparison with their columns uses it, so a session in any time zone gives the same answer (the API's store does the same).
 */
const NOW = `(now() AT TIME ZONE 'UTC')`;
const LOST = `((worker_started_at IS NOT NULL AND worker_lease_until < ${NOW})
      OR (worker_started_at IS NULL AND worker_enqueued_at < ${NOW} - interval '${REFINE_NEVER_STARTED_MINUTES} minutes'))`;

export type RefineJobRef = { type: 'refine-apply' | 'refine-finalise'; runId: string; nonce: string };

/** The job started (after its queue wait): its lease, under its nonce. False when the run no longer waits for it. */
export async function startRefineJob(runId: string, nonce: string, leaseMs: number): Promise<boolean> {
  const result = await pool.query(`UPDATE capture_refine_runs SET worker_started_at = ${NOW},
      worker_lease_until = ${NOW} + ($3::int * interval '1 millisecond'), updated_at = ${NOW}
    WHERE id = $1 AND status = 'WORKER' AND worker_nonce = $2`, [runId, nonce, Math.ceil(leaseMs)]);
  return result.rowCount === 1;
}

/** The job threw: its lease ends now, so the sweep (or the API) replaces it at once instead of after the lease. */
export async function expireRefineJob(runId: string, nonce: string): Promise<void> {
  await pool.query(`UPDATE capture_refine_runs SET worker_lease_until = ${NOW} - interval '1 second', updated_at = ${NOW}
    WHERE id = $1 AND status = 'WORKER' AND worker_nonce = $2 AND worker_started_at IS NOT NULL`, [runId, nonce]);
}

/** The job is in the queue: the time the never-started rule counts from. */
export async function markRefineEnqueued(runId: string, nonce: string): Promise<void> {
  await pool.query(`UPDATE capture_refine_runs SET worker_enqueued_at = ${NOW}
    WHERE id = $1 AND status = 'WORKER' AND worker_nonce = $2 AND worker_enqueued_at IS NULL`, [runId, nonce]);
}

async function inTransaction<T>(work: (client: pg.PoolClient) => Promise<T | null>): Promise<T | null> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query(result === null ? 'ROLLBACK' : 'COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

/**
 * End of PREPARE, in one transaction under the child's repair lease: the run (status API, the API's turn), its PREPARE step
 * (c0, accepted) and the child's metadata (`state: REFINING`, the `refine` summary the projections read; the lease keys are
 * dropped, so neither the repair sweep nor a re-delivered job takes the child again). Null when the lease was lost.
 */
export async function startRefineRun(input: {
  childId: string; token: string; rootId: string; rootSha256: string; baseSha256: string; deadlineMinutes: number;
  prepare: { result: unknown; renders: unknown };
}): Promise<{ runId: string; deadlineAt: string } | null> {
  return inTransaction(async (client) => {
    const runId = randomUUID();
    const deadline = await client.query<{ deadline_at: Date }>(`SELECT now() + ($1::int * interval '1 minute') AS deadline_at`, [input.deadlineMinutes]);
    const deadlineAt = deadline.rows[0]!.deadline_at.toISOString();
    const child = await client.query(`UPDATE assets_3d SET updated_at = now(),
        repair_metadata = (repair_metadata - 'token' - 'leaseExpiresAt') || jsonb_build_object('state', 'REFINING', 'enqueuePending', false,
          'refine', jsonb_build_object('state', 'RUNNING', 'runId', $3::text, 'deadlineAt', $4::text))
      WHERE id = $1 AND status = 'CONVERTING' AND repair_metadata->>'token' = $2
        AND (repair_metadata->>'leaseExpiresAt')::timestamptz > now()`, [input.childId, input.token, runId, deadlineAt]);
    if (child.rowCount !== 1) return null;
    await client.query(`INSERT INTO capture_refine_runs (id, root_asset_id, child_asset_id, status, root_sha256, base_sha256, accepted_sha256,
        step, deadline_at, created_at, updated_at)
      VALUES ($1, $2, $3, 'API', $4, $5, $5, 0, ($6::timestamptz AT TIME ZONE 'UTC'), ${NOW}, ${NOW})`,
    [runId, input.rootId, input.childId, input.rootSha256, input.baseSha256, deadlineAt]);
    await client.query(`INSERT INTO capture_refine_steps (id, run_id, n, kind, in_sha256, out_sha256, result, renders, verdict, created_at, finished_at)
      VALUES ($1, $2, 0, 'PREPARE', $3, $4, $5::jsonb, $6::jsonb, 'ACCEPTED', ${NOW}, ${NOW})`,
    [randomUUID(), runId, input.rootSha256, input.baseSha256, JSON.stringify(input.prepare.result), JSON.stringify(input.prepare.renders)]);
    return { runId, deadlineAt };
  });
}

/** The run a job names, if it still waits for exactly that job; with its child and its steps (oldest first). */
export async function refineWork(runId: string, nonce: string, kind: RefineWorkerKind): Promise<{ run: RefineRunRow; steps: RefineStepRow[] } | null> {
  const { rows } = await pool.query<RefineRunRow>(`SELECT r.id, r.root_asset_id, r.child_asset_id, c.product_id, r.status, r.mode, r.end_reason,
      r.root_sha256, r.base_sha256, r.accepted_sha256, r.final_sha256, r.step, r.worker_kind, r.worker_nonce,
      c.status::text AS child_status, c.repair_metadata AS child_metadata
    FROM capture_refine_runs r JOIN assets_3d c ON c.id = r.child_asset_id
    WHERE r.id = $1 AND r.status = 'WORKER' AND r.worker_kind = $2 AND r.worker_nonce = $3`, [runId, kind, nonce]);
  const run = rows[0];
  if (!run) return null;
  const steps = await pool.query<RefineStepRow>(`SELECT id, n, kind, in_sha256, out_sha256, answer, plan, result, renders, verdict
    FROM capture_refine_steps WHERE run_id = $1 ORDER BY n`, [runId]);
  return { run, steps: steps.rows };
}

/**
 * An APPLY step's outcome, once: the step's output (or its refusal code) and the run handed back to the API. False when the
 * run no longer waits for this job.
 */
export async function recordApplyResult(runId: string, nonce: string, n: number, outcome: {
  outSha256: string | null; result: unknown; renders: unknown; rejectCode: string | null;
}): Promise<boolean> {
  const done = await inTransaction(async (client) => {
    const run = await client.query(`UPDATE capture_refine_runs SET status = 'API', worker_kind = NULL, worker_nonce = NULL,
        worker_started_at = NULL, worker_lease_until = NULL, worker_failure_code = $4, updated_at = ${NOW}
      WHERE id = $1 AND status = 'WORKER' AND worker_kind = 'APPLY' AND worker_nonce = $2 AND step = $3`, [runId, nonce, n, outcome.rejectCode]);
    if (run.rowCount !== 1) return null;
    await client.query(`UPDATE capture_refine_steps SET out_sha256 = $3, result = $4::jsonb, renders = $5::jsonb, reject_code = $6, finished_at = ${NOW}
      WHERE run_id = $1 AND n = $2 AND kind = 'APPLY'`,
    [runId, n, outcome.outSha256, JSON.stringify(outcome.result), outcome.renders === null ? null : JSON.stringify(outcome.renders), outcome.rejectCode]);
    return true;
  });
  return done === true;
}

const ASSET_FIELDS = { rejectionReason: 'rejection_reason', glbObjectKey: 'glb_object_key', glbUrl: 'glb_url', mobileGlbUrl: 'mobile_glb_url',
  usdzUrl: 'usdz_url', triangleCount: 'triangle_count', fileSize: 'file_size', processingMs: 'processing_ms' } as const;

/**
 * An admin decided the lineage of root `$1`: a version of it approved, or the root rejected by an admin (the runner's
 * `ADMIN_DECIDED`, `refine.runner.ts`). Used inside the child's own UPDATE, so the decision is read by the statement that writes.
 */
const LINEAGE_DECIDED = `EXISTS (SELECT 1 FROM assets_3d m WHERE (m.id = $ROOT OR m.repair_source_asset_id = $ROOT)
      AND (m.status = 'VALIDATED' OR (m.id = $ROOT AND m.status = 'REJECTED' AND m.reviewed_by_id IS NOT NULL)))`;
const decidedSql = (root: string) => LINEAGE_DECIDED.replaceAll('$ROOT', root);

/** The child's outcome when an admin decided the lineage while FINALISE ran: the uploaded scan, never a version in review. */
const ADMIN_DECIDED_REASON = JSON.stringify({ issues: [{ code: 'REFINE_ADMIN_DECIDED', params: {} }],
  text: 'An admin decided this scan while it was being refined; the refinement was not used.' });

export type RefineFinish = 'FINISHED' | 'ADMIN_DECIDED';

/**
 * FINALISE, once: the run ends (DONE) and its child gets its outcome in the same transaction: ADMIN_REVIEW with the refined
 * model, or REJECTED (`REFINE_*`: the raw scan is what is shown), or FAILED. The child must still be the run's refining
 * child (CONVERTING, `state: REFINING`); an admin decision on it is never overwritten.
 *
 * R6.4 "Admin approves or rejects the root during the run": the job may have been queued before the decision, so the
 * lineage is read again here, by the child's own UPDATE, after the product row (an approval locks it) and the root row (a
 * rejection updates it) are locked. Decided: the run ends `ADMIN_DECIDED` and the child is REJECTED `REFINE_ADMIN_DECIDED`
 * (`refine.state = RAW`), whatever outcome was asked; it never reaches ADMIN_REVIEW. Null when the run no longer waits for
 * this job.
 */
export async function finishRefine(runId: string, nonce: string, update: AssetUpdate, metadata: Record<string, unknown>, endReason: string): Promise<RefineFinish | null> {
  if (!['ADMIN_REVIEW', 'REJECTED', 'FAILED'].includes(update.status) || update.isCurrent) throw new Error('Invalid refine outcome');
  return inTransaction(async (client) => {
    const run = await client.query<{ child_asset_id: string; root_asset_id: string; product_id: string }>(`SELECT r.child_asset_id, r.root_asset_id, c.product_id
      FROM capture_refine_runs r JOIN assets_3d c ON c.id = r.child_asset_id
      WHERE r.id = $1 AND r.status = 'WORKER' AND r.worker_kind = 'FINALISE' AND r.worker_nonce = $2
      FOR UPDATE OF r`, [runId, nonce]);
    const row = run.rows[0];
    if (!row) return null;
    await client.query('SELECT 1 FROM products WHERE id = $1 FOR UPDATE', [row.product_id]);
    await client.query('SELECT 1 FROM assets_3d WHERE id = $1 FOR UPDATE', [row.root_asset_id]);
    const values: unknown[] = [row.child_asset_id, update.status, JSON.stringify({ ...metadata, enqueuePending: false }), row.root_asset_id];
    const sets = ['status = $2::"AssetStatus"', "repair_metadata = (COALESCE(repair_metadata, '{}'::jsonb) - 'token' - 'leaseExpiresAt') || $3::jsonb",
      'updated_at = now()', 'is_current = false'];
    const add = (column: string, value: unknown) => { values.push(value); sets.push(`${column} = $${values.length}`); };
    for (const [key, column] of Object.entries(ASSET_FIELDS)) {
      const value = update[key as keyof typeof ASSET_FIELDS];
      if (value !== undefined) add(column, value);
    }
    if (update.bounds !== undefined) {
      add('bounds_width', update.bounds?.width ?? null); add('bounds_depth', update.bounds?.depth ?? null); add('bounds_height', update.bounds?.height ?? null);
    }
    if (update.heightMap !== undefined) add('height_map', update.heightMap === null ? null : JSON.stringify(update.heightMap));
    const refining = `id = $1 AND status = 'CONVERTING' AND repair_metadata->>'state' = 'REFINING'`;
    await client.query(`UPDATE assets_3d SET ${sets.join(', ')} WHERE ${refining} AND NOT ${decidedSql('$4')}`, values);
    const refine = (metadata.refine && typeof metadata.refine === 'object' ? metadata.refine : {}) as Record<string, unknown>;
    const decided = await client.query(`UPDATE assets_3d SET status = 'REJECTED', is_current = false, updated_at = now(), rejection_reason = $2,
        repair_metadata = (COALESCE(repair_metadata, '{}'::jsonb) - 'token' - 'leaseExpiresAt') || $3::jsonb
      WHERE ${refining} AND ${decidedSql('$4')}`,
    [row.child_asset_id, ADMIN_DECIDED_REASON, JSON.stringify({ state: 'REJECTED', rejectionCode: 'REFINE_ADMIN_DECIDED', enqueuePending: false,
      refine: { ...refine, state: 'RAW', reason: 'ADMIN_DECIDED', stepsApplied: 0, ops: [] } }), row.root_asset_id]);
    const adminDecided = decided.rowCount === 1;
    await client.query(`UPDATE capture_refine_runs SET status = 'DONE', worker_kind = NULL, worker_nonce = NULL, worker_started_at = NULL,
        worker_lease_until = NULL, end_reason = CASE WHEN $3::boolean THEN 'ADMIN_DECIDED' ELSE COALESCE(end_reason, $2) END,
        finished_at = ${NOW}, updated_at = ${NOW}
      WHERE id = $1`, [runId, endReason, adminDecided]);
    return adminDecided ? 'ADMIN_DECIDED' : 'FINISHED';
  });
}

/**
 * Worker waits whose enqueue did not succeed (`worker_enqueued_at` NULL for `REFINE_UNENQUEUED_GRACE_MINUTES`): the same job
 * again (same nonce, no try counted). Shared by the worker's sweep and the API's runner; a job id repeats with its nonce, so a
 * doubled enqueue is one job.
 */
export async function unenqueuedRefineJobs(limit = 10): Promise<RefineJobRef[]> {
  const { rows } = await pool.query<{ id: string; worker_kind: 'APPLY' | 'FINALISE'; worker_nonce: string }>(`WITH due AS (
      SELECT id FROM capture_refine_runs
      WHERE status = 'WORKER' AND worker_enqueued_at IS NULL AND worker_started_at IS NULL
        AND updated_at < ${NOW} - interval '${REFINE_UNENQUEUED_GRACE_MINUTES} minutes'
      ORDER BY updated_at LIMIT $1 FOR UPDATE SKIP LOCKED)
    UPDATE capture_refine_runs r SET updated_at = ${NOW} FROM due WHERE r.id = due.id
    RETURNING r.id, r.worker_kind, r.worker_nonce`, [limit]);
  return rows.map((row) => ({ type: row.worker_kind === 'APPLY' ? 'refine-apply' : 'refine-finalise', runId: row.id, nonce: row.worker_nonce }));
}

/**
 * The worker's sweep (R6.4 "API down", "worker job lost"), every repair sweep: a run still not DONE ten minutes after its
 * deadline is handed to FINALISE with what it has (the accepted candidate when the API had it in enforced mode, else c0),
 * end reason `API_TIMEOUT` unless one was set; an APPLY job is replaced that way only once it is lost (`LOST`: its lease ran
 * out after it started, or it never started within `REFINE_NEVER_STARTED_MINUTES`), so a job still working or still queued
 * is never replaced. A lost FINALISE is enqueued again (a new nonce) up to `REFINE_FINALISE_MAX_TRIES` in all, so a refined
 * candidate is not discarded because a worker restarted; only after its last try is lost is the child FAILED and the run
 * ended `WORKER_FAILED`. A new job's enqueue time is written once it is in the queue (`markRefineEnqueued`). Returns the jobs
 * to enqueue (also those whose earlier enqueue failed).
 */
export async function staleRefineRuns(limit = 10): Promise<RefineJobRef[]> {
  if (!(await refineTablesPresent())) return [];
  await pool.query(`WITH exhausted AS (
      SELECT id, child_asset_id FROM capture_refine_runs
      WHERE status = 'WORKER' AND worker_kind = 'FINALISE' AND worker_tries >= ${REFINE_FINALISE_MAX_TRIES} AND ${LOST}
      LIMIT $1 FOR UPDATE SKIP LOCKED),
    ended AS (
      UPDATE capture_refine_runs r SET status = 'DONE', worker_kind = NULL, worker_nonce = NULL, worker_started_at = NULL,
        worker_lease_until = NULL, end_reason = 'WORKER_FAILED', finished_at = ${NOW}, updated_at = ${NOW}
      FROM exhausted e WHERE r.id = e.id RETURNING r.child_asset_id)
    UPDATE assets_3d a SET status = 'FAILED', updated_at = now(),
      rejection_reason = '{"issues":[{"code":"PROCESSING_FAILED","params":{}}],"text":"The refinement could not be finished; the uploaded scan is shown."}',
      repair_metadata = (COALESCE(a.repair_metadata, '{}'::jsonb) - 'token' - 'leaseExpiresAt')
        || '{"state":"FAILED","enqueuePending":false,"attempt":2}'::jsonb
        || jsonb_build_object('refine', COALESCE(a.repair_metadata->'refine', '{}'::jsonb) || '{"state":"RAW","reason":"WORKER_FAILED"}'::jsonb)
    FROM ended WHERE a.id = ended.child_asset_id AND a.status = 'CONVERTING'`, [limit]);
  const { rows } = await pool.query<{ id: string; worker_nonce: string }>(`WITH due AS (
      SELECT id FROM capture_refine_runs
      WHERE (status = 'API' AND deadline_at + interval '10 minutes' < ${NOW} AND (lease_until IS NULL OR lease_until < ${NOW}))
         OR (status = 'WORKER' AND worker_kind = 'APPLY' AND deadline_at + interval '10 minutes' < ${NOW} AND ${LOST})
         OR (status = 'WORKER' AND worker_kind = 'FINALISE' AND worker_tries < ${REFINE_FINALISE_MAX_TRIES} AND ${LOST})
      ORDER BY deadline_at LIMIT $1 FOR UPDATE SKIP LOCKED)
    UPDATE capture_refine_runs r SET status = 'WORKER', worker_kind = 'FINALISE', worker_nonce = gen_random_uuid()::text,
      worker_tries = CASE WHEN r.worker_kind = 'FINALISE' THEN r.worker_tries + 1 ELSE 1 END, worker_enqueued_at = NULL,
      worker_started_at = NULL, worker_lease_until = NULL,
      end_reason = COALESCE(r.end_reason, 'API_TIMEOUT'),
      final_sha256 = COALESCE(r.final_sha256, CASE WHEN r.mode = 'ENFORCED' THEN r.accepted_sha256 ELSE r.base_sha256 END),
      lease_until = NULL, lease_token = NULL, updated_at = ${NOW}
    FROM due WHERE r.id = due.id
    RETURNING r.id, r.worker_nonce`, [limit]);
  return [...rows.map((row) => ({ type: 'refine-finalise' as const, runId: row.id, nonce: row.worker_nonce })), ...await unenqueuedRefineJobs(limit)];
}

/** The APPLY steps the API accepted, with their plans and results (FINALISE's summary of what was fixed). */
export async function acceptedApplySteps(runId: string): Promise<RefineStepRow[]> {
  const { rows } = await pool.query<RefineStepRow>(`SELECT id, n, kind, in_sha256, out_sha256, answer, plan, result, renders, verdict
    FROM capture_refine_steps WHERE run_id = $1 AND kind = 'APPLY' AND verdict = 'ACCEPTED' ORDER BY n`, [runId]);
  return rows;
}
