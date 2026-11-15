import { CAPTURE_PHOTO_SLOTS, type CapturePhotoSlot } from '@keyif/scene-schema';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiUploadWithProgress, isApiError } from '../api/client';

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
export const PHOTO_MODEL_STEPS = ['PREPARING', 'MEASURING', 'DRAFTING', 'BUILDING', 'RENDERING'] as const;
export type PhotoModelStep = (typeof PHOTO_MODEL_STEPS)[number];
/** The six views a version is rendered from (`@keyif/jobs` `PHOTO_MODEL_VIEWS`), in the worker's order. */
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

export interface PhotoModelCheck {
  code: string;
  layer: string;
  level: PhotoModelCheckLevel;
  question: boolean;
  reshoot: boolean;
  /** Null from a server that does not send it yet, or with a word this build does not know: the row is read as before. */
  action: PhotoModelCheckAction | null;
}
export interface PhotoModelRender {
  view: PhotoModelView;
  /** The route below `/api/v1` that answers the PNG to the product's vendor (bearer token; fetched as a blob). */
  apiPath: string;
}
export interface PhotoModelVersion {
  id: string;
  n: number;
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
  step: PhotoModelStep | null;
  /** A word of the API's closed list, or null. A word this build has no sentence for gets the neutral sentence. */
  reason: string | null;
  resumeAt: string | null;
  createdAt: string | null;
  finishedAt: string | null;
  expiresAt: string | null;
  filesPurged: boolean;
  canCancel: boolean;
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

export interface PhotoModelState {
  run: PhotoModelRun | null;
  /** Correction rounds the product may still start (parts 12 and 13 show it). */
  roundsLeft: number | null;
  /** No run of the product is live: a start would not be refused for that reason. */
  canStart: boolean;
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
      checks.push({ code, layer, level, question: row.question === true, reshoot: row.reshoot === true, action: member(PHOTO_MODEL_CHECK_ACTIONS, row.action) });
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
    id, n, parentVersionId: text(version.parentVersionId), origin: word(version.origin), layer: word(version.layer),
    createdAt: date(version.createdAt), band: typeof version.band === 'string' ? version.band : null, checks,
    uncheckedLayers: (Array.isArray(version.uncheckedLayers) ? version.uncheckedLayers : []).flatMap((layer) => word(layer) ?? []),
    renders: PHOTO_MODEL_VIEWS.flatMap((view) => renders.find((render) => render.view === view) ?? []),
    glbApiPath: photoModelFilePath(version.glbPath, 'glb'),
    accepted: version.accepted === true,
  };
}

function questionOf(value: unknown): PhotoModelQuestion | null {
  const question = record(value);
  const id = text(question?.id);
  const source = member(['CHECK', 'MODEL'] as const, question?.source);
  if (!question || !id || !source) return null;
  const params: Record<string, number | boolean> = {};
  for (const [key, entry] of Object.entries(record(question.params) ?? {})) if (WORD.test(key) && (typeof entry === 'boolean' || (typeof entry === 'number' && Number.isFinite(entry)))) params[key] = entry;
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

function answerValueOf(value: unknown): PhotoModelAnswerValue | null {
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
    if (entry && questionId && answer) answers.push({ questionId, code: word(entry.code), kind: member(PHOTO_MODEL_QUESTION_KINDS, entry.kind), answer });
  }
  return {
    id, origin, state, layer: word(round.layer), baseVersionId: text(round.baseVersionId), createdAt: date(round.createdAt),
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
    id, status, step: member(PHOTO_MODEL_STEPS, run.step), reason: word(run.reason),
    resumeAt: date(run.resumeAt), createdAt: date(run.createdAt), finishedAt: date(run.finishedAt), expiresAt: date(run.expiresAt),
    filesPurged: run.filesPurged === true, canCancel: run.canCancel === true,
    versions: (Array.isArray(run.versions) ? run.versions : []).flatMap((version) => versionOf(version) ?? []),
    questions: (Array.isArray(run.questions) ? run.questions : []).flatMap((question) => questionOf(question) ?? []),
    rounds: (Array.isArray(run.rounds) ? run.rounds : []).flatMap((round) => roundOf(round) ?? []),
  };
}

/** `GET vendor/products/:id/photo-model` as it came over the wire. A run this build cannot read is no run. */
export function photoModelOf(value: unknown): PhotoModelState {
  const view = record(value);
  return { run: runOf(view?.run), roundsLeft: count(view?.roundsLeft), canStart: view?.canStart === true, limits: limitsOf(view?.limits) };
}

// ── Whether the feature is there at all ─────────────────────────────────────────────────────────────────────────────

/**
 * Owner decision: the route is open only for vendors the server allows. A 403 PHOTO_MODEL_NOT_OPEN and every 503 of
 * the read (switched off, storage unset) mean "not for this vendor now": the link and the page's content are hidden.
 * The one 503 that is not "closed" is the unreleased consent text: that is "not available yet", shown by the consent step.
 */
export function photoModelClosed(error: unknown): boolean {
  if (!isApiError(error) || error.code === 'PHOTO_MODEL_CONSENT_TEXT_UNRELEASED') return false;
  return error.statusCode === 503 || (error.statusCode === 403 && error.code === 'PHOTO_MODEL_NOT_OPEN');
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
    refetchOnWindowFocus: (query) => (watch && photoModelPollInterval(query.state.data) !== false ? 'always' : false),
  });
}

export function useStartPhotoModel(productId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api<unknown>(`/vendor/products/${productId}/photo-model`, { method: 'POST', body: {} }),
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
      // The page's picture is old: the run moved on, or the version or question named is not the newest any more.
      const stale = isApiError(error) && (error.statusCode === 409 || error.code === 'BASE_INVALID' || error.code === 'QUESTION_UNKNOWN');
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
