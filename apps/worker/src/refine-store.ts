/**
 * OC-11 slice 2a: the worker's statements on `capture_refine_runs` / `capture_refine_steps` and on a refine child. Every write
 * is guarded: PREPARE's by the child's repair lease token, a job's by the run's `worker_nonce` (the run must still wait for
 * exactly this job), so a late or doubled delivery changes nothing. Plain SQL on the worker's pool, as `db.ts`.
 */
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { pool, type AssetUpdate } from './db.js';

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
      VALUES ($1, $2, $3, 'API', $4, $5, $5, 0, $6::timestamptz, now(), now())`,
    [runId, input.rootId, input.childId, input.rootSha256, input.baseSha256, deadlineAt]);
    await client.query(`INSERT INTO capture_refine_steps (id, run_id, n, kind, in_sha256, out_sha256, result, renders, verdict, created_at, finished_at)
      VALUES ($1, $2, 0, 'PREPARE', $3, $4, $5::jsonb, $6::jsonb, 'ACCEPTED', now(), now())`,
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
        worker_failure_code = $4, updated_at = now()
      WHERE id = $1 AND status = 'WORKER' AND worker_kind = 'APPLY' AND worker_nonce = $2 AND step = $3`, [runId, nonce, n, outcome.rejectCode]);
    if (run.rowCount !== 1) return null;
    await client.query(`UPDATE capture_refine_steps SET out_sha256 = $3, result = $4::jsonb, renders = $5::jsonb, reject_code = $6, finished_at = now()
      WHERE run_id = $1 AND n = $2 AND kind = 'APPLY'`,
    [runId, n, outcome.outSha256, JSON.stringify(outcome.result), outcome.renders === null ? null : JSON.stringify(outcome.renders), outcome.rejectCode]);
    return true;
  });
  return done === true;
}

const ASSET_FIELDS = { rejectionReason: 'rejection_reason', glbObjectKey: 'glb_object_key', glbUrl: 'glb_url', mobileGlbUrl: 'mobile_glb_url',
  usdzUrl: 'usdz_url', triangleCount: 'triangle_count', fileSize: 'file_size', processingMs: 'processing_ms' } as const;

/**
 * FINALISE, once: the run ends (DONE) and its child gets its outcome in the same transaction: ADMIN_REVIEW with the refined
 * model, or REJECTED (`REFINE_*`: the raw scan is what is shown), or FAILED. The child must still be the run's refining
 * child (CONVERTING, `state: REFINING`); an admin decision on it is never overwritten.
 */
export async function finishRefine(runId: string, nonce: string, update: AssetUpdate, metadata: Record<string, unknown>, endReason: string): Promise<boolean> {
  if (!['ADMIN_REVIEW', 'REJECTED', 'FAILED'].includes(update.status) || update.isCurrent) throw new Error('Invalid refine outcome');
  const done = await inTransaction(async (client) => {
    const run = await client.query<{ child_asset_id: string }>(`UPDATE capture_refine_runs SET status = 'DONE', worker_kind = NULL, worker_nonce = NULL,
        end_reason = COALESCE(end_reason, $3), finished_at = now(), updated_at = now()
      WHERE id = $1 AND status = 'WORKER' AND worker_kind = 'FINALISE' AND worker_nonce = $2
      RETURNING child_asset_id`, [runId, nonce, endReason]);
    const childId = run.rows[0]?.child_asset_id;
    if (!childId) return null;
    const values: unknown[] = [childId, update.status, JSON.stringify({ ...metadata, enqueuePending: false })];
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
    await client.query(`UPDATE assets_3d SET ${sets.join(', ')} WHERE id = $1 AND status = 'CONVERTING' AND repair_metadata->>'state' = 'REFINING'`, values);
    return true;
  });
  return done === true;
}

/**
 * The worker's sweep (R6.4 "API down", "worker job lost"), every repair sweep: a run still not DONE ten minutes after its
 * deadline is handed to FINALISE with what it has (the accepted candidate when the API had it in enforced mode, else c0),
 * end reason `API_TIMEOUT` unless one was set; an APPLY job is replaced that way only once it has been silent
 * `REFINE_JOB_SILENT` (35 minutes: its wait at the queue gate, at most 15, plus its own run, at most 15, and a margin, so a job
 * still working is never replaced). A FINALISE job silent as long is re-enqueued once (a new nonce); after its second try the
 * child is FAILED and the run ends `WORKER_FAILED`. Returns the jobs to enqueue.
 */
const REFINE_JOB_SILENT = `interval '35 minutes'`;
export async function staleRefineRuns(limit = 10): Promise<{ runId: string; nonce: string }[]> {
  await pool.query(`WITH exhausted AS (
      SELECT id, child_asset_id FROM capture_refine_runs
      WHERE status = 'WORKER' AND worker_kind = 'FINALISE' AND worker_tries >= 2 AND worker_enqueued_at < now() - ${REFINE_JOB_SILENT}
      LIMIT $1 FOR UPDATE SKIP LOCKED),
    ended AS (
      UPDATE capture_refine_runs r SET status = 'DONE', worker_kind = NULL, worker_nonce = NULL, end_reason = 'WORKER_FAILED',
        finished_at = now(), updated_at = now()
      FROM exhausted e WHERE r.id = e.id RETURNING r.child_asset_id)
    UPDATE assets_3d a SET status = 'FAILED', updated_at = now(),
      rejection_reason = '{"issues":[{"code":"REFINE_WORKER_FAILED","params":{}}],"text":"The refinement could not be finished; the uploaded scan is shown."}',
      repair_metadata = (COALESCE(a.repair_metadata, '{}'::jsonb) - 'token' - 'leaseExpiresAt')
        || '{"state":"FAILED","enqueuePending":false,"attempt":2}'::jsonb
        || jsonb_build_object('refine', COALESCE(a.repair_metadata->'refine', '{}'::jsonb) || '{"state":"RAW","reason":"WORKER_FAILED"}'::jsonb)
    FROM ended WHERE a.id = ended.child_asset_id AND a.status = 'CONVERTING'`, [limit]);
  const { rows } = await pool.query<{ id: string; worker_nonce: string }>(`WITH due AS (
      SELECT id FROM capture_refine_runs
      WHERE (status = 'API' AND deadline_at + interval '10 minutes' < now() AND (lease_until IS NULL OR lease_until < now()))
         OR (status = 'WORKER' AND worker_kind = 'APPLY' AND deadline_at + interval '10 minutes' < now()
             AND worker_enqueued_at < now() - ${REFINE_JOB_SILENT})
         OR (status = 'WORKER' AND worker_kind = 'FINALISE' AND worker_tries < 2 AND worker_enqueued_at < now() - ${REFINE_JOB_SILENT})
      ORDER BY deadline_at LIMIT $1 FOR UPDATE SKIP LOCKED)
    UPDATE capture_refine_runs r SET status = 'WORKER', worker_kind = 'FINALISE', worker_nonce = gen_random_uuid()::text,
      worker_tries = CASE WHEN r.worker_kind = 'FINALISE' THEN r.worker_tries + 1 ELSE 1 END, worker_enqueued_at = now(),
      end_reason = COALESCE(r.end_reason, 'API_TIMEOUT'),
      final_sha256 = COALESCE(r.final_sha256, CASE WHEN r.mode = 'ENFORCED' THEN r.accepted_sha256 ELSE r.base_sha256 END),
      lease_until = NULL, lease_token = NULL, updated_at = now()
    FROM due WHERE r.id = due.id
    RETURNING r.id, r.worker_nonce`, [limit]);
  return rows.map((row) => ({ runId: row.id, nonce: row.worker_nonce }));
}

/** The APPLY steps the API accepted, with their plans and results (FINALISE's summary of what was fixed). */
export async function acceptedApplySteps(runId: string): Promise<RefineStepRow[]> {
  const { rows } = await pool.query<RefineStepRow>(`SELECT id, n, kind, in_sha256, out_sha256, answer, plan, result, renders, verdict
    FROM capture_refine_steps WHERE run_id = $1 AND kind = 'APPLY' AND verdict = 'ACCEPTED' ORDER BY n`, [runId]);
  return rows;
}
