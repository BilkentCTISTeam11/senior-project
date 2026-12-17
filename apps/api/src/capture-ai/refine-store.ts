import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { RefineEndReason, RefinePlan, RefinePlanning } from './refine-plan';
import type { RefineAnswer } from './refine-schema';
import { refineTablesPresent } from './refine-tables';

/** A run as the runner holds it after its claim. */
export interface ClaimedRefineRun {
  id: string;
  rootAssetId: string;
  childAssetId: string;
  mode: 'OFF' | 'WATCH' | 'ENFORCED' | null;
  rootSha256: string;
  baseSha256: string;
  acceptedSha256: string;
  step: number;
  applySteps: number;
  stepsApplied: number;
  callFailures: number;
  spentMicroUsd: bigint;
  deadlinePassed: boolean;
  /** The evidence wait (from the run's creation) is over: computed by the database against now() in UTC, as `deadlinePassed`. */
  evidenceWaitOver: boolean;
  /** The run has tried an INSPECT call (whatever its outcome): it counts toward the vendor's daily number. */
  calledBefore: boolean;
  createdAt: Date;
  workerFailureCode: string | null;
  leaseToken: string;
}

export interface RefineStep {
  id: string;
  n: number;
  kind: 'PREPARE' | 'INSPECT' | 'APPLY';
  inSha256: string | null;
  outSha256: string | null;
  answer: unknown;
  plan: unknown;
  result: unknown;
  renders: unknown;
  verdict: 'ACCEPTED' | 'REJECTED' | 'NONE';
  rejectCode: string | null;
  operationId: string | null;
  model: string | null;
  costMicroUsd: bigint | null;
  createdAt: Date;
  finishedAt: Date | null;
}

/** What the runner needs about a run's child, root, product and vendor. */
export interface RefineFacts {
  childStatus: string;
  childMetadata: unknown;
  rootStatus: string;
  rootReviewed: boolean;
  /** An approved version of the lineage (an admin decided it). */
  lineageApproved: boolean;
  productDeleted: boolean;
  vendorId: string | null;
  vendorStatus: string | null;
  categoryName: string;
  width: number;
  depth: number;
  height: number;
}

/** The lease of a claimed run, as in the judge's claim: longer than one call plus reading its images. */
export const REFINE_RUN_LEASE_SECONDS = 300;
/**
 * When a worker job is lost (the worker's sweep uses the same rule, `apps/worker/src/refine-store.ts`): a job that started
 * (`worker_started_at`, written by the worker when it leaves the queue and the gate) is lost once its lease ran out
 * (`worker_lease_until`: the worker's own REPAIR_TASK_TIMEOUT_MS, up to 60 minutes, plus a margin); a job that never started
 * only after `REFINE_NEVER_STARTED_MINUTES` (a backstop for a job Redis lost: a queued job is not working, and replacing it
 * would only queue the new one behind it and cost a try). Queue time never counts toward the lease.
 */
export const REFINE_NEVER_STARTED_MINUTES = 240;
export const REFINE_APPLY_MAX_TRIES = 2;
/** A lost FINALISE is enqueued again up to this many tries in all (the worker's sweep fails the child after the last). */
export const REFINE_FINALISE_MAX_TRIES = 4;
/** A worker wait whose enqueue did not succeed is enqueued again after this long, with the same nonce (no try counted). */
export const REFINE_UNENQUEUED_GRACE_MINUTES = 2;
/**
 * "Now" as the refine tables store it: their columns are TIMESTAMP(3) without a zone holding UTC (as Prisma writes them), so
 * every write and comparison uses UTC wall time, and a session in any time zone gives the same answer (the worker's statements
 * do the same, `apps/worker/src/refine-store.ts`).
 */
const NOW_UTC = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
const LOST = Prisma.sql`((worker_started_at IS NOT NULL AND worker_lease_until < ${NOW_UTC})
  OR (worker_started_at IS NULL AND worker_enqueued_at < ${NOW_UTC} - (${REFINE_NEVER_STARTED_MINUTES}::int * interval '1 minute')))`;

export type RefineJobRef = { type: 'refine-apply' | 'refine-finalise'; runId: string; nonce: string };

interface RunRow {
  id: string; root_asset_id: string; child_asset_id: string; mode: ClaimedRefineRun['mode']; root_sha256: string; base_sha256: string;
  accepted_sha256: string; step: number; apply_steps: number; steps_applied: number; call_failures: number; spent_micro_usd: bigint;
  deadline_passed: boolean; evidence_wait_over: boolean; called_before: boolean; created_at: Date; worker_failure_code: string | null;
}
interface StepRow {
  id: string; n: number; kind: RefineStep['kind']; in_sha256: string | null; out_sha256: string | null; answer: unknown; plan: unknown;
  result: unknown; renders: unknown; verdict: RefineStep['verdict']; reject_code: string | null; operation_id: string | null; model: string | null;
  cost_micro_usd: bigint | null; created_at: Date; finished_at: Date | null;
}
const stepOf = (row: StepRow): RefineStep => ({
  id: row.id, n: row.n, kind: row.kind, inSha256: row.in_sha256, outSha256: row.out_sha256, answer: row.answer, plan: row.plan, result: row.result,
  renders: row.renders, verdict: row.verdict, rejectCode: row.reject_code, operationId: row.operation_id, model: row.model,
  costMicroUsd: row.cost_micro_usd === null ? null : BigInt(row.cost_micro_usd), createdAt: row.created_at, finishedAt: row.finished_at,
});
const STEP_COLUMNS = Prisma.sql`id, n, kind, in_sha256, out_sha256, answer, plan, result, renders, verdict, reject_code, operation_id, model, cost_micro_usd, created_at, finished_at`;
/** The start of the current UTC day, in the columns' UTC wall time. */
const UTC_DAY_START = Prisma.sql`date_trunc('day', ${NOW_UTC})`;

/**
 * OC-11 slice 2a: the API's statements on `capture_refine_runs` and `capture_refine_steps`. Every write after a claim is
 * guarded by the run's id, its lease token and `status = 'API'`, so a runner that lost its lease changes nothing; the worker's
 * writes are guarded by the run's `worker_nonce` (`apps/worker/src/refine-store.ts`).
 */
@Injectable()
export class CaptureRefineStore {
  constructor(private readonly prisma: PrismaService) {}

  /** Whether the refine tables are there (`refine-tables.ts`): nothing reads them before. */
  tablesPresent(): Promise<boolean> {
    return refineTablesPresent(this.prisma);
  }

  /**
   * The oldest due run in the API's turn that is not leased gets the lease; one statement (SKIP LOCKED, as the judge's). The
   * deadline and the evidence wait (`evidenceWaitMinutes` from the run's creation) are compared with now() in UTC by the database,
   * so neither the API's clock nor the session's time zone matters.
   */
  async claim(evidenceWaitMinutes = 8): Promise<ClaimedRefineRun | null> {
    if (!(await this.tablesPresent())) return null;
    const token = randomUUID();
    const [row] = await this.prisma.$queryRaw<RunRow[]>`
      WITH due AS MATERIALIZED (
        SELECT id FROM capture_refine_runs
        WHERE status = 'API' AND (next_attempt_at IS NULL OR next_attempt_at <= ${NOW_UTC}) AND (lease_until IS NULL OR lease_until < ${NOW_UTC})
        ORDER BY updated_at, id
        LIMIT 1
        FOR UPDATE SKIP LOCKED)
      UPDATE capture_refine_runs r SET lease_until = ${NOW_UTC} + (${REFINE_RUN_LEASE_SECONDS}::int * interval '1 second'), lease_token = ${token}
      FROM due WHERE r.id = due.id AND r.status = 'API'
      RETURNING r.id, r.root_asset_id, r.child_asset_id, r.mode, r.root_sha256, r.base_sha256, r.accepted_sha256, r.step, r.apply_steps,
        r.steps_applied, r.call_failures, r.spent_micro_usd, (r.deadline_at < ${NOW_UTC}) AS deadline_passed,
        (r.created_at <= ${NOW_UTC} - (${evidenceWaitMinutes}::int * interval '1 minute')) AS evidence_wait_over,
        (r.first_call_at IS NOT NULL) AS called_before, r.created_at, r.worker_failure_code`;
    if (!row) return null;
    return {
      id: row.id, rootAssetId: row.root_asset_id, childAssetId: row.child_asset_id, mode: row.mode, rootSha256: row.root_sha256, baseSha256: row.base_sha256,
      acceptedSha256: row.accepted_sha256, step: row.step, applySteps: row.apply_steps, stepsApplied: row.steps_applied, callFailures: row.call_failures,
      spentMicroUsd: BigInt(row.spent_micro_usd), deadlinePassed: row.deadline_passed === true, evidenceWaitOver: row.evidence_wait_over === true,
      calledBefore: row.called_before === true, createdAt: row.created_at, workerFailureCode: row.worker_failure_code, leaseToken: token,
    };
  }

  /** Whether the run's deadline has passed now (UTC, compared by the database as in `claim`). */
  async deadlinePassed(runId: string): Promise<boolean> {
    const [row] = await this.prisma.$queryRaw<{ passed: boolean }[]>`SELECT (deadline_at < ${NOW_UTC}) AS passed FROM capture_refine_runs WHERE id = ${runId}`;
    return row?.passed !== false;
  }

  async steps(runId: string): Promise<RefineStep[]> {
    const rows = await this.prisma.$queryRaw<StepRow[]>`SELECT ${STEP_COLUMNS} FROM capture_refine_steps WHERE run_id = ${runId} ORDER BY n`;
    return rows.map(stepOf);
  }

  async facts(run: Pick<ClaimedRefineRun, 'childAssetId' | 'rootAssetId'>): Promise<RefineFacts | null> {
    const [row] = await this.prisma.$queryRaw<{
      child_status: string; child_metadata: unknown; root_status: string; root_reviewed: boolean; lineage_approved: boolean; product_deleted: boolean;
      vendor_id: string | null; vendor_status: string | null; category_name: string | null; width: number; depth: number; height: number;
    }[]>`
      SELECT c.status::text AS child_status, c.repair_metadata AS child_metadata, r.status::text AS root_status, (r.reviewed_by_id IS NOT NULL) AS root_reviewed,
             EXISTS (SELECT 1 FROM assets_3d m WHERE (m.id = r.id OR m.repair_source_asset_id = r.id) AND m.status = 'VALIDATED') AS lineage_approved,
             (p.deleted_at IS NOT NULL) AS product_deleted, p.vendor_id, v.status::text AS vendor_status, cat.name AS category_name, p.width, p.depth, p.height
      FROM assets_3d c
      JOIN assets_3d r ON r.id = ${run.rootAssetId}
      JOIN products p ON p.id = c.product_id
      LEFT JOIN categories cat ON cat.id = p.category_id
      LEFT JOIN vendor_profiles v ON v.id = p.vendor_id
      WHERE c.id = ${run.childAssetId}`;
    if (!row) return null;
    return {
      childStatus: row.child_status, childMetadata: row.child_metadata, rootStatus: row.root_status, rootReviewed: row.root_reviewed === true,
      lineageApproved: row.lineage_approved === true, productDeleted: row.product_deleted === true, vendorId: row.vendor_id, vendorStatus: row.vendor_status,
      categoryName: row.category_name ?? '', width: Number(row.width), depth: Number(row.depth), height: Number(row.height),
    };
  }

  /** The API's setting when it first took the run. */
  async setMode(run: ClaimedRefineRun, mode: 'OFF' | 'WATCH' | 'ENFORCED'): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE capture_refine_runs SET mode = ${mode}, updated_at = ${NOW_UTC}
      WHERE id = ${run.id} AND lease_token = ${run.leaseToken} AND status = 'API' AND mode IS NULL`;
    return count === 1;
  }

  /** Back to the queue without the lease, next look after `afterMs` (the evidence wait, a failed call's retry). */
  async release(run: ClaimedRefineRun, afterMs: number, change: { callFailures?: number; spentMicroUsd?: bigint } = {}): Promise<boolean> {
    const seconds = Math.max(1, Math.ceil(afterMs / 1000));
    const count = await this.prisma.$executeRaw`
      UPDATE capture_refine_runs SET lease_until = NULL, lease_token = NULL, next_attempt_at = ${NOW_UTC} + (${seconds}::int * interval '1 second'),
        call_failures = ${change.callFailures ?? run.callFailures}::int, spent_micro_usd = ${change.spentMicroUsd ?? run.spentMicroUsd}::bigint, updated_at = ${NOW_UTC}
      WHERE id = ${run.id} AND lease_token = ${run.leaseToken} AND status = 'API'`;
    return count === 1;
  }

  /**
   * Renews the lease right before a call; false when it lapsed while the images were read. It also marks the run as having
   * tried a call (`first_call_at`), before the call and whatever its outcome, so a failed first call counts toward the
   * vendor's daily number (rule 33 a).
   */
  async renew(run: ClaimedRefineRun): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE capture_refine_runs SET lease_until = ${NOW_UTC} + (${REFINE_RUN_LEASE_SECONDS}::int * interval '1 second'),
        first_call_at = COALESCE(first_call_at, ${NOW_UTC})
      WHERE id = ${run.id} AND lease_token = ${run.leaseToken} AND status = 'API' AND lease_until > ${NOW_UTC}`;
    return count === 1;
  }

  /**
   * One INSPECT, stored once with what it decides about the step it judged (R6.3): the step row, the run's spend, its step
   * number and, for an APPLY it judged, that step's verdict (and the new accepted candidate when it was accepted).
   */
  async recordInspect(run: ClaimedRefineRun, inspect: {
    id: string; n: number; inSha256: string; answer: RefineAnswer; model: string;
    /** The call's ledger cost; null when the ledger could not be read (the run's spend is then `spentMicroUsd`). */
    costMicroUsd: bigint | null; evidenceId: string;
    /** The run's spend after this call (its cost added, or the scan's cap when the cost is unknown). */
    spentMicroUsd: bigint;
    /** The prompt, schema and plan versions the answer was asked under and planned with. */
    versions: { prompt: string; schema: string; plan: string };
    /** Slice 3: a look at a T3 step (two of two): which vote, and the APPLY step it judges. */
    vote?: { vote: 1 | 2; confirms: number };
  }, verdict: { n: number; accepted: boolean; code: string | null; outSha256: string | null } | null): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const spent = inspect.spentMicroUsd;
      const accepted = verdict?.accepted === true && verdict.outSha256 !== null;
      const count = await tx.$executeRaw`
        UPDATE capture_refine_runs SET step = ${inspect.n}::int, call_failures = 0, spent_micro_usd = ${spent}::bigint, worker_failure_code = NULL,
          accepted_sha256 = ${accepted ? verdict!.outSha256 : run.acceptedSha256},
          steps_applied = steps_applied + ${accepted ? 1 : 0}::int, next_attempt_at = NULL, updated_at = ${NOW_UTC}
        WHERE id = ${run.id} AND lease_token = ${run.leaseToken} AND status = 'API'`;
      if (count !== 1) return false;
      await tx.$executeRaw`
        INSERT INTO capture_refine_steps (id, run_id, n, kind, in_sha256, answer, result, verdict, operation_id, model, cost_micro_usd, created_at, finished_at)
        VALUES (${inspect.id}, ${run.id}, ${inspect.n}::int, 'INSPECT', ${inspect.inSha256}, ${JSON.stringify(inspect.answer)}::jsonb,
          ${JSON.stringify({ evidenceId: inspect.evidenceId, ...inspect.versions, ...(inspect.vote ?? {}) })}::jsonb, 'NONE', ${`refine-${inspect.id}`}, ${inspect.model},
          ${inspect.costMicroUsd}::bigint, ${NOW_UTC}, ${NOW_UTC})`;
      // (A null cost is stored as NULL: unknown, never 0.)
      if (verdict) {
        await tx.$executeRaw`
          UPDATE capture_refine_steps SET verdict = ${verdict.accepted ? 'ACCEPTED' : 'REJECTED'}, reject_code = COALESCE(reject_code, ${verdict.code})
          WHERE run_id = ${run.id} AND n = ${verdict.n}::int AND kind = 'APPLY'`;
      }
      return true;
    });
  }

  /** An APPLY step the worker could not apply (no candidate): rejected with its code, without a call. */
  async rejectUnapplied(run: ClaimedRefineRun, n: number, code: string): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const count = await tx.$executeRaw`
        UPDATE capture_refine_runs SET worker_failure_code = NULL, updated_at = ${NOW_UTC}
        WHERE id = ${run.id} AND lease_token = ${run.leaseToken} AND status = 'API'`;
      if (count !== 1) return false;
      await tx.$executeRaw`
        UPDATE capture_refine_steps SET verdict = 'REJECTED', reject_code = COALESCE(reject_code, ${code}), finished_at = COALESCE(finished_at, ${NOW_UTC})
        WHERE run_id = ${run.id} AND n = ${n}::int AND kind = 'APPLY'`;
      return true;
    });
  }

  /** E: the planner's outcome on the INSPECT step `n` (its `plan` column), while the API holds the run's lease. */
  async recordPlanning(run: ClaimedRefineRun, n: number, planning: RefinePlanning): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE capture_refine_steps AS s SET plan = ${JSON.stringify(planning)}::jsonb
      FROM capture_refine_runs AS r
      WHERE s.run_id = ${run.id} AND s.n = ${n}::int AND s.kind = 'INSPECT'
        AND r.id = s.run_id AND r.lease_token = ${run.leaseToken} AND r.status = 'API'`;
    return count === 1;
  }

  /**
   * The next APPLY step: its plan, and the run handed to the worker (`refine-apply`, nonce `nonce`). `worker_enqueued_at`
   * stays NULL until the job is in the queue (`markEnqueued`); a failed enqueue is retried with the same nonce.
   */
  async startApply(run: ClaimedRefineRun, n: number, plan: RefinePlan, nonce: string): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const count = await tx.$executeRaw`
        UPDATE capture_refine_runs SET status = 'WORKER', worker_kind = 'APPLY', worker_nonce = ${nonce}, worker_tries = 1, worker_enqueued_at = NULL,
          worker_started_at = NULL, worker_lease_until = NULL, worker_failure_code = NULL, step = ${n}::int, apply_steps = apply_steps + 1, lease_until = NULL, lease_token = NULL, next_attempt_at = NULL, updated_at = ${NOW_UTC}
        WHERE id = ${run.id} AND lease_token = ${run.leaseToken} AND status = 'API'`;
      if (count !== 1) return false;
      await tx.$executeRaw`
        INSERT INTO capture_refine_steps (id, run_id, n, kind, in_sha256, plan, verdict, created_at)
        VALUES (${randomUUID()}, ${run.id}, ${n}::int, 'APPLY', ${run.acceptedSha256}, ${JSON.stringify(plan)}::jsonb, 'NONE', ${NOW_UTC})`;
      return true;
    });
  }

  /**
   * The end: the run handed to the worker's FINALISE with its reason and the candidate to make the child from, and the
   * spend as the runner knows it (a failed call's ledger row included).
   */
  async startFinalise(run: ClaimedRefineRun, reason: RefineEndReason, finalSha256: string, nonce: string): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE capture_refine_runs SET status = 'WORKER', worker_kind = 'FINALISE', worker_nonce = ${nonce}, worker_tries = 1, worker_enqueued_at = NULL,
        worker_started_at = NULL, worker_lease_until = NULL, end_reason = ${reason}, final_sha256 = ${finalSha256}, spent_micro_usd = ${run.spentMicroUsd}::bigint,
        lease_until = NULL, lease_token = NULL, next_attempt_at = NULL, updated_at = ${NOW_UTC}
      WHERE id = ${run.id} AND lease_token = ${run.leaseToken} AND status = 'API'`;
    return count === 1;
  }

  /** A run whose child is no longer its refining child (not CONVERTING): it ends here, nothing for the worker to do. */
  async endWithoutChild(run: ClaimedRefineRun, reason: RefineEndReason): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE capture_refine_runs SET status = 'DONE', end_reason = ${reason}, finished_at = ${NOW_UTC}, lease_until = NULL, lease_token = NULL, updated_at = ${NOW_UTC}
      WHERE id = ${run.id} AND lease_token = ${run.leaseToken} AND status = 'API'`;
    return count === 1;
  }

  /** The job of this wait is in the queue: the time the never-started rule counts from. */
  async markEnqueued(runId: string, nonce: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE capture_refine_runs SET worker_enqueued_at = ${NOW_UTC}
      WHERE id = ${runId} AND status = 'WORKER' AND worker_nonce = ${nonce} AND worker_enqueued_at IS NULL`;
  }

  /**
   * Worker jobs to enqueue now, while the run's deadline (+ 10 min, the worker sweep's line) has not passed:
   *  - a lost job (`LOST`: started and its lease ran out, or never started for `REFINE_NEVER_STARTED_MINUTES`) once more with
   *    a new nonce; an APPLY lost on its second try goes back to the API as a rejected step (`WORKER_LOST`); a FINALISE up to
   *    `REFINE_FINALISE_MAX_TRIES` (after its last, the worker's sweep fails the child);
   *  - a wait whose enqueue did not succeed (`worker_enqueued_at` NULL for `REFINE_UNENQUEUED_GRACE_MINUTES`): the same job,
   *    same nonce, no try counted.
   * The caller writes `markEnqueued` once a job is in the queue. Nothing on a database without the refine tables.
   */
  async lostWorkerJobs(limit = 10): Promise<RefineJobRef[]> {
    if (!(await this.tablesPresent())) return [];
    await this.prisma.$executeRaw`
      UPDATE capture_refine_runs SET status = 'API', worker_kind = NULL, worker_nonce = NULL, worker_started_at = NULL, worker_lease_until = NULL,
        worker_failure_code = 'WORKER_LOST', updated_at = ${NOW_UTC}
      WHERE status = 'WORKER' AND worker_kind = 'APPLY' AND worker_tries >= ${REFINE_APPLY_MAX_TRIES}::int AND ${LOST}`;
    const rows = await this.prisma.$queryRaw<{ id: string; worker_kind: 'APPLY' | 'FINALISE'; worker_nonce: string }[]>`
      WITH lost AS (
        SELECT id FROM capture_refine_runs
        WHERE status = 'WORKER' AND ${LOST} AND deadline_at + interval '10 minutes' > ${NOW_UTC}
          AND worker_tries < (CASE WHEN worker_kind = 'APPLY' THEN ${REFINE_APPLY_MAX_TRIES}::int ELSE ${REFINE_FINALISE_MAX_TRIES}::int END)
        ORDER BY worker_enqueued_at LIMIT ${limit} FOR UPDATE SKIP LOCKED)
      UPDATE capture_refine_runs r SET worker_nonce = gen_random_uuid()::text, worker_tries = r.worker_tries + 1, worker_enqueued_at = NULL,
        worker_started_at = NULL, worker_lease_until = NULL, updated_at = ${NOW_UTC}
      FROM lost WHERE r.id = lost.id
      RETURNING r.id, r.worker_kind, r.worker_nonce`;
    const unenqueued = await this.prisma.$queryRaw<{ id: string; worker_kind: 'APPLY' | 'FINALISE'; worker_nonce: string }[]>`
      WITH due AS (
        SELECT id FROM capture_refine_runs
        WHERE status = 'WORKER' AND worker_enqueued_at IS NULL AND worker_started_at IS NULL
          AND updated_at < ${NOW_UTC} - (${REFINE_UNENQUEUED_GRACE_MINUTES}::int * interval '1 minute')
        ORDER BY updated_at LIMIT ${limit} FOR UPDATE SKIP LOCKED)
      UPDATE capture_refine_runs r SET updated_at = ${NOW_UTC} FROM due WHERE r.id = due.id
      RETURNING r.id, r.worker_kind, r.worker_nonce`;
    return [...rows, ...unenqueued].map((row) => ({ type: row.worker_kind === 'APPLY' ? 'refine-apply' : 'refine-finalise', runId: row.id, nonce: row.worker_nonce }));
  }

  /**
   * Other runs of the vendor that tried a call today (UTC; `first_call_at`, set before the call whatever its outcome, or a
   * stored INSPECT): rule 33 a's "refined scans per vendor per day".
   */
  async vendorRunsToday(vendorId: string, runId: string): Promise<number> {
    const [row] = await this.prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM capture_refine_runs r
      JOIN assets_3d c ON c.id = r.child_asset_id JOIN products p ON p.id = c.product_id
      WHERE p.vendor_id = ${vendorId} AND r.id <> ${runId}
        AND (r.first_call_at >= ${UTC_DAY_START}
          OR EXISTS (SELECT 1 FROM capture_refine_steps s WHERE s.run_id = r.id AND s.kind = 'INSPECT' AND s.created_at >= ${UTC_DAY_START}))`;
    return row?.n ?? 0;
  }

  /**
   * The admin's view of the run of an asset: the run that made this refined child, or for a root scan its newest run; with
   * its steps and the child's row (whose `before` manifest holds the root's views).
   */
  async forAsset(assetId: string): Promise<{ run: Record<string, unknown>; steps: RefineStep[]; child: { id: string; repairSourceAssetId: string | null; repairMetadata: unknown } } | null> {
    if (!(await this.tablesPresent())) return null;
    const [run] = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT r.id, r.root_asset_id, r.child_asset_id, r.status, r.mode, r.end_reason, r.root_sha256, r.base_sha256, r.accepted_sha256, r.final_sha256, r.step,
             r.apply_steps, r.steps_applied, r.spent_micro_usd, r.deadline_at, r.created_at, r.finished_at,
             c.repair_source_asset_id AS child_source_id, c.repair_metadata AS child_metadata
      FROM capture_refine_runs r JOIN assets_3d c ON c.id = r.child_asset_id
      WHERE r.child_asset_id = ${assetId} OR r.root_asset_id = ${assetId}
      ORDER BY r.created_at DESC, r.id DESC LIMIT 1`;
    if (!run) return null;
    const child = { id: String(run.child_asset_id), repairSourceAssetId: (run.child_source_id as string | null) ?? null, repairMetadata: run.child_metadata };
    return { run, steps: await this.steps(String(run.id)), child };
  }
}
