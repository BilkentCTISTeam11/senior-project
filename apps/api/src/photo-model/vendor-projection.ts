/**
 * OC-10a part 7 (spec D10, plan rules 11, 12, 19, 21): what a vendor is told about a photo-model run, as pure functions
 * of the rows. A vendor sees a status in their own terms, a step of the progress, the rendered versions with links to their
 * six views and to the model file (routes of the API, never a storage key or a signed link), each version's checks as
 * codes and levels with the three-step band, the open questions, how many rounds are left, and dates.
 *
 * Never: a draft, a build report, a check's numbers or part names (words of the model), a prompt, a call, a cost, an
 * amount, the model's name, a score. The only text of the model that leaves is a question's own sentence, which clients
 * treat as untrusted. `vendor-projection.spec.ts` walks the result for forbidden keys.
 */
import { BUILDER_ISSUE_LEVEL, vendorBand, type VendorBand } from '@keyif/photo-model';
import { CORRECTION_COUNT_KEYS, parseRect, type CorrectionCountKey, type MarkRect, type QuestionAnswer } from './correction';
import type { CorrectionRow, QuestionRow } from './round-store';
import { CHECK_ROW_QUESTIONS } from './runner-rules';
import { configurationSettingOf, PHOTO_MODEL_END_CODES, type PhotoModelEngine, type PhotoModelRunStatus, type PhotoModelStep, type RoundStart } from './run-state';
import type { PhotoModelRunRow, PhotoModelVersionRow } from './run-store';
import { parsePhotoModelKey, parseRenders, type PhotoModelView } from './storage-keys';
import type { TurnedDownCause } from './turned-down';

export const VENDOR_RUN_STATUSES = ['WORKING', 'WAITING_BUDGET', 'WAITING_ANSWER', 'READY', 'ACCEPTED', 'FAILED', 'CANCELLED', 'EXPIRED'] as const;
export type VendorRunStatus = (typeof VENDOR_RUN_STATUSES)[number];

const STATUS: Readonly<Record<PhotoModelRunStatus, VendorRunStatus>> = {
  PENDING: 'WORKING', RUNNING: 'WORKING', WAITING_WORKER: 'WORKING', WAITING_BUDGET: 'WAITING_BUDGET', WAITING_VENDOR: 'WAITING_ANSWER',
  READY: 'READY', ACCEPTED: 'ACCEPTED', FAILED: 'FAILED', CANCELLED: 'CANCELLED', EXPIRED: 'EXPIRED',
};

/**
 * The progress a vendor is shown: four steps, none of which names a model call. Plan rule 32(f): MEASURING (the size compared
 * with the scan) is gone; a run stored at the two legacy steps reads PREPARING until the runner moves it on to DRAFT.
 */
export const VENDOR_RUN_STEPS = ['PREPARING', 'DRAFTING', 'BUILDING', 'RENDERING'] as const;
export type VendorRunStep = (typeof VENDOR_RUN_STEPS)[number];

const STEP: Readonly<Record<PhotoModelStep, VendorRunStep | null>> = {
  PREPARE: 'PREPARING', SCAN_MEASURE: 'PREPARING', SIZE_QUESTION: 'PREPARING', DRAFT: 'DRAFTING', REVISE: 'DRAFTING', FRAME: 'DRAFTING',
  BUILD: 'BUILDING', FIX: 'BUILDING', RENDER: 'RENDERING', READY: null,
  // OC-17 (spec §9): the DETAILED engine's steps read as the existing four, so a client never sees a new word.
  CLASSIFY: 'PREPARING', AGENT: 'DRAFTING', AGENT_BUILD: 'DRAFTING', AGENT_CHECK: 'DRAFTING', FINISH: 'BUILDING',
};

/**
 * Why a run failed, was cancelled or expired, or why its last round failed, in a closed list a client has texts for. The
 * row's own code (an `AiErrorCode`, a worker code, a store code) never leaves: several of them name internals.
 */
export const VENDOR_RUN_REASONS = [
  'CANCELLED_BY_VENDOR', 'PHOTOS_REPLACED', 'PHOTOS_GONE', 'CONSENT_WITHDRAWN', 'PRODUCT_GONE', 'ENDED_BY_TEAM',
  'NOT_READY', 'PHOTOS_UNREADABLE', 'PHOTOS_CHANGED', 'COULD_NOT_BUILD', 'COULD_NOT_RENDER', 'PRODUCT_LIMIT', 'SERVICE_UNAVAILABLE', 'INTERNAL',
  // Review of part 10: the accepted model was approved (minor 3: the run then ends with it); the accepted model was turned
  // down, or could not be processed (minor 2: the run is READY again).
  'MODEL_APPROVED', 'MODEL_TURNED_DOWN', 'MODEL_NOT_PROCESSED',
  // Rule 23 (a): which of the three causes turned it down (`turnedDownCauseOf`): our team, the automatic file checks, or the
  // photos or a consent no longer valid. MODEL_TURNED_DOWN stays for a rejection whose cause the row does not say.
  'MODEL_TURNED_DOWN_BY_TEAM', 'MODEL_TURNED_DOWN_BY_CHECKS', 'MODEL_TURNED_DOWN_CONSENT_GONE',
] as const;
export type VendorRunReason = (typeof VENDOR_RUN_REASONS)[number];

const REASON: Readonly<Record<string, VendorRunReason>> = {
  CANCELLED_BY_VENDOR: 'CANCELLED_BY_VENDOR', SET_REPLACED: 'PHOTOS_REPLACED', CONSENT_WITHDRAWN: 'CONSENT_WITHDRAWN', ADMIN: 'ENDED_BY_TEAM',
  EVIDENCE_GONE: 'PHOTOS_GONE', PURGE_DUE: 'PHOTOS_GONE', PRODUCT_GONE: 'PRODUCT_GONE', VENDOR_GONE: 'PRODUCT_GONE',
  NOT_READY_TO_BUILD: 'NOT_READY', INPUTS_UNREADABLE: 'PHOTOS_UNREADABLE', SET_CHANGED: 'PHOTOS_CHANGED',
  DRAFT_UNUSABLE: 'COULD_NOT_BUILD', BUILD_TOO_LARGE: 'COULD_NOT_BUILD', AI_REFUSAL: 'COULD_NOT_BUILD', AI_MAX_TOKENS: 'COULD_NOT_BUILD', AI_INPUT_TOO_LARGE: 'COULD_NOT_BUILD',
  RENDER_FAILED: 'COULD_NOT_RENDER', VALIDATION: 'COULD_NOT_RENDER', BLENDER_UNAVAILABLE: 'COULD_NOT_RENDER', WORKER_TIMEOUT: 'COULD_NOT_RENDER',
  // OC-17: the sculpt sandbox was unavailable: nothing about the photos or the product, and an existing reason (no new sentence).
  SCULPT_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  PRODUCT_CAPPED: 'PRODUCT_LIMIT',
  MODEL_APPROVED: 'MODEL_APPROVED',
};

const TURNED_DOWN: Readonly<Record<TurnedDownCause, VendorRunReason>> = {
  TEAM: 'MODEL_TURNED_DOWN_BY_TEAM', CHECKS: 'MODEL_TURNED_DOWN_BY_CHECKS', CONSENT_GONE: 'MODEL_TURNED_DOWN_CONSENT_GONE',
};

/**
 * An entry of one of the closed tables of this file, read as an own property only: a stored word such as `toString`,
 * `constructor` or `__proto__` would otherwise answer a function or `Object.prototype` instead of a value of the table.
 */
export function ownEntryOf<V>(table: Readonly<Record<string, V>>, key: unknown): V | undefined {
  return typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : undefined;
}

/** Rule 23 (a): the reason of a turned-down accepted model: its cause's own, else (the cause is not known) MODEL_TURNED_DOWN. */
export function turnedDownReasonOf(cause: TurnedDownCause | null | undefined): VendorRunReason {
  return ownEntryOf(TURNED_DOWN, cause) ?? 'MODEL_TURNED_DOWN';
}

/** The vendor's word for a stored code: its own row above, `SERVICE_UNAVAILABLE` for every fault of the provider, else `INTERNAL`. */
export function vendorReasonOf(code: string | null): VendorRunReason | null {
  if (code === null) return null;
  return ownEntryOf(REASON, code) ?? (code.startsWith('AI_') ? 'SERVICE_UNAVAILABLE' : 'INTERNAL');
}

/**
 * What the vendor can do about a check row (review of part 7, minor 10), so that a FAIL is never a dead end on the page:
 *  - `RESHOOT`: the row asks for a photo (a close-up, a missing view): upload it.
 *  - `ANSWER`: the row opens a question of its code (`CHECK_ROW_QUESTIONS`): answer it. From the row alone: a question
 *    already answered, or one past the version's five, still says ANSWER; the page matches it with the version's questions.
 *  - `CORRECT`: the vendor can change it with a correction of their own (part 9), or confirm "the product is like this".
 *  - `TEAM`: the fault is ours, not the product's and not the photos': a seam or a mirror image our code put into a tile, an
 *    issue of the builder, a file validation code. Nothing the vendor does changes it; the page says the team looks at it.
 *  - `NONE`: nothing to do (the check passed, nothing checked the layer, or a note that needs no action).
 */
export const VENDOR_CHECK_ACTIONS = ['ANSWER', 'CORRECT', 'RESHOOT', 'TEAM', 'NONE'] as const;
export type VendorCheckAction = (typeof VENDOR_CHECK_ACTIONS)[number];

export interface VendorCheckView {
  code: string;
  layer: string;
  level: 'FAIL' | 'FLAG' | 'OK' | 'NOT_CHECKED';
  /** The row opens a question to the vendor. */
  question: boolean;
  /** The row asks for a photo. */
  reshoot: boolean;
  /** What the vendor can do about the row; see `VENDOR_CHECK_ACTIONS`. */
  action: VendorCheckAction;
  /** Part 8 review: only on a FRAME_UNMEASURED row that is NOT_CHECKED, why the frame is not measured (`VENDOR_FRAME_REASONS`). */
  reason?: VendorFrameReason;
  /**
   * Part 8 review: only on a COUNT_DIFFERS or PARTS_REMOVED row that is FAIL or FLAG, what it found, one closed word per cause
   * (`VENDOR_CHECK_SOURCES`), in this order: COUNT_DIFFERS: STATED (the vendor's stated leg count), SCAN (fewer bars on the
   * floor than the scan's feet). PARTS_REMOVED: PARTS (parts that disappeared), FRAME_BARS (fewer bars than the measured frame
   * the round started from), FRAME_BARS_DRAFTED (fewer straight pieces than the drafted frame the measured one replaced: the FLAG).
   */
  sources?: VendorCheckSource[];
}

export const VENDOR_CHECK_SOURCES = ['STATED', 'SCAN', 'PARTS', 'FRAME_BARS', 'FRAME_BARS_DRAFTED'] as const;
export type VendorCheckSource = (typeof VENDOR_CHECK_SOURCES)[number];

/** The causes of a COUNT_DIFFERS or PARTS_REMOVED row, read from its stored detail (the numbers stay in the database). */
export function vendorCheckSourcesOf(code: string, detail: unknown): VendorCheckSource[] {
  if (!isObject(detail)) return [];
  if (code === 'COUNT_DIFFERS') {
    const counted = Array.isArray(detail.counted) ? detail.counted.filter(isObject) : [];
    const sources: VendorCheckSource[] = [];
    for (const entry of counted) {
      if (entry.source === 'VENDOR' && typeof entry.stated === 'number' && entry.built !== entry.stated) sources.push('STATED');
      if (entry.source === 'SCAN' && typeof entry.scanFeet === 'number' && typeof entry.built === 'number' && entry.built < entry.scanFeet) sources.push('SCAN');
    }
    return VENDOR_CHECK_SOURCES.filter((source) => sources.includes(source));
  }
  if (code === 'PARTS_REMOVED') {
    const bars = isObject(detail.frameBars) ? detail.frameBars : null;
    return [
      ...(typeof detail.count === 'number' && detail.count > 0 ? ['PARTS' as const] : []),
      ...(bars && bars.drafted !== true ? ['FRAME_BARS' as const] : []),
      ...(bars && bars.drafted === true ? ['FRAME_BARS_DRAFTED' as const] : []),
    ];
  }
  return [];
}

/**
 * Part 8 review: why a frame is not measured, in a closed list the page has texts for.
 *  - Plan rule 32(f) (2026-11-16): a scan is never the photo route's measurement, so no reason suggests a scan any more. The
 *    stored reasons about the scan (NO_SCAN, LANDMARKS_BLOCKED, FEW_FEET; the vendor reasons NO_SCAN and SCAN_UNUSABLE
 *    before) read NOT_MEASURED.
 *  - NOT_THIN_FRAME: a FRAME correction on legs that are not thin metal bars (or no frame at all) ran as a parts correction.
 *  - FRAME_LAYER_FAILED: the frame step did not give a frame (the call failed, its answer could not be used or built, the
 *    images did not fit, it used its tries). BUDGET: a spending ceiling was reached. PRODUCT_LIMIT: the product's own cap.
 *  - FEET_UNMATCHED: the frame was built from the scan, but fewer of its bars stand on the floor than the scan has feet.
 *  - NOT_MEASURED: a later change took the frame away from what was measured, or nothing more is known.
 */
export const VENDOR_FRAME_REASONS = ['NOT_THIN_FRAME', 'FRAME_LAYER_FAILED', 'BUDGET', 'PRODUCT_LIMIT', 'FEET_UNMATCHED', 'NOT_MEASURED'] as const;
export type VendorFrameReason = (typeof VENDOR_FRAME_REASONS)[number];
const FRAME_REASON: Readonly<Record<string, VendorFrameReason>> = {
  NO_SCAN: 'NOT_MEASURED', LANDMARKS_BLOCKED: 'NOT_MEASURED', FEW_FEET: 'NOT_MEASURED', NO_FRAME: 'NOT_THIN_FRAME', BAR_TOO_THICK: 'NOT_THIN_FRAME',
  CALL_FAILED: 'FRAME_LAYER_FAILED', ANSWER_UNUSABLE: 'FRAME_LAYER_FAILED', NO_BARS: 'FRAME_LAYER_FAILED', DID_NOT_BUILD: 'FRAME_LAYER_FAILED',
  INPUT_TOO_LARGE: 'FRAME_LAYER_FAILED', MAP_FAILED: 'FRAME_LAYER_FAILED', RETRIES_USED: 'FRAME_LAYER_FAILED',
  BUDGET: 'BUDGET', PRODUCT_CAPPED: 'PRODUCT_LIMIT', FEET_UNMATCHED: 'FEET_UNMATCHED', NOT_RUN: 'NOT_MEASURED',
  // Part 8b (frame against the photos): a bar seen in one photo only keeps the drafted frame; a bar the photos refused leaves
  // the rest unmeasured. Both read existing reasons, so the vendor gets no new sentence.
  ONE_VIEW: 'FRAME_LAYER_FAILED', BARS_REFUSED: 'NOT_MEASURED',
};

/** The vendor's reason of an unmeasured frame row: the frame layer's own word when it gave one, else the check's (`checkFrameMeasured`). */
export function vendorFrameReasonOf(detail: unknown): VendorFrameReason {
  const value = isObject(detail) ? (typeof detail.frameLayer === 'string' ? detail.frameLayer : detail.reason) : null;
  return ownEntryOf(FRAME_REASON, value) ?? 'NOT_MEASURED';
}

/** Findings a vendor may change with a correction although they do not fail the version. Every other FLAG is a note. */
/** Part 8 review (M2): PARTS_REMOVED as a FLAG is a measured frame with fewer pieces than the drafted one: a FRAME correction puts bars back. */
/** Second review of part 8: COUNT_DIFFERS as a FLAG is a foot of the scan that no bar or solid stands on: a FRAME correction adds the missing leg. */
const CORRECTABLE_FLAGS: readonly string[] = ['COLOUR_DIFFERS', 'SIZE_MISMATCH', 'PATTERN_SCALE', 'PATTERN_DIRECTION', 'PARTS_REMOVED', 'COUNT_DIFFERS'];
/** FAIL rows whose fault is our own code's: a tile with a seam, and a tile of mirror images (the only way PATTERN_DIRECTION fails). */
const OUR_FAULTS: readonly string[] = ['PATTERN_SEAM', 'PATTERN_DIRECTION'];

/**
 * The action of one row, from the row alone, in this order: a photo asked for; nothing to do for a pass or an unchecked
 * layer; a FAIL that is ours (the two tile faults, every builder code, every row of the file layer); a question this part
 * opens for the row's code (`CHECK_ROW_QUESTIONS`); any other FAIL is the vendor's to correct or confirm; a FLAG is
 * correctable only for the findings listed above.
 */
export function vendorCheckAction(row: Pick<VendorCheckView, 'code' | 'layer' | 'level' | 'question' | 'reshoot'>): VendorCheckAction {
  if (row.reshoot) return 'RESHOOT';
  if (row.level === 'OK' || row.level === 'NOT_CHECKED') return 'NONE';
  if (row.level === 'FAIL' && (OUR_FAULTS.includes(row.code) || Object.hasOwn(BUILDER_ISSUE_LEVEL, row.code) || row.layer === 'file')) return 'TEAM';
  if (row.question && ownEntryOf(CHECK_ROW_QUESTIONS, row.code)) return 'ANSWER';
  if (row.level === 'FAIL') return 'CORRECT';
  return CORRECTABLE_FLAGS.includes(row.code) ? 'CORRECT' : 'NONE';
}

export interface VendorVersionView {
  id: string;
  n: number;
  /** OC-17: the engine that made the version (FAST: the parts list; DETAILED: the script agent). Never a model's name. */
  engine: PhotoModelEngine;
  /** The version this one was made from (the round's base); null for the first model. For "old beside new". */
  parentVersionId: string | null;
  origin: string;
  layer: string | null;
  createdAt: string;
  band: VendorBand;
  checks: VendorCheckView[];
  /** Layers nothing checked: the vendor compares these with the photos themselves. */
  uncheckedLayers: string[];
  /** The six views, each a route of this API that answers the image to the product's vendor. Empty once the files are gone. */
  renders: { view: PhotoModelView; path: string }[];
  /** The route that answers the GLB to the product's vendor; null once the files are gone. */
  glbPath: string | null;
  accepted: boolean;
  /**
   * Part 8 review: only on a version of layer FRAME: FRAME when the frame layer took the round (bars from the scan's landmarks,
   * nothing else changed), PARTS when it ran as a parts correction (D6: the frame guarantee did not apply).
   */
  ranAs?: 'FRAME' | 'PARTS';
}

/**
 * Whether a FRAME version ran as one. Read from the version's frame record (`frameRanAs`, the store's `frame ->> 'ranAs'`:
 * the runner writes `ranAs: 'PARTS'` on every FRAME correction run as PARTS), and from its check rows as well (the frame layer
 * marks such a run on FRAME_UNMEASURED). Review of the db check: reading the rows alone said FRAME where the check table had no
 * FRAME_UNMEASURED row.
 */
export function versionRanAsOf(version: Pick<PhotoModelVersionRow, 'checks' | 'frameRanAs'>): 'FRAME' | 'PARTS' {
  if (version.frameRanAs === 'PARTS') return 'PARTS';
  const rows = Array.isArray(version.checks) ? version.checks : [];
  return rows.some((row) => isObject(row) && row.code === 'FRAME_UNMEASURED' && isObject(row.detail) && row.detail.ranAs === 'PARTS') ? 'PARTS' : 'FRAME';
}

export interface VendorQuestionView {
  id: string;
  /** Null for the size question, which belongs to the run. */
  versionId: string | null;
  source: 'CHECK' | 'MODEL';
  code: string;
  kind: 'COUNT' | 'CHOICE' | 'YES_NO' | 'TEXT';
  options: string[];
  photoIndex: number | null;
  /** The model's own sentence for a MODEL question (untrusted text); null for a check's question, whose text comes from its code. */
  text: string | null;
  /** Numbers and flags the question's text is filled with; nothing else. */
  params: Record<string, number | boolean>;
}

export interface VendorRunView {
  id: string;
  status: VendorRunStatus;
  /** OC-17: the run's engine, chosen at its start. */
  engine: PhotoModelEngine;
  /** OC-21 B: the material hint the vendor gave at the start (at most 200 characters); null without one. The vendor's own words. */
  hint: string | null;
  /** Where a working or waiting run is; null otherwise. */
  step: VendorRunStep | null;
  /** Why the run ended, or why its last round failed while earlier versions stand; null otherwise. */
  reason: VendorRunReason | null;
  /**
   * OC-27, test stacks only (`PHOTO_MODEL_TEST_STACK_REASONS`): set when `reason` comes from a configuration code (a bad or
   * missing provider key, an unpriced model; `configurationSettingOf`). Never present otherwise, so the live view is unchanged.
   */
  failureClass?: 'CONFIGURATION';
  /** WAITING_BUDGET: when the run goes on by itself. A date, never an amount. */
  resumeAt: string | null;
  createdAt: string;
  finishedAt: string | null;
  /** When the run's renders and model file are deleted at the latest (with its photo set); a version must be accepted before. */
  expiresAt: string;
  filesPurged: boolean;
  canCancel: boolean;
  /**
   * An accepted model of this run is on its way to or in the team's review (`hasAssetInReview`): corrections, answers, added
   * photos, cancel and another accept are refused meanwhile (409 PHOTO_MODEL_IN_REVIEW). False for a run that is not live.
   */
  inReview: boolean;
  versions: VendorVersionView[];
  questions: VendorQuestionView[];
  /** Part 9: the run's rounds after the first, oldest first: what the vendor wrote or answered and what each made. */
  rounds: VendorRoundView[];
}

/** Part 9: one point of a correction round, as its vendor wrote it (their own text back to them). */
export interface VendorRoundPointView {
  text: string;
  photo: { index: number; rect: MarkRect } | null;
  render: { versionId: string; view: PhotoModelView; rect: MarkRect } | null;
  counts: Partial<Record<CorrectionCountKey, number>> | null;
}

/** Part 9: one answer of an ANSWER round, as its vendor gave it. */
export interface VendorRoundAnswerView {
  questionId: string;
  code: string;
  kind: 'COUNT' | 'CHOICE' | 'YES_NO' | 'TEXT';
  answer: QuestionAnswer;
  /** A model's question as it was shown (cleaned, capped; untrusted text); null for a check's question, whose text is the client's by code. */
  text: string | null;
}

/**
 * Part 9: a round after the first. `state`: WORKING (the run works on it now), DONE (it made `versionId`), FAILED (it made
 * no version: the run went back to READY with `run.reason`, the round counted). A failed ANSWER round leaves no row (its
 * answers are open again) and a failed PHOTOS_ADDED round none either (its photos stay in the set), so only a failed
 * CORRECTION round is listed as FAILED.
 */
export interface VendorRoundView {
  id: string;
  origin: 'CORRECTION' | 'ANSWER' | 'PHOTOS_ADDED';
  layer: 'FRAME' | 'PARTS' | 'SURFACE' | null;
  /** The version the round started from; null for a working round that has no row yet. */
  baseVersionId: string | null;
  /** When it was sent; null when nothing of it is stored yet (a working PHOTOS_ADDED round). */
  createdAt: string | null;
  state: 'WORKING' | 'DONE' | 'FAILED';
  /**
   * Why a FAILED round failed, in the words of `run.reason`; null for any other state, and null when nothing stored says it:
   * the code is kept on the round's version when it reached the render (FAILED), else only the run's last failure is
   * known (the newest round's), so an earlier round that failed before rendering reads null.
   */
  reason: VendorRunReason | null;
  /**
   * Only on a round of layer FRAME: how it ran, read from the version it wrote (`versionRanAsOf`): the READY version of a
   * DONE round, or the FAILED version of a round that failed at the render. FRAME when the frame layer took the round, PARTS
   * when it ran as a parts correction. Null when no version of the round is stored (a working round, or one that failed
   * before its render): the run's row forgets that decision when the round ends.
   */
  ranAs?: 'FRAME' | 'PARTS' | null;
  versionId: string | null;
  versionN: number | null;
  points: VendorRoundPointView[];
  answers: VendorRoundAnswerView[];
}

export const VENDOR_ROUND_STATES = ['WORKING', 'DONE', 'FAILED'] as const;
/** What the vendor can do once the product's cap is reached (owner answer 2). */
export const VENDOR_CAP_OPTIONS = ['ACCEPT_EXISTING', 'ASK_TEAM'] as const;
/**
 * The layers a correction may name. Part 8: FRAME runs as the frame layer when the run's scan can measure the frame (D4), else
 * as a PARTS round; a FRAME version whose FRAME_UNMEASURED row is NOT_CHECKED is one where the frame guarantee did not apply.
 * Since plan rule 32(f) no scan is read, so every FRAME correction runs as PARTS restricted to the frame's parts.
 */
export const VENDOR_CORRECTION_LAYERS = ['PARTS', 'SURFACE', 'FRAME'] as const;

/**
 * Part 9 (D11, rule 12): the product's caps in words, never an amount. `allowance` is AVAILABLE or USED_UP (the booked spend is
 * past the point where a round may start); `reached` says which cap stops a new round, and `whenReached` what the vendor
 * can do then. `canCorrect`: a correction, answers or photos would be taken as a round now (the run is idle, its files are
 * not due, a rendered version exists, no cap is reached).
 */
export interface VendorLimitsView {
  roundsLeft: number;
  allowance: 'AVAILABLE' | 'USED_UP';
  reached: 'ROUNDS' | 'SPEND' | null;
  whenReached: (typeof VENDOR_CAP_OPTIONS)[number][];
  canCorrect: boolean;
  layers: (typeof VENDOR_CORRECTION_LAYERS)[number][];
}

export interface VendorPhotoModelView {
  run: VendorRunView | null;
  /**
   * OC-17 (spec §4): the engines this vendor may start a run with now, the default first (what a start without an engine
   * gets). `['FAST']` while DETAILED is off, not opened for the vendor, or paused.
   */
  engines: PhotoModelEngine[];
  /** Correction rounds the product may still start, over all of its runs. */
  roundsLeft: number;
  /** No run of the product is live: "build my model" would not be refused for that reason. */
  canStart: boolean;
  /** OC-36: the vendor's scan credits, and what a start (per engine) and the next correction of this run cost. */
  credits: VendorCreditsView;
  /** Part 9: the caps and what the vendor can do. */
  limits: VendorLimitsView;
}

export interface VendorCreditsView {
  balance: number;
  start: Record<PhotoModelEngine, number>;
  /** 0: free. */
  correction: number;
}

const LEVELS = ['FAIL', 'FLAG', 'OK', 'NOT_CHECKED'] as const;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const WORD = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/**
 * A stored check table reduced to what a vendor may see: code, layer, level and the two flags. The numbers and part names
 * behind a row stay in the database. A rendered version passed the file validation (a version that fails it is never
 * READY), so the row that said "not validated yet" at the build reads OK.
 */
export function vendorChecksOf(checks: unknown): VendorCheckView[] {
  const rows: VendorCheckView[] = [];
  for (const row of Array.isArray(checks) ? checks : []) {
    if (!isObject(row) || typeof row.code !== 'string' || !WORD.test(row.code) || typeof row.layer !== 'string' || !WORD.test(row.layer)) continue;
    const level = LEVELS.find((name) => name === row.level);
    if (!level) continue;
    const validated = row.code === 'GLB_VALIDATION' && level === 'NOT_CHECKED';
    const shown = { code: row.code, layer: row.layer, level: validated ? ('OK' as const) : level, question: row.question === true, reshoot: row.reshoot === true };
    const reason = row.code === 'FRAME_UNMEASURED' && level === 'NOT_CHECKED' ? { reason: vendorFrameReasonOf(row.detail) } : {};
    const sources = (row.code === 'COUNT_DIFFERS' || row.code === 'PARTS_REMOVED') && (level === 'FAIL' || level === 'FLAG') ? { sources: vendorCheckSourcesOf(row.code, row.detail) } : {};
    rows.push({ ...shown, action: vendorCheckAction(shown), ...reason, ...sources });
  }
  return rows;
}

/**
 * Rule 12, D5: the band from the checks alone, never from a score: RESHOOT when a row asks for a photo, else NEEDS_WORK
 * when a row is a FAIL or opens a question or the version has an open question, else GOOD.
 */
export function vendorBandOf(checks: readonly (Pick<VendorCheckView, 'level' | 'question' | 'reshoot'> & Partial<VendorCheckView>)[], openQuestions: number): VendorBand {
  const band = vendorBand(checks);
  return band === 'GOOD' && openQuestions > 0 ? 'NEEDS_WORK' : band;
}

/** The API's own prefix (`configureRouting`: global prefix `api`, URI version 1): a link is the route as the OpenAPI document names it. */
export const PHOTO_MODEL_ROUTE_PREFIX = '/api/v1';
const versionBase = (productId: string, versionId: string): string => `${PHOTO_MODEL_ROUTE_PREFIX}/vendor/products/${productId}/photo-model/versions/${versionId}`;

/** One rendered version. Links are offered only while the run is live and its files exist, and only for keys of this run and version. */
export function vendorVersionOf(productId: string, version: PhotoModelVersionRow, linkable: boolean, openQuestions: number): VendorVersionView {
  const checks = vendorChecksOf(version.checks);
  const renders = linkable && !version.filesPurged ? parseRenders(version.renders, version) ?? [] : [];
  const glb = linkable && !version.filesPurged ? parsePhotoModelKey(version.glbKey) : null;
  return {
    id: version.id, n: version.n, engine: version.engine ?? 'FAST', parentVersionId: version.parentVersionId, origin: version.origin, layer: version.layer, createdAt: version.createdAt.toISOString(),
    band: vendorBandOf(checks, openQuestions), checks,
    uncheckedLayers: [...new Set(checks.filter((row) => row.level === 'NOT_CHECKED').map((row) => row.layer))],
    renders: renders.map((render) => ({ view: render.view, path: `${versionBase(productId, version.id)}/renders/${render.view}` })),
    glbPath: glb?.kind === 'glb' && glb.runId === version.runId && glb.n === version.n ? `${versionBase(productId, version.id)}/glb` : null,
    accepted: version.acceptedAt !== null,
    ...(version.layer === 'FRAME' ? { ranAs: versionRanAsOf(version) } : {}),
  };
}

function vendorQuestionOf(question: QuestionRow): VendorQuestionView {
  const params: Record<string, number | boolean> = {};
  if (isObject(question.params)) for (const [key, value] of Object.entries(question.params)) if (typeof value === 'number' || typeof value === 'boolean') params[key] = value;
  return {
    id: question.id, versionId: question.versionId, source: question.source, code: question.code, kind: question.kind, options: question.options,
    photoIndex: question.photoIndex, text: question.source === 'MODEL' ? question.text : null, params,
  };
}

const LIVE: readonly PhotoModelRunStatus[] = ['PENDING', 'RUNNING', 'WAITING_WORKER', 'WAITING_VENDOR', 'WAITING_BUDGET', 'READY', 'ACCEPTED'];

/**
 * The run as its vendor sees it. `versions` are the run's versions (any status; only rendered ones are shown, newest
 * first), `openQuestions` its OPEN questions (those of the newest rendered version and the size question are shown).
 */
const KINDS = ['COUNT', 'CHOICE', 'YES_NO', 'TEXT'] as const;

/** A stored answer reduced to its one field (what `parseAnswer` wrote); null for anything else. */
function answerOf(value: unknown): QuestionAnswer | null {
  if (!isObject(value)) return null;
  if (typeof value.count === 'number') return { count: value.count };
  if (typeof value.choice === 'string') return { choice: value.choice };
  if (typeof value.yes === 'boolean') return { yes: value.yes };
  if (typeof value.text === 'string') return { text: value.text };
  return null;
}

function pointOf(row: CorrectionRow): VendorRoundPointView {
  const photoRect = row.photo ? parseRect(row.photo.rect) : null;
  const renderRect = row.render ? parseRect(row.render.rect) : null;
  const counts: Partial<Record<CorrectionCountKey, number>> = {};
  for (const key of CORRECTION_COUNT_KEYS) if (typeof row.counts?.[key] === 'number') counts[key] = row.counts[key];
  return {
    text: row.text,
    photo: row.photo && photoRect ? { index: row.photo.index, rect: photoRect } : null,
    render: row.render && renderRect ? { versionId: row.render.versionId, view: row.render.view, rect: renderRect } : null,
    counts: Object.keys(counts).length ? counts : null,
  };
}

/**
 * Part 9: the run's rounds after the first, from its rows: correction points (by round), answered questions (by the round
 * that carried them), the versions (by round) and the round under way. Oldest first; a round not yet stored comes last.
 */
export function vendorRoundsOf(
  run: PhotoModelRunRow, versions: readonly PhotoModelVersionRow[], corrections: readonly CorrectionRow[], answered: readonly QuestionRow[],
): VendorRoundView[] {
  const working = STATUS[run.status] === 'WORKING' || STATUS[run.status] === 'WAITING_BUDGET' || STATUS[run.status] === 'WAITING_ANSWER';
  const rounds = new Map<string, VendorRoundView>();
  const round = (id: string, origin: VendorRoundView['origin'], layer: VendorRoundView['layer'], baseVersionId: string | null, createdAt: Date | null): VendorRoundView => {
    let entry = rounds.get(id);
    if (!entry) {
      entry = { id, origin, layer, baseVersionId, createdAt: createdAt?.toISOString() ?? null, state: 'FAILED', reason: null, versionId: null, versionN: null, points: [], answers: [] };
      rounds.set(id, entry);
    }
    if (createdAt && (entry.createdAt === null || createdAt.toISOString() < entry.createdAt)) entry.createdAt = createdAt.toISOString();
    return entry;
  };
  for (const row of [...corrections].sort((a, b) => a.position - b.position)) round(row.roundId, 'CORRECTION', row.layer, row.baseVersionId, row.createdAt).points.push(pointOf(row));
  for (const question of answered) {
    const answer = answerOf(question.answer);
    if (!question.answerRoundId || !answer || !KINDS.includes(question.kind)) continue;
    round(question.answerRoundId, 'ANSWER', null, question.versionId, question.answeredAt).answers.push({
      questionId: question.id, code: question.code, kind: question.kind, answer, text: question.source === 'MODEL' ? question.text : null,
    });
  }
  const failedCodes = new Map<string, string | null>();
  // How a FRAME round ran, from the version it wrote: the READY one wins over a FAILED one of the same round.
  const ranAs = new Map<string, { ready: boolean; value: 'FRAME' | 'PARTS' }>();
  for (const version of versions) {
    if (version.origin === 'FIRST') continue;
    const entry = round(version.roundId, version.origin, version.layer, version.parentVersionId, version.createdAt);
    if (version.status === 'READY') Object.assign(entry, { state: 'DONE', versionId: version.id, versionN: version.n });
    else if (version.status === 'FAILED') failedCodes.set(version.roundId, version.failureCode);
    const ready = version.status === 'READY';
    if (version.layer === 'FRAME' && (ready || version.status === 'FAILED') && !ranAs.get(version.roundId)?.ready) {
      ranAs.set(version.roundId, { ready, value: versionRanAsOf(version) });
    }
  }
  if (working && run.roundId && run.roundOrigin && run.roundOrigin !== 'FIRST') round(run.roundId, run.roundOrigin, run.roundLayer, null, null).state = 'WORKING';
  for (const entry of rounds.values()) if (entry.layer === 'FRAME') entry.ranAs = ranAs.get(entry.id)?.value ?? null;
  const sorted = [...rounds.values()].sort((a, b) => (a.createdAt === null ? 1 : b.createdAt === null ? -1 : a.createdAt.localeCompare(b.createdAt)));
  // Coordinator's request (after part 10): each FAILED round its own reason. The run's code is its LAST round's failure
  // (a round that ends READY clears it), so it belongs to the newest round only.
  const newest = sorted.at(-1);
  for (const entry of sorted) {
    if (entry.state !== 'FAILED') continue;
    // Review of part 10: only a code a round can fail with; the run's end codes (an approval, the photos' end) are not a
    // round's reason.
    const runCode = run.failureCode !== null && !(PHOTO_MODEL_END_CODES as readonly string[]).includes(run.failureCode) ? run.failureCode : null;
    const code = failedCodes.get(entry.id) ?? (!working && entry === newest ? runCode : null);
    entry.reason = vendorReasonOf(code ?? null);
  }
  return sorted;
}

/** Part 9: the caps as the vendor sees them (see `VendorLimitsView`). `start` is `mayStartRound` for a correction round. */
export function vendorLimitsOf(input: {
  roundsLeft: number; start: RoundStart; spendUsedUp: boolean; run: PhotoModelRunRow | null; versions: readonly PhotoModelVersionRow[]; now?: Date;
  /**
   * Review of 82ad7418: an accepted model of the run is on its way to or in review (P1), or approved (P2: the run is ending);
   * either way the routes refuse a round, so `canCorrect` is false.
   */
  inReview?: boolean; approved?: boolean;
}): VendorLimitsView {
  const reached = input.start.ok ? null : input.start.reason;
  const now = input.now ?? new Date();
  const { run } = input;
  const idle = run !== null && (run.status === 'READY' || run.status === 'ACCEPTED') && run.purgedAt === null && run.purgeDueAt > now
    && input.inReview !== true && input.approved !== true;
  return {
    roundsLeft: input.roundsLeft,
    allowance: input.spendUsedUp ? 'USED_UP' : 'AVAILABLE',
    reached,
    whenReached: reached ? [...VENDOR_CAP_OPTIONS] : [],
    // Review of part 9 (minor 8): a base must be a rendered version whose files still exist (`baseVersion` of the route).
    canCorrect: idle && reached === null && input.versions.some((version) => version.status === 'READY' && !version.filesPurged),
    layers: [...VENDOR_CORRECTION_LAYERS],
  };
}

export function vendorRunOf(
  productId: string, run: PhotoModelRunRow, versions: readonly PhotoModelVersionRow[], openQuestions: readonly QuestionRow[],
  history: {
    corrections: readonly CorrectionRow[]; answered: readonly QuestionRow[]; inReview?: boolean;
    /** Review minor 2: the status of the asset the run's newest accept made (null: none was accepted). */
    acceptedModelStatus?: string | null;
    /** OC-37: the version that accept took. Its turn-down is no news about a newer version; left out: not known, as before. */
    acceptedVersionId?: string | null;
    /** Rule 23 (a): who turned that asset down (`turnedDownCauseOf`); null or left out: not known. */
    acceptedModelTurnedDownBy?: TurnedDownCause | null;
    /** OC-27: `PHOTO_MODEL_TEST_STACK_REASONS` (test stacks only): name a configuration failure in `failureClass`. */
    testStackReasons?: boolean;
  } = { corrections: [], answered: [] },
): VendorRunView {
  const live = LIVE.includes(run.status);
  const inReview = live && history.inReview === true;
  // Review minor 2, derived here (the API is not told when process-asset rejects or fails the copy): an idle run whose
  // newest accepted model was turned down (rule 23 (a): with its cause, when the row tells it) or could not be processed,
  // with nothing on its way or in review, is READY to the vendor, with the reason. The row may still say ACCEPTED; every
  // gate reads `hasAssetInReview`, never that status.
  const ready = versions.filter((version) => version.status === 'READY').sort((a, b) => b.n - a.n);
  const newest = ready[0]?.id ?? null;
  const idle = live && !inReview && (run.status === 'READY' || run.status === 'ACCEPTED');
  const superseded = Boolean(history.acceptedVersionId) && newest !== null && history.acceptedVersionId !== newest;
  const modelDown = idle && !superseded
    ? (history.acceptedModelStatus === 'REJECTED' ? turnedDownReasonOf(history.acceptedModelTurnedDownBy)
      : history.acceptedModelStatus === 'FAILED' ? 'MODEL_NOT_PROCESSED' : null)
    : null;
  const status = modelDown ? 'READY' : STATUS[run.status];
  const shown = openQuestions.filter((question) => (question.versionId === null ? run.status === 'WAITING_VENDOR' : question.versionId === newest));
  const working = status === 'WORKING' || status === 'WAITING_BUDGET' || status === 'WAITING_ANSWER';
  return {
    id: run.id, status, engine: run.engine ?? 'FAST', hint: run.materialHint ?? null,
    step: working ? STEP[run.step] : null,
    // A working run's code is the reason of its last wait (a busy lease, a transient fault): not the vendor's concern. A
    // stored code (a later round's failure, the run's end) comes before the turned-down model's.
    reason: working ? null : vendorReasonOf(run.failureCode) ?? modelDown,
    ...(history.testStackReasons === true && !working && run.failureCode !== null && configurationSettingOf(run.failureCode) !== null ? { failureClass: 'CONFIGURATION' as const } : {}),
    resumeAt: run.status === 'WAITING_BUDGET' && run.resumeAt ? run.resumeAt.toISOString() : null,
    createdAt: run.createdAt.toISOString(),
    finishedAt: run.finishedAt?.toISOString() ?? null,
    expiresAt: run.purgeDueAt.toISOString(),
    filesPurged: run.purgedAt !== null,
    // Review minor 4: a run whose accepted model waits for the team cannot be cancelled (the route answers 409). Review of
    // 82ad7418 (P2): nor one whose model was approved (the approve ends it; a run still live then is ending).
    canCancel: live && !inReview && history.acceptedModelStatus !== 'VALIDATED',
    inReview,
    versions: ready.map((version) => vendorVersionOf(productId, version, live, shown.filter((question) => question.versionId === version.id).length)),
    questions: shown.map(vendorQuestionOf),
    rounds: vendorRoundsOf(run, versions, history.corrections, history.answered),
  };
}
