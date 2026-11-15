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
import type { QuestionRow } from './round-store';
import { CHECK_ROW_QUESTIONS } from './runner-rules';
import type { PhotoModelRunStatus, PhotoModelStep } from './run-state';
import type { PhotoModelRunRow, PhotoModelVersionRow } from './run-store';
import { parsePhotoModelKey, parseRenders, type PhotoModelView } from './storage-keys';

export const VENDOR_RUN_STATUSES = ['WORKING', 'WAITING_BUDGET', 'WAITING_ANSWER', 'READY', 'ACCEPTED', 'FAILED', 'CANCELLED', 'EXPIRED'] as const;
export type VendorRunStatus = (typeof VENDOR_RUN_STATUSES)[number];

const STATUS: Readonly<Record<PhotoModelRunStatus, VendorRunStatus>> = {
  PENDING: 'WORKING', RUNNING: 'WORKING', WAITING_WORKER: 'WORKING', WAITING_BUDGET: 'WAITING_BUDGET', WAITING_VENDOR: 'WAITING_ANSWER',
  READY: 'READY', ACCEPTED: 'ACCEPTED', FAILED: 'FAILED', CANCELLED: 'CANCELLED', EXPIRED: 'EXPIRED',
};

/** The progress a vendor is shown: five steps, none of which names a model call. */
export const VENDOR_RUN_STEPS = ['PREPARING', 'MEASURING', 'DRAFTING', 'BUILDING', 'RENDERING'] as const;
export type VendorRunStep = (typeof VENDOR_RUN_STEPS)[number];

const STEP: Readonly<Record<PhotoModelStep, VendorRunStep | null>> = {
  PREPARE: 'PREPARING', SCAN_MEASURE: 'MEASURING', SIZE_QUESTION: 'MEASURING', DRAFT: 'DRAFTING', REVISE: 'DRAFTING', FRAME: 'DRAFTING',
  BUILD: 'BUILDING', FIX: 'BUILDING', RENDER: 'RENDERING', READY: null,
};

/**
 * Why a run failed, was cancelled or expired, or why its last round failed, in a closed list a client has texts for. The
 * row's own code (an `AiErrorCode`, a worker code, a store code) never leaves: several of them name internals.
 */
export const VENDOR_RUN_REASONS = [
  'CANCELLED_BY_VENDOR', 'PHOTOS_REPLACED', 'PHOTOS_GONE', 'CONSENT_WITHDRAWN', 'PRODUCT_GONE', 'ENDED_BY_TEAM',
  'NOT_READY', 'PHOTOS_UNREADABLE', 'PHOTOS_CHANGED', 'COULD_NOT_BUILD', 'COULD_NOT_RENDER', 'PRODUCT_LIMIT', 'SERVICE_UNAVAILABLE', 'INTERNAL',
] as const;
export type VendorRunReason = (typeof VENDOR_RUN_REASONS)[number];

const REASON: Readonly<Record<string, VendorRunReason>> = {
  CANCELLED_BY_VENDOR: 'CANCELLED_BY_VENDOR', SET_REPLACED: 'PHOTOS_REPLACED', CONSENT_WITHDRAWN: 'CONSENT_WITHDRAWN', ADMIN: 'ENDED_BY_TEAM',
  EVIDENCE_GONE: 'PHOTOS_GONE', PURGE_DUE: 'PHOTOS_GONE', PRODUCT_GONE: 'PRODUCT_GONE', VENDOR_GONE: 'PRODUCT_GONE',
  NOT_READY_TO_BUILD: 'NOT_READY', INPUTS_UNREADABLE: 'PHOTOS_UNREADABLE', SET_CHANGED: 'PHOTOS_CHANGED',
  DRAFT_UNUSABLE: 'COULD_NOT_BUILD', BUILD_TOO_LARGE: 'COULD_NOT_BUILD', AI_REFUSAL: 'COULD_NOT_BUILD', AI_MAX_TOKENS: 'COULD_NOT_BUILD', AI_INPUT_TOO_LARGE: 'COULD_NOT_BUILD',
  RENDER_FAILED: 'COULD_NOT_RENDER', VALIDATION: 'COULD_NOT_RENDER', BLENDER_UNAVAILABLE: 'COULD_NOT_RENDER', WORKER_TIMEOUT: 'COULD_NOT_RENDER',
  PRODUCT_CAPPED: 'PRODUCT_LIMIT',
};

/** The vendor's word for a stored code: its own row above, `SERVICE_UNAVAILABLE` for every fault of the provider, else `INTERNAL`. */
export function vendorReasonOf(code: string | null): VendorRunReason | null {
  if (code === null) return null;
  return REASON[code] ?? (code.startsWith('AI_') ? 'SERVICE_UNAVAILABLE' : 'INTERNAL');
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
}

/** Findings a vendor may change with a correction although they do not fail the version. Every other FLAG is a note. */
const CORRECTABLE_FLAGS: readonly string[] = ['COLOUR_DIFFERS', 'SIZE_MISMATCH', 'PATTERN_SCALE', 'PATTERN_DIRECTION'];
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
  if (row.question && CHECK_ROW_QUESTIONS[row.code]) return 'ANSWER';
  if (row.level === 'FAIL') return 'CORRECT';
  return CORRECTABLE_FLAGS.includes(row.code) ? 'CORRECT' : 'NONE';
}

export interface VendorVersionView {
  id: string;
  n: number;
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
  /** Where a working or waiting run is; null otherwise. */
  step: VendorRunStep | null;
  /** Why the run ended, or why its last round failed while earlier versions stand; null otherwise. */
  reason: VendorRunReason | null;
  /** WAITING_BUDGET: when the run goes on by itself. A date, never an amount. */
  resumeAt: string | null;
  createdAt: string;
  finishedAt: string | null;
  /** When the run's renders and model file are deleted at the latest (with its photo set); a version must be accepted before. */
  expiresAt: string;
  filesPurged: boolean;
  canCancel: boolean;
  versions: VendorVersionView[];
  questions: VendorQuestionView[];
}

export interface VendorPhotoModelView {
  run: VendorRunView | null;
  /** Correction rounds the product may still start, over all of its runs. */
  roundsLeft: number;
  /** No run of the product is live: "build my model" would not be refused for that reason. */
  canStart: boolean;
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
    rows.push({ ...shown, action: vendorCheckAction(shown) });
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
    id: version.id, n: version.n, origin: version.origin, layer: version.layer, createdAt: version.createdAt.toISOString(),
    band: vendorBandOf(checks, openQuestions), checks,
    uncheckedLayers: [...new Set(checks.filter((row) => row.level === 'NOT_CHECKED').map((row) => row.layer))],
    renders: renders.map((render) => ({ view: render.view, path: `${versionBase(productId, version.id)}/renders/${render.view}` })),
    glbPath: glb?.kind === 'glb' && glb.runId === version.runId && glb.n === version.n ? `${versionBase(productId, version.id)}/glb` : null,
    accepted: version.acceptedAt !== null,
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
export function vendorRunOf(productId: string, run: PhotoModelRunRow, versions: readonly PhotoModelVersionRow[], openQuestions: readonly QuestionRow[]): VendorRunView {
  const live = LIVE.includes(run.status);
  const status = STATUS[run.status];
  const ready = versions.filter((version) => version.status === 'READY').sort((a, b) => b.n - a.n);
  const newest = ready[0]?.id ?? null;
  const shown = openQuestions.filter((question) => (question.versionId === null ? run.status === 'WAITING_VENDOR' : question.versionId === newest));
  const working = status === 'WORKING' || status === 'WAITING_BUDGET' || status === 'WAITING_ANSWER';
  return {
    id: run.id, status,
    step: working ? STEP[run.step] : null,
    // A working run's code is the reason of its last wait (a busy lease, a transient fault): not the vendor's concern.
    reason: working ? null : vendorReasonOf(run.failureCode),
    resumeAt: run.status === 'WAITING_BUDGET' && run.resumeAt ? run.resumeAt.toISOString() : null,
    createdAt: run.createdAt.toISOString(),
    finishedAt: run.finishedAt?.toISOString() ?? null,
    expiresAt: run.purgeDueAt.toISOString(),
    filesPurged: run.purgedAt !== null,
    canCancel: live,
    versions: ready.map((version) => vendorVersionOf(productId, version, live, shown.filter((question) => question.versionId === version.id).length)),
    questions: shown.map(vendorQuestionOf),
  };
}
