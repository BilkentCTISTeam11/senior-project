import { CAPTURE_PHOTO_SLOTS, type CapturePhotoSlot } from '@keyif/scene-schema';
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiUploadWithProgress, isApiError } from '../api/client';

/**
 * `auth.api.ts` `meQueryKey`, restated so that this module (read by the admin's photo-model card too) does not pull the
 * auth module and its i18n set-up in; `photoModel.api.test.tsx` checks the two are equal.
 */
export const ME_QUERY_KEY = ['me'] as const;
const meQueryKey = ME_QUERY_KEY;

/** The refusals that say the caller's own consent is gone or old (withdrawn on another device, a new text). */
const CONSENT_LOST = ['OBJECT_CAPTURE_CONSENT_REQUIRED', 'OBJECT_CAPTURE_CONSENT_OUTDATED', 'CONSENT_OUTDATED'];
export const consentLost = (error: unknown): boolean => isApiError(error) && CONSENT_LOST.includes(error.code);

/**
 * Review of the committed page (major 2): a write refused because the consent is gone reads the account again, so the
 * consent step comes back at once instead of a dead end until the page is reloaded. Called by every write of the page
 * that the API gates on the caller's consent (start, photos, rounds, answers, accept). The cancel is not among them: its
 * route checks no consent (`PhotoModelService.cancel`), so it cannot be refused for that reason.
 */
export function refreshConsentOn(queryClient: QueryClient, error: unknown): void {
  if (!consentLost(error)) return;
  // Since 9a4b0357 the server counts a grant only when its version, locale AND sha256 are those of a text that can be
  // granted now; `GET /users/me` gives a grant's version only, so the account read again can still show the refused grant
  // as active. The grants the account shows now are remembered as refused (by `grantedAt`): the page asks again until a
  // grant it has not seen refused is there.
  const me = queryClient.getQueryData<{ consents?: readonly { type: string; grantedAt: string; withdrawnAt: string | null }[] }>(meQueryKey);
  const shown = (me?.consents ?? []).filter((consent) => consent.type === PHOTO_CONSENT_TYPE_NAME && consent.withdrawnAt === null).map((consent) => consent.grantedAt);
  queryClient.setQueryData<readonly string[]>(PHOTO_CONSENT_REFUSED_KEY, (old = []) => [...new Set([...old, ...shown])]);
  void queryClient.invalidateQueries({ queryKey: meQueryKey });
}

/** `photoConsent.ts` `PHOTO_CONSENT_TYPE`, restated for the same reason as `ME_QUERY_KEY`. */
const PHOTO_CONSENT_TYPE_NAME = 'OBJECT_CAPTURE';
/** The `grantedAt` of every OBJECT_CAPTURE grant the server refused on a write of this session (`refreshConsentOn`). */
export const PHOTO_CONSENT_REFUSED_KEY = ['photo-consent-refused'] as const;

/** The refused grants, as `refreshConsentOn` keeps them: never fetched, only written; kept for the session. */
export function useRefusedPhotoConsents(): readonly string[] {
  const query = useQuery<readonly string[]>({ queryKey: PHOTO_CONSENT_REFUSED_KEY, queryFn: () => [], enabled: false, staleTime: Infinity, gcTime: Infinity });
  return query.data ?? NONE_REFUSED;
}
const NONE_REFUSED: readonly string[] = [];

/**
 * OC-10a part 11: the vendor's photo set and photo-model run (`docs/tasks/capture/OC-10a-photo-model-job.md`, "As built
 * in part 7"). Every response is rebuilt here from the fields a vendor may see (OC-00 rule 12): whatever else a server
 * sends (a score, a cost, a model's name, a draft) is dropped at this door and cannot reach a component.
 */

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const count = (value: unknown): number | null => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null);
const member = <T extends string>(list: readonly T[], value: unknown): T | null => list.find((known) => known === value) ?? null;
/** An ISO date the browser can read, or null. */
const date = (value: unknown): string | null => (typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null);
/** A code as the API spells them: a word, so it can be a translation key and nothing else. */
const WORD = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const word = (value: unknown): string | null => (typeof value === 'string' && WORD.test(value) ? value : null);

// ── The photo set ──────────────────────────────────────────────────────────────────────────────────────────────────

export const PHOTO_SET_MIN_PHOTOS = 3;
export const PHOTO_SET_MAX_PHOTOS = 12;

export interface PhotoSetPhoto {
  index: number;
  slot: CapturePhotoSlot | null;
  width: number;
  height: number;
}
export interface PhotoSet {
  id: string;
  createdAt: string | null;
  /** When the photos are deleted at the latest; adding photos does not move it. */
  expiresAt: string | null;
  photos: PhotoSetPhoto[];
  /** The required views no photo of the set shows; each inner list is satisfied by any one of its slots. */
  missing: CapturePhotoSlot[][];
  maxPhotos: number;
}

/** A photo set as it came over the wire; null for anything that is not one. */
export function photoSetOf(value: unknown): PhotoSet | null {
  const set = record(value);
  const id = text(set?.id);
  if (!set || !id || !Array.isArray(set.photos)) return null;
  const photos: PhotoSetPhoto[] = [];
  for (const item of set.photos) {
    const photo = record(item);
    const index = count(photo?.index);
    if (!photo || index === null) continue;
    photos.push({ index, slot: member(CAPTURE_PHOTO_SLOTS, photo.slot), width: count(photo.width) ?? 0, height: count(photo.height) ?? 0 });
  }
  const missing = (Array.isArray(set.missing) ? set.missing : [])
    .map((group) => (Array.isArray(group) ? group.flatMap((slot) => member(CAPTURE_PHOTO_SLOTS, slot) ?? []) : []))
    .filter((group) => group.length > 0);
  return { id, createdAt: date(set.createdAt), expiresAt: date(set.expiresAt), photos, missing, maxPhotos: count(set.maxPhotos) || PHOTO_SET_MAX_PHOTOS };
}

// ── The run ────────────────────────────────────────────────────────────────────────────────────────────────────────

export const PHOTO_MODEL_STATUSES = ['WORKING', 'WAITING_BUDGET', 'WAITING_ANSWER', 'READY', 'ACCEPTED', 'FAILED', 'CANCELLED', 'EXPIRED'] as const;
export type PhotoModelStatus = (typeof PHOTO_MODEL_STATUSES)[number];
/** Plan rule 32(f): the API sends no MEASURING any more (the run no longer compares the size with a scan). */
export const PHOTO_MODEL_STEPS = ['PREPARING', 'DRAFTING', 'BUILDING', 'RENDERING'] as const;
export type PhotoModelStep = (typeof PHOTO_MODEL_STEPS)[number];
/** The six views a version is rendered from (`@keyif/jobs` `PHOTO_MODEL_VIEWS`), in the worker's order. */
/**
 * OC-17 (spec §4): the engine a run (and each of its versions) was made with. FAST: the parts list; DETAILED: the script
 * agent. A value this build does not know reads as FAST (the engine every server before OC-17 ran).
 */
export const PHOTO_MODEL_ENGINES = ['FAST', 'DETAILED'] as const;
export type PhotoModelEngine = (typeof PHOTO_MODEL_ENGINES)[number];
const engineOf = (value: unknown): PhotoModelEngine => member(PHOTO_MODEL_ENGINES, value) ?? 'FAST';

export const PHOTO_MODEL_VIEWS = ['front', 'front_left', 'front_right', 'left', 'top_front', 'back_left'] as const;
export type PhotoModelView = (typeof PHOTO_MODEL_VIEWS)[number];
export const PHOTO_MODEL_CHECK_LEVELS = ['FAIL', 'FLAG', 'OK', 'NOT_CHECKED'] as const;
export type PhotoModelCheckLevel = (typeof PHOTO_MODEL_CHECK_LEVELS)[number];

/**
 * What the vendor can do about a check row (the API's `VENDOR_CHECK_ACTIONS`): answer its question, correct it, add a
 * photo, nothing (`NONE`), or nothing because the fault is ours and the team looks at it (`TEAM`).
 */
export const PHOTO_MODEL_CHECK_ACTIONS = ['ANSWER', 'CORRECT', 'RESHOOT', 'TEAM', 'NONE'] as const;
export type PhotoModelCheckAction = (typeof PHOTO_MODEL_CHECK_ACTIONS)[number];

/**
 * Part 8 review: why a frame is not measured, on a FRAME_UNMEASURED row that is NOT_CHECKED (the API's `VENDOR_FRAME_REASONS`).
 * Plan rule 32(f): a scan is never the photo route's measurement, so no reason names or suggests a scan (the API reads its
 * stored scan reasons as NOT_MEASURED).
 */
export const PHOTO_MODEL_FRAME_REASONS = ['NOT_THIN_FRAME', 'FRAME_LAYER_FAILED', 'BUDGET', 'PRODUCT_LIMIT', 'FEET_UNMATCHED', 'NOT_MEASURED'] as const;
export type PhotoModelFrameReason = (typeof PHOTO_MODEL_FRAME_REASONS)[number];
/**
 * Part 8 review: what a COUNT_DIFFERS or PARTS_REMOVED row that is FAIL or FLAG found (the API's `VENDOR_CHECK_SOURCES`):
 * COUNT_DIFFERS: STATED, SCAN; PARTS_REMOVED: PARTS, FRAME_BARS, FRAME_BARS_DRAFTED.
 */
export const PHOTO_MODEL_CHECK_SOURCES = ['STATED', 'SCAN', 'PARTS', 'FRAME_BARS', 'FRAME_BARS_DRAFTED'] as const;
export type PhotoModelCheckSource = (typeof PHOTO_MODEL_CHECK_SOURCES)[number];
/** Part 8 review: how a version of layer FRAME ran: as the frame layer, or as a parts correction. */
export const PHOTO_MODEL_RAN_AS = ['FRAME', 'PARTS'] as const;
export type PhotoModelRanAs = (typeof PHOTO_MODEL_RAN_AS)[number];

/** A row's `reason`, allow-listed; only a FRAME_UNMEASURED row that is NOT_CHECKED carries one. Anything else is absent. */
export function checkReasonOf(row: { code: string; level: string }, value: unknown): PhotoModelFrameReason | undefined {
  return row.code === 'FRAME_UNMEASURED' && row.level === 'NOT_CHECKED' ? member(PHOTO_MODEL_FRAME_REASONS, value) ?? undefined : undefined;
}
/**
 * A row's `sources`, allow-listed, in the list's order; only a COUNT_DIFFERS or PARTS_REMOVED row that is FAIL or FLAG carries
 * them. A word this build does not know is left out. Review of bee8df2b (m2): a list that was sent but holds no known word is
 * an empty list, not absent: "the row found something this page cannot name" (`checkRowSentence` says a neutral line) is not
 * "the server did not say" (the level's base sentence).
 */
export function checkSourcesOf(row: { code: string; level: string }, value: unknown): PhotoModelCheckSource[] | undefined {
  if ((row.code !== 'COUNT_DIFFERS' && row.code !== 'PARTS_REMOVED') || (row.level !== 'FAIL' && row.level !== 'FLAG') || !Array.isArray(value)) return undefined;
  return PHOTO_MODEL_CHECK_SOURCES.filter((source) => value.includes(source));
}

export interface PhotoModelCheck {
  code: string;
  layer: string;
  level: PhotoModelCheckLevel;
  question: boolean;
  reshoot: boolean;
  /** Null from a server that does not send it yet, or with a word this build does not know: the row is read as before. */
  action: PhotoModelCheckAction | null;
  /** Part 8 review: why the frame is not measured (FRAME_UNMEASURED, NOT_CHECKED); absent when not sent or not known. */
  reason?: PhotoModelFrameReason;
  /** Part 8 review: what a COUNT_DIFFERS or PARTS_REMOVED finding found; absent when not sent or no word is known. */
  sources?: PhotoModelCheckSource[];
}
export interface PhotoModelRender {
  view: PhotoModelView;
  /** The route below `/api/v1` that answers the PNG to the product's vendor (bearer token; fetched as a blob). */
  apiPath: string;
}
export interface PhotoModelVersion {
  id: string;
  n: number;
  /** OC-17: the engine that made the version; FAST when not sent. */
  engine: PhotoModelEngine;
  /** The version this one was made from (part 9); null for the first model. For "old beside new". */
  parentVersionId: string | null;
  /** FIRST, CORRECTION, ANSWER or PHOTOS_ADDED as a word; null when not sent. */
  origin: string | null;
  /** The layer of the round that made it (PARTS, SURFACE, FRAME), as a word; null for the first model and answers. */
  layer: string | null;
  createdAt: string | null;
  /** As sent; `CaptureBandChip` shows only a band it knows. */
  band: unknown;
  checks: PhotoModelCheck[];
  uncheckedLayers: string[];
  renders: PhotoModelRender[];
  glbApiPath: string | null;
  accepted: boolean;
  /** Part 8 review: only on a version of layer FRAME, how it ran (PARTS: as a parts correction); absent otherwise. */
  ranAs?: PhotoModelRanAs;
}
export const PHOTO_MODEL_QUESTION_KINDS = ['COUNT', 'CHOICE', 'YES_NO', 'TEXT'] as const;
export interface PhotoModelQuestion {
  id: string;
  versionId: string | null;
  source: 'CHECK' | 'MODEL';
  code: string | null;
  kind: (typeof PHOTO_MODEL_QUESTION_KINDS)[number] | null;
  /** MODEL questions only: the model's own words. Untrusted: shown as plain text, never as markup or a key. */
  options: string[];
  /**
   * What an answer of a CHOICE question may name (part 12). `value` is what is sent back: a CHECK question's option is
   * a code (shown by its text, `label` null); a MODEL question's is the stored option as it came, with `label` its
   * plain-text form for the screen. Never rendered from `value`.
   */
  choices: { value: string; label: string | null }[];
  photoIndex: number | null;
  /** MODEL questions only, untrusted plain text. */
  text: string | null;
  params: Record<string, number | boolean>;
}
export interface PhotoModelRun {
  id: string;
  status: PhotoModelStatus;
  /** OC-17: the run's engine, chosen at its start; FAST when not sent. */
  engine: PhotoModelEngine;
  /** OC-24 (OC-21's `run.hint`): the material hint given at the start, as untrusted plain text; null without one. */
  hint: string | null;
  step: PhotoModelStep | null;
  /** A word of the API's closed list, or null. A word this build has no sentence for gets the neutral sentence. */
  reason: string | null;
  /**
   * OC-27: CONFIGURATION when the API marks the reason as a configuration fault of the deployment. The API sends it only on a
   * test stack (`PHOTO_MODEL_TEST_STACK_REASONS`); null otherwise, and never inferred here.
   */
  failureClass: 'CONFIGURATION' | null;
  resumeAt: string | null;
  createdAt: string | null;
  finishedAt: string | null;
  expiresAt: string | null;
  filesPurged: boolean;
  canCancel: boolean;
  /**
   * Part 10: an accepted model of this run is on its way to or in our team's review. Corrections, answers, photo changes,
   * cancel and another accept are refused meanwhile (409 PHOTO_MODEL_IN_REVIEW); the page disables them and says why.
   * False from a server that does not send it (the 409's sentence is the fallback).
   */
  inReview: boolean;
  versions: PhotoModelVersion[];
  questions: PhotoModelQuestion[];
  /** Part 9: the rounds after the first, oldest first. */
  rounds: PhotoModelRound[];
}

/** A rectangle on a photo or a render, as shares of its width and height (the API's `MarkRect`). */
export interface MarkRect {
  x: number;
  y: number;
  w: number;
  h: number;
}
/** D6: the closed list of stated counts. `BARS_AT_MARK` needs a mark on its point. */
export const CORRECTION_COUNT_KEYS = ['LEGS', 'DOORS', 'DRAWERS', 'SHELVES', 'CUSHIONS', 'BARS_AT_MARK'] as const;
export type CorrectionCountKey = (typeof CORRECTION_COUNT_KEYS)[number];
export const CORRECTION_COUNT_MAX = 99;
export const CORRECTION_TEXT_MAX = 300;
export const CORRECTION_POINTS_MAX = 5;
export const ANSWERS_MAX = 5;
export type CorrectionCounts = Partial<Record<CorrectionCountKey, number>>;

export interface PhotoModelRoundPoint {
  /** The vendor's own sentence, as plain text. */
  text: string;
  photo: { index: number; rect: MarkRect } | null;
  render: { versionId: string; view: PhotoModelView; rect: MarkRect } | null;
  counts: CorrectionCounts | null;
}
export type PhotoModelAnswerValue = { count: number } | { choice: string } | { yes: boolean } | { text: string };
export interface PhotoModelRoundAnswer {
  questionId: string;
  code: string | null;
  kind: (typeof PHOTO_MODEL_QUESTION_KINDS)[number] | null;
  answer: PhotoModelAnswerValue;
  /** A MODEL question's own sentence as it was shown (untrusted plain text); null for a check's question (its text is ours, by code). */
  text: string | null;
  /**
   * The answer is to a MODEL question: the projection sends `text` for those only (`vendorRoundsOf`), so this is read from
   * the raw value, before `plainModelText` may have emptied it. Such an answer never clears a FAIL for accepting.
   */
  fromModel: boolean;
}
export const PHOTO_MODEL_ROUND_ORIGINS = ['CORRECTION', 'ANSWER', 'PHOTOS_ADDED'] as const;
export const PHOTO_MODEL_ROUND_STATES = ['WORKING', 'DONE', 'FAILED'] as const;
export interface PhotoModelRound {
  id: string;
  origin: (typeof PHOTO_MODEL_ROUND_ORIGINS)[number];
  /** PARTS, SURFACE, FRAME as a word (a layer this build has no text for is shown without its name). */
  layer: string | null;
  baseVersionId: string | null;
  createdAt: string | null;
  state: (typeof PHOTO_MODEL_ROUND_STATES)[number];
  /** A FAILED round's own reason, a word of `run.reason`'s closed list; null when nothing stored says it, and for other states. */
  reason: string | null;
  /**
   * Review of bee8df2b: only on a round of layer FRAME, how it ran, as the API reads it from the version the round wrote (a
   * DONE round's, or the FAILED version of a round that failed at the render): PARTS when it ran as a parts correction.
   * Absent when not sent, when the API does not know (null: no version of the round is stored), or for a word this build
   * does not know; the history then reads the round's version (`ranAs` of `PhotoModelVersion`).
   */
  ranAs?: PhotoModelRanAs;
  versionId: string | null;
  versionN: number | null;
  points: PhotoModelRoundPoint[];
  answers: PhotoModelRoundAnswer[];
}

export const PHOTO_MODEL_CAP_OPTIONS = ['ACCEPT_EXISTING', 'ASK_TEAM'] as const;
export type PhotoModelCapOption = (typeof PHOTO_MODEL_CAP_OPTIONS)[number];
/** Part 9 (D11, rule 12): the product's caps in words, never an amount. */
export interface PhotoModelLimits {
  roundsLeft: number | null;
  allowance: 'AVAILABLE' | 'USED_UP' | null;
  reached: 'ROUNDS' | 'SPEND' | null;
  whenReached: PhotoModelCapOption[];
  /** A correction, answers or added photos would be taken as a round now. */
  canCorrect: boolean;
  /** The layers a correction may name now, as words (the page offers only those it has a text for). */
  layers: string[];
}

/** OC-36: the vendor's scan credits, and what a start (per engine) and the run's next correction or answers cost; 0 is free. */
export interface PhotoModelCredits {
  balance: number;
  start: Record<PhotoModelEngine, number>;
  correction: number;
}

export interface PhotoModelState {
  run: PhotoModelRun | null;
  /**
   * OC-17 (spec §4): the engines a new run may start with now, the default first. `['FAST']` from a server that does not
   * send it, or sends nothing this build knows.
   */
  engines: PhotoModelEngine[];
  /** Correction rounds the product may still start (parts 12 and 13 show it). */
  roundsLeft: number | null;
  /** No run of the product is live: a start would not be refused for that reason. */
  canStart: boolean;
  /** Absent from a server that does not send it (or sends what this build cannot read): then nothing about credits is shown. */
  credits?: PhotoModelCredits;
  /** Part 9; null from a server that does not send it (nothing is offered then). */
  limits: PhotoModelLimits | null;
}

const ID = '[0-9a-fA-F-]{8,64}';
const FILE_ROUTE = new RegExp(`^/api/v1(/vendor/products/${ID}/photo-model/versions/${ID}/(?:renders/([a-z_]+)|glb))$`);
/**
 * A file link of the projection as a path for `apiBlob`: only a route of this API under the product's photo model, so
 * a value that is anything else (another host, a storage link, a script URL) is never requested.
 */
export function photoModelFilePath(value: unknown, kind: 'glb' | PhotoModelView): string | null {
  const match = typeof value === 'string' ? FILE_ROUTE.exec(value) : null;
  if (!match) return null;
  return (kind === 'glb' ? match[2] === undefined : match[2] === kind) ? match[1]! : null;
}

/** Untrusted text of the model, as plain text: control characters out, at most `max` characters. */
export function plainModelText(value: unknown, max = 300): string | null {
  if (typeof value !== 'string') return null;
  // Control characters (Cc), invisible format characters such as zero-width and direction overrides (Cf), and the
  // line and paragraph separators (Zl, Zp) become a space.
  const clean = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim();
  return clean === '' ? null : clean.slice(0, max);
}

function versionOf(value: unknown): PhotoModelVersion | null {
  const version = record(value);
  const id = text(version?.id);
  const n = count(version?.n);
  if (!version || !id || n === null) return null;
  const checks: PhotoModelCheck[] = [];
  for (const item of Array.isArray(version.checks) ? version.checks : []) {
    const row = record(item);
    const code = word(row?.code);
    const layer = word(row?.layer);
    const level = member(PHOTO_MODEL_CHECK_LEVELS, row?.level);
    if (row && code && layer && level) {
      const reason = checkReasonOf({ code, level }, row.reason);
      const sources = checkSourcesOf({ code, level }, row.sources);
      checks.push({
        code, layer, level, question: row.question === true, reshoot: row.reshoot === true, action: member(PHOTO_MODEL_CHECK_ACTIONS, row.action),
        ...(reason ? { reason } : {}), ...(sources ? { sources } : {}),
      });
    }
  }
  const renders: PhotoModelRender[] = [];
  for (const item of Array.isArray(version.renders) ? version.renders : []) {
    const render = record(item);
    const view = member(PHOTO_MODEL_VIEWS, render?.view);
    const apiPath = view ? photoModelFilePath(render?.path, view) : null;
    if (view && apiPath && !renders.some((known) => known.view === view)) renders.push({ view, apiPath });
  }
  return {
    id, n, engine: engineOf(version.engine), parentVersionId: text(version.parentVersionId), origin: word(version.origin), layer: word(version.layer),
    createdAt: date(version.createdAt), band: typeof version.band === 'string' ? version.band : null, checks,
    uncheckedLayers: (Array.isArray(version.uncheckedLayers) ? version.uncheckedLayers : []).flatMap((layer) => word(layer) ?? []),
    renders: PHOTO_MODEL_VIEWS.flatMap((view) => renders.find((render) => render.view === view) ?? []),
    glbApiPath: photoModelFilePath(version.glbPath, 'glb'),
    accepted: version.accepted === true,
    ...(version.layer === 'FRAME' && member(PHOTO_MODEL_RAN_AS, version.ranAs) ? { ranAs: member(PHOTO_MODEL_RAN_AS, version.ranAs)! } : {}),
  };
}

/** The parameters a question's text may use (`runner-rules.ts` `sizeQuestionParams` and the check questions' `count`). */
export const QUESTION_PARAM_KEYS: readonly string[] = ['count', 'scanLongMm', 'scanShortMm', 'scanHeightMm', 'declaredLongMm', 'declaredShortMm', 'declaredHeightMm'];

function questionOf(value: unknown): PhotoModelQuestion | null {
  const question = record(value);
  const id = text(question?.id);
  const source = member(['CHECK', 'MODEL'] as const, question?.source);
  if (!question || !id || !source) return null;
  // Review minor: only the keys a question's text is filled with (`count`, and the size question's six millimetre
  // figures), each a finite number; anything else a server sends is dropped here.
  const params: Record<string, number | boolean> = {};
  for (const [key, entry] of Object.entries(record(question.params) ?? {})) if (QUESTION_PARAM_KEYS.includes(key) && typeof entry === 'number' && Number.isFinite(entry)) params[key] = entry;
  const model = source === 'MODEL';
  const raw = Array.isArray(question.options) ? question.options.slice(0, 8) : [];
  // A CHECK question's options are codes (shown by their texts); a MODEL question's are the model's words, sent back as
  // they came (the server compares them as stored) and shown only in their plain-text form.
  const choices = model
    ? raw.flatMap((option) => {
        const label = plainModelText(option, 80);
        return typeof option === 'string' && option.length <= 200 && label ? [{ value: option, label }] : [];
      })
    : raw.flatMap((option) => (word(option) ? [{ value: option as string, label: null }] : []));
  return {
    id, versionId: text(question.versionId), source, code: word(question.code), kind: member(PHOTO_MODEL_QUESTION_KINDS, question.kind),
    options: model ? choices.map((choice) => choice.label!) : [],
    choices,
    photoIndex: count(question.photoIndex),
    text: model ? plainModelText(question.text) : null,
    params,
  };
}

const share = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
const round4 = (value: number) => Math.round(value * 10_000) / 10_000;
/** A rectangle inside the image, at least a hundredth of each side (the API's `parseRect`); null for anything else. */
export function markRectOf(value: unknown): MarkRect | null {
  const rect = record(value);
  if (!rect) return null;
  const { x, y, w, h } = rect;
  if (!share(x) || !share(y) || !share(w) || !share(h) || w < 0.01 || h < 0.01 || x + w > 1.0001 || y + h > 1.0001) return null;
  return { x: round4(x), y: round4(y), w: round4(Math.min(w, 1 - x)), h: round4(Math.min(h, 1 - y)) };
}

/** Stated counts of the closed list, whole numbers 0 to 99; null when none is left. */
export function countsOf(value: unknown): CorrectionCounts | null {
  const counts: CorrectionCounts = {};
  const source = record(value) ?? {};
  for (const key of CORRECTION_COUNT_KEYS) {
    const entry = count(source[key]);
    if (entry !== null && entry <= CORRECTION_COUNT_MAX) counts[key] = entry;
  }
  return Object.keys(counts).length > 0 ? counts : null;
}

function pointOf(value: unknown): PhotoModelRoundPoint | null {
  const point = record(value);
  const sentence = plainModelText(point?.text, CORRECTION_TEXT_MAX);
  if (!point || !sentence) return null;
  const photo = record(point.photo);
  const photoIndex = count(photo?.index);
  const photoRect = markRectOf(photo?.rect);
  const render = record(point.render);
  const renderView = member(PHOTO_MODEL_VIEWS, render?.view);
  const renderRect = markRectOf(render?.rect);
  const renderVersion = text(render?.versionId);
  return {
    text: sentence,
    photo: photoIndex !== null && photoRect ? { index: photoIndex, rect: photoRect } : null,
    render: renderView && renderRect && renderVersion ? { versionId: renderVersion, view: renderView, rect: renderRect } : null,
    counts: countsOf(point.counts),
  };
}

/** A stored answer reduced to its one field (plain text for words); null for anything else. Shared with the admin's card. */
export function answerValueOf(value: unknown): PhotoModelAnswerValue | null {
  const answer = record(value);
  if (!answer) return null;
  const counted = count(answer.count);
  if (counted !== null) return { count: counted };
  if (typeof answer.yes === 'boolean') return { yes: answer.yes };
  // A choice and a text are the vendor's or the model's words: plain text only.
  const choice = plainModelText(answer.choice, 80);
  if (choice) return { choice };
  const words = plainModelText(answer.text, CORRECTION_TEXT_MAX);
  return words ? { text: words } : null;
}

/** The rounds of a run as the vendor projection shapes them (the admin's photo-model block uses the same shape). */
export const photoModelRoundsOf = (value: unknown): PhotoModelRound[] => (Array.isArray(value) ? value : []).flatMap((round) => roundOf(round) ?? []);

function roundOf(value: unknown): PhotoModelRound | null {
  const round = record(value);
  const id = text(round?.id);
  const origin = member(PHOTO_MODEL_ROUND_ORIGINS, round?.origin);
  const state = member(PHOTO_MODEL_ROUND_STATES, round?.state);
  if (!round || !id || !origin || !state) return null;
  const answers: PhotoModelRoundAnswer[] = [];
  for (const item of Array.isArray(round.answers) ? round.answers : []) {
    const entry = record(item);
    const questionId = text(entry?.questionId);
    const answer = answerValueOf(entry?.answer);
    // The question's text is the model's own words (MODEL questions only): plain text, never markup or a key.
    if (entry && questionId && answer) {
      answers.push({ questionId, code: word(entry.code), kind: member(PHOTO_MODEL_QUESTION_KINDS, entry.kind), answer, text: plainModelText(entry.text), fromModel: typeof entry.text === 'string' });
    }
  }
  const ranAs = round.layer === 'FRAME' ? member(PHOTO_MODEL_RAN_AS, round.ranAs) : null;
  return {
    id, origin, state, reason: state === 'FAILED' ? word(round.reason) : null,
    layer: word(round.layer), baseVersionId: text(round.baseVersionId), createdAt: date(round.createdAt),
    ...(ranAs ? { ranAs } : {}),
    versionId: text(round.versionId), versionN: count(round.versionN),
    points: (Array.isArray(round.points) ? round.points : []).flatMap((point) => pointOf(point) ?? []).slice(0, CORRECTION_POINTS_MAX),
    answers: answers.slice(0, ANSWERS_MAX),
  };
}

function limitsOf(value: unknown): PhotoModelLimits | null {
  const limits = record(value);
  if (!limits) return null;
  return {
    roundsLeft: count(limits.roundsLeft),
    allowance: member(['AVAILABLE', 'USED_UP'] as const, limits.allowance),
    reached: member(['ROUNDS', 'SPEND'] as const, limits.reached),
    whenReached: (Array.isArray(limits.whenReached) ? limits.whenReached : []).flatMap((option) => member(PHOTO_MODEL_CAP_OPTIONS, option) ?? []),
    canCorrect: limits.canCorrect === true,
    layers: [...new Set((Array.isArray(limits.layers) ? limits.layers : []).flatMap((layer) => word(layer) ?? []))],
  };
}

function runOf(value: unknown): PhotoModelRun | null {
  const run = record(value);
  const id = text(run?.id);
  const status = member(PHOTO_MODEL_STATUSES, run?.status);
  if (!run || !id || !status) return null;
  return {
    id, status, engine: engineOf(run.engine), hint: plainModelText(run.hint, PHOTO_MODEL_HINT_MAX), step: member(PHOTO_MODEL_STEPS, run.step), reason: word(run.reason),
    failureClass: run.failureClass === 'CONFIGURATION' ? 'CONFIGURATION' : null,
    resumeAt: date(run.resumeAt), createdAt: date(run.createdAt), finishedAt: date(run.finishedAt), expiresAt: date(run.expiresAt),
    filesPurged: run.filesPurged === true, canCancel: run.canCancel === true, inReview: run.inReview === true,
    versions: (Array.isArray(run.versions) ? run.versions : []).flatMap((version) => versionOf(version) ?? []),
    questions: (Array.isArray(run.questions) ? run.questions : []).flatMap((question) => questionOf(question) ?? []),
    rounds: (Array.isArray(run.rounds) ? run.rounds : []).flatMap((round) => roundOf(round) ?? []),
  };
}

function creditsOf(value: unknown): PhotoModelCredits | null {
  const credits = record(value);
  const start = record(credits?.start);
  const balance = count(credits?.balance);
  const fast = count(start?.FAST);
  const detailed = count(start?.DETAILED);
  const correction = count(credits?.correction);
  return balance === null || fast === null || detailed === null || correction === null ? null : { balance, start: { FAST: fast, DETAILED: detailed }, correction };
}

/** `GET vendor/products/:id/photo-model` as it came over the wire. A run this build cannot read is no run. */
export function photoModelOf(value: unknown): PhotoModelState {
  const view = record(value);
  const engines = [...new Set((Array.isArray(view?.engines) ? view.engines : []).flatMap((engine) => member(PHOTO_MODEL_ENGINES, engine) ?? []))];
  const credits = creditsOf(view?.credits);
  return {
    run: runOf(view?.run), engines: engines.length > 0 ? engines : ['FAST'], roundsLeft: count(view?.roundsLeft), canStart: view?.canStart === true, limits: limitsOf(view?.limits),
    ...(credits ? { credits } : {}),
  };
}

// ── Whether the feature is there at all ─────────────────────────────────────────────────────────────────────────────

/**
 * Owner decision: the route is open only for vendors the server allows. Exactly two answers mean "not for this vendor
 * now": 403 PHOTO_MODEL_NOT_OPEN (not on the list) and 503 PHOTO_MODEL_UNAVAILABLE (switched off). Any other failure, a
 * transient 503 of storage or the network included, is a fault: the page says so and keeps what it shows (review of
 * the committed page, major 3). The page treats even these two as "closed" only while it has nothing on screen.
 */
export function photoModelClosed(error: unknown): boolean {
  if (!isApiError(error)) return false;
  return (error.statusCode === 503 && error.code === 'PHOTO_MODEL_UNAVAILABLE') || (error.statusCode === 403 && error.code === 'PHOTO_MODEL_NOT_OPEN');
}

// ── Polling ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** While the run works: the pace the route is built for. */
export const PHOTO_MODEL_WORKING_POLL_MS = 2_500;
/** While the run waits for something that is not the vendor (a budget date): looked at once a minute. */
export const PHOTO_MODEL_WAITING_POLL_MS = 60_000;
/** A run that rests (ready, accepted, waiting for an answer): rarely, so that its expiry or the team's end shows. */
export const PHOTO_MODEL_RESTING_POLL_MS = 5 * 60_000;

/**
 * How often the run is read again, from the run alone (as OC-09's `aiReviewPollInterval`): 2.5 s while it works, a
 * minute while it waits for a date, five minutes while it rests, never when there is none or it has ended. A hidden
 * tab does not poll at all (react-query's default), and the hook refetches when the tab shows again.
 */
export function photoModelPollInterval(state: Pick<PhotoModelState, 'run'> | undefined): number | false {
  const status = state?.run?.status;
  if (!status) return false;
  if (status === 'WORKING') return PHOTO_MODEL_WORKING_POLL_MS;
  if (status === 'WAITING_BUDGET') return PHOTO_MODEL_WAITING_POLL_MS;
  if (status === 'WAITING_ANSWER' || status === 'READY' || status === 'ACCEPTED') return PHOTO_MODEL_RESTING_POLL_MS;
  return false;
}

// ── Hooks ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export const photoSetKey = (productId: string) => ['vendor', 'products', productId, 'photo-set'] as const;
export const photoModelKey = (productId: string) => ['vendor', 'products', productId, 'photo-model'] as const;

/** A closed feature is an answer, not a fault: it is not asked again. Anything else gets the app's one retry. */
const retry = (failures: number, error: unknown) => !photoModelClosed(error) && !(isApiError(error) && error.statusCode < 500) && failures < 1;

export function usePhotoSet(productId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: photoSetKey(productId ?? ''),
    queryFn: async () => photoSetOf(record(await api<unknown>(`/vendor/products/${productId}/photo-set`))?.photoSet),
    enabled: Boolean(productId) && enabled,
    retry,
  });
}

/**
 * The product's run. `watch: false` is for a page that only needs to know whether the feature is open (the link on
 * the model page and the 3D support page): one read, no polling.
 */
export function usePhotoModel(productId: string | undefined, { watch = true, enabled = true }: { watch?: boolean; enabled?: boolean } = {}) {
  return useQuery({
    queryKey: photoModelKey(productId ?? ''),
    queryFn: async () => photoModelOf(await api<unknown>(`/vendor/products/${productId}/photo-model`)),
    enabled: Boolean(productId) && enabled,
    retry,
    refetchInterval: (query) => (watch ? photoModelPollInterval(query.state.data) : false),
    // OC-36: also with no run to poll, when credits are shown: the balance changes elsewhere (our team gives credits), and a
    // start disabled for want of them must come back without a reload.
    refetchOnWindowFocus: (query) => (watch && (photoModelPollInterval(query.state.data) !== false || query.state.data?.credits) ? 'always' : false),
  });
}

/**
 * OC-17 (spec §4): the start's body. An engine is named only when the vendor was offered a choice (`engines` holds more than
 * one); otherwise the body stays `{}` as before, and the server starts its default (`engines[0]`). OC-24: the vendor's
 * material hint (`startHintOf`) is added as `hint` only when something is left of it, with either engine.
 */
export const startBodyOf = (engine?: PhotoModelEngine | null, hint?: string | null): { engine?: PhotoModelEngine; hint?: string } => {
  const line = startHintOf(hint);
  return { ...(engine ? { engine } : {}), ...(line ? { hint: line } : {}) };
};

/** OC-21 (the API's `PHOTO_MODEL_HINT_MAX`): the vendor's material hint is one line of at most 200 characters. */
export const PHOTO_MODEL_HINT_MAX = 200;
/**
 * OC-24: the material hint as the start sends it: control and invisible characters out, one line, trimmed, at most
 * `PHOTO_MODEL_HINT_MAX` characters (code points, as the API counts); null when nothing is left (then no `hint` is sent,
 * so a blank field never reaches the API's 400).
 */
export function startHintOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim();
  return clean === '' ? null : [...clean].slice(0, PHOTO_MODEL_HINT_MAX).join('').trim();
}

/** What a start sends: the engine when a choice was shown (else null), and the vendor's material hint when given. */
export interface StartPhotoModelInput {
  engine?: PhotoModelEngine | null;
  hint?: string | null;
}

export function useStartPhotoModel(productId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input?: PhotoModelEngine | null | StartPhotoModelInput) => {
      const { engine, hint } = input !== null && typeof input === 'object' ? input : { engine: input, hint: null };
      return api<unknown>(`/vendor/products/${productId}/photo-model`, { method: 'POST', body: startBodyOf(engine, hint) });
    },
    onError: (error) => refreshConsentOn(queryClient, error),
    // Whatever the answer: the run on the page is the server's (a refused start may mean another member started one).
    onSettled: () => void queryClient.invalidateQueries({ queryKey: photoModelKey(productId ?? '') }),
  });
}

export function useCancelPhotoModel(productId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api<unknown>(`/vendor/products/${productId}/photo-model/cancel`, { method: 'POST', body: {} }),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: photoModelKey(productId ?? '') }),
  });
}

// ── Rounds (part 12) ───────────────────────────────────────────────────────────────────────────────────────────────

export interface CorrectionPointInput {
  text: string;
  photo: { index: number; rect: MarkRect } | null;
  render: { versionId: string; view: PhotoModelView; rect: MarkRect } | null;
  counts: CorrectionCounts | null;
}
export interface CorrectionRoundInput {
  layer: string;
  points: CorrectionPointInput[];
  /** The version the round corrects: always sent, so the round is the one the vendor looked at. */
  baseVersionId: string;
}
export interface AnswerInput {
  questionId: string;
  answer: PhotoModelAnswerValue;
}
export type SizeChoice = 'KEEP_ENTERED' | 'USE_SCAN' | 'NEW_SIZE';
export interface SizeAnswerInput {
  choice: SizeChoice;
  /** NEW_SIZE only: metres. */
  size?: { width: number; depth: number; height: number };
}

/**
 * The three write routes of part 9 answer the vendor's view of the run. It is put in place at once (so the round shows
 * as WORKING without waiting for the next poll) and read again; a refusal that says the page's picture is old (409)
 * reads the run again too.
 */
function useRoundMutation<T>(productId: string | undefined, route: 'corrections' | 'answers' | 'size-answer', bodyOf: (input: T) => unknown) {
  const queryClient = useQueryClient();
  const key = photoModelKey(productId ?? '');
  return useMutation({
    mutationFn: (input: T) => api<unknown>(`/vendor/products/${productId}/photo-model/${route}`, { method: 'POST', body: bodyOf(input) }),
    onSuccess: (data) => {
      const state = photoModelOf(data);
      if (state.run) queryClient.setQueryData(key, state);
      void queryClient.invalidateQueries({ queryKey: key });
    },
    onError: (error) => {
      refreshConsentOn(queryClient, error);
      // The page's picture is old: the run moved on, or the version or question named is not the newest any more.
      const stale = isApiError(error) && (error.statusCode === 409 || error.code === 'BASE_INVALID' || error.code === 'QUESTION_UNKNOWN' || error.code === 'VENDOR_SCAN_CREDITS_EXHAUSTED');
      if (stale) void queryClient.invalidateQueries({ queryKey: key });
    },
  });
}

export const useSendCorrection = (productId: string | undefined) =>
  useRoundMutation<CorrectionRoundInput>(productId, 'corrections', (input) => ({
    layer: input.layer,
    baseVersionId: input.baseVersionId,
    // Only the keys the route takes: an empty mark or count is left out, never sent as an empty object.
    points: input.points.map((point) => ({
      text: point.text,
      ...(point.photo ? { photo: point.photo } : {}),
      ...(point.render ? { render: point.render } : {}),
      ...(point.counts && Object.keys(point.counts).length > 0 ? { counts: point.counts } : {}),
    })),
  }));

export const useSendAnswers = (productId: string | undefined) =>
  useRoundMutation<{ answers: AnswerInput[]; versionId: string }>(productId, 'answers', (input) => ({ answers: input.answers, versionId: input.versionId }));

export const useSendSizeAnswer = (productId: string | undefined) =>
  useRoundMutation<SizeAnswerInput>(productId, 'size-answer', (input) => (input.choice === 'NEW_SIZE' ? { choice: input.choice, size: input.size } : { choice: input.choice }));

// ── Accepting a version (part 10) ──────────────────────────────────────────────────────────────────────────────────

/** The one statement a confirmation carries (the API's `ACCEPT_CONFIRMATION`); the page shows its own sentence for it. */
export const ACCEPT_CONFIRMATION = 'PRODUCT_IS_LIKE_THIS';

/**
 * WIRE NAMES NOT FINAL YET (review of f25b24c6, M2): the API is adding a stored statement for a TEAM code ("I accept it as
 * it is") and a `team` flag per missing code of the 409 PHOTO_MODEL_ACCEPT_INCOMPLETE. The names below follow the API's
 * work in progress (`accept-rules.ts` `ACCEPT_AS_IS`, `missingForAccept`'s `unconfirmedChecks`, `admin-projection.ts`
 * `acceptedFails`); change them HERE only (the vendor's accept step and the admin's card both read this block).
 *  - `statement.*`: the values of a confirmed code's `statement` (`acceptanceRecord`, `acceptedFailsOf`). Any other value
 *    reads neutrally on the admin's card.
 *  - `statementField`, `acceptedFails`: the field of a stored fail entry, and the admin block's list of them (read before
 *    `acceptance.fails` when it is there).
 *  - `incomplete.*`: the 409's `details`. `unconfirmed` lists codes; `checks` lists `{ [entryCode]: <code>, [entryTeam]:
 *    true | false }`. An entry of either list may be a code or such an object.
 *  - `checkAction`: the field of a check row that says what the vendor can do (the vendor's rows carry it; the admin's
 *    rows may get it). Without it the action is derived as the API derives it (`checkIsTeam`).
 * The accept body sends, per confirmed code, the word of the tick the vendor saw (`acceptBodyOf`); the API takes either word
 * and records its own statement from the version's rows (`statementOf`), never the client's.
 */
export const PHOTO_MODEL_ACCEPT_WIRE = {
  statement: { productIsLikeThis: 'PRODUCT_IS_LIKE_THIS', acceptedAsIs: 'ACCEPTED_AS_IS' },
  statementField: 'statement',
  acceptedFails: 'acceptedFails',
  incomplete: { unconfirmed: 'unconfirmed', checks: 'unconfirmedChecks', unticked: 'unticked', entryCode: 'code', entryTeam: 'team' },
  checkAction: 'action',
} as const;

/**
 * Whether a FAIL row is a fault of ours (the API's `vendorCheckAction` returning TEAM, `vendor-projection.ts`): the row's own
 * `action` when it carries one, else the API's rule mirrored here (the web cannot import `@keyif/photo-model`): not a
 * photo request, a FAIL, and one of the two tile faults, any builder issue code (`BUILDER_ISSUE_LEVEL`'s keys) or any row
 * of the file layer. `serverParsers.test.ts` holds the mirror to the API's own function.
 */
const OUR_FAULTS: readonly string[] = ['PATTERN_SEAM', 'PATTERN_DIRECTION'];
const BUILDER_ISSUE_CODES: readonly string[] = [
  'EMPTY', 'PART_DROPPED', 'PART_CLAMPED', 'INSTANCE_LIMIT', 'TRIANGLE_BUDGET', 'BOUNDS_UNDERFILLED', 'NOT_ON_FLOOR', 'OFF_CENTRE', 'COPLANAR_OVERLAP',
  'UNKNOWN_MATERIAL', 'DUPLICATE_PART', 'PHOTO_ON_REFLECTIVE', 'SWATCH_ON_REFLECTIVE',
];
type TeamRow = { code: string; layer: string; level: string; reshoot: boolean; action?: string | null };
export function checkIsTeam(row: TeamRow): boolean {
  if (row.action) return row.action === 'TEAM';
  if (row.reshoot || row.level !== 'FAIL') return false;
  return OUR_FAULTS.includes(row.code) || BUILDER_ISSUE_CODES.includes(row.code) || row.layer === 'file';
}

/**
 * A FAIL code is ours when EVERY FAIL row of it is (the API's `acceptRequirements` `team`): one row the vendor can act on
 * makes it a finding about the product, confirmed as "the product is like this". False for a code without a FAIL row.
 */
export function codeIsTeam(checks: readonly TeamRow[], code: string): boolean {
  const rows = checks.filter((row) => row.code === code && row.level === 'FAIL');
  return rows.length > 0 && rows.every(checkIsTeam);
}

/**
 * Which check of a FAIL row opens a question (the API's `CHECK_ROW_QUESTIONS`, non-null entries): an answer to that
 * question of the same version clears the row for accepting. Every other FAIL code needs the vendor's confirmation.
 */
const ACCEPT_QUESTION_OF: Readonly<Record<string, string>> = { PARTS_INTERSECT: 'PARTS_INTERSECT', PART_FLOATS: 'PART_FLOATS', PATTERN_DIRECTION: 'PATTERN_DIRECTION' };

/**
 * Which answers clear a FAIL (the API's `answerCounts`, `accept-rules.ts`): a yes/no answered "yes", a count, a choice.
 * A "no" says the product is NOT like this, and a free sentence (TEXT) states nothing a code can hold against the row.
 */
function answerCounts(entry: Pick<PhotoModelRoundAnswer, 'kind' | 'answer'>): boolean {
  switch (entry.kind) {
    case 'YES_NO': return 'yes' in entry.answer && entry.answer.yes === true;
    case 'COUNT': return 'count' in entry.answer;
    case 'CHOICE': return 'choice' in entry.answer;
    default: return false;
  }
}

export interface AcceptRequirements {
  /** FAIL codes of the version that still need "the product is like this", each once, in the table's order. */
  confirm: { code: string; team: boolean }[];
  /** FAIL codes an answered question of this version already clears (no confirmation asked). */
  answered: string[];
  /** Layers nothing checked: each needs the vendor's tick that they compared it with their photos. */
  layers: string[];
}

/**
 * What accepting `version` asks of the vendor, from the run as the page has it, rebuilt as the server builds it
 * (`acceptRequirements` in `accept-rules.ts`): every FAIL code (one confirmation covers every row of a code), unless the
 * check's OWN question of this version (source CHECK, `ACCEPT_QUESTION_OF`) was answered with an answer that counts
 * (`answerCounts`: not "no", not a TEXT answer); every unchecked layer. The projection lists open questions only, so the
 * answered ones are read from the ANSWER rounds on this version (a failed ANSWER round leaves no answers: they are open
 * again). An answer to a MODEL question never clears a row, even when its code matches. The server decides: a 409
 * PHOTO_MODEL_ACCEPT_INCOMPLETE names what it still misses, and the page adds that (`withAcceptDetails`); a confirmation
 * for a code the server counts as answered is accepted, so a doubt is resolved towards asking.
 */
export function acceptRequirementsOf(run: Pick<PhotoModelRun, 'rounds'>, version: Pick<PhotoModelVersion, 'id' | 'checks' | 'uncheckedLayers'>): AcceptRequirements {
  const answeredCodes = new Set(
    run.rounds
      .filter((round) => round.origin === 'ANSWER' && round.baseVersionId === version.id)
      .flatMap((round) => round.answers)
      .filter((entry) => entry.code !== null && !entry.fromModel && answerCounts(entry))
      .map((entry) => entry.code!),
  );
  const confirm: AcceptRequirements['confirm'] = [];
  const answered: string[] = [];
  for (const row of version.checks) {
    if (row.level !== 'FAIL' || confirm.some((entry) => entry.code === row.code) || answered.includes(row.code)) continue;
    const question = ACCEPT_QUESTION_OF[row.code];
    if (question && answeredCodes.has(question)) answered.push(row.code);
    else confirm.push({ code: row.code, team: codeIsTeam(version.checks, row.code) });
  }
  const layers = [...new Set([...version.uncheckedLayers, ...version.checks.filter((row) => row.level === 'NOT_CHECKED').map((row) => row.layer)])];
  return { confirm, answered, layers };
}

/** What the 409 of an incomplete accept still misses: codes and layers (words only), and which of the codes it marks TEAM. */
export interface AcceptMissing {
  unconfirmed: string[];
  unticked: string[];
  /** Codes the server marked as faults of ours (`PHOTO_MODEL_ACCEPT_WIRE.incomplete`); empty from a server that does not say. */
  team: string[];
}

/** The 409's `details` of an incomplete accept, or null when it is not one. Reads the shapes `PHOTO_MODEL_ACCEPT_WIRE` names. */
export function acceptIncompleteOf(error: unknown): AcceptMissing | null {
  if (!isApiError(error) || error.code !== 'PHOTO_MODEL_ACCEPT_INCOMPLETE') return null;
  const names = PHOTO_MODEL_ACCEPT_WIRE.incomplete;
  const details = record(error.details) ?? {};
  const unconfirmed: string[] = [];
  const team: string[] = [];
  const list = (name: string): unknown[] => (Array.isArray(details[name]) ? (details[name] as unknown[]) : []);
  for (const entry of [...list(names.unconfirmed), ...list(names.checks)]) {
    const object = record(entry);
    const code = object ? word(object[names.entryCode]) : word(entry);
    if (!code) continue;
    if (!unconfirmed.includes(code)) unconfirmed.push(code);
    if (object?.[names.entryTeam] === true && !team.includes(code)) team.push(code);
  }
  const unticked = [...new Set((Array.isArray(details[names.unticked]) ? (details[names.unticked] as unknown[]) : []).flatMap((entry) => word(entry) ?? []))];
  return { unconfirmed, unticked, team };
}

/**
 * The requirements with what the server named as still missing added (a code or layer the page did not ask for). Whether
 * an added code is a fault of ours comes from the 409 when it says so, else from the version's own check rows
 * (`codeIsTeam`); a code the version does not list and the 409 does not mark reads as the vendor's.
 */
export function withAcceptDetails(
  requirements: AcceptRequirements,
  missing: Pick<AcceptMissing, 'unconfirmed' | 'unticked'> & Partial<Pick<AcceptMissing, 'team'>> | null,
  checks: readonly PhotoModelCheck[] = [],
): AcceptRequirements {
  if (!missing) return requirements;
  const teamOf = (code: string) => (missing.team ?? []).includes(code) || codeIsTeam(checks, code);
  const confirm = requirements.confirm.map((entry) => (entry.team || !teamOf(entry.code) ? entry : { ...entry, team: true }));
  for (const code of missing.unconfirmed) if (!confirm.some((entry) => entry.code === code)) confirm.push({ code, team: teamOf(code) });
  return {
    confirm,
    answered: requirements.answered.filter((code) => !missing.unconfirmed.includes(code)),
    layers: [...new Set([...requirements.layers, ...missing.unticked])],
  };
}

export interface AcceptInput {
  versionId: string;
  /** The FAIL codes the vendor confirmed; each is sent as `PRODUCT_IS_LIKE_THIS`, or `ACCEPTED_AS_IS` when listed in `asIs`. */
  confirmed: readonly string[];
  /** Of `confirmed`, the codes the vendor ticked "accept as it is" (a fault of ours): sent with the word of that tick. */
  asIs?: readonly string[];
  /** The unchecked layers the vendor ticked. */
  compared: readonly string[];
}

type AcceptStatementWord = (typeof PHOTO_MODEL_ACCEPT_WIRE.statement)[keyof typeof PHOTO_MODEL_ACCEPT_WIRE.statement];

/**
 * The accept body exactly as the route takes it: two maps, an explicit value per key, empty maps left out. Each confirmed
 * code carries the word of the tick the vendor saw ("the product is like this" or "accept as it is"); the API takes either
 * and records its own statement from the version's rows.
 */
export function acceptBodyOf(input: Pick<AcceptInput, 'confirmed' | 'compared' | 'asIs'>): { confirmations?: Record<string, AcceptStatementWord>; comparedLayers?: Record<string, true> } {
  const asIs = new Set(input.asIs ?? []);
  const { productIsLikeThis, acceptedAsIs } = PHOTO_MODEL_ACCEPT_WIRE.statement;
  const confirmations = Object.fromEntries([...new Set(input.confirmed)].map((code) => [code, asIs.has(code) ? acceptedAsIs : productIsLikeThis] as const));
  const comparedLayers = Object.fromEntries([...new Set(input.compared)].map((layer) => [layer, true] as const));
  return {
    ...(Object.keys(confirmations).length > 0 ? { confirmations } : {}),
    ...(Object.keys(comparedLayers).length > 0 ? { comparedLayers } : {}),
  };
}

/**
 * `POST …/photo-model/versions/:versionId/accept`. The answer is the vendor's view of the run (ACCEPTED, in review): it is
 * put in place at once and read again. A 409 (the run moved on, or something is still missing) and a 503 (the queue was
 * down after the asset was made; the run may already read ACCEPTED) read it again too.
 */
export function useAcceptVersion(productId: string | undefined) {
  const queryClient = useQueryClient();
  const key = photoModelKey(productId ?? '');
  return useMutation({
    mutationFn: (input: AcceptInput) =>
      api<unknown>(`/vendor/products/${productId}/photo-model/versions/${input.versionId}/accept`, { method: 'POST', body: acceptBodyOf(input) }),
    onSuccess: (data) => {
      const state = photoModelOf(data);
      if (state.run) queryClient.setQueryData(key, state);
      void queryClient.invalidateQueries({ queryKey: key });
    },
    onError: (error) => {
      refreshConsentOn(queryClient, error);
      const stale = isApiError(error) && (error.statusCode === 409 || error.statusCode === 503 || error.statusCode === 404 || error.code === 'ACCEPT_CONFIRMATION_UNKNOWN' || error.code === 'ACCEPT_LAYER_UNKNOWN');
      if (stale) void queryClient.invalidateQueries({ queryKey: key });
    },
  });
}

// ── Stored photos (asked for after part 10) ────────────────────────────────────────────────────────────────────────

/**
 * The route that answers one stored photo of the product's LIVE set as private JPEG bytes (bearer token: fetched as a
 * blob). 404 when there is no live set or the index is outside it; 429 with Retry-After. The index is the photo's own
 * `index` of the set, as `photoSetOf` read it.
 */
export function storedPhotoPath(productId: string, index: number): string | null {
  return /^[0-9a-fA-F-]{8,64}$/.test(productId) && Number.isInteger(index) && index >= 0 && index < 100 ? `/vendor/products/${productId}/photo-set/photos/${index}` : null;
}

export interface PhotoUpload {
  blob: Blob;
  slot: CapturePhotoSlot;
}

/**
 * Sends photos to the product's set: `create` (3 to 12, with `replace` when a set exists; replacing ends a run that
 * uses the set) or `append` (behind the last photo). Each file goes in `photos`, the views in one `slots` field in the
 * order of the files.
 */
export function uploadPhotoSet(
  productId: string,
  mode: 'create' | 'replace' | 'append',
  photos: readonly PhotoUpload[],
  onProgress: (sent: number | null) => void,
): Promise<unknown> {
  const body = new FormData();
  // The fields first: the server reads `slots` and `replace` before the files.
  body.append('slots', photos.map((photo) => photo.slot).join(','));
  if (mode === 'replace') body.append('replace', 'true');
  photos.forEach((photo, index) => body.append('photos', photo.blob, `photo-${String(index + 1).padStart(2, '0')}.jpg`));
  return apiUploadWithProgress(`/vendor/products/${productId}/photo-set${mode === 'append' ? '/photos' : ''}`, body, onProgress);
}
