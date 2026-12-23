import { Inject, Injectable, Optional } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { photoModelOperationId, type PhotoModelTask } from './call-limits';
import {
  PHOTO_MODEL_CHARGE, photoModelChargeKey, photoModelRoundCost, PhotoModelCreditsExhausted, type PhotoModelCharge,
} from './charge';
import { AI_CAPTURE_BUILD_FEATURES } from '../ai/ai.types';
import { parseQuestions, sizeMismatchQuestion, type QuestionInput } from './correction';
import {
  budgetWaitOf, hasScoreKey, mayAgentCall, mayRetryUnderCap, mayStartRound, mayStep, mayWaitForVendor, PHOTO_MODEL_CODE_PATTERN, PHOTO_MODEL_UNBILLED_ROW_MICRO_USD,
  PHOTO_MODEL_FIRST_STEP, PHOTO_MODEL_ROUND_CALLS_MAX, PHOTO_MODEL_ROUND_TASKS, PHOTO_MODEL_TASK_MAX_STARTS, PHOTO_MODEL_VENDOR_DAILY_FAILURES, PHOTO_MODEL_WORKER_MAX_TRIES,
  roundReserveMicroUsd, underDailyRunCaps, workerFailureEndsVersion,
  type PhotoModelCaps, type PhotoModelEngine, type PhotoModelLayer, type PhotoModelProductUsage, type PhotoModelRound, type PhotoModelRoundKind, type PhotoModelRoundOrigin,
  type PhotoModelRunStatus, type PhotoModelStep, type PhotoModelVersionStatus, type PhotoModelWorkerStep,
} from './run-state';
import { isGlbKeyOf, parseRenders, PHOTO_MODEL_RUN_ID, PHOTO_MODEL_SCULPT_MAX_BUILD, type PhotoModelRender } from './storage-keys';

/** A Prisma client or a transaction of one: every method that the photo-set seam calls takes the caller's transaction. */
export type PhotoModelDb = Pick<Prisma.TransactionClient, '$queryRaw' | '$executeRaw'>;

/** The runner's row lease in seconds (spec part 0): the longest call deadline (365 s) plus the storage time. Literal in the SQL below. */
export const PHOTO_MODEL_ROW_LEASE_SECONDS = 480;
/** A purge claim keeps other sweeps off the row for this long (as the evidence sweep). Literal in the SQL below. */
export const PHOTO_MODEL_PURGE_LEASE_SECONDS = 300;
/**
 * Review B1: how long an ended run's files are left alone before the purge deletes them. A worker job or a runner may still
 * be writing when a run is cancelled, fails or expires; this is longer than the longest of them: a render job's whole
 * deadline (1500 s since part 3c, `PHOTO_MODEL_WORKER_DEADLINE_SECONDS.render` of `@keyif/jobs/photo-model`: one repair job
 * in front in the queue, then Blender's limit of 480 s and the runner link's margin of 120 s; the job stops itself at its
 * deadline), the runner's row lease (480 s), and an upload. A caller that passes its own number to `claimPurge` must keep
 * it above the render deadline: `claimPurge` refuses a smaller one.
 */
export const PHOTO_MODEL_PURGE_GRACE_SECONDS = 30 * 60;
/**
 * A render job's deadline in seconds, the same number as `PHOTO_MODEL_WORKER_DEADLINE_SECONDS.render` of
 * `@keyif/jobs/photo-model` (a worker test compares the two, and that the default grace is above it with a margin). Until
 * the deadline a job may still upload, so no purge may run with a grace below it.
 */
export const PHOTO_MODEL_RENDER_DEADLINE_SECONDS = 1500;

/** A programming error of a caller (a step the state machine does not allow, JSON with a score key): thrown, never stored. */
export class PhotoModelStoreError extends Error {
  constructor(readonly code: 'STEP_NOT_ALLOWED' | 'SCORE_KEY' | 'CODE_INVALID' | 'INPUT_INVALID' | 'INVARIANT', detail: string) {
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
  /** OC-17: the run's engine, as the row holds it. Every step and every count below is read with it. */
  engine: PhotoModelEngine;
  /** Claims of this step since the last advance, this one included: 1 to 3. */
  attempts: number;
  leaseToken: string;
  round: { id: string; origin: PhotoModelRoundOrigin; layer: PhotoModelLayer | null; baseVersionId: string | null };
  /** Every paid call the round has started (`mayCall`). Always empty on a DETAILED round. */
  roundTasks: string[];
  /** OC-17: the paid calls a DETAILED round has started (`noteAgentCall`), as the claim read it; 0 on FAST. */
  roundCalls: number;
  work: Record<string, unknown> | null;
  scanMeasure: Record<string, unknown> | null;
  /** The worker job of this step, when the row was waiting for one: tries 1 or 2; 0 when it was not. */
  worker: { tries: number; done: boolean; failureCode: string | null; deadlinePassed: boolean };
  promptVersion: string;
  operationId: string;
  purgeDueAt: Date;
  createdAt: Date;
  /** OC-21 B: the vendor's material hint given at the start (at most 200 characters); null without one. A hand-built row may leave it out. */
  materialHint?: string | null;
  /**
   * OC-17 (spec §5.4): the moment of this claim on the DATABASE's clock (`now()` of the claim's statement, cut to the
   * millisecond). The DETAILED runner stores the PREPARE claim's as `work.roundStartedAt`, so that the round's ledger sum
   * (`roundSpend`: `ai_calls.created_at >= roundStartedAt`) compares the database's clock with itself, never the API's.
   */
  claimedAt: Date;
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
  /** OC-17: the run's engine. The store always sets it; a row built by hand without it reads FAST. */
  engine?: PhotoModelEngine;
  /** OC-21 B: the vendor's material hint given at the start; null without one (a row built by hand may leave it out). */
  materialHint?: string | null;
  failureCode: string | null;
  roundOrigin: PhotoModelRoundOrigin | null;
  roundLayer: PhotoModelLayer | null;
  /** The round under way (part 9: the vendor's history shows it as working); null when none is. */
  roundId: string | null;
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
  /** OC-17: the engine that made the version. The store always sets it; a row built by hand without it reads FAST. */
  engine?: PhotoModelEngine;
  status: PhotoModelVersionStatus;
  failureCode: string | null;
  checks: unknown;
  frameCount: number;
  glbKey: string | null;
  renders: unknown;
  assetId: string | null;
  acceptedAt: Date | null;
  /** Part 10: who accepted (null once the account is deleted); for the admin only, never in a vendor projection. */
  acceptedById?: string | null;
  acceptance: unknown;
  createdAt: Date;
  renderedAt: Date | null;
  /** The run's files were purged: `glbKey` and the keys in `renders` point at nothing and must not be offered. */
  filesPurged: boolean;
  /**
   * Review of part 8: the one closed value of the version's frame record a projection may read: PARTS when a FRAME correction
   * ran as a parts correction (`frame.ranAs`), else null. The record itself never leaves the runner.
   */
  frameRanAs?: 'PARTS' | null;
  /**
   * OC-17 part A5 review (3): a DETAILED revision ended by a forced finish (no "changed" list) with more than one part that
   * differs from its base (`build_report.revision.unnamedDrift`). Admin only; never in a vendor projection.
   */
  unnamedDrift?: true;
}

/** A whole version, for the runner only (the next round's base). */
export interface PhotoModelVersionFull extends PhotoModelVersionRow {
  /** OC-17: the forma script of a DETAILED version; null for FAST. */
  script: string | null;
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
  /**
   * OC-17: the forma script the version's GLB was made from: required for a DETAILED run (at most 256 KiB as UTF-8, the
   * column's CHECK) and refused for a FAST one. The version's engine is the run's, read from the row.
   */
  script?: string | null;
}

/**
 * OC-17 (spec §3, §5.6b): what `waitForWorker` is told about a build: its number in the round (1 to 64) and the round's
 * working state to store with the wait. The store adds `lastBuild = { build, waitMs, tries }` to that state itself.
 */
export interface SculptWait {
  build: number;
  work: Record<string, unknown>;
  /** The transcript the wait was decided from (`WorkGuard`): the wait starts only while the row still holds it. */
  expect?: WorkGuard;
}

/**
 * OC-17 (spec §5.3, "Commit"): the compare-and-set of a DETAILED round's transcript. A write that carries it changes the
 * row only while `work.seq` and `work.transcriptSha` are still the ones the writer read (and, with `check`, the reviewer
 * conversation's own two under `work.check`; `check: null` means "no reviewer conversation is under way"). The review
 * bucket has no conditional put, so this, with the lease guard, is what makes a transcript seq write-once: of two claims
 * that wrote an object for the same seq, one commits and the other changes nothing (its object is an orphan nobody reads).
 */
export interface WorkGuard {
  seq: number;
  transcriptSha: string | null;
  check?: { seq: number; transcriptSha: string | null } | null;
}

const workGuard = (expect: WorkGuard | undefined): Prisma.Sql => {
  if (!expect) return Prisma.empty;
  const main = Prisma.sql` AND (work ->> 'seq') IS NOT DISTINCT FROM ${String(expect.seq)}::text AND (work ->> 'transcriptSha') IS NOT DISTINCT FROM ${expect.transcriptSha}::text`;
  if (expect.check === undefined) return main;
  return Prisma.sql`${main} AND (work #>> '{check,seq}') IS NOT DISTINCT FROM ${expect.check === null ? null : String(expect.check.seq)}::text
    AND (work #>> '{check,transcriptSha}') IS NOT DISTINCT FROM ${expect.check === null ? null : expect.check.transcriptSha}::text`;
};

/** OC-17: the largest forma script a version stores, in bytes of UTF-8 (the CHECK of `photo_model_versions.script`). */
export const PHOTO_MODEL_SCRIPT_MAX_BYTES = 262_144;

/** OC-36: why a vendor's new rounds wait until the next UTC day. */
export type VendorDayPause = 'FAILURES' | 'SPEND';

export type EnrolRunOutcome =
  | { kind: 'INSERTED'; id: string }
  /** The product or the vendor started its runs of this UTC day (3 and 10). */
  | { kind: 'DAY_CAPPED' }
  /** OC-36 (`vendorDayPause`): the vendor's failed rounds or cost of this UTC day; nothing was charged. */
  | { kind: 'DAY_PAUSED'; reason: VendorDayPause }
  /** The product's spend is at its cap (D11). */
  | { kind: 'PRODUCT_CAPPED' }
  /** The product already has a live run. */
  | { kind: 'CONFLICT' }
  /** The set is not this product's live PRODUCT_PHOTOS set. */
  | { kind: 'NO_SET' }
  /** The product is not this vendor's, or is deleted. */
  | { kind: 'NO_PRODUCT' }
  /** The scan named is not an asset of this product. */
  | { kind: 'SCAN_INVALID' }
  /** OC-17 B4: the first round could not be paid (only from enrol's own transaction; nothing was written). */
  | { kind: 'CREDITS_EXHAUSTED'; credits: number };

export interface RunDbRow {
  id: string; product_id: string | null; vendor_id: string | null; evidence_id: string | null; scan_asset_id: string | null;
  status: PhotoModelRunStatus; step: PhotoModelStep; engine?: string | null; material_hint?: string | null; failure_code: string | null; round_origin: PhotoModelRoundOrigin | null;
  round_layer: PhotoModelLayer | null; round_id: string | null; rounds_used: number; resume_at: Date | null; purge_due_at: Date; purged_at: Date | null;
  created_at: Date; finished_at: Date | null;
}
export interface VersionDbRow {
  id: string; run_id: string; n: number; round_id: string; parent_version_id: string | null; origin: PhotoModelRoundOrigin; layer: PhotoModelLayer | null;
  status: PhotoModelVersionStatus; failure_code: string | null; checks: unknown; frame_count: number; glb_key: string | null; renders: unknown;
  asset_id: string | null; accepted_at: Date | null; accepted_by_id: string | null; acceptance: unknown; created_at: Date; rendered_at: Date | null; files_purged: boolean;
  frame_ran_as: string | null; engine?: string | null; unnamed_drift?: string | null;
}
interface VersionFullDbRow extends VersionDbRow { draft: unknown; frame: unknown; build_report: unknown; frame_shas: unknown; validation: unknown; script?: string | null }

export const RUN_COLUMNS = Prisma.sql`r.id, r.product_id, r.vendor_id, r.evidence_id, r.scan_asset_id, r.status, r.step, r.engine, r.material_hint, r.failure_code, r.round_origin, r.round_layer,
  r.round_id, r.rounds_used, r.resume_at, r.purge_due_at, r.purged_at, r.created_at, r.finished_at`;
/** No draft, frame or build report: they never leave the runner (D10). Expects `photo_model_versions v JOIN photo_model_runs r ON r.id = v.run_id`. */
export const VERSION_COLUMNS = Prisma.sql`v.id, v.run_id, v.n, v.round_id, v.parent_version_id, v.origin, v.layer, v.status, v.failure_code, v.checks,
  jsonb_array_length(v.frame_shas) AS frame_count, v.glb_key, v.renders, v.asset_id, v.accepted_at, v.accepted_by_id, v.acceptance, v.created_at, v.rendered_at,
  (r.purged_at IS NOT NULL) AS files_purged, (v.frame ->> 'ranAs') AS frame_ran_as, v.engine,
  (v.build_report -> 'revision' ->> 'unnamedDrift') AS unnamed_drift`;
/** OC-17: the engine of a row; anything but DETAILED (a row read without the column, a fake) is FAST. */
const engineOf = (value: unknown): PhotoModelEngine => (value === 'DETAILED' ? 'DETAILED' : 'FAST');

export const runOf = (row: RunDbRow): PhotoModelRunRow => ({
  id: row.id, productId: row.product_id, vendorId: row.vendor_id, evidenceId: row.evidence_id, scanAssetId: row.scan_asset_id, status: row.status,
  step: row.step, engine: engineOf(row.engine), materialHint: row.material_hint ?? null, failureCode: row.failure_code, roundOrigin: row.round_origin, roundLayer: row.round_layer, roundId: row.round_id ?? null, roundsUsed: row.rounds_used,
  resumeAt: row.resume_at, purgeDueAt: row.purge_due_at, purgedAt: row.purged_at, createdAt: row.created_at, finishedAt: row.finished_at,
});
export const versionOf = (row: VersionDbRow): PhotoModelVersionRow => ({
  id: row.id, runId: row.run_id, n: row.n, roundId: row.round_id, parentVersionId: row.parent_version_id, origin: row.origin, layer: row.layer,
  status: row.status, failureCode: row.failure_code, checks: row.checks, frameCount: row.frame_count, glbKey: row.glb_key, renders: row.renders,
  assetId: row.asset_id, acceptedAt: row.accepted_at, acceptedById: row.accepted_by_id ?? null, acceptance: row.acceptance, createdAt: row.created_at, renderedAt: row.rendered_at,
  filesPurged: row.files_purged === true, frameRanAs: row.frame_ran_as === 'PARTS' ? 'PARTS' : null, engine: engineOf(row.engine),
  ...(row.unnamed_drift === 'true' ? { unnamedDrift: true as const } : {}),
});

/** The start of the current UTC day and of the next UTC month, as timestamptz (rows' times are written with `now()`). */
const UTC_DAY_START = Prisma.sql`(date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`;
const UTC_NEXT_MONTH_START = Prisma.sql`((date_trunc('month', now() AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC')`;
/**
 * now() cut to the millisecond, for a date that must be due at once: the columns are TIMESTAMP(3), and a plain now() can round
 * up to a moment the next statement has not reached yet.
 */
const NOW_MS = Prisma.sql`date_trunc('milliseconds', now())`;
/**
 * What one ledger row adds to a product's spend: its cost, and nothing for a row without one (an answer that was not
 * billed; see `PHOTO_MODEL_UNBILLED_ROW_MICRO_USD`). Expects `ai_calls a`.
 */
const LEDGER_COST = Prisma.sql`COALESCE(a.cost_micro_usd, ${PHOTO_MODEL_UNBILLED_ROW_MICRO_USD.toString()}::bigint)`;
/** Serialises enrolments across API processes, so two cannot both pass a daily cap on the same count. */
const ENROL_LOCK = Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended('photo-model:enrol', 0))`;

/** The live statuses (run-state.ts `PHOTO_MODEL_LIVE_STATUSES`), as the partial unique index spells them. */
export const LIVE_RUN = Prisma.sql`('PENDING', 'RUNNING', 'WAITING_WORKER', 'WAITING_VENDOR', 'WAITING_BUDGET', 'READY', 'ACCEPTED')`;
const ENDED_RUN = Prisma.sql`('FAILED', 'CANCELLED', 'EXPIRED')`;
/**
 * Part 10: an accepted asset still on its way to an admin's decision: `process-asset` works on it, or it waits in review.
 * What `hasAssetInReview` and the ACCEPTED rule of `failRounds` read.
 */
export const ASSET_ON_ITS_WAY = Prisma.sql`('PENDING', 'CONVERTING', 'VALIDATING', 'ADMIN_REVIEW')`;

/** Column lists that leave a row consistent with its CHECKs when it stops being RUNNING, working or waiting. */
const CLEAR_LEASE = Prisma.sql`lease_until = NULL, lease_token = NULL`;
const CLEAR_WORKER = Prisma.sql`worker_deadline_at = NULL, worker_tries = 0, worker_result_at = NULL, worker_failure_code = NULL`;
const CLEAR_ROUND = Prisma.sql`round_id = NULL, round_origin = NULL, round_layer = NULL, round_base_version_id = NULL, round_tasks = '[]'::jsonb, round_calls = 0, work = NULL`;
const CLEAR_WAITS = Prisma.sql`attempts = 0, next_attempt_at = NULL, resume_at = NULL`;
/** A wait's deadline in whole milliseconds, as the row holds it: what the wait's nonce is made of (`waitNonce`). */
const WAIT_MS = Prisma.sql`(EXTRACT(EPOCH FROM worker_deadline_at) * 1000)::bigint AS wait_ms`;
/**
 * The nonce of one wait for a worker job: the wait's deadline in milliseconds, in base 36 (lower-case letters and digits,
 * `PHOTO_MODEL_WAIT_NONCE` of `@keyif/jobs/photo-model`). It goes into the scan job's payload and id.
 */
export const waitNonce = (waitMs: bigint | number | string): string => BigInt(waitMs).toString(36);
/**
 * OC-17 (spec §5.6b): the wait's deadline in whole milliseconds, back from its nonce: the `waitMs` of a sculpt job's
 * payload (`photoModelSculptJobSchema` wants `wait === waitMs.toString(36)`), which the worker's writes match against
 * `worker_deadline_at`. Null for a text that is not a nonce.
 */
export function waitMsOf(wait: string): number | null {
  if (!/^[0-9a-z]{1,16}$/.test(wait)) return null;
  const ms = parseInt(wait, 36);
  return Number.isSafeInteger(ms) && ms > 0 && ms.toString(36) === wait ? ms : null;
}

/**
 * Spec D8: a live run's files are due for deletion, so the run is to be ended (`endDueRuns`). Expects `photo_model_runs r LEFT JOIN products p ON p.id = r.product_id LEFT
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
const tasksOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((task): task is string => typeof task === 'string') : []);
const plain = (value: unknown): Record<string, unknown> | null => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/** OC-17: the round as `mayStep` reads it: with the run's engine, so neither engine can take a step of the other. */
const roundOf = (run: Pick<ClaimedRun, 'round' | 'engine'>): PhotoModelRound => ({ origin: run.round.origin, layer: run.round.layer, engine: run.engine });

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
  constructor(
    private readonly prisma: PrismaService,
    /**
     * OC-17 B4: the credits port (spec §4), required: a module that provides the store without binding
     * `PHOTO_MODEL_CHARGE` fails at boot (Nest cannot resolve it), so nothing runs uncharged by accident. `ScanCreditsCharge`
     * in `PhotoModelModule` (OC-36); tests pass one explicitly.
     */
    @Inject(PHOTO_MODEL_CHARGE) readonly charge: PhotoModelCharge,
    /** OC-37 §6: only for `vendorMail`; a store built by hand without it writes no notice. */
    @Optional() private readonly config?: AppConfigService,
  ) {}

  /** OC-37 §6: whether the end of a round is written down for the vendor's mail. */
  private get notices(): boolean {
    return this.config?.photoModel?.vendorMail === true;
  }

  private inTransaction<T>(db: PhotoModelDb | undefined, work: (tx: PhotoModelDb) => Promise<T>): Promise<T> {
    return db ? work(db) : this.prisma.$transaction((tx) => work(tx));
  }

  // -------------------------------------------------------------------------------------------------------------- money

  /**
   * D11 / review B5: a product's use of its caps over ALL of its runs, ended ones included. Rounds are the rounds queued
   * (`rounds_used`); spend is read from the ledger, the sum of every `ai_calls` row whose operation is one of the product's
   * runs (`pm-<runId>`), so calls that failed, timed out or were aborted (booked at their worst case) count. A row
   * without a cost is an answer that was not billed and adds nothing (`PHOTO_MODEL_UNBILLED_ROW_MICRO_USD`). What an
   * admin's reset forgave is taken off per run.
   */
  async productUsage(productId: string, db: PhotoModelDb = this.prisma): Promise<PhotoModelProductUsage> {
    const [row] = await db.$queryRaw<{ rounds: number; spent: string }[]>`
      SELECT COALESCE(sum(r.rounds_used - r.rounds_forgiven), 0)::int AS rounds,
             COALESCE(sum(GREATEST(COALESCE(c.cost, 0) - r.spend_forgiven_micro_usd, 0)), 0)::bigint::text AS spent
      FROM photo_model_runs r
      LEFT JOIN LATERAL (SELECT sum(${LEDGER_COST}) AS cost FROM ai_calls a WHERE a.operation_id = r.operation_id) c ON true
      WHERE r.product_id = ${productId}`;
    return { roundsUsed: row?.rounds ?? 0, spentMicroUsd: BigInt(row?.spent ?? '0') };
  }

  /** One run's spend as the ledger holds it, in micro USD (for the admin; never shown to a vendor). */
  async runSpend(runId: string, db: PhotoModelDb = this.prisma): Promise<bigint> {
    const [row] = await db.$queryRaw<{ spent: string }[]>`
      SELECT COALESCE(sum(a.cost_micro_usd), 0)::bigint::text AS spent FROM ai_calls a WHERE a.operation_id = ${photoModelOperationId(runId)}`;
    return BigInt(row?.spent ?? '0');
  }

  /**
   * D11 "an admin may reset it": the product's rounds and spend start at zero again. Each run keeps what it used and
   * records what was forgiven (its rounds, and its ledger sum at this moment, counted as `productUsage` counts it), so
   * the ledger is never touched and a call booked after the reset counts again. Returns the number of runs changed.
   */
  resetProductCaps(productId: string, db: PhotoModelDb = this.prisma): Promise<number> {
    return db.$executeRaw`
      UPDATE photo_model_runs r SET rounds_forgiven = r.rounds_used,
        spend_forgiven_micro_usd = COALESCE((SELECT sum(${LEDGER_COST}) FROM ai_calls a WHERE a.operation_id = r.operation_id), 0)::bigint
      WHERE r.product_id = ${productId}`;
  }

  // ---------------------------------------------------------------------------------------------------------- enrolment

  /**
   * Starts a run (the "build my model" button): one PENDING row with its first round. In this order, in one transaction
   * (the caller's when given one):
   *  1. THE PRODUCT LOCK (`SELECT … FROM products … FOR UPDATE`, the lock of `lockObjectProduct`), taken here so that the
   *     order is always product lock, then enrolment lock. A caller that passes its own transaction must not hold the
   *     enrolment lock or a run's row before it calls this; holding the product lock already is fine. The product must be
   *     the vendor's and not deleted (NO_PRODUCT).
   *  2. the enrolment lock (one advisory lock for all enrolments, so two cannot pass a day cap on the same count);
   *  3. a live run of the product whose files are already due (its set ended) is ended first, so it cannot refuse the new one;
   *  4. the day's caps (3 new runs per product, 10 per vendor, per UTC day; every run counts, whatever became of it) and
   *     the product's spend cap (`mayStartRound`; the first model counts in USD only);
   *  5. the scan, when one is named, must be an asset of this product (SCAN_INVALID);
   *  6. the insert, only for the product's live PRODUCT_PHOTOS set, with that set's expiry as the run's purge date. The
   *     partial unique index refuses a second live run of the product (CONFLICT).
   *  7. OC-17 B4: the first round is charged (`photoModelRoundCost`: FAST 10, DETAILED 20) under the key
   *     `pm-<runId>-<roundId>`, after the insert, so a refused start is never charged. EXHAUSTED rolls the transaction back:
   *     in the caller's transaction `PhotoModelCreditsExhausted` is thrown (the caller maps it to 403
   *     VENDOR_SCAN_CREDITS_EXHAUSTED); in its own, the outcome is CREDITS_EXHAUSTED with nothing written.
   * Whether the switch is on, the consent version, the slots and the size are the caller's to check (part 7).
   */
  async enrol(
    input: {
      productId: string; vendorId: string; evidenceId: string; startedById: string; scanAssetId: string | null; promptVersion: string; caps: PhotoModelCaps;
      /** OC-17: the run's engine; left out, FAST. The spend cap holds back the engine's own reserve (`mayStartRound`). */
      engine?: PhotoModelEngine;
      /** OC-21 B: the vendor's material hint (`parseStartPhotoModelBody`: at most 200 characters); left out, none. */
      materialHint?: string | null;
    },
    db?: PhotoModelDb,
  ): Promise<EnrolRunOutcome> {
    const engine: PhotoModelEngine = input.engine ?? 'FAST';
    const cost = photoModelRoundCost({ origin: 'FIRST', engine });
    try {
      return await this.inTransaction(db, (tx) => this.enrolIn(tx, input, engine, cost));
    } catch (error) {
      if (db === undefined && error instanceof PhotoModelCreditsExhausted) return { kind: 'CREDITS_EXHAUSTED', credits: error.credits };
      throw error;
    }
  }

  private async enrolIn(
    tx: PhotoModelDb, input: Parameters<PhotoModelRunStore['enrol']>[0], engine: PhotoModelEngine, cost: ReturnType<typeof photoModelRoundCost>,
  ): Promise<EnrolRunOutcome> {
    const product = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM products WHERE id = ${input.productId} AND vendor_id = ${input.vendorId} AND deleted_at IS NULL FOR UPDATE`;
    if (product.length === 0) return { kind: 'NO_PRODUCT' } as const;
    await tx.$executeRaw(ENROL_LOCK);
    await endDueRuns(tx, Prisma.sql`r.product_id = ${input.productId}`, null, this.charge);
    const [today] = await tx.$queryRaw<{ vendor: number; product: number }[]>`
      SELECT count(*)::int AS vendor, count(*) FILTER (WHERE product_id = ${input.productId})::int AS product
      FROM photo_model_runs WHERE vendor_id = ${input.vendorId} AND created_at >= ${UTC_DAY_START}`;
    if (!underDailyRunCaps({ vendor: today?.vendor ?? 0, product: today?.product ?? 0 })) return { kind: 'DAY_CAPPED' } as const;
    if (!mayStartRound('FIRST', await this.productUsage(input.productId, tx), input.caps, engine).ok) return { kind: 'PRODUCT_CAPPED' } as const;
    const pause = await this.vendorDayPause(input.vendorId, input.caps, roundReserveMicroUsd(engine), tx);
    if (pause) return { kind: 'DAY_PAUSED', reason: pause } as const;
    if (input.scanAssetId !== null) {
      const scan = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM assets_3d WHERE id = ${input.scanAssetId} AND product_id = ${input.productId}`;
      if (scan.length === 0) return { kind: 'SCAN_INVALID' } as const;
    }

    const id = randomUUID();
    const roundId = randomUUID();
    const inserted = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO photo_model_runs (id, product_id, vendor_id, evidence_id, started_by_id, scan_asset_id, status, step, engine, prompt_version, operation_id,
        round_id, round_origin, purge_due_at, created_at, material_hint)
      SELECT ${id}, e.product_id, e.vendor_id, e.id, ${input.startedById}, ${input.scanAssetId}, 'PENDING', ${PHOTO_MODEL_FIRST_STEP}, ${engine}, ${input.promptVersion},
        ${photoModelOperationId(id)}, ${roundId}, 'FIRST', e.expires_at, now(), ${input.materialHint ?? null}
      FROM capture_evidence e
      WHERE e.id = ${input.evidenceId} AND e.product_id = ${input.productId} AND e.vendor_id = ${input.vendorId} AND e.purpose = 'PRODUCT_PHOTOS'
        AND e.purged_at IS NULL AND e.expires_at > now()
      ON CONFLICT DO NOTHING
      RETURNING id`;
    if (inserted.length === 1) {
      if (cost && (await this.charge.charge(input.vendorId, { ...cost, operationKey: photoModelChargeKey(id, roundId) }, tx)) !== 'OK') {
        throw new PhotoModelCreditsExhausted(cost.credits);
      }
      return { kind: 'INSERTED', id } as const;
    }
    const live = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM photo_model_runs WHERE product_id = ${input.productId} AND status IN ${LIVE_RUN} LIMIT 1`;
    return live.length > 0 ? ({ kind: 'CONFLICT' } as const) : ({ kind: 'NO_SET' } as const);
  }

  /**
   * OC-36: whether a vendor's next round waits for the next UTC day: three of its rounds failed today after a paid call, or
   * what its rounds cost today, what its rounds under way may still cost and this round's reserve do not fit its daily
   * ceiling (so the ceiling holds without stopping a round half way). Asked before the charge, under the vendor row lock
   * (the charge's and the refund's own, `withVendorLock`, so there is one lock order), so two starts cannot both take the last room.
   */
  async vendorDayPause(vendorId: string, caps: PhotoModelCaps, reserveMicroUsd: bigint, tx: PhotoModelDb): Promise<VendorDayPause | null> {
    await tx.$queryRaw`SELECT id FROM vendor_profiles WHERE id = ${vendorId} FOR NO KEY UPDATE`;
    const [failed] = await tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM photo_model_round_failures WHERE vendor_id = ${vendorId} AND created_at >= ${UTC_DAY_START}`;
    if ((failed?.n ?? 0) >= PHOTO_MODEL_VENDOR_DAILY_FAILURES) return 'FAILURES';
    const ceiling = caps.vendorDailyBudgetMicroUsd ?? 0n;
    if (ceiling <= 0n) return null;
    const [day] = await tx.$queryRaw<{ spent: bigint }[]>`
      SELECT coalesce(sum(cost_micro_usd), 0)::bigint AS spent FROM ai_calls
      WHERE vendor_id = ${vendorId} AND (feature IN (${Prisma.join([...AI_CAPTURE_BUILD_FEATURES])}) OR operation_id LIKE 'pm-%') AND created_at >= ${UTC_DAY_START}`;
    // A run's calls carry its operation id (`pm-<runId>`), the classifier's (another feature) included.
    // A first round's own cost so far comes off its reserve; a later round's cannot be told from its run's, so all of it is held.
    const working = await tx.$queryRaw<{ engine: string | null; first: boolean; booked: bigint }[]>`
      SELECT r.engine, r.round_origin = 'FIRST' AS first,
        (SELECT coalesce(sum(c.cost_micro_usd), 0)::bigint FROM ai_calls c WHERE c.operation_id = r.operation_id) AS booked
      FROM photo_model_runs r WHERE r.vendor_id = ${vendorId} AND r.round_id IS NOT NULL AND r.status IN ${LIVE_RUN}`;
    const held = working.reduce((sum, run) => {
      const left = roundReserveMicroUsd(engineOf(run.engine), !run.first) - (run.first ? BigInt(run.booked) : 0n);
      return sum + (left > 0n ? left : 0n);
    }, 0n);
    return BigInt(day?.spent ?? 0) + held + reserveMicroUsd > ceiling ? 'SPEND' : null;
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
   * The locking SELECT is a MATERIALIZED CTE, so it runs exactly once: as `id IN (SELECT … LIMIT 1 FOR UPDATE SKIP LOCKED)`
   * the planner may run it once per outer row, and each run can lock another row that the statement then never updates —
   * concurrent claims find every due row locked and take nothing (seen as one of six taken in the db-check).
   * OC-17 (spec §5.1, fairness): `exclude` names rows this run of the runner has already given back (a DETAILED yield); they
   * are not taken again in the same run, so a younger row is reached. Empty, the statement is the one it always was.
   * OC-30 step 0 (S0.2.2): with `detailedRoundsPerVendor`, a DETAILED run at PREPARE is not due while its vendor has that many
   * DETAILED runs PENDING, RUNNING or WAITING_WORKER at CLASSIFY, AGENT, AGENT_BUILD or AGENT_CHECK (the vendor's calls share one
   * lease; a run held at PREPARE has made no call and has no cache to lose; a run waiting for the budget holds no lease and is
   * not counted). A soft bound: two claims at once may each admit one. Absent, the statement is the one it was.
   */
  async claim(exclude: readonly string[] = [], options: { detailedRoundsPerVendor?: number } = {}): Promise<ClaimedRun | null> {
    const token = randomUUID();
    const notExcluded = exclude.length > 0 ? Prisma.sql`AND id <> ALL(${[...exclude]}::text[])` : Prisma.empty;
    const limit = options.detailedRoundsPerVendor;
    const admitted = limit !== undefined && Number.isInteger(limit) && limit >= 1
      ? Prisma.sql`AND NOT (engine = 'DETAILED' AND step = 'PREPARE' AND vendor_id IS NOT NULL AND (
          SELECT count(*) FROM photo_model_runs active
          WHERE active.vendor_id = photo_model_runs.vendor_id AND active.id <> photo_model_runs.id AND active.engine = 'DETAILED'
            AND active.step IN ('CLASSIFY', 'AGENT', 'AGENT_BUILD', 'AGENT_CHECK') AND active.status IN ('PENDING', 'RUNNING', 'WAITING_WORKER')
        ) >= ${limit}::int)`
      : Prisma.empty;
    const [row] = await this.prisma.$queryRaw<{
      id: string; product_id: string | null; vendor_id: string | null; evidence_id: string | null; scan_asset_id: string | null; step: PhotoModelStep;
      engine?: string | null; round_calls?: number | null; attempts: number; round_id: string; round_origin: PhotoModelRoundOrigin; round_layer: PhotoModelLayer | null; round_base_version_id: string | null;
      round_tasks: unknown; work: unknown; scan_measure: unknown; worker_tries: number; worker_done: boolean; worker_failure_code: string | null;
      deadline_passed: boolean | null; prompt_version: string; operation_id: string; purge_due_at: Date; created_at: Date; claimed_at?: Date | null; material_hint?: string | null;
    }[]>`
      WITH due AS MATERIALIZED (
        SELECT id FROM photo_model_runs
        WHERE attempts < 3 AND (
          (status = 'PENDING' AND (next_attempt_at IS NULL OR next_attempt_at <= now()))
          OR (status = 'RUNNING' AND lease_until < now())
          OR (status = 'WAITING_WORKER' AND (worker_result_at IS NOT NULL OR worker_deadline_at <= now()))
          OR (status = 'WAITING_BUDGET' AND resume_at <= now()))
          ${notExcluded}
          ${admitted}
        ORDER BY created_at, id
        LIMIT 1
        FOR UPDATE SKIP LOCKED)
      UPDATE photo_model_runs r SET status = 'RUNNING', lease_until = now() + interval '480 seconds', lease_token = ${token}, attempts = attempts + 1,
        next_attempt_at = NULL, resume_at = NULL
      FROM due
      WHERE r.id = due.id AND (r.lease_until IS NULL OR r.lease_until < now())
      RETURNING r.id, product_id, vendor_id, evidence_id, scan_asset_id, step, engine, round_calls, attempts, round_id, round_origin, round_layer, round_base_version_id,
        round_tasks, work, scan_measure, worker_tries, (worker_result_at IS NOT NULL) AS worker_done, worker_failure_code,
        (worker_deadline_at <= now()) AS deadline_passed, prompt_version, operation_id, purge_due_at, created_at, ${NOW_MS} AS claimed_at, material_hint`;
    if (!row) return null;
    return {
      id: row.id, productId: row.product_id, vendorId: row.vendor_id, evidenceId: row.evidence_id, scanAssetId: row.scan_asset_id, step: row.step,
      engine: engineOf(row.engine), attempts: row.attempts, leaseToken: token, roundCalls: Number(row.round_calls ?? 0),
      round: { id: row.round_id, origin: row.round_origin, layer: row.round_layer, baseVersionId: row.round_base_version_id },
      roundTasks: tasksOf(row.round_tasks), work: plain(row.work), scanMeasure: plain(row.scan_measure),
      worker: { tries: row.worker_tries, done: row.worker_done === true, failureCode: row.worker_failure_code, deadlinePassed: row.deadline_passed === true },
      promptVersion: row.prompt_version, operationId: row.operation_id, purgeDueAt: row.purge_due_at, createdAt: row.created_at,
      claimedAt: row.claimed_at instanceof Date ? row.claimed_at : new Date(), materialHint: row.material_hint ?? null,
    };
  }

  /**
   * Renews the row lease (480 s from now) while it is still held; false when it was lost. The runner calls this immediately
   * before it writes a file to the review bucket (`build.glb`): a run that was cancelled or ended meanwhile answers false
   * and nothing is written (review B1).
   */
  async renew(run: ClaimedRun): Promise<boolean> {
    return (await this.prisma.$executeRaw`UPDATE photo_model_runs SET lease_until = now() + interval '480 seconds' WHERE ${held(run)}`) === 1;
  }

  /**
   * Moves the held run from the step it was claimed at to its next step and renews the lease. `work` replaces the round's
   * working state when given (null clears it); left out, it stays. The step must be one `mayStep` allows; the row must
   * still be at the claimed step (the SQL says so too); the claim's step count starts again and what a worker job left on
   * the row is cleared. READY is not a step to advance to (`finishRound`), nor are the worker steps and the size question
   * (`waitForWorker`, `recordVersion`, `waitForVendor`). False when the lease was lost.
   * OC-17: the step is read with the run's engine. AGENT -> AGENT is an advance (a turn of zooms only); AGENT_BUILD is a
   * worker step, reached through `waitForWorker`.
   */
  async advance(run: ClaimedRun, to: PhotoModelStep, work?: Record<string, unknown> | null, expect?: WorkGuard): Promise<boolean> {
    if (to === 'READY' || to === 'RENDER' || to === 'SIZE_QUESTION' || to === 'SCAN_MEASURE' || to === 'AGENT_BUILD' || !mayStep(roundOf(run), run.step, to)) {
      throw new PhotoModelStoreError('STEP_NOT_ALLOWED', `${run.step} -> ${to} for a ${run.round.origin} round of a ${run.engine} run`);
    }
    const workSql = work === undefined ? Prisma.empty : Prisma.sql`, work = ${work === null ? null : json(work, 'work')}::jsonb`;
    const count = await this.prisma.$executeRaw`
      UPDATE photo_model_runs SET step = ${to}, attempts = 0, lease_until = now() + interval '480 seconds', ${CLEAR_WORKER}${workSql}
      WHERE ${held(run)} AND step = ${run.step}${workGuard(expect)}`;
    return count === 1;
  }

  /**
   * Keeps the round's working state without changing the step (a paid answer is stored before the next thing can fail).
   * `freshAttempts` (review of part 8, minor 1): the step's claims start again, as an advance does: a paid answer kept is
   * progress, so a later fault of the step does not inherit the claims spent before it.
   * OC-17: `expect` makes the write a compare-and-set on the transcript the caller read (`WorkGuard`).
   */
  async saveWork(run: ClaimedRun, work: Record<string, unknown>, options: { freshAttempts?: boolean; expect?: WorkGuard } = {}): Promise<boolean> {
    const attempts = options.freshAttempts ? Prisma.sql`, attempts = 0` : Prisma.empty;
    const count = await this.prisma.$executeRaw`
      UPDATE photo_model_runs SET work = ${json(work, 'work')}::jsonb, lease_until = now() + interval '480 seconds'${attempts} WHERE ${held(run)}${workGuard(options.expect)}`;
    return count === 1;
  }

  /**
   * Records that the round starts a paid call, BEFORE it is sent, and renews the lease: a call that dies with its process
   * is still counted (review B5.3). The bound is enforced here, on the row and not on what the caller remembers:
   *  - the task must be one of the round kind's tasks (`PHOTO_MODEL_ROUND_TASKS`);
   *  - a first start only while the row holds no start of the task, a retry (`retry: true`, after a transient fault) only
   *    while it holds exactly one: never a third;
   *  - the row never holds more than twice the kind's tasks;
   *  - a retry only while the product's booked spend is under its cap (`mayRetryUnderCap`): PRODUCT_CAPPED;
   *  - review of part 8 (minor 6): `kind` must be the round's own, read from the row (a first round is FIRST; a FRAME correction
   *    at the FRAME step is FRAME; every other round, a FRAME correction run as PARTS included, is REVISE), so a fault of the
   *    caller cannot give a round another kind's tasks or bound.
   * NOTED returns the row's list after the write. REFUSED: the lease was lost or the bound was reached; the call must not
   * be sent either way.
   * OC-17: a DETAILED run is always REFUSED, here and in the statement (`engine = 'FAST'`): its calls are counted by
   * `noteAgentCall`, and `round_tasks` stays empty on it.
   */
  async noteCall(
    run: ClaimedRun, kind: PhotoModelRoundKind, task: PhotoModelTask, options: { retry?: boolean; caps?: PhotoModelCaps } = {},
  ): Promise<{ kind: 'NOTED'; started: string[] } | { kind: 'REFUSED' } | { kind: 'PRODUCT_CAPPED' }> {
    const tasks: readonly string[] = PHOTO_MODEL_ROUND_TASKS[kind];
    if (!tasks.includes(task) || run.engine !== 'FAST') return { kind: 'REFUSED' };
    if (options.retry) {
      if (!options.caps || run.productId === null) throw new PhotoModelStoreError('INPUT_INVALID', 'a retry needs the caps and a run that has its product');
      if (!mayRetryUnderCap(await this.productUsage(run.productId), options.caps)) return { kind: 'PRODUCT_CAPPED' };
    }
    const rows = await this.prisma.$queryRaw<{ round_tasks: unknown }[]>`
      UPDATE photo_model_runs SET round_tasks = round_tasks || to_jsonb(${task}::text), lease_until = now() + interval '480 seconds'
      WHERE ${held(run)} AND engine = 'FAST'
        AND (CASE WHEN round_origin = 'FIRST' THEN 'FIRST' WHEN round_origin = 'CORRECTION' AND round_layer = 'FRAME' AND step = 'FRAME' THEN 'FRAME' ELSE 'REVISE' END) = ${kind}
        AND jsonb_array_length(round_tasks) < ${tasks.length * PHOTO_MODEL_TASK_MAX_STARTS}::int
        AND (SELECT count(*) FROM jsonb_array_elements_text(round_tasks) AS started(task) WHERE started.task = ${task}) = ${options.retry ? 1 : 0}::int
      RETURNING round_tasks`;
    return rows[0] ? { kind: 'NOTED', started: tasksOf(rows[0].round_tasks) } : { kind: 'REFUSED' };
  }

  /**
   * Gives a start back: the call noted last was never billed (`callStartCounts` is false for its error: a budget, a busy
   * lease, a rate limit, configuration). Removes the LAST entry of the row's list, and only when it is this task, so a
   * run that waits for a budget or a busy lease any number of times keeps both starts of the task. Returns the row's
   * list after the write, or null when the lease was lost or the last entry is not this task.
   */
  async unnoteCall(run: ClaimedRun, task: PhotoModelTask): Promise<string[] | null> {
    const rows = await this.prisma.$queryRaw<{ round_tasks: unknown }[]>`
      UPDATE photo_model_runs SET round_tasks = round_tasks - (jsonb_array_length(round_tasks) - 1)
      WHERE ${held(run)} AND jsonb_array_length(round_tasks) > 0 AND round_tasks ->> (jsonb_array_length(round_tasks) - 1) = ${task}
      RETURNING round_tasks`;
    return rows[0] ? tasksOf(rows[0].round_tasks) : null;
  }

  /**
   * OC-17 (spec §5.4): what the round under way has booked in the ledger: the sum of the run's `ai_calls` rows
   * (`operation_id = pm-<runId>`) created at or after `since`, the moment the round's PREPARE stored as
   * `work.roundStartedAt` (the PREPARE claim's `claimedAt`: the database's own clock, as the rows' `created_at` is). A run has one round at a time, so this is the round's spend exactly; a call whose answer was
   * lost is in it at its worst case, and a row without a cost adds nothing (as `productUsage`).
   */
  async roundSpend(run: Pick<ClaimedRun, 'operationId'>, since: Date, db: PhotoModelDb = this.prisma): Promise<bigint> {
    if (!(since instanceof Date) || Number.isNaN(since.getTime())) throw new PhotoModelStoreError('INPUT_INVALID', 'the round\'s start is a date');
    const [row] = await db.$queryRaw<{ spent: string }[]>`
      SELECT COALESCE(sum(${LEDGER_COST}), 0)::bigint::text AS spent FROM ai_calls a WHERE a.operation_id = ${run.operationId} AND a.created_at >= ${since}::timestamptz`;
    return BigInt(row?.spent ?? '0');
  }

  /**
   * OC-17 (spec §3, §5.4): records that a DETAILED round starts a paid call (the classifier, one call of the agent or of
   * the reviewer; a transient retry is one more), BEFORE it is sent, and renews the lease: a call that dies with its
   * process is still counted. The budgets are looked at first, and the count is written only when both hold, in this order:
   *  1. the round's budget: what the round has booked in the ledger since `roundStartedAt` (`roundSpend`) must be UNDER
   *     `roundBudgetMicroUsd` (the tier's): ROUND_BUDGET;
   *  2. the product's cap: its booked spend over all of its runs must be under the cap (`mayRetryUnderCap`): PRODUCT_CAPPED;
   *  3. the count, on the row: `round_calls + 1` only while the run is held, DETAILED, at CLASSIFY, AGENT or AGENT_CHECK,
   *     and under `cap` (the tier's; never above the backstop of 64, `PHOTO_MODEL_ROUND_CALLS_MAX`): else REFUSED.
   * Both budgets compare spend so far, not spend plus a worst case, so a round or a product can end at most one call
   * over (spec §5.4). The caller runs `setStillHolds` before this, and sends nothing unless the answer is NOTED.
   * A call the client refused before sending (a budget, a busy lease) stays counted, and the tier's cap has the room for it.
   * The one exception (P0 merge review B2) is a call whose budget check could not be made at all (`AiNotSentError`: the
   * shared ledger down): `unnoteAgentCall` gives it back, so a Redis outage cannot use up a round's calls.
   */
  async noteAgentCall(
    run: ClaimedRun, input: { cap: number; roundBudgetMicroUsd: bigint; roundStartedAt: Date; caps: PhotoModelCaps },
  ): Promise<{ kind: 'NOTED'; calls: number } | { kind: 'REFUSED' } | { kind: 'ROUND_BUDGET' } | { kind: 'PRODUCT_CAPPED' }> {
    if (!Number.isInteger(input.cap) || input.cap < 1 || input.cap > PHOTO_MODEL_ROUND_CALLS_MAX) {
      throw new PhotoModelStoreError('INPUT_INVALID', `a round's call cap is 1 to ${PHOTO_MODEL_ROUND_CALLS_MAX}`);
    }
    if (typeof input.roundBudgetMicroUsd !== 'bigint' || input.roundBudgetMicroUsd <= 0n) throw new PhotoModelStoreError('INPUT_INVALID', 'a round\'s budget is above zero');
    if (run.productId === null) throw new PhotoModelStoreError('INPUT_INVALID', 'a paid call needs a run that has its product');
    if (run.engine !== 'DETAILED' || !mayAgentCall(run.roundCalls, input.cap)) return { kind: 'REFUSED' };
    if ((await this.roundSpend(run, input.roundStartedAt)) >= input.roundBudgetMicroUsd) return { kind: 'ROUND_BUDGET' };
    if (!mayRetryUnderCap(await this.productUsage(run.productId), input.caps)) return { kind: 'PRODUCT_CAPPED' };
    const rows = await this.prisma.$queryRaw<{ round_calls: number }[]>`
      UPDATE photo_model_runs SET round_calls = round_calls + 1, lease_until = now() + interval '480 seconds'
      WHERE ${held(run)} AND engine = 'DETAILED' AND step IN ('CLASSIFY', 'AGENT', 'AGENT_CHECK') AND round_calls < ${input.cap}::int
      RETURNING round_calls`;
    return rows[0] ? { kind: 'NOTED', calls: Number(rows[0].round_calls) } : { kind: 'REFUSED' };
  }

  /**
   * P0 merge review B2: gives back the call `noteAgentCall` counted last, when the client did not send it because its budget
   * check could not be made (`AiNotSentError`). Only while the run is still held and its count is still `calls` (the value
   * NOTED returned, `run.roundCalls` of the claim that noted it), so a count is never given back twice or by another claim.
   * Returns false when the row did not take it (the lease was lost, or the count moved).
   */
  async unnoteAgentCall(run: ClaimedRun, calls: number): Promise<boolean> {
    if (run.engine !== 'DETAILED' || !Number.isInteger(calls) || calls < 1) return false;
    const rows = await this.prisma.$queryRaw<{ round_calls: number }[]>`
      UPDATE photo_model_runs SET round_calls = round_calls - 1
      WHERE ${held(run)} AND engine = 'DETAILED' AND round_calls = ${calls}::int
      RETURNING round_calls`;
    return rows.length > 0;
  }

  // ------------------------------------------------------------------------------------------------------------- worker

  /**
   * Review B4: the held run starts to wait for a worker job of `step` (`photo-model-scan` at SCAN_MEASURE; the render waits
   * through `recordVersion`). It gets try 1 and a deadline, loses its lease, and is claimed again when the worker has
   * written or the deadline has passed. Returns the wait's nonce, or null when the lease was lost. The caller then enqueues
   * `pm-scan-<runId>-<wait>-1` (`photoModelJobId` of `@keyif/jobs/photo-model`, with `wait` in the payload); a refused
   * enqueue needs nothing more (the deadline passes and `enqueueAgain` counts it as a try).
   *
   * The nonce (review of part 3c, minor 3): a run can wait at SCAN_MEASURE more than once, each time from try 1, and the
   * queue remembers a finished job's id for a while, so `pm-scan-<runId>-1` alone would be dropped silently the second
   * time. The nonce is the wait's own deadline as the row holds it, in milliseconds, in base 36 (`waitNonce`): no column is
   * needed, two waits of one run never share a deadline, and the worker's guard does not read it.
   */
  async waitForWorker(run: ClaimedRun, step: 'SCAN_MEASURE', deadlineSeconds: number): Promise<string | null>;
  async waitForWorker(run: ClaimedRun, step: 'AGENT_BUILD', deadlineSeconds: number, build: SculptWait): Promise<string | null>;
  async waitForWorker(run: ClaimedRun, step: 'SCAN_MEASURE' | 'AGENT_BUILD', deadlineSeconds: number, build?: SculptWait): Promise<string | null> {
    // OC-17: AGENT_BUILD (the sculpt job, `pm-sculpt-<runId>-<wait>-1`) is reached from AGENT only, on a DETAILED run.
    if (step === 'AGENT_BUILD' ? !mayStep(roundOf(run), run.step, step) : run.step !== step && !mayStep(roundOf(run), run.step, step)) {
      throw new PhotoModelStoreError('STEP_NOT_ALLOWED', `${run.step} -> ${step}`);
    }
    const deadline = seconds(deadlineSeconds);
    // OC-17 (spec §3, §5.6b): a build's wait is recorded with the wait itself, in this one statement: the round's working
    // state becomes `build.work` with `lastBuild = { build, waitMs, tries: 1 }`, where `waitMs` is the deadline this very
    // UPDATE writes (the same expression, cut to the column's milliseconds). So the row can never wait for a build its
    // `work` does not name, and a claim after a lost lease knows which `b<build>/w<wait>-<try>/` to read.
    let workSql = Prisma.empty;
    if (step === 'AGENT_BUILD') {
      if (!build || !Number.isInteger(build.build) || build.build < 1 || build.build > PHOTO_MODEL_SCULPT_MAX_BUILD || plain(build.work) === null) {
        throw new PhotoModelStoreError('INPUT_INVALID', `a build's wait names the build (1 to ${PHOTO_MODEL_SCULPT_MAX_BUILD}) and the round's working state`);
      }
      workSql = Prisma.sql`, work = ${json(build.work, 'work')}::jsonb || jsonb_build_object('lastBuild', jsonb_build_object('build', ${build.build}::int, 'tries', 1,
        'waitMs', (EXTRACT(EPOCH FROM (now() + (${deadline}::int * interval '1 second'))::timestamp(3)) * 1000)::bigint))`;
    }
    const rows = await this.prisma.$queryRaw<{ wait_ms: bigint | number | string }[]>`
      UPDATE photo_model_runs SET status = 'WAITING_WORKER', step = ${step}, worker_tries = 1, worker_result_at = NULL, worker_failure_code = NULL,
        worker_deadline_at = now() + (${deadline}::int * interval '1 second'), ${CLEAR_LEASE}, ${CLEAR_WAITS}${workSql}
      WHERE ${held(run)} AND step = ${run.step}${workGuard(build?.expect)}
      RETURNING ${WAIT_MS}`;
    return rows[0] ? waitNonce(rows[0].wait_ms) : null;
  }

  /**
   * D1: the deadline passed without a result (or the job gave its try back, `expireWorkerDeadline`), and a try is left: the
   * held run waits again with `worker_tries + 1` and a new deadline. Returns the new try number and the new wait's nonce for
   * the job id (`pm-scan-<runId>-<wait>-<try>`, `pm-render-<versionId>-<try>`; a render job carries no nonce, its version
   * is its wait), or null when no try is left or the lease was lost. A result of the earlier try that arrives late no
   * longer matches the try number and writes nothing.
   */
  async enqueueAgain(run: ClaimedRun, deadlineSeconds: number): Promise<{ tries: number; wait: string } | null> {
    const deadline = seconds(deadlineSeconds);
    // OC-17 (spec §5.6b): a build's second try is a new wait; `work.lastBuild` follows it in the same statement (its build
    // number stays, `tries` and `waitMs` become the new wait's). Rows at the other worker steps keep their `work` as it is.
    const rows = await this.prisma.$queryRaw<{ worker_tries: number; wait_ms: bigint | number | string }[]>`
      UPDATE photo_model_runs SET status = 'WAITING_WORKER', worker_tries = worker_tries + 1, worker_result_at = NULL, worker_failure_code = NULL,
        worker_deadline_at = now() + (${deadline}::int * interval '1 second'), ${CLEAR_LEASE}, ${CLEAR_WAITS},
        work = CASE WHEN step = 'AGENT_BUILD' AND jsonb_typeof(work -> 'lastBuild') = 'object'
          THEN jsonb_set(work, '{lastBuild}', (work -> 'lastBuild') || jsonb_build_object('tries', worker_tries + 1,
            'waitMs', (EXTRACT(EPOCH FROM (now() + (${deadline}::int * interval '1 second'))::timestamp(3)) * 1000)::bigint))
          ELSE work END
      WHERE ${held(run)} AND step = ${run.step} AND step IN ('SCAN_MEASURE', 'RENDER', 'AGENT_BUILD') AND worker_tries BETWEEN 1 AND ${PHOTO_MODEL_WORKER_MAX_TRIES - 1}::int
      RETURNING worker_tries, ${WAIT_MS}`;
    return rows[0] ? { tries: rows[0].worker_tries, wait: waitNonce(rows[0].wait_ms) } : null;
  }

  /**
   * Review of part 3c (M3): a worker job gives its try back. It knows that this try will bring no result (Blender's time
   * limit or plumbing, a build that is not there) and, instead of leaving the run idle until its deadline, moves the wait's
   * deadline to now, so the next claim finds it passed and `workerDeadlineEffect` sends the job again or ends the round.
   * Under the result writes' guard: only the run that still waits for THIS step and THIS try, without a result; and only
   * ever earlier (`worker_deadline_at > now()`), so it cannot touch the deadline of another try, another step or a run
   * that has moved on. Truncated to the millisecond: the column is TIMESTAMP(3), and a plain now() could round UP to a
   * moment the next claim's now() has not reached. The worker runs this statement itself (`EXPIRE_WORKER_DEADLINE_SQL`; a
   * test compares the two).
   */
  async expireWorkerDeadline(job: { runId: string; step: PhotoModelWorkerStep; tries: number }): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE photo_model_runs SET worker_deadline_at = date_trunc('milliseconds', now())
      WHERE id = ${job.runId} AND status = 'WAITING_WORKER' AND step = ${job.step} AND worker_tries = ${job.tries}::int AND worker_result_at IS NULL AND worker_deadline_at > now()`;
    return count === 1;
  }

  /**
   * OC-17 (spec §5.6b, §17 item 39): the sculpt job's write-back as the API's store states it. The worker runs its own
   * statement (`RECORD_SCULPT_RESULT_SQL` of `apps/worker/src/photo-model/sculpt-job.ts`); this is its mirror, for the
   * API's own checks. Every wait starts at try 1, so the try cannot tell build k from build k-1: the write also matches the
   * round and the wait itself, the row's deadline in whole milliseconds (`waitMs`, what `work.lastBuild` holds and the
   * wait's nonce is made of). A late result of an earlier build, or of an earlier try, changes no row.
   */
  async recordSculptResult(job: { runId: string; roundId: string; tries: number; waitMs: number; failureCode?: string | null }): Promise<boolean> {
    const failure = job.failureCode == null ? null : code(job.failureCode);
    const count = await this.prisma.$executeRaw`
      UPDATE photo_model_runs SET worker_result_at = now(), worker_failure_code = ${failure}
      WHERE id = ${job.runId} AND status = 'WAITING_WORKER' AND step = 'AGENT_BUILD' AND round_id = ${job.roundId} AND worker_tries = ${job.tries}::int
        AND worker_result_at IS NULL AND (EXTRACT(EPOCH FROM worker_deadline_at) * 1000)::bigint = ${job.waitMs}::bigint`;
    return count === 1;
  }

  /**
   * Part 3c, review B1: whether the run still waits for THIS job (its step, its try, no result yet). The worker asks
   * immediately before it uploads anything to the review bucket and uploads nothing when the answer is false: the run
   * was cancelled, ended or re-enqueued meanwhile. What a job uploads between this check and the end of the purge's grace
   * (`claimPurge`) is still deleted by the purge; the check only keeps that window as short as an upload.
   */
  async workerMayWrite(job: { runId: string; step: PhotoModelWorkerStep; tries: number }): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM photo_model_runs
      WHERE id = ${job.runId} AND status = 'WAITING_WORKER' AND step = ${job.step} AND worker_tries = ${job.tries}::int AND worker_result_at IS NULL`;
    return rows.length === 1;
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
   *    (`workerFailureEndsVersion`: RENDER_FAILED, VALIDATION); after BLENDER_UNAVAILABLE it stays RENDERING until the
   *    runner has read the code (today `workerFailureEffect` fails the round, and `failRound` ends the version).
   * A late or doubled delivery changes nothing and returns false. THE WORKER DELETES NOTHING THEN: the keys are named by
   * their content, so a second delivery of the same job has stored the very objects the first one's row points at.
   * Objects nobody points at stay under the run's prefix until the purge takes the whole prefix.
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
   * transaction that starts by locking the run's row under the lease guard, at the claimed step: nobody can cancel, end
   * or re-claim the run between the insert and the run's own update. The version takes the next `n` of its run and the
   * round's origin, layer and base version from the run's row; its questions are stored with it (at most five); the run
   * goes to WAITING_WORKER at RENDER with try 1 and a deadline. Should the run's update not change exactly one row, the
   * transaction is rolled back by a thrown error: a version is never left behind without its run waiting for it.
   * The caller has written `build.glb` (`photoModelBuildKey`) before, and enqueues `pm-render-<versionId>-1` after. Null
   * when the lease was lost; a round makes one version (unique `round_id`).
   */
  async recordVersion(run: ClaimedRun, input: NewVersion): Promise<{ id: string; n: number } | null> {
    if (!mayStep(roundOf(run), run.step, 'RENDER')) throw new PhotoModelStoreError('STEP_NOT_ALLOWED', `${run.step} -> RENDER`);
    // OC-17: a DETAILED version carries its forma script, a FAST one never does (the column's CHECK says the same).
    const script = input.script ?? null;
    if (run.engine === 'DETAILED'
      ? script === null || script.length === 0 || Buffer.byteLength(script, 'utf8') > PHOTO_MODEL_SCRIPT_MAX_BYTES
      : script !== null) {
      throw new PhotoModelStoreError('INPUT_INVALID', 'a DETAILED version has a forma script of at most 256 KiB; a FAST version has none');
    }
    if (input.frameShas.length < 3 || input.frameShas.length > 12 || !input.frameShas.every((sha) => /^[0-9a-f]{64}$/.test(sha))) {
      throw new PhotoModelStoreError('INPUT_INVALID', 'frameShas is the sha256 of 3 to 12 frames');
    }
    const questions = parseQuestions(input.questions ?? []).filter((question) => question.code !== 'SIZE_MISMATCH');
    const id = randomUUID();
    const deadline = seconds(input.renderDeadlineSeconds);
    const draft = json(input.draft, 'draft');
    const frame = input.frame === null ? null : json(input.frame, 'frame');
    const buildReport = json(input.buildReport, 'buildReport');
    const checks = json(input.checks, 'checks');
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM photo_model_runs WHERE ${held(run)} AND step = ${run.step} FOR UPDATE`;
      if (locked.length === 0) return null;
      const [version] = await tx.$queryRaw<{ id: string; n: number }[]>`
        INSERT INTO photo_model_versions (id, run_id, n, round_id, parent_version_id, origin, layer, draft, frame, build_report, checks, frame_shas, status, created_at,
          engine, script)
        SELECT ${id}, r.id, COALESCE((SELECT max(v.n) FROM photo_model_versions v WHERE v.run_id = r.id), 0) + 1, r.round_id, r.round_base_version_id,
          r.round_origin, r.round_layer, ${draft}::jsonb, ${frame}::jsonb, ${buildReport}::jsonb, ${checks}::jsonb, ${JSON.stringify(input.frameShas)}::jsonb,
          'RENDERING', now(), r.engine, ${script}::text
        FROM photo_model_runs r
        WHERE r.id = ${run.id} AND r.lease_token = ${run.leaseToken} AND r.status = 'RUNNING' AND r.engine = ${run.engine}
        RETURNING id, n`;
      if (!version) throw new PhotoModelStoreError('INPUT_INVALID', 'the locked run gave no version');
      await insertQuestions(tx, run.id, version.id, questions);
      const moved = await tx.$executeRaw`
        UPDATE photo_model_runs SET status = 'WAITING_WORKER', step = 'RENDER', worker_tries = 1, worker_result_at = NULL, worker_failure_code = NULL,
          worker_deadline_at = now() + (${deadline}::int * interval '1 second'), work = NULL, ${CLEAR_LEASE}, ${CLEAR_WAITS}
        WHERE id = ${run.id} AND lease_token = ${run.leaseToken} AND status = 'RUNNING' AND step = ${run.step}`;
      if (moved !== 1) throw new PhotoModelStoreError('INPUT_INVALID', 'the run could not be made to wait for its render; the version is rolled back');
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
        RETURNING r.id, v.id AS version_id, v.round_id),
      ${this.notices ? NOTICE_OF_DONE : Prisma.empty}closed AS (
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
   * One transaction: the run becomes WAITING_VENDOR at SIZE_QUESTION (only from the step it was claimed at) and the
   * SIZE_MISMATCH question is stored (`params`: the two sizes). Nothing else may put a run in WAITING_VENDOR
   * (`mayWaitForVendor`, and the database CHECK).
   */
  async waitForVendor(run: ClaimedRun, params: Record<string, unknown>): Promise<boolean> {
    const to: PhotoModelStep = 'SIZE_QUESTION';
    if (!mayWaitForVendor(to) || !mayStep(roundOf(run), run.step, to)) throw new PhotoModelStoreError('STEP_NOT_ALLOWED', `${run.step} -> ${to}`);
    const question = sizeMismatchQuestion(JSON.parse(json(params, 'params')) as Record<string, unknown>);
    return this.prisma.$transaction(async (tx) => {
      const count = await tx.$executeRaw`
        UPDATE photo_model_runs SET status = 'WAITING_VENDOR', step = ${to}, ${CLEAR_LEASE}, ${CLEAR_WORKER}, ${CLEAR_WAITS} WHERE ${held(run)} AND step = ${run.step}`;
      if (count !== 1) return false;
      await insertQuestions(tx, run.id, null, [question]);
      return true;
    });
  }

  /**
   * The vendor answered the size question: the question is ANSWERED and the run is PENDING at DRAFT again, in one
   * transaction. The run must be this vendor's. `answer` is `{ choice }` of `SIZE_MISMATCH_OPTIONS`, parsed by the caller,
   * who also changes the product's size through the product's own update when the choice asks for it (D4). False when the
   * run is not this vendor's or is not waiting.
   */
  answerSizeQuestion(input: { vendorId: string; runId: string; answer: { choice: string }; answeredById: string }, db?: PhotoModelDb): Promise<boolean> {
    return this.inTransaction(db, async (tx) => {
      const waiting = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM photo_model_runs WHERE id = ${input.runId} AND vendor_id = ${input.vendorId} AND status = 'WAITING_VENDOR' FOR UPDATE`;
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
   * it has a rendered version (the round is dropped, its rounds stay counted, the code is kept on the row), else FAILED.
   * What the round had made or taken is put right in the same statement:
   *  - a version of the round that is still RENDERING is ended (FAILED) with the same code, and its open questions are closed;
   *  - the answers the round was queued with are given back: those questions are OPEN again, so the vendor's answers are
   *    not silently lost and can be sent again;
   *  - when the round's version is in fact READY (the process died between the render and `finishRound`), the round is
   *    finished instead of failed, exactly as `finishRound` does: nothing is dropped and no code is kept.
   * False when the lease was lost.
   */
  async failRound(run: ClaimedRun, failureCode: string): Promise<boolean> {
    return (await this.failRounds(Prisma.sql`r.id = ${run.id} AND r.lease_token = ${run.leaseToken} AND r.status = 'RUNNING' AND r.lease_until > now()`, failureCode)) === 1;
  }

  /**
   * A run that used its three claims of one step and is not held fails its round as INTERRUPTED: RUNNING under a lapsed
   * lease (its process died each time), or PENDING after its last counted release. The claim never takes such a row. (A
   * run interrupted after its version was rendered is finished, not failed: see `failRound`.)
   */
  failInterrupted(): Promise<number> {
    return this.failRounds(Prisma.sql`r.attempts >= 3 AND ((r.status = 'RUNNING' AND r.lease_until < now()) OR r.status = 'PENDING')`, 'INTERRUPTED');
  }

  /**
   * Review of part 9: (M5) a run with an accepted version whose asset is in review or approved goes back to ACCEPTED, not
   * READY; (minor 5) a later round that fails before any paid call was started (`round_tasks` empty: a refused FRAME round,
   * a withdrawn author, unreadable inputs) is given back (`rounds_used - 1`, never below what an admin forgave).
   * OC-17: a DETAILED round never fills `round_tasks`, so "no paid call" also means `round_calls = 0`: a DETAILED
   * revision that failed after its agent's calls stays counted. A FAST row's `round_calls` is always 0.
   * OC-17 B4: a round that ends without a version (`done_version` null) is refunded (`pm-<runId>-<roundId>`) in the same
   * transaction as the statement; a round finished instead is not.
   */
  private failRounds(guard: Prisma.Sql, failureCode: string): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const ended = await tx.$queryRaw<EndedRound[]>`
      WITH target AS (
        SELECT r.id, r.round_id, NOT ${UNSTARTED} AS paid, ${this.notices ? ROUND_AUTHOR(Prisma.sql`r`) : Prisma.sql`NULL::text`} AS asked_by_id,
          (SELECT v.id FROM photo_model_versions v WHERE v.run_id = r.id AND v.round_id = r.round_id AND v.status = 'READY') AS done_version,
          CASE
            WHEN EXISTS (SELECT 1 FROM photo_model_versions v JOIN assets_3d a ON a.id = v.asset_id
              WHERE v.run_id = r.id AND v.accepted_at IS NOT NULL AND (a.status IN ${ASSET_ON_ITS_WAY} OR a.status = 'VALIDATED')) THEN 'ACCEPTED'
            WHEN EXISTS (SELECT 1 FROM photo_model_versions v WHERE v.run_id = r.id AND v.status = 'READY') THEN 'READY'
            ELSE 'FAILED' END AS status
        FROM photo_model_runs r WHERE ${guard} FOR UPDATE OF r),
      versions AS (
        UPDATE photo_model_versions v SET status = 'FAILED', failure_code = ${code(failureCode)}, rendered_at = now()
        FROM target WHERE v.run_id = target.id AND v.status = 'RENDERING'
        RETURNING v.id),
      closed AS (
        UPDATE photo_model_questions q SET status = 'CLOSED' FROM target
        WHERE q.run_id = target.id AND q.status = 'OPEN' AND (
          (target.done_version IS NOT NULL AND q.version_id IS DISTINCT FROM target.done_version)
          OR (target.done_version IS NULL AND q.version_id IN (SELECT v.id FROM photo_model_versions v WHERE v.run_id = target.id AND v.round_id = target.round_id)))
        RETURNING q.id),
      reopened AS (
        UPDATE photo_model_questions q SET status = 'OPEN', answer = NULL, answered_at = NULL, answered_by_id = NULL, answer_round_id = NULL FROM target
        WHERE target.done_version IS NULL AND q.run_id = target.id AND q.status = 'ANSWERED' AND q.answer_round_id = target.round_id
        RETURNING q.id)
      UPDATE photo_model_runs r SET status = target.status, step = CASE WHEN target.status IN ('READY', 'ACCEPTED') THEN 'READY' ELSE r.step END,
        rounds_used = CASE WHEN target.done_version IS NULL AND r.round_origin IN ('CORRECTION', 'ANSWER', 'PHOTOS_ADDED') AND jsonb_array_length(r.round_tasks) = 0
            AND r.round_calls = 0
          THEN GREATEST(r.rounds_used - 1, r.rounds_forgiven) ELSE r.rounds_used END,
        failure_code = CASE WHEN target.done_version IS NOT NULL THEN NULL ELSE ${failureCode} END,
        finished_at = CASE WHEN target.status = 'FAILED' THEN now() END,
        purge_due_at = CASE WHEN target.status = 'FAILED' THEN LEAST(r.purge_due_at, ${NOW_MS}) ELSE r.purge_due_at END,
        ${CLEAR_LEASE}, ${CLEAR_WORKER}, ${CLEAR_ROUND}, ${CLEAR_WAITS}
      FROM target WHERE r.id = target.id
      RETURNING r.id, r.vendor_id, target.round_id, (target.done_version IS NULL) AS refund, target.paid, r.status, target.asked_by_id`;
      await refundEnded(this.charge, tx, ended);
      // OC-37 §6: the vendor is told, once a round; `ROUND_FAILED`: an earlier version stands.
      for (const row of this.notices ? ended : []) {
        if (row.round_id === null || row.vendor_id === null) continue;
        const kind = row.refund === false ? 'READY' : row.status === 'FAILED' ? 'FAILED' : 'ROUND_FAILED';
        await tx.$executeRaw`INSERT INTO photo_model_notices (round_id, run_id, kind, asked_by_id) VALUES (${row.round_id}, ${row.id}, ${kind}, ${row.asked_by_id ?? null}) ON CONFLICT (round_id) DO NOTHING`;
      }
      // OC-36: counted for the vendor's day (`vendorDayPause`); a round that cost nothing is not.
      for (const row of ended) {
        if (row.refund !== true || row.paid !== true || row.vendor_id === null || row.round_id === null) continue;
        await tx.$executeRaw`DELETE FROM photo_model_round_failures WHERE vendor_id = ${row.vendor_id} AND created_at < now() - interval '7 days'`;
        await tx.$executeRaw`
          INSERT INTO photo_model_round_failures (round_id, vendor_id, failure_code, created_at) VALUES (${row.round_id}, ${row.vendor_id}, ${failureCode}, now())
          ON CONFLICT (round_id) DO NOTHING`;
      }
      return ended.length;
    });
  }

  /**
   * The vendor cancels a run of its own: `cancelUnscoped` for a run that is this vendor's. Returns whether a run was cancelled.
   */
  async cancelForVendor(vendorId: string, runId: string, endCode = 'CANCELLED_BY_VENDOR'): Promise<boolean> {
    // Review of 82ad7418 (m8): the service's `hasAssetInReview` was read without a lock; the statement asks again, on the row
    // it updates: no accepted model of the run on its way, in review or approved (an approved one ends the run with
    // MODEL_APPROVED in the approve's transaction; this is the backstop). Only the vendor's cancel: the system's
    // (`cancelUnscoped`: a replaced set, a withdrawn consent) must end the run whatever its asset does.
    const free = Prisma.sql`NOT EXISTS (SELECT 1 FROM photo_model_versions gv JOIN assets_3d ga ON ga.id = gv.asset_id
      WHERE gv.run_id = r.id AND (ga.status IN ${ASSET_ON_ITS_WAY} OR ga.status = 'VALIDATED'))`;
    // Owner 2026-12-14: the vendor's own cancel gives the round's charge back only while the round has started no paid call.
    return (await this.cancelRuns(Prisma.sql`r.id = ${runId} AND r.vendor_id = ${vendorId} AND ${free}`, endCode, undefined, true)).length === 1;
  }

  /**
   * Review of 82ad7418 (P2): in the admin's approve transaction, after the asset became VALIDATED and its set expired: the
   * run its accepted version belongs to is ENDED at once with MODEL_APPROVED (EXPIRED, `finished_at`, no lease, no round, a
   * RENDERING version failed, its open questions closed: `endDueRuns`' writes), instead of on the purge's next pass. Until
   * then the run read ACCEPTED and not in review, and a vendor's cancel would have ended it as CANCELLED_BY_VENDOR. The
   * approve holds the product lock and the run row (`decisionFacts(lockRun)`), so nothing else moves the run meanwhile. Its
   * files go as before: the purge deletes them after the grace from `finished_at`. Returns whether the run was ended (false:
   * it was not live any more).
   */
  async endAfterApproval(runId: string, db: PhotoModelDb): Promise<boolean> {
    const due = Prisma.sql`SELECT r.id, r.vendor_id, r.round_id, 'MODEL_APPROVED'::text AS reason, ${UNSTARTED} AS unstarted, ${SET_RAN_OUT} AS ran_out FROM photo_model_runs r WHERE r.id = ${runId} AND r.status IN ${LIVE_RUN} FOR UPDATE OF r`;
    return (await endRuns(db, due, this.charge)).length === 1;
  }

  /**
   * NOT SCOPED TO A VENDOR: for the seam (replacing a set cancels its run, D2), the admin and the system only. Cancels live
   * runs by id, or every live run built from a photo set. The run is CANCELLED with the code and `finished_at`, loses its
   * lease and its round (a runner that still holds it changes nothing afterwards), a version still RENDERING is ended and
   * its open questions are closed. Its files are NOT deleted at once: a worker job or a runner may be in the middle of a
   * write, so the purge takes the run only after its grace (`claimPurge`, review B1). Returns the cancelled runs' ids.
   */
  cancelUnscoped(target: { runId: string } | { evidenceId: string }, endCode: string, db?: PhotoModelDb): Promise<string[]> {
    return this.cancelRuns('runId' in target ? Prisma.sql`r.id = ${target.runId}` : Prisma.sql`r.evidence_id = ${target.evidenceId}`, endCode, db);
  }

  /**
   * OC-17 B4: the round a cancelled run was working on (`prior`, locked first) is refunded unless it already made a READY
   * version. `db` is the caller's transaction; left out, the statement and its refunds run in a transaction of their own.
   * Owner 2026-12-14 (`byVendor`): the vendor's own cancel refunds only a round that has started no paid call (no task of a
   * FAST round, no agent call of a DETAILED one: `round_tasks` empty and `round_calls` 0). OC-36: the same holds when the
   * vendor ends it another way (`ENDED_BY_VENDOR`: other photos, a deleted product, a withdrawn consent); an admin's or the
   * system's end refunds.
   */
  private cancelRuns(which: Prisma.Sql, endCode: string, db: PhotoModelDb | undefined, byVendor = false): Promise<string[]> {
    const started = Prisma.sql` AND (unstarted OR NOT ${byVendor ? Prisma.sql`true` : ENDED_BY_VENDOR(Prisma.sql`${code(endCode)}::text`)})`;
    return this.inTransaction(db, async (tx) => {
      const rows = await tx.$queryRaw<EndedRound[]>`
        WITH prior AS (
          SELECT r.id, r.vendor_id, r.round_id, ${UNSTARTED} AS unstarted, ${SET_RAN_OUT} AS ran_out
          FROM photo_model_runs r WHERE ${which} AND r.status IN ${LIVE_RUN} FOR UPDATE OF r),
        cancelled AS (
          UPDATE photo_model_runs r SET status = 'CANCELLED', failure_code = ${code(endCode)}, finished_at = now(), purge_due_at = LEAST(r.purge_due_at, ${NOW_MS}),
            ${CLEAR_LEASE}, ${CLEAR_WORKER}, ${CLEAR_ROUND}, ${CLEAR_WAITS}
          FROM prior
          WHERE r.id = prior.id AND r.status IN ${LIVE_RUN}
          RETURNING r.id, prior.vendor_id, prior.round_id, prior.unstarted, prior.ran_out),
        versions AS (
          UPDATE photo_model_versions v SET status = 'FAILED', failure_code = 'RUN_ENDED', rendered_at = now()
          FROM cancelled WHERE v.run_id = cancelled.id AND v.status = 'RENDERING'
          RETURNING v.id),
        questions AS (
          UPDATE photo_model_questions q SET status = 'CLOSED' FROM cancelled WHERE q.run_id = cancelled.id AND q.status = 'OPEN'
          RETURNING q.id)
        SELECT id, vendor_id, round_id, (${UNFINISHED_ROUND('cancelled')}${started}) AS refund FROM cancelled`;
      await refundEnded(this.charge, tx, rows);
      return rows.map((row) => row.id);
    });
  }

  // -------------------------------------------------------------------------------------------------------------- purge

  /**
   * Spec D8, the purge's first phase: live runs whose files are due (`DUE_RUN`: the set ended, the product or the vendor
   * is gone, the run's own date passed) are ENDED, up to `limit`, FOR UPDATE SKIP LOCKED. Each becomes EXPIRED with the
   * reason it became due (PRODUCT_GONE, VENDOR_GONE, EVIDENCE_GONE, PURGE_DUE) and `finished_at`; it loses its lease and
   * its round, so the runner and the worker write nothing more to its rows. No file is deleted here. Returns the ids.
   */
  endDueRuns(limit: number): Promise<{ id: string }[]> {
    return this.prisma.$transaction((tx) => endDueRuns(tx, Prisma.sql`true`, limit, this.charge));
  }

  /**
   * Review of part 7 (minor 1): the same for ONE product, in a statement of its own that commits, for the start route to
   * call BEFORE its enrolment transaction. `enrol` ends a due run inside its transaction; a start that is then refused (a
   * call of that run may still be in flight) rolls that end back, the run is live and due again, and the next start would
   * end it afresh with a new `finished_at` and be refused again, for as long as nothing else ends it. Ended here first, the
   * end stays, and the wait that follows it is counted from one moment. Waits for a row another transaction holds.
   */
  endDueRunsOfProduct(productId: string): Promise<{ id: string }[]> {
    return this.prisma.$transaction((tx) => endDueRuns(tx, Prisma.sql`r.product_id = ${productId}`, null, this.charge));
  }

  /**
   * Spec D8 / review B1, the purge's second phase (as the evidence sweep's claim): up to `limit` ENDED runs whose files
   * still exist and whose end is at least `graceSeconds` old, oldest attempt first, FOR UPDATE SKIP LOCKED, under a purge
   * lease of 300 s. The grace is what makes the deletion final: when a run is cancelled, fails or expires, a render job
   * may be inside Blender and a runner inside a build, and either may still upload a file afterwards. Nothing is deleted
   * until the longest of them must be over (default 30 minutes: a render job's whole deadline of 1500 s, at which the job
   * stops itself, the row lease of 480 s and an upload, with room). A grace below the render deadline is refused: a job
   * could then still be uploading under a prefix that has just been deleted. The caller deletes everything under
   * `photoModelRunPrefix(id)` outside any transaction, then calls `markPurged`.
   */
  async claimPurge(limit: number, graceSeconds: number = PHOTO_MODEL_PURGE_GRACE_SECONDS): Promise<{ id: string }[]> {
    if (!Number.isInteger(graceSeconds) || graceSeconds < PHOTO_MODEL_RENDER_DEADLINE_SECONDS) {
      throw new PhotoModelStoreError('INPUT_INVALID', `the grace is a whole number of seconds, not below a render job's deadline (${PHOTO_MODEL_RENDER_DEADLINE_SECONDS})`);
    }
    return this.prisma.$queryRaw<{ id: string }[]>`
      UPDATE photo_model_runs SET purge_lease_until = now() + interval '300 seconds', purge_attempt_at = clock_timestamp()
      WHERE id IN (
        SELECT r.id FROM photo_model_runs r
        WHERE r.status IN ${ENDED_RUN} AND r.purged_at IS NULL AND (r.purge_lease_until IS NULL OR r.purge_lease_until < now())
          AND r.finished_at <= now() - (${graceSeconds}::int * interval '1 second')
        ORDER BY r.purge_attempt_at ASC NULLS FIRST, r.finished_at ASC, r.id
        LIMIT ${limit}
        FOR UPDATE OF r SKIP LOCKED)
      RETURNING id`;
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

  /**
   * The texts of a run must not outlive a product that was deleted for good: purged runs of a product whose `deleted_at` is
   * more than `days` old are deleted with their versions, corrections and answers (a soft-deleted product may be restored
   * within that time, and then keeps its history and its caps' counters). Part of the purge sweep. Returns the number deleted.
   */
  async deleteRunsOfDeletedProducts(days = 30): Promise<number> {
    if (!Number.isInteger(days) || days < 1) throw new PhotoModelStoreError('INPUT_INVALID', 'days is a whole number of at least 1');
    return this.prisma.$executeRaw`
      DELETE FROM photo_model_runs r USING products p
      WHERE p.id = r.product_id AND r.purged_at IS NOT NULL AND p.deleted_at < now() - (${days}::int * interval '1 day')`;
  }

  /** The status page's figure: runs whose files are more than a day past their deletion time (as the evidence sweep counts). */
  async purgeOverdueCount(): Promise<number> {
    const [row] = await this.prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM photo_model_runs WHERE purged_at IS NULL AND purge_due_at < now() - interval '1 day'`;
    return row?.n ?? 0;
  }

  // ---------------------------------------------------------------------------------------------- reads for the vendor

  /** For the vendor: the newest run of one of the vendor's products (its live run when it has one), or null. */
  async latestRunForVendor(vendorId: string, productId: string): Promise<PhotoModelRunRow | null> {
    const [row] = await this.prisma.$queryRaw<RunDbRow[]>`
      SELECT ${RUN_COLUMNS} FROM photo_model_runs r WHERE r.vendor_id = ${vendorId} AND r.product_id = ${productId}
      ORDER BY r.created_at DESC, r.id DESC LIMIT 1`;
    return row ? runOf(row) : null;
  }

  /** For the vendor: the live run of one of the vendor's products, or null. */
  async liveRunForVendor(vendorId: string, productId: string): Promise<PhotoModelRunRow | null> {
    const [row] = await this.prisma.$queryRaw<RunDbRow[]>`
      SELECT ${RUN_COLUMNS} FROM photo_model_runs r WHERE r.vendor_id = ${vendorId} AND r.product_id = ${productId} AND r.status IN ${LIVE_RUN}`;
    return row ? runOf(row) : null;
  }

  /** For the vendor: the versions of one of the vendor's runs, newest first (by `n`; nothing else orders versions). No draft, frame or build report. */
  async versionsForVendor(vendorId: string, runId: string): Promise<PhotoModelVersionRow[]> {
    const rows = await this.prisma.$queryRaw<VersionDbRow[]>`
      SELECT ${VERSION_COLUMNS} FROM photo_model_versions v JOIN photo_model_runs r ON r.id = v.run_id
      WHERE v.run_id = ${runId} AND r.vendor_id = ${vendorId} ORDER BY v.n DESC`;
    return rows.map(versionOf);
  }

  /**
   * For the vendor: the versions of one of the vendor's products over all of its runs, newest run first and newest version
   * first within a run. `filesPurged` tells the versions whose keys point at nothing any more.
   */
  async versionsOfProductForVendor(vendorId: string, productId: string, limit: number): Promise<PhotoModelVersionRow[]> {
    const rows = await this.prisma.$queryRaw<VersionDbRow[]>`
      SELECT ${VERSION_COLUMNS} FROM photo_model_runs r JOIN photo_model_versions v ON v.run_id = r.id
      WHERE r.product_id = ${productId} AND r.vendor_id = ${vendorId}
      ORDER BY r.created_at DESC, r.id DESC, v.n DESC
      LIMIT ${limit}`;
    return rows.map(versionOf);
  }

  // ------------------------------------------------------------------- reads that are not scoped to a vendor (see names)

  /**
   * NOT SCOPED TO A VENDOR: for the seam and the runner, which hold the product by its lock or the run by its lease.
   * The product's live run, or null. `forUpdate` locks the row for the caller's transaction.
   */
  async liveRunOfProductUnscoped(productId: string, db: PhotoModelDb = this.prisma, forUpdate = false): Promise<PhotoModelRunRow | null> {
    const [row] = await db.$queryRaw<RunDbRow[]>`
      SELECT ${RUN_COLUMNS} FROM photo_model_runs r WHERE r.product_id = ${productId} AND r.status IN ${LIVE_RUN} ${forUpdate ? Prisma.sql`FOR UPDATE` : Prisma.empty}`;
    return row ? runOf(row) : null;
  }

  /** NOT SCOPED TO A VENDOR: for the seam (replace and append ask by the set). The live run built from this photo set, or null. */
  async liveRunOfEvidenceUnscoped(evidenceId: string, db: PhotoModelDb = this.prisma, forUpdate = false): Promise<PhotoModelRunRow | null> {
    const [row] = await db.$queryRaw<RunDbRow[]>`
      SELECT ${RUN_COLUMNS} FROM photo_model_runs r WHERE r.evidence_id = ${evidenceId} AND r.status IN ${LIVE_RUN}
      ORDER BY r.created_at DESC LIMIT 1 ${forUpdate ? Prisma.sql`FOR UPDATE OF r` : Prisma.empty}`;
    return row ? runOf(row) : null;
  }

  /**
   * Part 7 (database review of part 2b): a product's next run must not start while a call of its previous run may still be
   * in flight, because such a call has no ledger row yet and the product's spend would not show it. A run that was ended
   * from outside its runner (CANCELLED or EXPIRED: by the vendor, a replaced set, the purge's first phase) may have been
   * inside a call at that moment; the call ends, and is booked, at the latest `seconds` after the run's end (the `build`
   * lease's lifetime, above every call deadline). Returns that moment for the product's latest such run when it is still
   * ahead, else null. A FAILED run was ended by its own runner, after its last call.
   */
  async callMayBeInFlightUntil(productId: string, seconds: number, db: PhotoModelDb = this.prisma): Promise<Date | null> {
    const [row] = await db.$queryRaw<{ free_at: Date }[]>`
      SELECT max(r.finished_at) + (${seconds}::int * interval '1 second') AS free_at FROM photo_model_runs r
      WHERE r.product_id = ${productId} AND r.status IN ('CANCELLED', 'EXPIRED')
        AND r.finished_at > now() - (${seconds}::int * interval '1 second')`;
    return row?.free_at ?? null;
  }

  /**
   * Review M8: whether an asset made from a version of this run waits for an admin (a second accept, a cancel, a round and a
   * replaced set are refused meanwhile). Part 10 gates on THIS, never on the run's status ACCEPTED: a correction queued
   * after an accept takes the run back to PENDING and READY while the asset is still in review.
   *
   * Part 10: "waits for an admin" includes the moments before ADMIN_REVIEW, while `process-asset` still works on the copy
   * (PENDING, CONVERTING, VALIDATING; `ASSET_ON_ITS_WAY`): otherwise a second accept made in those seconds would put two
   * assets of one run in review.
   */
  async hasAssetInReview(runId: string, db: PhotoModelDb = this.prisma): Promise<boolean> {
    const rows = await db.$queryRaw<{ id: string }[]>`
      SELECT v.id FROM photo_model_versions v JOIN assets_3d a ON a.id = v.asset_id WHERE v.run_id = ${runId} AND a.status IN ${ASSET_ON_ITS_WAY} LIMIT 1`;
    return rows.length > 0;
  }

  // ------------------------------------------------------------------------------------------------- part 10: accept

  /**
   * Part 10, inside the accept's transaction, which already holds THE PRODUCT LOCK (`lockObjectProduct`): the product's live
   * run of this vendor, locked FOR UPDATE, and the version to accept. Refusals, in this order: NO_RUN (no live run of this
   * vendor's product), WORKING (anything but READY or ACCEPTED: a round is under way or waits), RUN_ENDING (`DUE_RUN`: its
   * set ended, e.g. by an approval, or the product is deleted: the purge is about to end it), IN_REVIEW (`hasAssetInReview`),
   * VERSION_UNKNOWN (not a version of this run), VERSION_UNAVAILABLE (not READY, its files purged, or no model file).
   */
  async lockForAccept(
    input: { vendorId: string; productId: string; versionId: string }, db: PhotoModelDb,
  ): Promise<{ kind: 'OK'; run: PhotoModelRunRow; version: PhotoModelVersionRow } | { kind: 'NO_RUN' | 'WORKING' | 'RUN_ENDING' | 'IN_REVIEW' | 'VERSION_UNKNOWN' | 'VERSION_UNAVAILABLE' }> {
    const [row] = await db.$queryRaw<(RunDbRow & { due: boolean })[]>`
      SELECT ${RUN_COLUMNS}, ${DUE_RUN} AS due
      FROM photo_model_runs r LEFT JOIN products p ON p.id = r.product_id LEFT JOIN capture_evidence e ON e.id = r.evidence_id
      WHERE r.product_id = ${input.productId} AND r.vendor_id = ${input.vendorId} AND r.status IN ${LIVE_RUN}
      FOR UPDATE OF r`;
    if (!row) return { kind: 'NO_RUN' };
    if (row.status !== 'READY' && row.status !== 'ACCEPTED') return { kind: 'WORKING' };
    if (row.due) return { kind: 'RUN_ENDING' };
    if (await this.hasAssetInReview(row.id, db)) return { kind: 'IN_REVIEW' };
    const [version] = await db.$queryRaw<VersionDbRow[]>`
      SELECT ${VERSION_COLUMNS} FROM photo_model_versions v JOIN photo_model_runs r ON r.id = v.run_id WHERE v.id = ${input.versionId} AND v.run_id = ${row.id}`;
    if (!version) return { kind: 'VERSION_UNKNOWN' };
    const parsed = versionOf(version);
    if (parsed.status !== 'READY' || parsed.filesPurged || !isGlbKeyOf(parsed.glbKey, parsed)) return { kind: 'VERSION_UNAVAILABLE' };
    return { kind: 'OK', run: runOf(row), version: parsed };
  }

  /**
   * Part 10, the accept's writes, in the transaction of `lockForAccept` after the asset row was created: the version gets
   * `asset_id`, `accepted_at`, `accepted_by_id` and `acceptance` (the vendor's confirmations and ticks), and the run becomes
   * ACCEPTED (READY -> ACCEPTED, or stays ACCEPTED when an earlier accept's asset was rejected or failed in the pipeline).
   *
   * The accept fields are written once per accept (the database trigger `photo_model_versions_accept_once`): a version that
   * was accepted before, whose asset was then rejected, failed or deleted, has its four fields cleared together first, in
   * a statement of its own; a version whose asset is still on its way, in review or approved is never cleared (the caller
   * has refused that case already; the statement says so again). Throws when a write does not change exactly one row: the
   * caller's transaction is then rolled back, asset included.
   */
  async recordAccept(input: { runId: string; versionId: string; assetId: string; acceptedById: string; acceptance: Record<string, unknown> }, db: PhotoModelDb): Promise<void> {
    const acceptance = json(input.acceptance, 'acceptance');
    await db.$executeRaw`
      UPDATE photo_model_versions v SET asset_id = NULL, accepted_at = NULL, accepted_by_id = NULL, acceptance = NULL
      WHERE v.id = ${input.versionId} AND v.run_id = ${input.runId} AND v.accepted_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM assets_3d a WHERE a.id = v.asset_id AND a.status NOT IN ('REJECTED', 'FAILED'))`;
    const accepted = await db.$executeRaw`
      UPDATE photo_model_versions SET asset_id = ${input.assetId}, accepted_at = now(), accepted_by_id = ${input.acceptedById}, acceptance = ${acceptance}::jsonb
      WHERE id = ${input.versionId} AND run_id = ${input.runId} AND status = 'READY' AND accepted_at IS NULL`;
    if (accepted !== 1) throw new PhotoModelStoreError('INPUT_INVALID', 'the version could not be accepted (not READY, or accepted with an asset that still stands)');
    const moved = await db.$executeRaw`
      UPDATE photo_model_runs SET status = 'ACCEPTED' WHERE id = ${input.runId} AND status IN ('READY', 'ACCEPTED')`;
    if (moved !== 1) throw new PhotoModelStoreError('INPUT_INVALID', 'the run is not idle; the accept is rolled back');
  }

  /**
   * Part 10, in the admin's reject transaction: an asset made by accepting a version was rejected, so its run is READY
   * again (ACCEPTED -> READY) and the vendor may correct it or accept another version. Only while no OTHER accepted version
   * of the run has an asset on its way, in review or approved (then the run stays ACCEPTED). A run that is working (a round
   * queued after the accept) is left alone: its round ends READY by itself (`finishRound`, `failRounds`). Returns the run's
   * id when it moved, else null. The asset's version keeps its accept fields (the admin detail of the rejected asset still
   * shows where it came from); a later accept of that version clears them first (`recordAccept`).
   */
  async readyAfterRejection(assetId: string, db: PhotoModelDb): Promise<string | null> {
    const [row] = await db.$queryRaw<{ id: string }[]>`
      UPDATE photo_model_runs r SET status = 'READY'
      FROM photo_model_versions v
      WHERE v.asset_id = ${assetId} AND r.id = v.run_id AND r.status = 'ACCEPTED'
        AND NOT EXISTS (SELECT 1 FROM photo_model_versions o JOIN assets_3d a ON a.id = o.asset_id
          WHERE o.run_id = r.id AND o.id <> v.id AND (a.status IN ${ASSET_ON_ITS_WAY} OR a.status = 'VALIDATED'))
      RETURNING r.id`;
    return row?.id ?? null;
  }

  /**
   * Part 10, for the admin's approve: the photo set the accepted model was BUILT FROM (the run's `evidence_id`), so the
   * approval expires exactly that set (`CaptureEvidenceService.expireForApprovedAsset`). Null when the asset was not made by
   * an accept (or its run lost its set already).
   */
  async photoSetOfAcceptedAsset(assetId: string, db: PhotoModelDb): Promise<string | null> {
    const [row] = await db.$queryRaw<{ evidence_id: string | null }[]>`
      SELECT r.evidence_id FROM photo_model_versions v JOIN photo_model_runs r ON r.id = v.run_id WHERE v.asset_id = ${assetId}`;
    return row?.evidence_id ?? null;
  }

  /**
   * Part 10, for the admin detail: when the run's files (renders, model file) are due for deletion at the latest: the run's
   * own date or its set's expiry, whichever is first (an approval or a withdrawal moves the set's). The purge deletes them
   * after the run has ended and its grace passed (`PHOTO_MODEL_PURGE_GRACE_SECONDS`).
   */
  async filesDueAt(runId: string, db: PhotoModelDb = this.prisma): Promise<Date | null> {
    const [row] = await db.$queryRaw<{ due: Date | null }[]>`
      SELECT LEAST(r.purge_due_at, e.expires_at) AS due FROM photo_model_runs r LEFT JOIN capture_evidence e ON e.id = r.evidence_id WHERE r.id = ${runId}`;
    return row?.due ?? null;
  }

  /** NOT SCOPED TO A VENDOR: for the admin (after `runOfAcceptedAsset`) and the runner. The versions of a run, newest first by `n`. */
  async versionsOfRunUnscoped(runId: string, db: PhotoModelDb = this.prisma): Promise<PhotoModelVersionRow[]> {
    const rows = await db.$queryRaw<VersionDbRow[]>`
      SELECT ${VERSION_COLUMNS} FROM photo_model_versions v JOIN photo_model_runs r ON r.id = v.run_id WHERE v.run_id = ${runId} ORDER BY v.n DESC`;
    return rows.map(versionOf);
  }

  /** A whole version of a run, for the runner only (the base of the next round): its draft, frame, build report and frame hashes. */
  async versionForRunner(runId: string, versionId: string): Promise<PhotoModelVersionFull | null> {
    const [row] = await this.prisma.$queryRaw<VersionFullDbRow[]>`
      SELECT ${VERSION_COLUMNS}, v.draft, v.frame, v.build_report, v.frame_shas, v.validation, v.script
      FROM photo_model_versions v JOIN photo_model_runs r ON r.id = v.run_id WHERE v.id = ${versionId} AND v.run_id = ${runId}`;
    if (!row) return null;
    return {
      ...versionOf(row), script: typeof row.script === 'string' ? row.script : null, draft: row.draft, frame: row.frame, buildReport: row.build_report, validation: row.validation,
      frameShas: Array.isArray(row.frame_shas) ? row.frame_shas.filter((sha): sha is string => typeof sha === 'string') : [],
    };
  }

  /**
   * For the admin (owner answer 3): the run behind an asset, only when that asset was made by accepting one of its
   * versions. An admin never reaches a run nobody accepted. Returns the run and the accepted version's id, or null.
   */
  async runOfAcceptedAsset(assetId: string): Promise<{ run: PhotoModelRunRow; versionId: string; linked: boolean; acceptance: unknown; acceptedById: string | null } | null> {
    // Review minor 1: through the asset's own accept row, so an asset whose version was accepted again since (the version
    // then names the newer asset) still reaches its run, its version and ITS acceptance record. `linked` says whether the
    // version still names this asset.
    const [row] = await this.prisma.$queryRaw<(RunDbRow & { version_id: string; linked: boolean; acceptance: unknown; accepted_by_id: string | null })[]>`
      SELECT ${RUN_COLUMNS}, p.version_id, (v.asset_id IS NOT DISTINCT FROM p.asset_id) AS linked, p.acceptance, p.accepted_by_id
      FROM photo_model_accepts p JOIN photo_model_runs r ON r.id = p.run_id JOIN photo_model_versions v ON v.id = p.version_id
      WHERE p.asset_id = ${assetId}`;
    if (row) return { run: runOf(row), versionId: row.version_id, linked: row.linked === true, acceptance: row.acceptance, acceptedById: row.accepted_by_id };
    // An asset with no accept row (written outside the accept: none should exist after the migration's backfill, but a row of
    // the version is still the truth): the version that names it, linked by definition, with the version's record.
    const [linkedRow] = await this.prisma.$queryRaw<(RunDbRow & { version_id: string; acceptance: unknown; accepted_by_id: string | null })[]>`
      SELECT ${RUN_COLUMNS}, v.id AS version_id, v.acceptance, v.accepted_by_id FROM photo_model_versions v JOIN photo_model_runs r ON r.id = v.run_id WHERE v.asset_id = ${assetId}`;
    return linkedRow ? { run: runOf(linkedRow), versionId: linkedRow.version_id, linked: true, acceptance: linkedRow.acceptance, acceptedById: linkedRow.accepted_by_id } : null;
  }

  /** For the admin: accepted versions, newest accept first, as a keyset page (`before` is the last row's `acceptedAt`). */
  async acceptedVersions(limit: number, before: Date | null = null): Promise<PhotoModelVersionRow[]> {
    const rows = await this.prisma.$queryRaw<VersionDbRow[]>`
      SELECT ${VERSION_COLUMNS} FROM photo_model_versions v JOIN photo_model_runs r ON r.id = v.run_id
      WHERE v.accepted_at IS NOT NULL ${before === null ? Prisma.empty : Prisma.sql`AND v.accepted_at < ${before}`}
      ORDER BY v.accepted_at DESC, v.id DESC
      LIMIT ${limit}`;
    return rows.map(versionOf);
  }
}

/**
 * Ends live runs whose files are due (`DUE_RUN`) and that match `filter`. With a `limit` it skips rows another transaction
 * holds (the sweep); without one it waits for them (enrolment, which must not leave a dead run in the way).
 */
async function endDueRuns(db: PhotoModelDb, filter: Prisma.Sql, limit: number | null, charge: PhotoModelCharge): Promise<{ id: string }[]> {
  return endRuns(db, Prisma.sql`
      SELECT r.id, r.vendor_id, r.round_id, CASE WHEN r.product_id IS NULL OR p.deleted_at IS NOT NULL THEN 'PRODUCT_GONE' WHEN r.vendor_id IS NULL THEN 'VENDOR_GONE'
                        -- Review minor 3: a run whose accepted model was approved ends because of that approval.
                        WHEN EXISTS (SELECT 1 FROM photo_model_versions av JOIN assets_3d aa ON aa.id = av.asset_id WHERE av.run_id = r.id AND aa.status = 'VALIDATED') THEN 'MODEL_APPROVED'
                        WHEN r.evidence_id IS NULL OR e.purged_at IS NOT NULL OR e.expires_at <= now() THEN 'EVIDENCE_GONE' ELSE 'PURGE_DUE' END AS reason,
        ${UNSTARTED} AS unstarted, ${SET_RAN_OUT} AS ran_out
      FROM photo_model_runs r
      LEFT JOIN products p ON p.id = r.product_id
      LEFT JOIN capture_evidence e ON e.id = r.evidence_id
      WHERE r.status IN ${LIVE_RUN} AND ${filter} AND ${DUE_RUN}
      ORDER BY r.created_at, r.id
      ${limit === null ? Prisma.sql`FOR UPDATE OF r` : Prisma.sql`LIMIT ${limit} FOR UPDATE OF r SKIP LOCKED`}`, charge);
}

/**
 * Ends the runs `due` selects (`id`, `vendor_id`, `round_id`, `reason`; rows locked FOR UPDATE by it): EXPIRED with the
 * reason, and what goes with it. OC-17 B4: the round an ended run was working on is refunded in `db` (the caller's
 * transaction) unless it already made a READY version.
 */
async function endRuns(db: PhotoModelDb, due: Prisma.Sql, charge: PhotoModelCharge): Promise<{ id: string }[]> {
  const rows = await db.$queryRaw<EndedRound[]>`
    WITH due AS (${due}),
    ended AS (
      UPDATE photo_model_runs r SET status = 'EXPIRED', failure_code = due.reason, finished_at = now(),
        ${CLEAR_LEASE}, ${CLEAR_WORKER}, ${CLEAR_ROUND}, ${CLEAR_WAITS}
      FROM due WHERE r.id = due.id
      RETURNING r.id, due.vendor_id, due.round_id, due.reason, due.unstarted, due.ran_out),
    versions AS (
      UPDATE photo_model_versions v SET status = 'FAILED', failure_code = 'RUN_ENDED', rendered_at = now()
      FROM ended WHERE v.run_id = ended.id AND v.status = 'RENDERING'
      RETURNING v.id),
    questions AS (
      UPDATE photo_model_questions q SET status = 'CLOSED' FROM ended WHERE q.run_id = ended.id AND q.status = 'OPEN'
      RETURNING q.id)
    SELECT id, vendor_id, round_id, (${UNFINISHED_ROUND('ended')} AND (unstarted OR NOT ${ENDED_BY_VENDOR(Prisma.sql`reason`)})) AS refund FROM ended`;
  await refundEnded(charge, db, rows);
  return rows.map((row) => ({ id: row.id }));
}

/** OC-17 B4: a run that ended (or failed its round), with the round it was working on and whether that round is refunded. */
interface EndedRound { id: string; vendor_id: string | null; round_id: string | null; refund: boolean | null; paid?: boolean | null; status?: string; asked_by_id?: string | null }

/** Who asked for a round (`id`, `round_id` of `of`): the correction's author, else the answers'; read before a failed round's answers are taken back. */
const ROUND_AUTHOR = (of: Prisma.Sql): Prisma.Sql => Prisma.sql`COALESCE(
  (SELECT c.created_by_id FROM photo_model_corrections c WHERE c.run_id = ${of}.id AND c.round_id = ${of}.round_id ORDER BY c.position LIMIT 1),
  (SELECT q.answered_by_id FROM photo_model_questions q WHERE q.run_id = ${of}.id AND q.answer_round_id = ${of}.round_id ORDER BY q.id LIMIT 1))`;
/** OC-37 §6: `finishRound`'s own statement writes the notice, so a finished round and its notice are one. */
const NOTICE_OF_DONE = Prisma.sql`noticed AS (
        INSERT INTO photo_model_notices (round_id, run_id, kind, asked_by_id) SELECT round_id, id, 'READY', ${ROUND_AUTHOR(Prisma.sql`done`)} FROM done ON CONFLICT (round_id) DO NOTHING RETURNING round_id),
      `;

/** The run's round has started no paid call yet, or (OC-36) it is held by our own money ceiling: the vendor owes nothing for a round we stopped. */
const UNSTARTED = Prisma.sql`((jsonb_array_length(r.round_tasks) = 0 AND r.round_calls = 0) OR r.status = 'WAITING_BUDGET')`;
/** The run's photo set lived its 30 days (or is unknown): nobody ended it early. */
const SET_RAN_OUT = Prisma.sql`NOT EXISTS (SELECT 1 FROM capture_evidence se WHERE se.id = r.evidence_id AND se.expires_at < se.created_at + interval '29 days')`;
/**
 * OC-36 (security review): ends the vendor causes itself. Without this rule a vendor could let a round spend our money, replace
 * the photos and have every credit back. Reads `ran_out` of the row beside `reason`.
 */
const ENDED_BY_VENDOR = (reason: Prisma.Sql): Prisma.Sql => Prisma.sql`(${reason} IN ('SET_REPLACED', 'PRODUCT_GONE', 'CONSENT_WITHDRAWN') OR (${reason} = 'EVIDENCE_GONE' AND NOT ran_out))`;

/** True when the round (`<alias>.round_id`) made no READY version: it ended without one, so its charge goes back. */
const UNFINISHED_ROUND = (alias: 'ended' | 'cancelled'): Prisma.Sql => Prisma.sql`(${Prisma.raw(alias)}.round_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM photo_model_versions fv WHERE fv.run_id = ${Prisma.raw(alias)}.id AND fv.round_id = ${Prisma.raw(alias)}.round_id AND fv.status = 'READY'))`;

/**
 * Refunds, in `db`, each ended round marked `refund` (a run without a vendor, or a run with no round, has nothing to give back).
 * In vendor order (OC-36): a refund locks the vendor's row, and two sweeps must not lock two vendors in opposite order.
 */
async function refundEnded(charge: PhotoModelCharge, db: PhotoModelDb, rows: readonly EndedRound[]): Promise<void> {
  for (const row of [...rows].sort((a, b) => (a.vendor_id ?? '').localeCompare(b.vendor_id ?? ''))) {
    if (row.refund === true && row.vendor_id !== null && row.round_id !== null) await charge.refund(row.vendor_id, photoModelChargeKey(row.id, row.round_id), db);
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
