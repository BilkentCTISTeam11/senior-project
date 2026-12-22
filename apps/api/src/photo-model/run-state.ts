/**
 * OC-10a part 2b: the state machine of a photo model run, as pure functions (spec D1, D4, D7, D10, D11; review B4, B5, M8).
 * No database, no clock, no model call. `run-store.ts` writes what these functions allow; the runner (part 7) asks them what
 * a failure does. The lists here are the values of the text columns of `photo_model_runs` and `photo_model_versions` (the
 * migration's CHECKs repeat them; `run-state.spec.ts` reads the migration and fails when the two differ).
 *
 * Plan rule 21: nothing here ranks versions. A version has a number `n` (its order in time) and a status; there is no
 * "best", no score and no function that compares two versions.
 */
import type { AiErrorCode } from '../ai/ai.errors';
import { AGENT_ESCALATED_TIER, AGENT_REVISE_CAPS, AGENT_REVISE_ESCALATED_CAPS, AGENT_TIERS } from './agent-tier';
import type { PhotoModelTask } from './call-limits';

// --------------------------------------------------------------------------------------------------------------- statuses

export const PHOTO_MODEL_RUN_STATUSES = [
  'PENDING', 'RUNNING', 'WAITING_WORKER', 'WAITING_VENDOR', 'WAITING_BUDGET', 'READY', 'ACCEPTED', 'FAILED', 'CANCELLED', 'EXPIRED',
] as const;
export type PhotoModelRunStatus = (typeof PHOTO_MODEL_RUN_STATUSES)[number];

/** D10: a product has at most one run in one of these (the partial unique index). The other three are ended. */
export const PHOTO_MODEL_LIVE_STATUSES = ['PENDING', 'RUNNING', 'WAITING_WORKER', 'WAITING_VENDOR', 'WAITING_BUDGET', 'READY', 'ACCEPTED'] as const;
/** A round is under way (queued, being worked on, or waiting). Exactly these statuses carry a round on the row. */
export const PHOTO_MODEL_WORKING_STATUSES = ['PENDING', 'RUNNING', 'WAITING_WORKER', 'WAITING_VENDOR', 'WAITING_BUDGET'] as const;
/** No round is under way and a version can be looked at: the only statuses in which a correction round may be queued (M8). */
export const PHOTO_MODEL_IDLE_STATUSES = ['READY', 'ACCEPTED'] as const;
export const PHOTO_MODEL_ENDED_STATUSES = ['FAILED', 'CANCELLED', 'EXPIRED'] as const;

const among = (list: readonly string[], value: string): boolean => list.includes(value);
export const isLiveStatus = (status: PhotoModelRunStatus): boolean => among(PHOTO_MODEL_LIVE_STATUSES, status);
export const isWorkingStatus = (status: PhotoModelRunStatus): boolean => among(PHOTO_MODEL_WORKING_STATUSES, status);
export const isIdleStatus = (status: PhotoModelRunStatus): boolean => among(PHOTO_MODEL_IDLE_STATUSES, status);
export const isEndedStatus = (status: PhotoModelRunStatus): boolean => among(PHOTO_MODEL_ENDED_STATUSES, status);

/**
 * Every change of status a run may make. A change of step inside RUNNING is not a change of status (`mayStep`).
 *  - PENDING -> RUNNING: the claim. RUNNING -> PENDING: released for a later attempt (busy, a transient fault).
 *  - PENDING -> FAILED or READY: only `failInterrupted`, for a run released after its third counted claim of one step (the
 *    claim never takes it again); it fails its round exactly as a RUNNING run under a lapsed lease does.
 *  - RUNNING -> WAITING_*: a worker job, the size question, a budget. WAITING_WORKER and WAITING_BUDGET come back through
 *    the claim (RUNNING); WAITING_VENDOR comes back through the vendor's answer (PENDING).
 *  - RUNNING -> READY: the round's version is rendered, or the round failed and an earlier version stands (`roundFailureTarget`).
 *  - READY <-> ACCEPTED: accept, and an admin's rejection. Both -> PENDING: a correction, answers or added photos are queued.
 *  - any live status -> CANCELLED (the vendor, a replaced set, a withdrawn consent) or EXPIRED (its files are due for the purge).
 *  - an ended run never changes status again; a FAILED or CANCELLED run that is purged keeps its status and gets `purgedAt`.
 */
export const PHOTO_MODEL_TRANSITIONS = {
  // Review of part 9 (M5): a failed round of a run whose accepted model is in review or approved goes back to ACCEPTED.
  PENDING: ['RUNNING', 'READY', 'ACCEPTED', 'FAILED', 'CANCELLED', 'EXPIRED'],
  RUNNING: ['PENDING', 'WAITING_WORKER', 'WAITING_VENDOR', 'WAITING_BUDGET', 'READY', 'ACCEPTED', 'FAILED', 'CANCELLED', 'EXPIRED'],
  WAITING_WORKER: ['RUNNING', 'CANCELLED', 'EXPIRED'],
  WAITING_VENDOR: ['PENDING', 'CANCELLED', 'EXPIRED'],
  WAITING_BUDGET: ['RUNNING', 'CANCELLED', 'EXPIRED'],
  READY: ['PENDING', 'ACCEPTED', 'CANCELLED', 'EXPIRED'],
  ACCEPTED: ['PENDING', 'READY', 'CANCELLED', 'EXPIRED'],
  FAILED: [],
  CANCELLED: [],
  EXPIRED: [],
} as const satisfies Record<PhotoModelRunStatus, readonly PhotoModelRunStatus[]>;

export function canTransition(from: PhotoModelRunStatus, to: PhotoModelRunStatus): boolean {
  return among(PHOTO_MODEL_TRANSITIONS[from], to);
}

/** The statuses the runner's claim takes (each under its own "due" condition, `PhotoModelRunStore.claim`). */
export const PHOTO_MODEL_CLAIMABLE_STATUSES = ['PENDING', 'RUNNING', 'WAITING_WORKER', 'WAITING_BUDGET'] as const;

// ------------------------------------------------------------------------------------------------------------------ steps

/**
 * D1's table. `BUILD` is build and code checks together (no call, no worker); `FRAME` includes its one fix.
 * Plan rule 32(f) (2026-11-16): the photo route no longer measures the product's scan. `SCAN_MEASURE` and `SIZE_QUESTION`
 * stay as values only so that a run stored before it still parses (the database CHECK lists them; no migration): no round
 * enters them now, and a run found at either goes on to DRAFT.
 */
export const PHOTO_MODEL_STEPS = [
  'PREPARE', 'SCAN_MEASURE', 'SIZE_QUESTION', 'DRAFT', 'REVISE', 'BUILD', 'FIX', 'FRAME', 'RENDER', 'READY',
  // OC-17 (spec §3): the DETAILED engine's own steps (`PHOTO_MODEL_DETAILED_STEPS`); PREPARE, RENDER and READY are shared.
  'CLASSIFY', 'AGENT', 'AGENT_BUILD', 'AGENT_CHECK', 'FINISH',
] as const;
export type PhotoModelStep = (typeof PHOTO_MODEL_STEPS)[number];

/**
 * OC-17 (spec §2.3, §3): how a run builds its model, chosen at enrolment and never changed. FAST is the parts list of
 * OC-10a (every row stored before OC-17 is FAST: the column's default). DETAILED is the script agent: a tool-use
 * conversation that writes a forma script, with steps, a call counter and a reserve of its own.
 */
export const PHOTO_MODEL_ENGINES = ['FAST', 'DETAILED'] as const;
export type PhotoModelEngine = (typeof PHOTO_MODEL_ENGINES)[number];
export const isPhotoModelEngine = (value: unknown): value is PhotoModelEngine => typeof value === 'string' && among(PHOTO_MODEL_ENGINES, value);

/**
 * The steps only a DETAILED round takes: CLASSIFY (one classifier call), AGENT (one paid call of the agent and its inline
 * zooms), AGENT_BUILD (the worker's sculpt job), AGENT_CHECK (the reviewer's calls), FINISH (materials, checks and the
 * version; then the shared RENDER).
 */
export const PHOTO_MODEL_DETAILED_STEPS = ['CLASSIFY', 'AGENT', 'AGENT_BUILD', 'AGENT_CHECK', 'FINISH'] as const satisfies readonly PhotoModelStep[];

/** What makes a round: the first model, a correction, the answers of one sitting, photos added to the set. */
export const PHOTO_MODEL_ROUND_ORIGINS = ['FIRST', 'CORRECTION', 'ANSWER', 'PHOTOS_ADDED'] as const;
export type PhotoModelRoundOrigin = (typeof PHOTO_MODEL_ROUND_ORIGINS)[number];

/** D6: the layer a correction is restricted to, chosen by the vendor. */
export const PHOTO_MODEL_LAYERS = ['FRAME', 'PARTS', 'SURFACE'] as const;
export type PhotoModelLayer = (typeof PHOTO_MODEL_LAYERS)[number];

/** A round as the state machine sees it. `layer` is set exactly for a CORRECTION. `engine` is the run's; left out, FAST. */
export interface PhotoModelRound {
  origin: PhotoModelRoundOrigin;
  layer: PhotoModelLayer | null;
  engine?: PhotoModelEngine;
}

const STEP_NEXT = {
  // Rule 32(f): the runner never takes PREPARE -> SCAN_MEASURE or SCAN_MEASURE -> SIZE_QUESTION any more (it goes PREPARE ->
  // DRAFT, and a stored run at SCAN_MEASURE -> DRAFT). The table keeps them so the stores' own guards and their database
  // checks, and the worker's write guard, stay as they were for rows stored before.
  PREPARE: ['SCAN_MEASURE', 'DRAFT', 'REVISE', 'FRAME'],
  SCAN_MEASURE: ['SIZE_QUESTION', 'DRAFT'],
  SIZE_QUESTION: ['DRAFT'],
  DRAFT: ['BUILD'],
  REVISE: ['BUILD'],
  BUILD: ['FIX', 'FRAME', 'RENDER'],
  FIX: ['BUILD'],
  FRAME: ['RENDER'],
  RENDER: ['READY'],
  READY: [],
  // OC-17: no FAST round enters or leaves a DETAILED step (`PHOTO_MODEL_DETAILED_STEP_NEXT` is the other engine's table).
  CLASSIFY: [],
  AGENT: [],
  AGENT_BUILD: [],
  AGENT_CHECK: [],
  FINISH: [],
} as const satisfies Record<PhotoModelStep, readonly PhotoModelStep[]>;
export const PHOTO_MODEL_STEP_NEXT: Record<PhotoModelStep, readonly PhotoModelStep[]> = STEP_NEXT;

/**
 * OC-17 (spec §3, §5.1): the order of a DETAILED round. PREPARE -> CLASSIFY -> AGENT for a first round; PREPARE -> AGENT
 * where the tier is already known (a revision round, §5.6, and a round run at a fixed tier). AGENT is the loop: after one
 * paid call it stays (zooms only: an advance to the same step, which starts the step's claims again), hands a build to
 * the worker, runs the reviewer, or finishes; a build and a check come back to AGENT. FINISH makes the version, and the
 * shared RENDER and READY follow. No FAST step is reachable.
 */
const DETAILED_STEP_NEXT = {
  PREPARE: ['CLASSIFY', 'AGENT'],
  CLASSIFY: ['AGENT'],
  AGENT: ['AGENT', 'AGENT_BUILD', 'AGENT_CHECK', 'FINISH'],
  AGENT_BUILD: ['AGENT'],
  AGENT_CHECK: ['AGENT'],
  FINISH: ['RENDER'],
  RENDER: ['READY'],
  READY: [],
  SCAN_MEASURE: [],
  SIZE_QUESTION: [],
  DRAFT: [],
  REVISE: [],
  BUILD: [],
  FIX: [],
  FRAME: [],
} as const satisfies Record<PhotoModelStep, readonly PhotoModelStep[]>;
export const PHOTO_MODEL_DETAILED_STEP_NEXT: Record<PhotoModelStep, readonly PhotoModelStep[]> = DETAILED_STEP_NEXT;

/** Steps of the first round only: a draft is written once (D1); the two legacy steps of rule 32(f) belonged to it too. */
const FIRST_ONLY: readonly PhotoModelStep[] = ['SCAN_MEASURE', 'SIZE_QUESTION', 'DRAFT'];

/**
 * Whether a round may go from `from` to `to`.
 *  - Order: D1's table (`PHOTO_MODEL_STEP_NEXT`). The only loop is BUILD -> FIX -> BUILD, bounded by `mayCall` (one fix).
 *  - The first round drafts; every later round revises instead. Rule 32(f): the runner no longer measures a scan or asks
 *    the size (it never goes PREPARE -> SCAN_MEASURE); a legacy run found at SCAN_MEASURE goes on to DRAFT.
 *  - Only a FRAME correction goes from PREPARE straight to FRAME (`replaceFrame`: nothing else changes, D6). A FRAME
 *    correction that cannot run as one (D4's condition does not hold) goes PREPARE -> REVISE like a PARTS round. Since rule
 *    32(f) the condition never holds (it needs a scan's landmarks), so every FRAME correction runs as PARTS.
 */
export function mayStep(round: PhotoModelRound, from: PhotoModelStep, to: PhotoModelStep): boolean {
  // OC-17: a DETAILED round follows its own table, so neither engine can take a step of the other. Only a first round is
  // classified (a revision keeps its base version's tier, spec §5.6).
  if ((round.engine ?? 'FAST') === 'DETAILED') {
    return among(PHOTO_MODEL_DETAILED_STEP_NEXT[from], to) && !(to === 'CLASSIFY' && round.origin !== 'FIRST');
  }
  if (!among(PHOTO_MODEL_STEP_NEXT[from], to)) return false;
  const first = round.origin === 'FIRST';
  if (among(FIRST_ONLY, to) && !first) return false;
  if (to === 'REVISE' && first) return false;
  if (from === 'PREPARE' && to === 'FRAME') return round.origin === 'CORRECTION' && round.layer === 'FRAME';
  return true;
}

/** The step a queued round starts at. */
export const PHOTO_MODEL_FIRST_STEP: PhotoModelStep = 'PREPARE';

/** The status a run has while it is at a step and nobody holds its lease: the two worker steps and the one question wait. */
export function waitingStatusOf(step: PhotoModelStep): 'WAITING_WORKER' | 'WAITING_VENDOR' | null {
  if (step === 'SCAN_MEASURE' || step === 'RENDER' || step === 'AGENT_BUILD') return 'WAITING_WORKER';
  if (step === 'SIZE_QUESTION') return 'WAITING_VENDOR';
  return null;
}

/** The steps a worker job belongs to (D1): `photo-model-scan` and `photo-model-render`; OC-17: `photo-model-sculpt` at AGENT_BUILD. */
export const PHOTO_MODEL_WORKER_STEPS = ['SCAN_MEASURE', 'RENDER', 'AGENT_BUILD'] as const;
export type PhotoModelWorkerStep = (typeof PHOTO_MODEL_WORKER_STEPS)[number];

/**
 * D4, D7 ("the one waiting rule"): a run waits for the vendor only for the size mismatch found by a check, before DRAFT.
 * Every other question travels with its version and is answered whenever the vendor likes; it never holds a run.
 */
export function questionHoldsRun(question: { source: string; code: string }): boolean {
  return question.source === 'CHECK' && question.code === 'SIZE_MISMATCH';
}

/** Whether a row may be put in WAITING_VENDOR: only at the size question (the database CHECK says the same). */
export function mayWaitForVendor(step: PhotoModelStep): boolean {
  return step === 'SIZE_QUESTION';
}

// ------------------------------------------------------------------------------------------------------------ paid calls

/**
 * How a round runs, for its calls: the first model, a frame round (`replaceFrame`), or a revise round (PARTS, SURFACE,
 * answers, added photos, and a FRAME correction where D4's condition does not hold).
 */
export type PhotoModelRoundKind = 'FIRST' | 'FRAME' | 'REVISE';

export function roundKindOf(round: PhotoModelRound, frameConditionHolds: boolean): PhotoModelRoundKind {
  if (round.origin === 'FIRST') return 'FIRST';
  return round.origin === 'CORRECTION' && round.layer === 'FRAME' && frameConditionHolds ? 'FRAME' : 'REVISE';
}

/**
 * D1 / review B5.3: the paid tasks of one round, each at most once: 5 for the first model, 3 for a revise round, 2 for a
 * frame round. Whatever still fails after them is a flag or a question, never another call.
 */
export const PHOTO_MODEL_ROUND_TASKS = {
  FIRST: ['draft', 'repair', 'fix', 'frame', 'frameFix'],
  REVISE: ['revise', 'repair', 'fix'],
  FRAME: ['frame', 'frameFix'],
} as const satisfies Record<PhotoModelRoundKind, readonly PhotoModelTask[]>;

/** One call that ended in a transient fault (timeout, 5xx, abort) is sent once more, as the judge does: two starts of a task at most. */
export const PHOTO_MODEL_TASK_MAX_STARTS = 2;
/** The most entries `round_tasks` can hold: five tasks, each started twice. */
export const PHOTO_MODEL_ROUND_MAX_STARTS = PHOTO_MODEL_ROUND_TASKS.FIRST.length * PHOTO_MODEL_TASK_MAX_STARTS;

/**
 * Whether a round may start `task` now. `started` is the row's `round_tasks`: every call the round has started, in order,
 * written before the call is sent (a call that dies with its process is still counted).
 *  - a task outside the round's list is never allowed;
 *  - a first start is allowed while the task has not been started;
 *  - `retry: true` (the same task again after a transient fault) is allowed exactly once.
 */
export function mayCall(kind: PhotoModelRoundKind, started: readonly string[], task: PhotoModelTask, options: { retry?: boolean } = {}): boolean {
  if (!among(PHOTO_MODEL_ROUND_TASKS[kind], task)) return false;
  const starts = started.filter((entry) => entry === task).length;
  return options.retry ? starts === 1 : starts === 0;
}

/**
 * OC-17 (spec §2.5, §3): a DETAILED round has no tasks. Its paid calls (the classifier, the agent's, the reviewer's; a
 * transient retry is one more) are counted in the row's `round_calls`, written before each call is sent
 * (`PhotoModelRunStore.noteAgentCall`); `round_tasks` stays empty and `mayCall` / `noteCall` are never asked.
 *  - `PHOTO_MODEL_ROUND_CALLS_MAX` is the backstop the database CHECK repeats; the tier's own cap (24 to 40) is the working bound.
 *  - `PHOTO_MODEL_AGENT_CALL_STEPS`: the steps a call may be counted at.
 */
export const PHOTO_MODEL_ROUND_CALLS_MAX = 64;
export const PHOTO_MODEL_AGENT_CALL_STEPS = ['CLASSIFY', 'AGENT', 'AGENT_CHECK'] as const satisfies readonly PhotoModelStep[];

/** Whether a DETAILED round that has started `calls` calls may start one more under `cap` (never above the backstop). */
export function mayAgentCall(calls: number, cap: number): boolean {
  return Number.isInteger(cap) && cap >= 1 && Number.isInteger(calls) && calls >= 0 && calls < Math.min(cap, PHOTO_MODEL_ROUND_CALLS_MAX);
}

// --------------------------------------------------------------------------------------------------------------- failures

/** What a worker job writes instead of a result (D1). */
export const PHOTO_MODEL_WORKER_FAILURE_CODES = ['BLENDER_UNAVAILABLE', 'RENDER_FAILED', 'VALIDATION', 'SCAN_UNREADABLE', 'SCULPT_UNAVAILABLE'] as const;
export type PhotoModelWorkerFailureCode = (typeof PHOTO_MODEL_WORKER_FAILURE_CODES)[number];

/**
 * Worker failures that are the model's fault: they end the version (FAILED) in the worker's own write. After any other code
 * (BLENDER_UNAVAILABLE) the version stays RENDERING until the runner has read the code and decided: today `workerFailureEffect`
 * fails the round, and `failRound` then ends the version.
 */
export const PHOTO_MODEL_VERSION_FAILURE_CODES = ['RENDER_FAILED', 'VALIDATION'] as const;
export const workerFailureEndsVersion = (code: string): boolean => among(PHOTO_MODEL_VERSION_FAILURE_CODES, code);

/** Why a round failed, beside the worker's codes and the `AiErrorCode`s (which are stored as they are). */
export const PHOTO_MODEL_ROUND_FAILURE_CODES = [
  /** No result after the second deadline of a worker job (B4). */
  'WORKER_TIMEOUT',
  /** The process died three times at the same step. */
  'INTERRUPTED',
  /** The draft did not parse or build, the one repair included. */
  'DRAFT_UNUSABLE',
  /** The photos could not be read or the build thread failed for a reason that is not the draft's. */
  'INPUTS_UNREADABLE',
  /** The live set no longer starts with the frames the base version was built from (M7). */
  'SET_CHANGED',
  /** A required slot or the product's size is missing at PREPARE. */
  'NOT_READY_TO_BUILD',
  'INTERNAL',
] as const;
export type PhotoModelRoundFailureCode = (typeof PHOTO_MODEL_ROUND_FAILURE_CODES)[number];

/** Why a run was cancelled or expired (it then has no files any more, or soon will not). */
export const PHOTO_MODEL_END_CODES = [
  'CANCELLED_BY_VENDOR', 'SET_REPLACED', 'CONSENT_WITHDRAWN', 'ADMIN',
  /** Set by the purge's claim, from what made the run due: */
  'EVIDENCE_GONE', 'PRODUCT_GONE', 'VENDOR_GONE', 'PURGE_DUE',
  /** Review of part 10 (minor 3): its accepted model was approved, which ended its photo set. */
  'MODEL_APPROVED',
] as const;
export type PhotoModelEndCode = (typeof PHOTO_MODEL_END_CODES)[number];

/** The code of a run that waits for a budget. `VENDOR_BUDGET` is the vendor's own month; the other is the capture, build or app ceiling. */
export const PHOTO_MODEL_BUDGET_CODES = ['VENDOR_BUDGET', 'AI_BUDGET_EXCEEDED'] as const;
export const PHOTO_MODEL_VENDOR_BUDGET_CODE = 'VENDOR_BUDGET';
/** A capture, build or app ceiling is looked at again after this long (the judge's `JUDGE_BUDGET_RETRY_MS`): a raised budget is then noticed. */
export const PHOTO_MODEL_BUDGET_RECHECK_MS = 6 * 60 * 60_000;

/**
 * How long a run waits for a budget (orchestrator's choice, 2026-11-15). The vendor's own monthly ceiling cannot change
 * before the month does: the run waits for the start of the next UTC month. Any other ceiling (capture, builds, app) is
 * checked again every six hours. Either way the vendor sees the date, never an amount.
 */
export function budgetWaitOf(code: string): { until: 'NEXT_UTC_MONTH' } | { until: 'RECHECK'; afterMs: number } {
  return code === PHOTO_MODEL_VENDOR_BUDGET_CODE ? { until: 'NEXT_UTC_MONTH' } : { until: 'RECHECK', afterMs: PHOTO_MODEL_BUDGET_RECHECK_MS };
}

/** Every failure code this file knows; the store accepts any code of the form `^[A-Z][A-Z0-9_]{1,63}$` (as the database does). */
export const PHOTO_MODEL_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;

export const PHOTO_MODEL_WORKER_MAX_TRIES = 2;
/** D1: an unavailable Blender at a render pauses enrolment (the runner keeps the pause in memory, as the judge keeps its own). */
export const PHOTO_MODEL_BLENDER_PAUSE_MS = 30 * 60_000;
/** OC-17 (spec §5.7): an unavailable sculpt sandbox pauses DETAILED starts only (`PhotoModelPause.pauseDetailedStarts`); FAST goes on. */
export const PHOTO_MODEL_SCULPT_PAUSE_MS = 30 * 60_000;
export const PHOTO_MODEL_BUSY_RETRY_MS = 60_000;
/**
 * OC-30 step 0 (`sc-4f`, S0.2.1): a DETAILED call refused before the model answered (the vendor's call lease, `AI_BUSY`; the
 * provider's 429, `AI_RATE_LIMITED`, never billed) is not a call: its count is given back and the row tried again after 15 s
 * (the provider's retry-after when longer). Batch 1: the 60 s retry, counted each time, burned 2 to 14 round calls a run and
 * held conversations idle past the 5-minute cache (M49's review cut, M60's finding never applied).
 */
export const PHOTO_MODEL_BUSY_RETRY_MS_SC4F = 15_000;
/** OC-30 step 0: whether a failed call's code is one the model never answered (`PHOTO_MODEL_AI_FAILURES` row BUSY). */
export const notAnsweredByModel = (code: AiErrorCode): boolean => PHOTO_MODEL_AI_FAILURES[code] === 'BUSY';
export const PHOTO_MODEL_TRANSIENT_RETRY_MS = 15 * 60_000;
export const PHOTO_MODEL_CONFIG_PAUSE_MS = 30 * 60_000;
/** Claims of one step without an advance before the run is given up as INTERRUPTED (the database CHECK allows 0 to 3). */
export const PHOTO_MODEL_MAX_ATTEMPTS = 3;

/**
 * What a failure does to the claimed run.
 *  - `REENQUEUE`: the worker job is sent once more (tries + 1, a new deadline).
 *  - `CONTINUE_UNMEASURED`: the scan gave no measure; the round goes on to DRAFT and the frame will be FRAME_UNMEASURED.
 *  - `REPAIR`: the one repair call (the answer did not parse or build).
 *  - `KEEP_PREVIOUS`: the answer of a fix or frame call is unusable; the round goes on with what it had, and what still
 *    fails is a flag or a question (D1: never another call).
 *  - `RELEASE`: back to PENDING for a later attempt; `countAttempt: false` gives the claim's attempt back (nothing was billed).
 *  - `WAIT_BUDGET`: WAITING_BUDGET with the fault's code, for as long as `budgetWaitOf` says; the vendor sees a date and no amount (B5.6).
 *  - `FAIL_ROUND`: the round is over without a version (`roundFailureTarget` says where the run goes).
 */
export type PhotoModelFailureEffect =
  | { kind: 'REENQUEUE' }
  | { kind: 'CONTINUE_UNMEASURED' }
  | { kind: 'REPAIR' }
  | { kind: 'KEEP_PREVIOUS' }
  | { kind: 'RELEASE'; afterMs: number; countAttempt: boolean }
  | { kind: 'WAIT_BUDGET' }
  | { kind: 'FAIL_ROUND'; code: string; pauseEnrolmentMs?: number; /** OC-17: pause DETAILED starts only. */ pauseDetailedMs?: number };

/**
 * OC-17 (spec §5.7): what a sculpt job's second deadline does. Not a failure of the round: the agent is told
 * "build timed out" as the build's tool result and the loop goes on.
 */
export type PhotoModelWorkerDeadlineEffect = PhotoModelFailureEffect | { kind: 'BUILD_TIMED_OUT' };

/**
 * A worker job's failure code, read by the runner when it claims the waiting run (D1).
 *  - Scan: the measure is optional. `BLENDER_UNAVAILABLE` (D1) and every other code a scan job writes (`SCAN_UNREADABLE`:
 *    the file's fault) let the run go on unmeasured.
 *  - Render: every code ends the round; `BLENDER_UNAVAILABLE` also pauses enrolment for 30 minutes. As built in part 3c the
 *    worker writes that code at once only when Blender is switched off, and for a runner that is gone or a lost connection
 *    only on the last try. Blender's time limit is never written: the job gives its try back (`expireWorkerDeadline`) and
 *    the deadline's effect below decides, so a time limit counts as a try and does not pause enrolment.
 */
export function workerFailureEffect(step: PhotoModelWorkerStep, code: string): PhotoModelFailureEffect {
  if (step === 'SCAN_MEASURE') return { kind: 'CONTINUE_UNMEASURED' };
  // OC-17 (spec §5.7): a sculpt job writes a code only when its sandbox is unavailable (a failed build is a report, never a
  // code). The round fails, or the runner finishes with the last passing build, and DETAILED starts pause; enrolment does not.
  if (step === 'AGENT_BUILD') {
    return code === 'SCULPT_UNAVAILABLE' ? { kind: 'FAIL_ROUND', code, pauseDetailedMs: PHOTO_MODEL_SCULPT_PAUSE_MS } : { kind: 'FAIL_ROUND', code };
  }
  return code === 'BLENDER_UNAVAILABLE' ? { kind: 'FAIL_ROUND', code, pauseEnrolmentMs: PHOTO_MODEL_BLENDER_PAUSE_MS } : { kind: 'FAIL_ROUND', code };
}

/**
 * B4: a waiting run whose deadline passed without a result. `tries` is the row's `worker_tries` (1 after the first
 * enqueue; a refused enqueue counted). The job is sent once more. After the second deadline:
 *  - a render fails the round with WORKER_TIMEOUT (D1);
 *  - a scan lets the run go on unmeasured (orchestrator's choice of part 3c, 2026-11-15, in place of D1's "for a scan as
 *    for a render"): the measure is optional, as after any failure code of a scan job (`workerFailureEffect`). Downstream
 *    the frame is FRAME_UNMEASURED and the size SIZE_UNCHECKED.
 */
export function workerDeadlineEffect(step: 'SCAN_MEASURE' | 'RENDER', tries: number): PhotoModelFailureEffect;
export function workerDeadlineEffect(step: PhotoModelWorkerStep, tries: number): PhotoModelWorkerDeadlineEffect;
export function workerDeadlineEffect(step: PhotoModelWorkerStep, tries: number): PhotoModelWorkerDeadlineEffect {
  if (tries < PHOTO_MODEL_WORKER_MAX_TRIES) return { kind: 'REENQUEUE' };
  // OC-17 (spec §5.7): a build that timed out twice is the agent's to hear about, not the round's end.
  if (step === 'AGENT_BUILD') return { kind: 'BUILD_TIMED_OUT' };
  return step === 'SCAN_MEASURE' ? { kind: 'CONTINUE_UNMEASURED' } : { kind: 'FAIL_ROUND', code: 'WORKER_TIMEOUT' };
}

type AiRow = 'BUDGET' | 'BUSY' | 'TRANSIENT' | 'UNUSABLE' | 'FAIL' | 'CONFIGURATION';

/**
 * D11's failure table: the judge's (`JUDGE_FAILURES`), one row per `AiErrorCode` (a new code fails to compile until it
 * has one), with the spec's differences: an unusable answer gets the one repair call, and a budget puts the run in
 * WAITING_BUDGET with a date the vendor sees.
 */
export const PHOTO_MODEL_AI_FAILURES = {
  AI_BUDGET_EXCEEDED: 'BUDGET',
  AI_BUSY: 'BUSY',
  AI_RATE_LIMITED: 'BUSY',
  AI_TIMEOUT: 'TRANSIENT',
  AI_UNAVAILABLE: 'TRANSIENT',
  AI_ABORTED: 'TRANSIENT',
  AI_PROVIDER_ERROR: 'TRANSIENT',
  AI_ACCOUNTING_FAILED: 'TRANSIENT',
  AI_INVALID_OUTPUT: 'UNUSABLE',
  AI_REFUSAL: 'FAIL',
  AI_MAX_TOKENS: 'FAIL',
  AI_INPUT_TOO_LARGE: 'FAIL',
  AI_PROVIDER_AUTH: 'CONFIGURATION',
  AI_MODEL_UNPRICED: 'CONFIGURATION',
  AI_REQUEST_INVALID: 'CONFIGURATION',
  AI_PROVIDER_REQUEST: 'CONFIGURATION',
  AI_NOT_CONFIGURED: 'CONFIGURATION',
  AI_SLOT_INVALID: 'CONFIGURATION',
} as const satisfies Record<AiErrorCode, AiRow>;

/**
 * OC-27 0.5: for a run that failed with a configuration fault of the deployment, the setting an operator checks (never its
 * value). The vendor reads every `AI_*` code as SERVICE_UNAVAILABLE (`vendorReasonOf`); this is what the operator's log line
 * (and, on a test stack, the run view's `failureClass`) names instead. Only the deployment's own faults: AI_REQUEST_INVALID
 * and AI_PROVIDER_REQUEST share the table's CONFIGURATION row, but a DETAILED round treats them as that round's own
 * (`detailedAiFailureEffect`: no pause), so they are not named as configuration here.
 */
const CONFIGURATION_SETTINGS: Readonly<Partial<Record<AiErrorCode, string>>> = {
  AI_PROVIDER_AUTH: 'the AI provider key (ANTHROPIC_API_KEY): the provider refused it',
  AI_NOT_CONFIGURED: 'the AI settings (ANTHROPIC_API_KEY is empty)',
  AI_MODEL_UNPRICED: 'the AI price table (the model has no price)',
  AI_SLOT_INVALID: 'the AI slot settings',
};

/** The setting to check for a configuration fault of the deployment, or null for any other code. */
export function configurationSettingOf(code: string): string | null {
  return Object.hasOwn(CONFIGURATION_SETTINGS, code) ? CONFIGURATION_SETTINGS[code as AiErrorCode]! : null;
}

/**
 * Whether a failed call keeps its entry in `round_tasks`. A call that was never billed (the client refused it before it
 * was sent: a budget, a busy lease, configuration; or the provider refused it with a rate limit) gives its start back
 * (`PhotoModelRunStore.unnoteCall`), so that waiting for a budget or a busy lease can never use up a task's two starts.
 * A transient fault, an unusable answer, a refusal or a truncation was paid for (or booked at its worst case) and counts.
 */
export function callStartCounts(code: AiErrorCode): boolean {
  const row: AiRow = PHOTO_MODEL_AI_FAILURES[code];
  return row !== 'BUDGET' && row !== 'BUSY' && row !== 'CONFIGURATION';
}

/** The tasks whose answer is the draft itself: only these can be repaired. */
const DRAFT_TASKS: readonly PhotoModelTask[] = ['draft', 'revise'];

/**
 * What a failed call does. `started` is the row's `round_tasks` with the failed call still in it (the caller un-notes it
 * afterwards when `callStartCounts` says so), `retryAfterSeconds` the provider's own wait for AI_RATE_LIMITED.
 *  - budget (a capture, build or app ceiling; the vendor's own is found by the runner's look-ahead): wait, and look again in six hours;
 *  - busy, rate limited: release for at least a minute, the attempt not counted;
 *  - transient (timeout, 5xx, abort; booked at its worst case): the task once more after 15 minutes when `mayCall` allows a
 *    retry, else the round fails;
 *  - an unusable answer: of a draft or revise call, the repair call while the round has not used it; of the repair call,
 *    the round fails (DRAFT_UNUSABLE); of a fix or frame call, the round keeps what it had;
 *  - refusal, truncation, too large an input: the round fails; configuration: the round fails and enrolment pauses.
 */
export function aiFailureEffect(
  code: AiErrorCode,
  call: { kind: PhotoModelRoundKind; task: PhotoModelTask; started: readonly string[]; retryAfterSeconds?: number },
): PhotoModelFailureEffect {
  const row: AiRow = PHOTO_MODEL_AI_FAILURES[code];
  switch (row) {
    case 'BUDGET':
      return { kind: 'WAIT_BUDGET' };
    case 'BUSY':
      return { kind: 'RELEASE', afterMs: Math.max(PHOTO_MODEL_BUSY_RETRY_MS, (call.retryAfterSeconds ?? 0) * 1000), countAttempt: false };
    case 'TRANSIENT':
      return mayCall(call.kind, call.started, call.task, { retry: true })
        ? { kind: 'RELEASE', afterMs: PHOTO_MODEL_TRANSIENT_RETRY_MS, countAttempt: true }
        : { kind: 'FAIL_ROUND', code };
    case 'UNUSABLE':
      if (among(DRAFT_TASKS, call.task)) return mayCall(call.kind, call.started, 'repair') ? { kind: 'REPAIR' } : { kind: 'FAIL_ROUND', code: 'DRAFT_UNUSABLE' };
      return call.task === 'repair' ? { kind: 'FAIL_ROUND', code: 'DRAFT_UNUSABLE' } : { kind: 'KEEP_PREVIOUS' };
    case 'FAIL':
      return { kind: 'FAIL_ROUND', code };
    case 'CONFIGURATION':
      return { kind: 'FAIL_ROUND', code, pauseEnrolmentMs: PHOTO_MODEL_CONFIG_PAUSE_MS };
  }
}

/**
 * OC-17 (spec §5.4): what a failed call of a DETAILED round does: the agent's (`capture-build`) and the reviewer's
 * (`capture-review`). One row per `AiErrorCode` through `PHOTO_MODEL_AI_FAILURES` (a new code fails to compile until it has
 * a row there). `cutOffs` and `transients` are what the round has already had of each (`work.cutOffs`, `work.transients`).
 *  - `CUT_OFF` (a truncated answer, or one with a bad block shape; billed): nothing is appended; the agent is told its
 *    answer was cut off and the next call follows. The second time (`maxCutOffs`) the round ends as `FINISH_OR_FAIL`.
 *  - `FINISH_OR_FAIL`: the round finishes with its last passing build, or fails with `code` when it has none.
 *  - transient: the 15-minute retry once (the cache goes cold); the second ends the round as `FINISH_OR_FAIL`.
 *  - budget and busy: as a FAST call (wait, a 60 s uncounted release).
 *  - a request the client or the provider refused (AI_REQUEST_INVALID, AI_PROVIDER_REQUEST): `FINISH_OR_FAIL`, with no pause.
 *    The conversation is the model's own text and tool inputs, so a refused request is this round's, not the deployment's;
 *    pausing every claim (FAST included) for one conversation would be wrong.
 *  - the other configuration faults (auth, no key, an unpriced model, a slot): the round fails and claims pause, as FAST.
 */
export type PhotoModelDetailedFailureEffect =
  | { kind: 'CUT_OFF' }
  | { kind: 'FINISH_OR_FAIL'; code: string }
  | { kind: 'RELEASE'; afterMs: number; countAttempt: boolean; transient: boolean }
  | { kind: 'WAIT_BUDGET' }
  | { kind: 'FAIL_ROUND'; code: string; pauseEnrolmentMs: number };

export const PHOTO_MODEL_DETAILED_MAX_CUT_OFFS = 1;
/**
 * OC-38 (`sc-5g`): cut-off answers in a row before the round ends. The first live round (an office chair, 2026-12-22) ended
 * after two 16 000-token answers with nothing built. Each one is followed by a line that asks for less at once, from the
 * second on at low effort; an answer that is kept starts the count again. The round's call cap and budget still bound it.
 */
export const PHOTO_MODEL_DETAILED_MAX_CUT_OFFS_SC5G = 3;
export const PHOTO_MODEL_DETAILED_MAX_TRANSIENTS = 1;

export function detailedAiFailureEffect(code: AiErrorCode, round: { cutOffs: number; transients: number; retryAfterSeconds?: number; maxCutOffs?: number }): PhotoModelDetailedFailureEffect {
  const maxCutOffs = round.maxCutOffs ?? PHOTO_MODEL_DETAILED_MAX_CUT_OFFS;
  const row: AiRow = PHOTO_MODEL_AI_FAILURES[code];
  switch (row) {
    case 'BUDGET':
      return { kind: 'WAIT_BUDGET' };
    case 'BUSY':
      return { kind: 'RELEASE', afterMs: Math.max(PHOTO_MODEL_BUSY_RETRY_MS, (round.retryAfterSeconds ?? 0) * 1000), countAttempt: false, transient: false };
    case 'TRANSIENT':
      return round.transients < PHOTO_MODEL_DETAILED_MAX_TRANSIENTS
        ? { kind: 'RELEASE', afterMs: PHOTO_MODEL_TRANSIENT_RETRY_MS, countAttempt: true, transient: true }
        : { kind: 'FINISH_OR_FAIL', code };
    case 'UNUSABLE':
      return round.cutOffs < maxCutOffs ? { kind: 'CUT_OFF' } : { kind: 'FINISH_OR_FAIL', code: 'DRAFT_UNUSABLE' };
    case 'FAIL':
      // A truncated answer is treated as an unusable one (spec §5.4); a refusal and too large an input end the round.
      if (code === 'AI_MAX_TOKENS') return round.cutOffs < maxCutOffs ? { kind: 'CUT_OFF' } : { kind: 'FINISH_OR_FAIL', code: 'DRAFT_UNUSABLE' };
      return { kind: 'FINISH_OR_FAIL', code };
    case 'CONFIGURATION':
      if (code === 'AI_REQUEST_INVALID' || code === 'AI_PROVIDER_REQUEST') return { kind: 'FINISH_OR_FAIL', code };
      return { kind: 'FAIL_ROUND', code, pauseEnrolmentMs: PHOTO_MODEL_CONFIG_PAUSE_MS };
  }
}

/**
 * Where a run goes when its round fails. A run that already has a rendered version goes back to READY: the versions the
 * vendor paid rounds for stay correctable and acceptable, the row keeps the failure's code and the round stays counted
 * (orchestrator's choice, 2026-11-15; the spec's D1 said FAILED). A run without one (its first round failed) is FAILED. The store's SQL follows this function (`FAIL_ROUND_TARGET`).
 */
export function roundFailureTarget(hasReadyVersion: boolean): 'READY' | 'FAILED' {
  return hasReadyVersion ? 'READY' : 'FAILED';
}

// ------------------------------------------------------------------------------------------------------------------ money

/** One measured revise call (part 0: 0.66 USD): what must still fit under the product cap when a round starts (D11). */
export const PHOTO_MODEL_ROUND_RESERVE_MICRO_USD = 660_000n;
/**
 * OC-17 (spec §4, §5.2): what must still fit under the product cap when a DETAILED round starts: one `converse` call at
 * its worst case, 100 000 prompt tokens written to the cache and 20 000 output tokens on Opus (0.50 + 0.40 USD; OC-27 D1,
 * 0.82 with the 16 000 before). An `ai.client.converse.spec.ts` test ties this number to the client's own limits and prices.
 * It is only the floor of the start and revision reserves below, whose tier budgets (3.20 and 1.60 USD) are larger: raising
 * it moves neither.
 */
export const PHOTO_MODEL_DETAILED_ROUND_RESERVE_MICRO_USD = 900_000n;
/**
 * OC-17 part A3: what must still fit under the product cap when a DETAILED round STARTS: the largest round budget of the
 * tier table (the escalated MODERATE, 3.20 USD), so that no round starts that would surely stop at PRODUCT_CAPPED midway.
 * The tier is chosen only after the start, so the largest one is held back.
 */
export const PHOTO_MODEL_DETAILED_START_RESERVE_MICRO_USD: bigint = [...Object.values(AGENT_TIERS), AGENT_ESCALATED_TIER]
  .reduce((most, tier) => (tier.budgetMicroUsd > most ? tier.budgetMicroUsd : most), PHOTO_MODEL_DETAILED_ROUND_RESERVE_MICRO_USD);
/**
 * OC-17 part A5: what must still fit under the product cap when a DETAILED REVISION round starts: the larger of the two
 * REVISE budgets (1.60 USD, an escalated MODERATE revision), never less than one call's worst case. A revision after a
 * costly first round is not refused for the first round's 3.20 USD reserve.
 */
export const PHOTO_MODEL_DETAILED_REVISION_RESERVE_MICRO_USD: bigint = [AGENT_REVISE_CAPS, AGENT_REVISE_ESCALATED_CAPS]
  .reduce((most, caps) => (caps.budgetMicroUsd > most ? caps.budgetMicroUsd : most), PHOTO_MODEL_DETAILED_ROUND_RESERVE_MICRO_USD);
/**
 * The reserve of a round by its run's engine; on DETAILED, a revision (any round after the first, part A5) holds back the
 * REVISE reserve and a start the largest tier budget. FAST holds back one revise call either way.
 */
export function roundReserveMicroUsd(engine: PhotoModelEngine = 'FAST', revision = false): bigint {
  if (engine !== 'DETAILED') return PHOTO_MODEL_ROUND_RESERVE_MICRO_USD;
  return revision ? PHOTO_MODEL_DETAILED_REVISION_RESERVE_MICRO_USD : PHOTO_MODEL_DETAILED_START_RESERVE_MICRO_USD;
}
/** One call at its worst case (spec part 0: 80 000 prompt tokens written to cache and 32 000 output tokens on Opus). */
export const PHOTO_MODEL_CALL_WORST_MICRO_USD = 1_040_000n;
/**
 * What a ledger row of a run WITHOUT a cost adds to the product's spend: nothing (orchestrator's decision, 2026-11-15).
 * `AiClient` writes a row without a cost only for an answer that is not billed (a rate limit, an auth failure, a 400);
 * every call that may have been billed is booked at its worst case and so has a cost. Counting such rows at the worst
 * case would cap a product on spend that never happened. A call still in flight has no row at all, so no value here
 * could cover it: part 7 must not start a product's next run while a call of its previous run may still be in flight.
 */
export const PHOTO_MODEL_UNBILLED_ROW_MICRO_USD = 0n;
/** D11: new runs per UTC day (the judge's numbers). */
export const PHOTO_MODEL_PRODUCT_DAILY_RUNS = 3;
export const PHOTO_MODEL_VENDOR_DAILY_RUNS = 10;
/** OC-36: rounds of a vendor that failed after a paid call in one UTC day; at this many no new round starts until the next day. */
export const PHOTO_MODEL_VENDOR_DAILY_FAILURES = 3;

/** A product's use of its caps over all of its runs (`PhotoModelRunStore.productUsage`): rounds queued and USD booked in the ledger. */
export interface PhotoModelProductUsage {
  roundsUsed: number;
  spentMicroUsd: bigint;
}
export interface PhotoModelCaps {
  maxRounds: number;
  productBudgetMicroUsd: bigint;
  /** OC-36: what one vendor's rounds may cost in a UTC day (`vendorDayPause`); absent or 0, no such ceiling. */
  vendorDailyBudgetMicroUsd?: bigint;
}

export type RoundStart = { ok: true } | { ok: false; reason: 'ROUNDS' | 'SPEND' };

/**
 * D11 (owner answer 2): whether a round may start.
 *  - USD: only while the product's booked spend is at most the cap minus one revise call (5.34 USD at 6). The spend is
 *    what the ledger holds, failed and timed-out calls included. A product can so end up to one round over its cap; the
 *    hard ceilings (vendor, capture, app) stay worst-case guarded by `AiClient`.
 *  - Rounds: corrections, answers and added photos count; the first model counts in USD only.
 *  - OC-17: the reserve is the engine's (`roundReserveMicroUsd`): for a DETAILED first round the largest tier budget (3.20
 *    USD, part A3), for a DETAILED revision the larger REVISE budget (1.60 USD, part A5; `revision` defaults to "a round
 *    after the first"). Left out, FAST.
 */
export function mayStartRound(
  origin: PhotoModelRoundOrigin, usage: PhotoModelProductUsage, caps: PhotoModelCaps, engine: PhotoModelEngine = 'FAST', revision: boolean = origin !== 'FIRST',
): RoundStart {
  if (usage.spentMicroUsd > caps.productBudgetMicroUsd - roundReserveMicroUsd(engine, revision)) return { ok: false, reason: 'SPEND' };
  if (origin !== 'FIRST' && usage.roundsUsed >= caps.maxRounds) return { ok: false, reason: 'ROUNDS' };
  return { ok: true };
}

/**
 * Whether a task may be started a second time after a transient fault: only while the product's booked spend (the failed
 * call's worst case included) is still under its cap. With `mayStartRound` this bounds what a product can book: a round
 * starts at no more than the cap less 0.66 USD, its different tasks are at most five, and no retry starts at or over the
 * cap. The theoretical worst case is therefore the cap plus one round with every call at its worst case (5 x 1.04 USD for
 * a first round, 3.12 for a revise round, 2.08 for a frame round), not ten calls.
 */
export function mayRetryUnderCap(usage: PhotoModelProductUsage, caps: PhotoModelCaps): boolean {
  return usage.spentMicroUsd < caps.productBudgetMicroUsd;
}

/** Rounds the vendor may still start, never below zero (shown by `GET photo-model`; an amount is never shown). */
export function roundsLeft(usage: PhotoModelProductUsage, caps: PhotoModelCaps, engine: PhotoModelEngine = 'FAST', revision = false): number {
  if (usage.spentMicroUsd > caps.productBudgetMicroUsd - roundReserveMicroUsd(engine, revision)) return 0;
  return Math.max(0, caps.maxRounds - usage.roundsUsed);
}

export function underDailyRunCaps(today: { vendor: number; product: number }): boolean {
  return today.vendor < PHOTO_MODEL_VENDOR_DAILY_RUNS && today.product < PHOTO_MODEL_PRODUCT_DAILY_RUNS;
}

// --------------------------------------------------------------------------------------------------------------- versions

/** A version is RENDERING from its creation until the worker's one write, then READY (rendered) or FAILED. */
export const PHOTO_MODEL_VERSION_STATUSES = ['RENDERING', 'READY', 'FAILED'] as const;
export type PhotoModelVersionStatus = (typeof PHOTO_MODEL_VERSION_STATUSES)[number];

/**
 * Review M8: the fields of a version by who writes them. The database trigger enforces exactly this split. The accept
 * fields are written once per accept: after `acceptedAt` is set they change only by being cleared all together (the
 * asset and the accepting user may also go to NULL on their own, when the asset or the user is deleted).
 */
export const PHOTO_MODEL_VERSION_FIELDS = {
  /** Written by the API when the version is created; never again. */
  atCreation: ['id', 'runId', 'n', 'roundId', 'parentVersionId', 'origin', 'layer', 'draft', 'frame', 'buildReport', 'checks', 'frameShas', 'createdAt', 'engine', 'script'],
  /** Written once, while the version is RENDERING (the worker's result, or the runner ending it). */
  byWorkerOnce: ['status', 'failureCode', 'glbKey', 'renders', 'validation', 'renderedAt'],
  /** Written by accept (part 10), once; cleared together before a version can be accepted again (a failed or rejected asset). */
  byAccept: ['assetId', 'acceptedAt', 'acceptedById', 'acceptance'],
} as const;

/** A version's status may only leave RENDERING, once. */
export function mayChangeVersionStatus(from: PhotoModelVersionStatus, to: PhotoModelVersionStatus): boolean {
  return from === 'RENDERING' && to !== 'RENDERING';
}

/**
 * Plan rule 21: true when `value` holds a key named `score` (any case) at any depth. The stores refuse to write such
 * JSON, whatever its value, so no stored answer can carry a rating.
 */
export function hasScoreKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasScoreKey);
  if (value === null || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, inner]) => key.toLowerCase() === 'score' || hasScoreKey(inner));
}
