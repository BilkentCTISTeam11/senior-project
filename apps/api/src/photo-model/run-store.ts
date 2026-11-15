import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { photoModelOperationId, type PhotoModelTask } from './call-limits';
import { parseQuestions, sizeMismatchQuestion, type QuestionInput } from './correction';
import {
  budgetWaitOf, hasScoreKey, mayStartRound, mayStep, mayWaitForVendor, PHOTO_MODEL_CODE_PATTERN, PHOTO_MODEL_FIRST_STEP, PHOTO_MODEL_WORKER_MAX_TRIES,
  underDailyRunCaps, workerFailureEndsVersion,
  type PhotoModelCaps, type PhotoModelLayer, type PhotoModelProductUsage, type PhotoModelRoundOrigin, type PhotoModelRunStatus, type PhotoModelStep,
  type PhotoModelVersionStatus, type PhotoModelWorkerStep,
} from './run-state';
import { isGlbKeyOf, parseRenders, PHOTO_MODEL_RUN_ID, type PhotoModelRender } from './storage-keys';

/** A Prisma client or a transaction of one: every method that the photo-set seam calls takes the caller's transaction. */
export type PhotoModelDb = Pick<Prisma.TransactionClient, '$queryRaw' | '$executeRaw'>;

/** The runner's row lease in seconds (spec part 0): the longest call deadline (365 s) plus the storage time. Literal in the SQL below. */
export const PHOTO_MODEL_ROW_LEASE_SECONDS = 480;
/** A purge claim keeps other sweeps off the row for this long (as the evidence sweep). Literal in the SQL below. */
export const PHOTO_MODEL_PURGE_LEASE_SECONDS = 300;

/** A programming error of a caller (a step the state machine does not allow, JSON with a score key): thrown, never stored. */
export class PhotoModelStoreError extends Error {
  constructor(readonly code: 'STEP_NOT_ALLOWED' | 'SCORE_KEY' | 'CODE_INVALID' | 'INPUT_INVALID', detail: string) {
    super(`${code}: ${detail}`);
    this.name = 'PhotoModelStoreError';
  }
}

/** A run as the runner holds it after its claim. */
export interface ClaimedRun {
  id: string;
  productId: string | null;
  vendorId: string | null;
  evidenceId: string | null;
  scanAssetId: string | null;
  step: PhotoModelStep;
  /** Claims of this step since the last advance, this one included: 1 to 3. */
  attempts: number;
  leaseToken: string;
  round: { id: string; origin: PhotoModelRoundOrigin; layer: PhotoModelLayer | null; baseVersionId: string | null };
  /** Every paid call the round has started (`mayCall`). */
  roundTasks: string[];
  work: Record<string, unknown> | null;
  scanMeasure: Record<string, unknown> | null;
  /** The worker job of this step, when the row was waiting for one: tries 1 or 2; 0 when it was not. */
  worker: { tries: number; done: boolean; failureCode: string | null; deadlinePassed: boolean };
  promptVersion: string;
  operationId: string;
  purgeDueAt: Date;
  createdAt: Date;
}

/** A run as the projections read it. Never holds `work` (drafts and build reports stay inside the runner). */
export interface PhotoModelRunRow {
  id: string;
  productId: string | null;
  vendorId: string | null;
  evidenceId: string | null;
  scanAssetId: string | null;
  status: PhotoModelRunStatus;
  step: PhotoModelStep;
  failureCode: string | null;
  roundOrigin: PhotoModelRoundOrigin | null;
  roundLayer: PhotoModelLayer | null;
  roundsUsed: number;
  resumeAt: Date | null;
  purgeDueAt: Date;
  purgedAt: Date | null;
  createdAt: Date;
  finishedAt: Date | null;
}

/** A version without its draft, frame and build report: what a vendor or an admin projection may be built from. */
export interface PhotoModelVersionRow {
  id: string;
  runId: string;
  n: number;
  roundId: string;
  parentVersionId: string | null;
  origin: PhotoModelRoundOrigin;
  layer: PhotoModelLayer | null;
  status: PhotoModelVersionStatus;
  failureCode: string | null;
  checks: unknown;
  frameCount: number;
  glbKey: string | null;
  renders: unknown;
  assetId: string | null;
  acceptedAt: Date | null;
  acceptance: unknown;
  createdAt: Date;
  renderedAt: Date | null;
}

/** A whole version, for the runner only (the next round's base). */
export interface PhotoModelVersionFull extends PhotoModelVersionRow {
  draft: unknown;
  frame: unknown;
  buildReport: unknown;
  frameShas: string[];
  validation: unknown;
}

export interface NewVersion {
  draft: Record<string, unknown>;
  frame: Record<string, unknown> | null;
  buildReport: Record<string, unknown>;
  /** `[{ code, layer, status, params }]`. */
  checks: unknown[];
  /** The sha256 of every frame the version was built from, in set order (M7). */
  frameShas: string[];
  /** Questions of checks and of the model for this version: what does not parse is dropped, at most five are kept (D7). */
  questions?: unknown[];
  /** D1: how long the render job gets before it is sent once more. */
  renderDeadlineSeconds: number;
}

export type EnrolRunOutcome =
  | { kind: 'INSERTED'; id: string }
  /** The product or the vendor started its runs of this UTC day (3 and 10). */
  | { kind: 'DAY_CAPPED' }
  /** The product's spend is at its cap (D11). */
  | { kind: 'PRODUCT_CAPPED' }
  /** The product already has a live run. */
  | { kind: 'CONFLICT' }
  /** The set is not this product's live PRODUCT_PHOTOS set. */
  | { kind: 'NO_SET' };

interface RunDbRow {
  id: string; product_id: string | null; vendor_id: string | null; evidence_id: string | null; scan_asset_id: string | null;
  status: PhotoModelRunStatus; step: PhotoModelStep; failure_code: string | null; round_origin: PhotoModelRoundOrigin | null;
  round_layer: PhotoModelLayer | null; rounds_used: number; resume_at: Date | null; purge_due_at: Date; purged_at: Date | null;
  created_at: Date; finished_at: Date | null;
}
interface VersionDbRow {
  id: string; run_id: string; n: number; round_id: string; parent_version_id: string | null; origin: PhotoModelRoundOrigin; layer: PhotoModelLayer | null;
  status: PhotoModelVersionStatus; failure_code: string | null; checks: unknown; frame_count: number; glb_key: string | null; renders: unknown;
  asset_id: string | null; accepted_at: Date | null; acceptance: unknown; created_at: Date; rendered_at: Date | null;
}
interface VersionFullDbRow extends VersionDbRow { draft: unknown; frame: unknown; build_report: unknown; frame_shas: unknown; validation: unknown }

const RUN_COLUMNS = Prisma.sql`r.id, r.product_id, r.vendor_id, r.evidence_id, r.scan_asset_id, r.status, r.step, r.failure_code, r.round_origin, r.round_layer,
  r.rounds_used, r.resume_at, r.purge_due_at, r.purged_at, r.created_at, r.finished_at`;
/** No draft, frame or build report: they never leave the runner (D10). */
const VERSION_COLUMNS = Prisma.sql`v.id, v.run_id, v.n, v.round_id, v.parent_version_id, v.origin, v.layer, v.status, v.failure_code, v.checks,
  jsonb_array_length(v.frame_shas) AS frame_count, v.glb_key, v.renders, v.asset_id, v.accepted_at, v.acceptance, v.created_at, v.rendered_at`;

const runOf = (row: RunDbRow): PhotoModelRunRow => ({
  id: row.id, productId: row.product_id, vendorId: row.vendor_id, evidenceId: row.evidence_id, scanAssetId: row.scan_asset_id, status: row.status,
  step: row.step, failureCode: row.failure_code, roundOrigin: row.round_origin, roundLayer: row.round_layer, roundsUsed: row.rounds_used,
  resumeAt: row.resume_at, purgeDueAt: row.purge_due_at, purgedAt: row.purged_at, createdAt: row.created_at, finishedAt: row.finished_at,
});
const versionOf = (row: VersionDbRow): PhotoModelVersionRow => ({
  id: row.id, runId: row.run_id, n: row.n, roundId: row.round_id, parentVersionId: row.parent_version_id, origin: row.origin, layer: row.layer,
  status: row.status, failureCode: row.failure_code, checks: row.checks, frameCount: row.frame_count, glbKey: row.glb_key, renders: row.renders,
  assetId: row.asset_id, acceptedAt: row.accepted_at, acceptance: row.acceptance, createdAt: row.created_at, renderedAt: row.rendered_at,
});

/** The start of the current UTC day and of the next UTC month, as timestamptz (rows' times are written with `now()`). */
const UTC_DAY_START = Prisma.sql`(date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`;
const UTC_NEXT_MONTH_START = Prisma.sql`((date_trunc('month', now() AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC')`;
/**
 * now() cut to the millisecond, for a date that must be due at once: the columns are TIMESTAMP(3), and a plain now() can round
 * up to a moment the next statement has not reached yet.
 */
const NOW_MS = Prisma.sql`date_trunc('milliseconds', now())`;
/** Serialises enrolments across API processes, so two cannot both pass a daily cap on the same count. */
const ENROL_LOCK = Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended('photo-model:enrol', 0))`;

/** The live statuses (run-state.ts `PHOTO_MODEL_LIVE_STATUSES`), as the partial unique index spells them. */
export const LIVE_RUN = Prisma.sql`('PENDING', 'RUNNING', 'WAITING_WORKER', 'WAITING_VENDOR', 'WAITING_BUDGET', 'READY', 'ACCEPTED')`;
const ENDED_RUN = Prisma.sql`('FAILED', 'CANCELLED', 'EXPIRED')`;

/** Column lists that leave a row consistent with its CHECKs when it stops being RUNNING, working or waiting. */
const CLEAR_LEASE = Prisma.sql`lease_until = NULL, lease_token = NULL`;
const CLEAR_WORKER = Prisma.sql`worker_deadline_at = NULL, worker_tries = 0, worker_result_at = NULL, worker_failure_code = NULL`;
const CLEAR_ROUND = Prisma.sql`round_id = NULL, round_origin = NULL, round_layer = NULL, round_base_version_id = NULL, round_tasks = '[]'::jsonb, work = NULL`;
const CLEAR_WAITS = Prisma.sql`attempts = 0, next_attempt_at = NULL, resume_at = NULL`;

/**
 * Spec D8: a run's files are due for deletion. Expects `photo_model_runs r LEFT JOIN products p ON p.id = r.product_id LEFT
 * JOIN capture_evidence e ON e.id = r.evidence_id`. Due: its own date passed (the set's expiry at enrolment, or now() at a
 * cancel or a failed first round); its product, vendor or set gone; its product soft-deleted; or its set no longer live
 * (expired early by an approval, a withdrawal, a withdrawn consent or an admin, or already purged). Nothing has to tell
 * the run: every way a set ends moves `expires_at`, and this reads it.
 */
export const DUE_RUN = Prisma.sql`(
  r.purge_due_at <= now() OR r.product_id IS NULL OR r.vendor_id IS NULL OR r.evidence_id IS NULL
  OR p.deleted_at IS NOT NULL OR e.purged_at IS NOT NULL OR e.expires_at <= now())`;

const code = (value: string): string => {
  if (!PHOTO_MODEL_CODE_PATTERN.test(value)) throw new PhotoModelStoreError('CODE_INVALID', 'a code is an upper-case word of 2 to 64 characters');
  return value;
};
const json = (value: unknown, name: string): string => {
  if (hasScoreKey(value)) throw new PhotoModelStoreError('SCORE_KEY', `${name} holds a "score" key (plan rule 21)`);
  return JSON.stringify(value);
};
const seconds = (value: number): number => {
  if (!Number.isInteger(value) || value < 1 || value > 24 * 3600) throw new PhotoModelStoreError('INPUT_INVALID', 'a deadline is 1 second to 24 hours');
  return value;
};
const plain = (value: unknown): Record<string, unknown> | null => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/** The lease guard of every write after a claim: this runner still holds the row. */
const held = (run: Pick<ClaimedRun, 'id' | 'leaseToken'>): Prisma.Sql => Prisma.sql`id = ${run.id} AND lease_token = ${run.leaseToken} AND status = 'RUNNING' AND lease_until > now()`;

/**
 * OC-10a part 2b: every statement on `photo_model_runs` and `photo_model_versions`. Nothing here runs by itself: the runner
 * (part 7), the worker jobs (part 3c) and the routes (parts 7, 9, 10) call it.
 *
 * Each write after a claim is guarded by the row's id, its lease token, `status = 'RUNNING'` and a lease that has not
 * lapsed, so a runner that lost its lease changes nothing (and a paid answer is then discarded; the ledger keeps the spend).
 * The worker's writes carry no lease: they are guarded by the row's waiting status, its step and its try number, and write
 * once. What a step may do is decided by `run-state.ts`; a call that asks for something else throws `PhotoModelStoreError`.
 */
@Injectable()
export class PhotoModelRunStore {
  constructor(private readonly prisma: PrismaService) {}

  private inTransaction<T>(db: PhotoModelDb | undefined, work: (tx: PhotoModelDb) => Promise<T>): Promise<T> {
    return db ? work(db) : this.prisma.$transaction((tx) => work(tx));
  }

  // -------------------------------------------------------------------------------------------------------------- money

  /**
   * D11 / review B5: a product's use of its caps over ALL of its runs, ended ones included. Rounds are the rounds queued
   * (`rounds_used`); spend is read from the ledger, the sum of every `ai_calls` row whose operation is one of the product's
   * runs (`pm-<runId>`), so calls that failed, timed out or were aborted (booked at their worst case) count. What an
   * admin's reset forgave is taken off per run.
   */
  async productUsage(productId: string, db: PhotoModelDb = this.prisma): Promise<PhotoModelProductUsage> {
    const [row] = await db.$queryRaw<{ rounds: number; spent: string }[]>`
      SELECT COALESCE(sum(r.rounds_used - r.rounds_forgiven), 0)::int AS rounds,
             COALESCE(sum(GREATEST(COALESCE(c.cost, 0) - r.spend_forgiven_micro_usd, 0)), 0)::bigint::text AS spent
      FROM photo_model_runs r
      LEFT JOIN LATERAL (SELECT sum(a.cost_micro_usd) AS cost FROM ai_calls a WHERE a.operation_id = r.operation_id) c ON true
      WHERE r.product_id = ${productId}`;
    return { roundsUsed: row?.rounds ?? 0, spentMicroUsd: BigInt(row?.spent ?? '0') };
  }

  /** One run's booked spend in the ledger, in micro USD (for the admin; never shown to a vendor). */
  async runSpend(runId: string, db: PhotoModelDb = this.prisma): Promise<bigint> {
    const [row] = await db.$queryRaw<{ spent: string }[]>`
      SELECT COALESCE(sum(a.cost_micro_usd), 0)::bigint::text AS spent FROM ai_calls a WHERE a.operation_id = ${photoModelOperationId(runId)}`;
    return BigInt(row?.spent ?? '0');
  }

  /**
   * D11 "an admin may reset it": the product's rounds and spend start at zero again. Each run keeps what it used and
   * records what was forgiven (its rounds, and its ledger sum at this moment), so the ledger is never touched and a call
   * booked after the reset counts again. Returns the number of runs changed.
   */
  resetProductCaps(productId: string, db: PhotoModelDb = this.prisma): Promise<number> {
    return db.$executeRaw`
      UPDATE photo_model_runs r SET rounds_forgiven = r.rounds_used,
        spend_forgiven_micro_usd = COALESCE((SELECT sum(a.cost_micro_usd) FROM ai_calls a WHERE a.operation_id = r.operation_id), 0)::bigint
      WHERE r.product_id = ${productId}`;
  }

  // ---------------------------------------------------------------------------------------------------------- enrolment

  /**
   * Starts a run (the "build my model" button): one PENDING row with its first round, under the enrolment lock, after
   *  - the day's caps (3 new runs per product, 10 per vendor, per UTC day; every run counts, whatever became of it),
   *  - the product's spend cap (`mayStartRound`; the first model counts in USD only).
   * The row is inserted only for the product's live PRODUCT_PHOTOS set and takes that set's expiry as its purge date. The
   * partial unique index refuses a second live run of the product (CONFLICT). Whether the switch is on, the consent
   * version, the slots and the size are the caller's to check (part 7). Runs in the caller's transaction when given one.
   */
  enrol(
    input: { productId: string; vendorId: string; evidenceId: string; startedById: string; scanAssetId: string | null; promptVersion: string; caps: PhotoModelCaps },
    db?: PhotoModelDb,
  ): Promise<EnrolRunOutcome> {
    return this.inTransaction(db, async (tx) => {
      await tx.$executeRaw(ENROL_LOCK);
      const [today] = await tx.$queryRaw<{ vendor: number; product: number }[]>`
        SELECT count(*)::int AS vendor, count(*) FILTER (WHERE product_id = ${input.productId})::int AS product
        FROM photo_model_runs WHERE vendor_id = ${input.vendorId} AND created_at >= ${UTC_DAY_START}`;
      if (!underDailyRunCaps({ vendor: today?.vendor ?? 0, product: today?.product ?? 0 })) return { kind: 'DAY_CAPPED' } as const;
      if (!mayStartRound('FIRST', await this.productUsage(input.productId, tx), input.caps).ok) return { kind: 'PRODUCT_CAPPED' } as const;

      const id = randomUUID();
      const inserted = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO photo_model_runs (id, product_id, vendor_id, evidence_id, started_by_id, scan_asset_id, status, step, prompt_version, operation_id,
          round_id, round_origin, purge_due_at, created_at)
        SELECT ${id}, e.product_id, e.vendor_id, e.id, ${input.startedById}, ${input.scanAssetId}, 'PENDING', ${PHOTO_MODEL_FIRST_STEP}, ${input.promptVersion},
          ${photoModelOperationId(id)}, ${randomUUID()}, 'FIRST', e.expires_at, now()
        FROM capture_evidence e
        WHERE e.id = ${input.evidenceId} AND e.product_id = ${input.productId} AND e.vendor_id = ${input.vendorId} AND e.purpose = 'PRODUCT_PHOTOS'
          AND e.purged_at IS NULL AND e.expires_at > now()
        ON CONFLICT DO NOTHING
        RETURNING id`;
      if (inserted.length === 1) return { kind: 'INSERTED', id } as const;
      const live = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM photo_model_runs WHERE product_id = ${input.productId} AND status IN ${LIVE_RUN} LIMIT 1`;
      return live.length > 0 ? ({ kind: 'CONFLICT' } as const) : ({ kind: 'NO_SET' } as const);
    });
  }

  // -------------------------------------------------------------------------------------------------------------- claim

  /**
   * The claim, one statement: the oldest run that is due gets the row lease (480 s), a new token and `attempts + 1` before
   * anything is read or spent. Due is one of:
   *  - PENDING, and its next attempt (if any) has come;
   *  - RUNNING under a lapsed lease (its process died; the step is done again, `round_tasks` says what was already paid);
   *  - WAITING_WORKER, and the worker wrote (a result or a failure code) or the deadline passed (review B4);
   *  - WAITING_BUDGET, and its date has come.
   * WAITING_VENDOR, READY and ACCEPTED are never claimed: they wait for a person. A row that used its three claims of the
   * step is left to `failInterrupted`. FOR UPDATE SKIP LOCKED keeps two runners apart; the outer guard repeats the lease.
   */
  async claim(): Promise<ClaimedRun | null> {
    const token = randomUUID();
    const [row] = await this.prisma.$queryRaw<{
      id: string; product_id: string | null; vendor_id: string | null; evidence_id: string | null; scan_asset_id: string | null; step: PhotoModelStep;
      attempts: number; round_id: string; round_origin: PhotoModelRoundOrigin; round_layer: PhotoModelLayer | null; round_base_version_id: string | null;
      round_tasks: unknown; work: unknown; scan_measure: unknown; worker_tries: number; worker_done: boolean; worker_failure_code: string | null;
      deadline_passed: boolean | null; prompt_version: string; operation_id: string; purge_due_at: Date; created_at: Date;
    }[]>`
      UPDATE photo_model_runs SET status = 'RUNNING', lease_until = now() + interval '480 seconds', lease_token = ${token}, attempts = attempts + 1,
        next_attempt_at = NULL, resume_at = NULL
      WHERE (lease_until IS NULL OR lease_until < now()) AND id IN (
        SELECT id FROM photo_model_runs
        WHERE attempts < 3 AND (
          (status = 'PENDING' AND (next_attempt_at IS NULL OR next_attempt_at <= now()))
          OR (status = 'RUNNING' AND lease_until < now())
          OR (status = 'WAITING_WORKER' AND (worker_result_at IS NOT NULL OR worker_deadline_at <= now()))
          OR (status = 'WAITING_BUDGET' AND resume_at <= now()))
        ORDER BY created_at, id
        LIMIT 1
        FOR UPDATE SKIP LOCKED)
      RETURNING id, product_id, vendor_id, evidence_id, scan_asset_id, step, attempts, round_id, round_origin, round_layer, round_base_version_id,
        round_tasks, work, scan_measure, worker_tries, (worker_result_at IS NOT NULL) AS worker_done, worker_failure_code,
        (worker_deadline_at <= now()) AS deadline_passed, prompt_version, operation_id, purge_due_at, created_at`;
    if (!row) return null;
    return {
      id: row.id, productId: row.product_id, vendorId: row.vendor_id, evidenceId: row.evidence_id, scanAssetId: row.scan_asset_id, step: row.step,
      attempts: row.attempts, leaseToken: token,
      round: { id: row.round_id, origin: row.round_origin, layer: row.round_layer, baseVersionId: row.round_base_version_id },
      roundTasks: Array.isArray(row.round_tasks) ? row.round_tasks.filter((task): task is string => typeof task === 'string') : [],
      work: plain(row.work), scanMeasure: plain(row.scan_measure),
      worker: { tries: row.worker_tries, done: row.worker_done === true, failureCode: row.worker_failure_code, deadlinePassed: row.deadline_passed === true },
      promptVersion: row.prompt_version, operationId: row.operation_id, purgeDueAt: row.purge_due_at, createdAt: row.created_at,
    };
  }

  /** Renews the row lease (480 s from now) while it is still held; false when it was lost. */
  async renew(run: ClaimedRun): Promise<boolean> {
    return (await this.prisma.$executeRaw`UPDATE photo_model_runs SET lease_until = now() + interval '480 seconds' WHERE ${held(run)}`) === 1;
  }

  /**
   * Moves the held run to its next step and renews the lease. `work` replaces the round's working state when given (null
   * clears it); left out, it stays. The step must be one `mayStep` allows from the claimed step; the claim's step count
   * starts again. READY is not a step to advance to (`finishRound`), nor are the worker steps and the size question
   * (`waitForWorker`, `recordVersion`, `waitForVendor`). False when the lease was lost.
   */
  async advance(run: ClaimedRun, to: PhotoModelStep, work?: Record<string, unknown> | null): Promise<boolean> {
    if (to === 'READY' || to === 'RENDER' || to === 'SIZE_QUESTION' || !mayStep(run.round, run.step, to)) {
      throw new PhotoModelStoreError('STEP_NOT_ALLOWED', `${run.step} -> ${to} for a ${run.round.origin} round`);
    }
    const workSql = work === undefined ? Prisma.empty : Prisma.sql`, work = ${work === null ? null : json(work, 'work')}::jsonb`;
    const count = await this.prisma.$executeRaw`
      UPDATE photo_model_runs SET step = ${to}, attempts = 0, lease_until = now() + interval '480 seconds'${workSql} WHERE ${held(run)}`;
    return count === 1;
  }

  /** Keeps the round's working state without changing the step (a paid answer is stored before the next thing can fail). */
  async saveWork(run: ClaimedRun, work: Record<string, unknown>): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE photo_model_runs SET work = ${json(work, 'work')}::jsonb, lease_until = now() + interval '480 seconds' WHERE ${held(run)}`;
    return count === 1;
  }

  /**
   * Records that the round starts a paid call, BEFORE it is sent, and renews the lease: a call that dies with its process is
   * still counted (review B5.3). The caller asks `mayCall` first; the database refuses an eleventh entry. Returns the new
   * list, or null when the lease was lost (the call must then not be sent).
   */
  async noteCall(run: ClaimedRun, task: PhotoModelTask): Promise<string[] | null> {
    const count = await this.prisma.$executeRaw`
      UPDATE photo_model_runs SET round_tasks = round_tasks || to_jsonb(${task}::text), lease_until = now() + interval '480 seconds'
      WHERE ${held(run)} AND jsonb_array_length(round_tasks) < 10`;
    return count === 1 ? [...run.roundTasks, task] : null;
  }

  // ------------------------------------------------------------------------------------------------------------- worker

  /**
   * Review B4: the held run starts to wait for a worker job of `step` (`photo-model-scan` at SCAN_MEASURE; the render waits
   * through `recordVersion`). It gets try 1 and a deadline, loses its lease, and is claimed again when the worker has
   * written or the deadline has passed. The caller enqueues `pm-scan-<runId>-1` after this returns true; a refused enqueue
   * needs nothing more (the deadline passes and `enqueueAgain` counts it as a try).
   */
  async waitForWorker(run: ClaimedRun, step: 'SCAN_MEASURE', deadlineSeconds: number): Promise<boolean> {
    if (run.step !== step && !mayStep(run.round, run.step, step)) throw new PhotoModelStoreError('STEP_NOT_ALLOWED', `${run.step} -> ${step}`);
    const count = await this.prisma.$executeRaw`
      UPDATE photo_model_runs SET status = 'WAITING_WORKER', step = ${step}, worker_tries = 1, worker_result_at = NULL, worker_failure_code = NULL,
        worker_deadline_at = now() + (${seconds(deadlineSeconds)}::int * interval '1 second'), ${CLEAR_LEASE}, ${CLEAR_WAITS}
      WHERE ${held(run)}`;
    return count === 1;
  }

  /**
   * D1: the deadline passed without a result (or the job reported a failure that may be tried again), and a try is left: the
   * held run waits again with `worker_tries + 1` and a new deadline. Returns the new try number for the job id
   * (`pm-scan-<runId>-<try>`, `pm-render-<versionId>-<try>`), or null when no try is left or the lease was lost. A result
   * of the earlier try that arrives late no longer matches the try number and writes nothing.
   */
  async enqueueAgain(run: ClaimedRun, deadlineSeconds: number): Promise<number | null> {
    const rows = await this.prisma.$queryRaw<{ worker_tries: number }[]>`
      UPDATE photo_model_runs SET status = 'WAITING_WORKER', worker_tries = worker_tries + 1, worker_result_at = NULL, worker_failure_code = NULL,
        worker_deadline_at = now() + (${seconds(deadlineSeconds)}::int * interval '1 second'), ${CLEAR_LEASE}, ${CLEAR_WAITS}
      WHERE ${held(run)} AND step IN ('SCAN_MEASURE', 'RENDER') AND worker_tries BETWEEN 1 AND ${PHOTO_MODEL_WORKER_MAX_TRIES - 1}::int
      RETURNING worker_tries`;
    return rows[0]?.worker_tries ?? null;
  }

  /**
   * The scan job's one write (D1): the measure, or a failure code, onto the waiting run of its own try. A late or doubled
   * delivery, a run that was cancelled or re-enqueued meanwhile, changes nothing and returns false. Part 3c runs this
   * statement from the worker (the payload carries the run id only; the worker reads the scan's key from the row).
   */
  async recordScanResult(input: { runId: string; tries: number } & ({ measure: Record<string, unknown> } | { failureCode: string })): Promise<boolean> {
    const measure = 'measure' in input ? json(input.measure, 'scanMeasure') : null;
    const failure = 'failureCode' in input ? code(input.failureCode) : null;
    const count = await this.prisma.$executeRaw`
      UPDATE photo_model_runs SET scan_measure = ${measure}::jsonb, worker_failure_code = ${failure}, worker_result_at = now()
      WHERE id = ${input.runId} AND status = 'WAITING_WORKER' AND step = 'SCAN_MEASURE' AND worker_tries = ${input.tries}::int AND worker_result_at IS NULL`;
    return count === 1;
  }

  /**
   * The render job's one write (D1, review M8), in one statement: onto the version while it is RENDERING and onto its run
   * while that waits at RENDER with this try number.
   *  - A result: the version becomes READY with its normalised GLB key, its six renders and the validation report. The key
   *    and the renders must lie under this run and version (`storage-keys.ts`; the database checks the GLB key again).
   *  - A failure code: the run learns it. The version is ended (FAILED) only when the code is the model's fault
   *    (`workerFailureEndsVersion`: RENDER_FAILED, VALIDATION); after BLENDER_UNAVAILABLE it stays RENDERING, so the
   *    runner may send the job once more.
   * A late or doubled delivery changes nothing and returns false: the worker must then delete what it stored.
   */
  async recordRenderResult(
    input: { versionId: string; runId: string; n: number; tries: number }
      & ({ glbKey: string; renders: PhotoModelRender[]; validation: Record<string, unknown> } | { failureCode: string; validation?: Record<string, unknown> }),
  ): Promise<boolean> {
    const validation = input.validation === undefined ? null : json(input.validation, 'validation');
    let status: PhotoModelVersionStatus;
    let failure: string | null = null;
    let glbKey: string | null = null;
    let renders: string | null = null;
    if ('failureCode' in input) {
      failure = code(input.failureCode);
      status = workerFailureEndsVersion(failure) ? 'FAILED' : 'RENDERING';
    } else {
      const parsed = parseRenders(input.renders, input);
      if (!parsed || !isGlbKeyOf(input.glbKey, input)) throw new PhotoModelStoreError('INPUT_INVALID', 'the GLB key and the six renders must lie under this run and version');
      status = 'READY';
      glbKey = input.glbKey;
      renders = JSON.stringify(parsed);
    }
    const [row] = await this.prisma.$queryRaw<{ written: number }[]>`
      WITH run AS (
        UPDATE photo_model_runs r SET worker_result_at = now(), worker_failure_code = ${failure}
        FROM photo_model_versions v
        WHERE v.id = ${input.versionId} AND v.run_id = ${input.runId} AND v.n = ${input.n}::int AND v.status = 'RENDERING' AND v.round_id = r.round_id
          AND r.id = v.run_id AND r.status = 'WAITING_WORKER' AND r.step = 'RENDER' AND r.worker_tries = ${input.tries}::int AND r.worker_result_at IS NULL
        RETURNING r.id),
      version AS (
        UPDATE photo_model_versions v SET status = ${status}, failure_code = ${status === 'FAILED' ? failure : null}, glb_key = ${glbKey}, renders = ${renders}::jsonb,
          validation = ${validation}::jsonb, rendered_at = now()
        FROM run
        WHERE v.id = ${input.versionId} AND v.run_id = run.id AND v.status = 'RENDERING' AND ${status}::text <> 'RENDERING'
        RETURNING v.id)
      SELECT (SELECT count(*) FROM run)::int AS written, (SELECT count(*) FROM version)::int AS ended`;
    return row?.written === 1;
  }

  // ----------------------------------------------------------------------------------------------------------- versions

  /**
   * Creates the round's version (the API's one write of it, review M8) and makes the run wait for its render, in one
   * transaction: the version takes the next `n` of its run and the round's origin, layer and base version from the run's
   * own row; its questions are stored with it (at most five); the run goes to WAITING_WORKER at RENDER with try 1 and a
   * deadline. The caller has written `build.glb` (`photoModelBuildKey`) before, and enqueues `pm-render-<versionId>-1`
   * after. Null when the lease was lost; a round makes one version (unique `round_id`).
   */
  async recordVersion(run: ClaimedRun, input: NewVersion): Promise<{ id: string; n: number } | null> {
    if (!mayStep(run.round, run.step, 'RENDER')) throw new PhotoModelStoreError('STEP_NOT_ALLOWED', `${run.step} -> RENDER`);
    if (input.frameShas.length < 3 || input.frameShas.length > 12 || !input.frameShas.every((sha) => /^[0-9a-f]{64}$/.test(sha))) {
      throw new PhotoModelStoreError('INPUT_INVALID', 'frameShas is the sha256 of 3 to 12 frames');
    }
    const questions = parseQuestions(input.questions ?? []).filter((question) => question.code !== 'SIZE_MISMATCH');
    const id = randomUUID();
    const deadline = seconds(input.renderDeadlineSeconds);
    return this.prisma.$transaction(async (tx) => {
      const [version] = await tx.$queryRaw<{ id: string; n: number }[]>`
        INSERT INTO photo_model_versions (id, run_id, n, round_id, parent_version_id, origin, layer, draft, frame, build_report, checks, frame_shas, status, created_at)
        SELECT ${id}, r.id, COALESCE((SELECT max(v.n) FROM photo_model_versions v WHERE v.run_id = r.id), 0) + 1, r.round_id, r.round_base_version_id,
          r.round_origin, r.round_layer, ${json(input.draft, 'draft')}::jsonb, ${input.frame === null ? null : json(input.frame, 'frame')}::jsonb,
          ${json(input.buildReport, 'buildReport')}::jsonb, ${json(input.checks, 'checks')}::jsonb, ${JSON.stringify(input.frameShas)}::jsonb, 'RENDERING', now()
        FROM photo_model_runs r
        WHERE r.id = ${run.id} AND r.lease_token = ${run.leaseToken} AND r.status = 'RUNNING' AND r.lease_until > now()
        RETURNING id, n`;
      if (!version) return null;
      await insertQuestions(tx, run.id, version.id, questions);
      await tx.$executeRaw`
        UPDATE photo_model_runs SET status = 'WAITING_WORKER', step = 'RENDER', worker_tries = 1, worker_result_at = NULL, worker_failure_code = NULL,
          worker_deadline_at = now() + (${deadline}::int * interval '1 second'), work = NULL, ${CLEAR_LEASE}, ${CLEAR_WAITS}
        WHERE id = ${run.id} AND lease_token = ${run.leaseToken} AND status = 'RUNNING'`;
      return version;
    });
  }

  /**
   * The round is done: the held run, back from its render with the round's version READY, becomes READY without a round,
   * and the open questions of earlier versions are closed (the new version carries its own). Returns the version's id, or
   * null when the lease was lost or the version is not rendered.
   */
  async finishRound(run: ClaimedRun): Promise<string | null> {
    const [row] = await this.prisma.$queryRaw<{ version_id: string }[]>`
      WITH done AS (
        UPDATE photo_model_runs r SET status = 'READY', step = 'READY', failure_code = NULL, ${CLEAR_LEASE}, ${CLEAR_WORKER}, ${CLEAR_ROUND}, ${CLEAR_WAITS}
        FROM photo_model_versions v
        WHERE r.id = ${run.id} AND r.lease_token = ${run.leaseToken} AND r.status = 'RUNNING' AND r.lease_until > now() AND r.step = 'RENDER'
          AND v.run_id = r.id AND v.round_id = r.round_id AND v.status = 'READY'
        RETURNING r.id, v.id AS version_id),
      closed AS (
        UPDATE photo_model_questions q SET status = 'CLOSED' FROM done
        WHERE q.run_id = done.id AND q.status = 'OPEN' AND q.version_id IS DISTINCT FROM done.version_id
        RETURNING q.id)
      SELECT version_id FROM done`;
    return row?.version_id ?? null;
  }

  // ------------------------------------------------------------------------------------------------------------- waits

  /**
   * Back to PENDING without the lease, next attempt after `afterMs`, with the fault's code. `countAttempt: false` gives the
   * claim's attempt back (busy, rate limited: nothing was billed); never below zero (an advance has set the count to zero).
   */
  async release(run: ClaimedRun, change: { afterMs: number; countAttempt: boolean; code: string }): Promise<boolean> {
    const after = Math.max(1, Math.ceil(change.afterMs / 1000));
    const count = await this.prisma.$executeRaw`
      UPDATE photo_model_runs SET status = 'PENDING', attempts = GREATEST(attempts - ${change.countAttempt ? 0 : 1}::int, 0), ${CLEAR_LEASE},
        next_attempt_at = now() + (${after}::int * interval '1 second'), failure_code = ${code(change.code)}
      WHERE ${held(run)}`;
    return count === 1;
  }

  /**
   * D11 / review B5.6: a ceiling would be crossed. The run waits as WAITING_BUDGET and the claim's attempt is given back.
   * How long follows `budgetWaitOf`: the vendor's own month (`VENDOR_BUDGET`) until the start of the next UTC month, computed
   * by the database; the capture, build or app ceiling for six hours, then the runner looks again (as the judge does). The
   * vendor is shown `resumeAt`, never an amount.
   */
  async waitForBudget(run: ClaimedRun, budgetCode: string): Promise<boolean> {
    const wait = budgetWaitOf(code(budgetCode));
    const until = wait.until === 'NEXT_UTC_MONTH' ? UTC_NEXT_MONTH_START : Prisma.sql`now() + (${Math.ceil(wait.afterMs / 1000)}::int * interval '1 second')`;
    const count = await this.prisma.$executeRaw`
      UPDATE photo_model_runs SET status = 'WAITING_BUDGET', attempts = GREATEST(attempts - 1, 0), ${CLEAR_LEASE}, next_attempt_at = NULL,
        resume_at = ${until}, failure_code = ${budgetCode}
      WHERE ${held(run)}`;
    return count === 1;
  }

  /**
   * D4, the one waiting rule: the scan's size does not fit the declared one, so the held run stops before DRAFT and asks.
   * One transaction: the run becomes WAITING_VENDOR at SIZE_QUESTION and the SIZE_MISMATCH question is stored (`params`:
   * the two sizes). Nothing else may put a run in WAITING_VENDOR (`mayWaitForVendor`, and the database CHECK).
   */
  async waitForVendor(run: ClaimedRun, params: Record<string, unknown>): Promise<boolean> {
    const to: PhotoModelStep = 'SIZE_QUESTION';
    if (!mayWaitForVendor(to) || !mayStep(run.round, run.step, to)) throw new PhotoModelStoreError('STEP_NOT_ALLOWED', `${run.step} -> ${to}`);
    const question = sizeMismatchQuestion(JSON.parse(json(params, 'params')) as Record<string, unknown>);
    return this.prisma.$transaction(async (tx) => {
      const count = await tx.$executeRaw`
        UPDATE photo_model_runs SET status = 'WAITING_VENDOR', step = ${to}, ${CLEAR_LEASE}, ${CLEAR_WORKER}, ${CLEAR_WAITS} WHERE ${held(run)}`;
      if (count !== 1) return false;
      await insertQuestions(tx, run.id, null, [question]);
      return true;
    });
  }

  /**
   * The vendor answered the size question: the question is ANSWERED and the run is PENDING at DRAFT again, in one
   * transaction. `answer` is `{ choice }` of `SIZE_MISMATCH_OPTIONS`, parsed by the caller, who also changes the product's
   * size through the product's own update when the choice asks for it (D4). False when the run is not waiting.
   */
  answerSizeQuestion(input: { runId: string; answer: { choice: string }; answeredById: string }, db?: PhotoModelDb): Promise<boolean> {
    return this.inTransaction(db, async (tx) => {
      const waiting = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM photo_model_runs WHERE id = ${input.runId} AND status = 'WAITING_VENDOR' FOR UPDATE`;
      if (waiting.length === 0) return false;
      const answered = await tx.$executeRaw`
        UPDATE photo_model_questions SET status = 'ANSWERED', answer = ${JSON.stringify({ choice: input.answer.choice })}::jsonb, answered_at = now(),
          answered_by_id = ${input.answeredById}
        WHERE run_id = ${input.runId} AND code = 'SIZE_MISMATCH' AND status = 'OPEN'`;
      if (answered !== 1) return false;
      await tx.$executeRaw`UPDATE photo_model_runs SET status = 'PENDING', step = 'DRAFT', ${CLEAR_WAITS} WHERE id = ${input.runId} AND status = 'WAITING_VENDOR'`;
      return true;
    });
  }

  // --------------------------------------------------------------------------------------------------------------- ends

  /**
   * The held run's round failed (`FAIL_ROUND` of run-state.ts). Where the run goes follows `roundFailureTarget`: READY when
   * it has a rendered version (the round is dropped, its rounds stay counted, the code is kept on the row), else FAILED,
   * and a FAILED run's files become due for the purge now. A version of the round that is still RENDERING is ended
   * (FAILED) with the same code. False when the lease was lost.
   */
  async failRound(run: ClaimedRun, failureCode: string): Promise<boolean> {
    return (await this.failRounds(Prisma.sql`r.id = ${run.id} AND r.lease_token = ${run.leaseToken} AND r.status = 'RUNNING' AND r.lease_until > now()`, failureCode)) === 1;
  }

  /**
   * A run that used its three claims of one step and is not held fails its round as INTERRUPTED: RUNNING under a lapsed
   * lease (its process died each time), or PENDING after its last counted release. The claim never takes such a row.
   */
  failInterrupted(): Promise<number> {
    return this.failRounds(Prisma.sql`r.attempts >= 3 AND ((r.status = 'RUNNING' AND r.lease_until < now()) OR r.status = 'PENDING')`, 'INTERRUPTED');
  }

  private failRounds(guard: Prisma.Sql, failureCode: string): Promise<number> {
    return this.prisma.$executeRaw`
      WITH target AS (
        SELECT r.id, CASE WHEN EXISTS (SELECT 1 FROM photo_model_versions v WHERE v.run_id = r.id AND v.status = 'READY') THEN 'READY' ELSE 'FAILED' END AS status
        FROM photo_model_runs r WHERE ${guard} FOR UPDATE OF r),
      versions AS (
        UPDATE photo_model_versions v SET status = 'FAILED', failure_code = ${code(failureCode)}, rendered_at = now()
        FROM target WHERE v.run_id = target.id AND v.status = 'RENDERING'
        RETURNING v.id)
      UPDATE photo_model_runs r SET status = target.status, step = CASE WHEN target.status = 'READY' THEN 'READY' ELSE r.step END,
        failure_code = ${failureCode}, finished_at = CASE WHEN target.status = 'FAILED' THEN now() END,
        purge_due_at = CASE WHEN target.status = 'FAILED' THEN LEAST(r.purge_due_at, ${NOW_MS}) ELSE r.purge_due_at END,
        ${CLEAR_LEASE}, ${CLEAR_WORKER}, ${CLEAR_ROUND}, ${CLEAR_WAITS}
      FROM target WHERE r.id = target.id`;
  }

  /**
   * Cancels live runs: by id, or every live run built from a photo set (replacing the set, D2). The run is CANCELLED with
   * the code, loses its lease and its round (a runner that still holds it changes nothing afterwards), its files become
   * due for the purge now, a version still RENDERING is ended and its open questions are closed. Returns the cancelled
   * runs' ids. Runs in the caller's transaction when given one (the seam's `beforeReplace`).
   */
  async cancel(target: { runId: string } | { evidenceId: string }, endCode: string, db: PhotoModelDb = this.prisma): Promise<string[]> {
    const which = 'runId' in target ? Prisma.sql`r.id = ${target.runId}` : Prisma.sql`r.evidence_id = ${target.evidenceId}`;
    const rows = await db.$queryRaw<{ id: string }[]>`
      WITH cancelled AS (
        UPDATE photo_model_runs r SET status = 'CANCELLED', failure_code = ${code(endCode)}, finished_at = now(), purge_due_at = LEAST(r.purge_due_at, ${NOW_MS}),
          ${CLEAR_LEASE}, ${CLEAR_WORKER}, ${CLEAR_ROUND}, ${CLEAR_WAITS}
        WHERE ${which} AND r.status IN ${LIVE_RUN}
        RETURNING r.id),
      versions AS (
        UPDATE photo_model_versions v SET status = 'FAILED', failure_code = 'RUN_ENDED', rendered_at = now()
        FROM cancelled WHERE v.run_id = cancelled.id AND v.status = 'RENDERING'
        RETURNING v.id),
      questions AS (
        UPDATE photo_model_questions q SET status = 'CLOSED' FROM cancelled WHERE q.run_id = cancelled.id AND q.status = 'OPEN'
        RETURNING q.id)
      SELECT id FROM cancelled`;
    return rows.map((row) => row.id);
  }

  // -------------------------------------------------------------------------------------------------------------- purge

  /**
   * Spec D8, the purge's claim (as the evidence sweep's): up to `limit` runs whose files still exist and are due
   * (`DUE_RUN`), oldest attempt first, FOR UPDATE SKIP LOCKED. In the same statement a live run is ended as EXPIRED with
   * the reason it became due (PRODUCT_GONE, VENDOR_GONE, EVIDENCE_GONE, PURGE_DUE), before any file is deleted, so the
   * runner and the worker write nothing more to it; FAILED and CANCELLED runs keep their status. A run under a live runner
   * lease is left for the next sweep (at most 480 s): its process may be writing a file right now. The caller deletes
   * everything under `photoModelRunPrefix(id)` outside any transaction, then calls `markPurged`.
   */
  claimPurge(limit: number): Promise<{ id: string }[]> {
    return this.prisma.$queryRaw<{ id: string }[]>`
      WITH due AS (
        SELECT r.id, CASE WHEN r.product_id IS NULL OR p.deleted_at IS NOT NULL THEN 'PRODUCT_GONE' WHEN r.vendor_id IS NULL THEN 'VENDOR_GONE'
                          WHEN r.evidence_id IS NULL OR e.purged_at IS NOT NULL OR e.expires_at <= now() THEN 'EVIDENCE_GONE' ELSE 'PURGE_DUE' END AS reason
        FROM photo_model_runs r
        LEFT JOIN products p ON p.id = r.product_id
        LEFT JOIN capture_evidence e ON e.id = r.evidence_id
        WHERE r.purged_at IS NULL AND (r.purge_lease_until IS NULL OR r.purge_lease_until < now()) AND (r.lease_until IS NULL OR r.lease_until < now())
          AND ${DUE_RUN}
        ORDER BY r.purge_attempt_at ASC NULLS FIRST, r.purge_due_at ASC, r.id
        LIMIT ${limit}
        FOR UPDATE OF r SKIP LOCKED),
      claimed AS (
        UPDATE photo_model_runs r SET purge_lease_until = now() + interval '300 seconds', purge_attempt_at = clock_timestamp(),
          status = CASE WHEN r.status IN ${LIVE_RUN} THEN 'EXPIRED' ELSE r.status END,
          failure_code = CASE WHEN r.status IN ${LIVE_RUN} THEN due.reason ELSE r.failure_code END,
          finished_at = COALESCE(r.finished_at, now()), ${CLEAR_LEASE}, ${CLEAR_WORKER}, ${CLEAR_ROUND}, ${CLEAR_WAITS}
        FROM due WHERE r.id = due.id
        RETURNING r.id),
      versions AS (
        UPDATE photo_model_versions v SET status = 'FAILED', failure_code = 'RUN_ENDED', rendered_at = now()
        FROM claimed WHERE v.run_id = claimed.id AND v.status = 'RENDERING'
        RETURNING v.id),
      questions AS (
        UPDATE photo_model_questions q SET status = 'CLOSED' FROM claimed WHERE q.run_id = claimed.id AND q.status = 'OPEN'
        RETURNING q.id)
      SELECT id FROM claimed`;
  }

  /**
   * The run's files are gone. A run that still has its product keeps its row (texts, check results and the caps' counters
   * stay; `purged_at` says the keys of its versions point at nothing). A run whose product is gone is deleted with its
   * versions, corrections and questions: nothing is left that it belongs to. Returns what happened, or null when the row
   * was not an ended, unpurged run.
   */
  markPurged(runId: string): Promise<'KEPT' | 'DELETED' | null> {
    return this.prisma.$transaction(async (tx) => {
      const deleted = await tx.$executeRaw`
        DELETE FROM photo_model_runs WHERE id = ${runId} AND purged_at IS NULL AND status IN ${ENDED_RUN} AND product_id IS NULL`;
      if (deleted === 1) return 'DELETED' as const;
      const kept = await tx.$executeRaw`
        UPDATE photo_model_runs SET purged_at = now(), purge_lease_until = NULL WHERE id = ${runId} AND purged_at IS NULL AND status IN ${ENDED_RUN}`;
      return kept === 1 ? ('KEPT' as const) : null;
    });
  }

  /** The status page's figure: runs whose files are more than a day past their deletion time (as the evidence sweep counts). */
  async purgeOverdueCount(): Promise<number> {
    const [row] = await this.prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM photo_model_runs WHERE purged_at IS NULL AND purge_due_at < now() - interval '1 day'`;
    return row?.n ?? 0;
  }

  // -------------------------------------------------------------------------------------------------------------- reads

  /** The product's live run, or null. `forUpdate` locks the row for the caller's transaction (the seam, a queued round). */
  async liveRunOfProduct(productId: string, db: PhotoModelDb = this.prisma, forUpdate = false): Promise<PhotoModelRunRow | null> {
    const [row] = await db.$queryRaw<RunDbRow[]>`
      SELECT ${RUN_COLUMNS} FROM photo_model_runs r WHERE r.product_id = ${productId} AND r.status IN ${LIVE_RUN} ${forUpdate ? Prisma.sql`FOR UPDATE` : Prisma.empty}`;
    return row ? runOf(row) : null;
  }

  /** The live run built from this photo set, or null (the seam: replace and append ask by the set). */
  async liveRunOfEvidence(evidenceId: string, db: PhotoModelDb = this.prisma, forUpdate = false): Promise<PhotoModelRunRow | null> {
    const [row] = await db.$queryRaw<RunDbRow[]>`
      SELECT ${RUN_COLUMNS} FROM photo_model_runs r WHERE r.evidence_id = ${evidenceId} AND r.status IN ${LIVE_RUN}
      ORDER BY r.created_at DESC LIMIT 1 ${forUpdate ? Prisma.sql`FOR UPDATE` : Prisma.empty}`;
    return row ? runOf(row) : null;
  }

  /** Review M8: whether an asset made from a version of this run waits for an admin (a second accept and a replaced set are refused meanwhile). */
  async hasAssetInReview(runId: string, db: PhotoModelDb = this.prisma): Promise<boolean> {
    const rows = await db.$queryRaw<{ id: string }[]>`
      SELECT v.id FROM photo_model_versions v JOIN assets_3d a ON a.id = v.asset_id WHERE v.run_id = ${runId} AND a.status = 'ADMIN_REVIEW' LIMIT 1`;
    return rows.length > 0;
  }

  /** For the vendor: the newest run of one of the vendor's products (its live run when it has one), or null. */
  async latestRunForVendor(vendorId: string, productId: string): Promise<PhotoModelRunRow | null> {
    const [row] = await this.prisma.$queryRaw<RunDbRow[]>`
      SELECT ${RUN_COLUMNS} FROM photo_model_runs r WHERE r.vendor_id = ${vendorId} AND r.product_id = ${productId}
      ORDER BY r.created_at DESC, r.id DESC LIMIT 1`;
    return row ? runOf(row) : null;
  }

  /** The versions of a run, newest first (by `n`; nothing else orders versions). No draft, frame or build report. */
  async versionsOfRun(runId: string, db: PhotoModelDb = this.prisma): Promise<PhotoModelVersionRow[]> {
    const rows = await db.$queryRaw<VersionDbRow[]>`SELECT ${VERSION_COLUMNS} FROM photo_model_versions v WHERE v.run_id = ${runId} ORDER BY v.n DESC`;
    return rows.map(versionOf);
  }

  /** The versions of a product over all of its runs, newest run first and newest version first within a run. */
  async versionsOfProduct(productId: string, limit: number): Promise<PhotoModelVersionRow[]> {
    const rows = await this.prisma.$queryRaw<VersionDbRow[]>`
      SELECT ${VERSION_COLUMNS} FROM photo_model_runs r JOIN photo_model_versions v ON v.run_id = r.id
      WHERE r.product_id = ${productId}
      ORDER BY r.created_at DESC, r.id DESC, v.n DESC
      LIMIT ${limit}`;
    return rows.map(versionOf);
  }

  /** A whole version of a run, for the runner (the base of the next round): its draft, frame, build report and frame hashes. */
  async versionForRunner(runId: string, versionId: string): Promise<PhotoModelVersionFull | null> {
    const [row] = await this.prisma.$queryRaw<VersionFullDbRow[]>`
      SELECT ${VERSION_COLUMNS}, v.draft, v.frame, v.build_report, v.frame_shas, v.validation
      FROM photo_model_versions v WHERE v.id = ${versionId} AND v.run_id = ${runId}`;
    if (!row) return null;
    return {
      ...versionOf(row), draft: row.draft, frame: row.frame, buildReport: row.build_report, validation: row.validation,
      frameShas: Array.isArray(row.frame_shas) ? row.frame_shas.filter((sha): sha is string => typeof sha === 'string') : [],
    };
  }

  /**
   * For the admin (owner answer 3): the run behind an asset, only when that asset was made by accepting one of its
   * versions. An admin never reaches a run nobody accepted. Returns the run and the accepted version's id, or null.
   */
  async runOfAcceptedAsset(assetId: string): Promise<{ run: PhotoModelRunRow; versionId: string } | null> {
    const [row] = await this.prisma.$queryRaw<(RunDbRow & { version_id: string })[]>`
      SELECT ${RUN_COLUMNS}, v.id AS version_id FROM photo_model_versions v JOIN photo_model_runs r ON r.id = v.run_id WHERE v.asset_id = ${assetId}`;
    return row ? { run: runOf(row), versionId: row.version_id } : null;
  }

  /** For the admin: accepted versions, newest accept first, as a keyset page (`before` is the last row's `acceptedAt`). */
  async acceptedVersions(limit: number, before: Date | null = null): Promise<PhotoModelVersionRow[]> {
    const rows = await this.prisma.$queryRaw<VersionDbRow[]>`
      SELECT ${VERSION_COLUMNS} FROM photo_model_versions v
      WHERE v.accepted_at IS NOT NULL ${before === null ? Prisma.empty : Prisma.sql`AND v.accepted_at < ${before}`}
      ORDER BY v.accepted_at DESC, v.id DESC
      LIMIT ${limit}`;
    return rows.map(versionOf);
  }
}

/**
 * Inserts the questions of one version (or the size question, `versionId` null) at positions 0, 1, … The unique index on
 * (version_id, position) and the CHECK on position keep a version at five. Shared by both stores.
 */
export async function insertQuestions(db: PhotoModelDb, runId: string, versionId: string | null, questions: readonly QuestionInput[]): Promise<void> {
  if (!PHOTO_MODEL_RUN_ID.test(runId)) throw new PhotoModelStoreError('INPUT_INVALID', 'the run id must be a UUID');
  for (const [position, question] of questions.entries()) {
    await db.$executeRaw`
      INSERT INTO photo_model_questions (id, run_id, version_id, position, source, code, params, kind, options, photo_index, text, status, created_at)
      VALUES (${randomUUID()}, ${runId}, ${versionId}, ${position}::int, ${question.source}, ${question.code}, ${json(question.params, 'params')}::jsonb,
        ${question.kind}, ${JSON.stringify(question.options)}::jsonb, ${question.photoIndex}::int, ${question.text}, 'OPEN', now())`;
  }
}

/** The worker steps a claimed run can come back from, for callers that switch on it. */
export const isWorkerStep = (step: PhotoModelStep): step is PhotoModelWorkerStep => step === 'SCAN_MEASURE' || step === 'RENDER';
