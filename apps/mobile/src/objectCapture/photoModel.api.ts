import { ApiError, unwrap } from '@keyif/api-client';
import { CAPTURE_PHOTO_SLOTS, type CapturePhotoSlot } from '@keyif/scene-schema';
import { client } from '../api/client';
import { useSession } from '../auth/session';
import { API_URL } from '../config';
import type { CaptureProductBinding } from './captureProduct';
import { isPreparedUploadUri, markUploadInFlight } from './depthCapture';
import { isLibraryUploadUri } from './libraryPhotos';
import { PHOTO_UPLOAD_MAX, PHOTO_UPLOAD_MIN, photoSlotsField } from './photoSlots';
import { diagnosticsDetail, xhrPost, XhrPostError, type XhrPart, type XhrReply } from './xhrPost';

/**
 * OC-15 P2 §6 with §14 B2 and items 1, 5, 6, 11 (docs/tasks/capture/OC-15-p2-capture-to-model-spec.md): the guided
 * capture's photo set, the model start, the run reads, the poll and the render link. Mirrors the web client
 * (apps/web/src/vendor/photoModel.api.ts) where it can; only what the phone needs is read from the wire. Nothing here
 * throws to a screen: every call answers a small result union.
 */

// ── Wire shapes (only what the phone reads) ────────────────────────────────────────────────────────────────────────

export const PHOTO_MODEL_STATUSES = ['WORKING', 'WAITING_BUDGET', 'WAITING_ANSWER', 'READY', 'ACCEPTED', 'FAILED', 'CANCELLED', 'EXPIRED'] as const;
export type PhotoModelStatus = (typeof PHOTO_MODEL_STATUSES)[number];
export const PHOTO_MODEL_STEPS = ['PREPARING', 'DRAFTING', 'BUILDING', 'RENDERING'] as const;
export type PhotoModelStep = (typeof PHOTO_MODEL_STEPS)[number];
/** OC-17 (spec §4, §9): the model engines. FAST is the parts list; DETAILED the script agent (the vendor's "Detaylı"). */
export const PHOTO_MODEL_ENGINES = ['FAST', 'DETAILED'] as const;
export type PhotoModelEngine = (typeof PHOTO_MODEL_ENGINES)[number];
/** The run is still being worked on: the poll goes on (§6.3). */
export const PHOTO_MODEL_POLL_STATUSES: readonly PhotoModelStatus[] = ['WORKING', 'WAITING_BUDGET'];
/** The run has not ended (the server's live statuses as the vendor sees them). */
export const PHOTO_MODEL_LIVE_STATUSES: readonly PhotoModelStatus[] = ['WORKING', 'WAITING_BUDGET', 'WAITING_ANSWER', 'READY', 'ACCEPTED'];

export type PhotoModelRender = { view: string; path: string };
export type PhotoModelVersion = { id: string; n: number; createdAt: string | null; accepted: boolean; renders: PhotoModelRender[];
  /** OC-37: the version's model file can be looked at (the page fetches it; the phone never reads the path). */
  hasModel?: true };
export type PhotoModelRun = {
  id: string;
  status: PhotoModelStatus;
  step: PhotoModelStep | null;
  /** A word of the API's closed list (`vendor-projection.ts` VENDOR_RUN_REASONS), or null. */
  reason: string | null;
  /**
   * OC-27: CONFIGURATION when the API marks the reason as a configuration fault of the deployment; the API sends it only on
   * a test stack (`PHOTO_MODEL_TEST_STACK_REASONS`). Absent otherwise, and never inferred here.
   */
  failureClass?: 'CONFIGURATION';
  resumeAt: string | null;
  createdAt: string | null;
  canCancel: boolean;
  inReview: boolean;
  versions: PhotoModelVersion[];
  /** OC-17: the engine chosen at the run's start (FAST when the server sent none: a run made before OC-17). */
  engine: PhotoModelEngine;
  /** OC-37: when the run's files are deleted at the latest. */
  expiresAt?: string;
  /** OC-37: how many questions about the newest version are open (absent: none). */
  openQuestions?: number;
  /** OC-37: the newest correction round failed; the version before it stands. */
  lastRoundFailed?: true;
};
/** OC-17: `engines` are the engines this vendor may start a run with now, the default (a start without a body) first. */
export type PhotoModelState = {
  run: PhotoModelRun | null; canStart: boolean; engines: PhotoModelEngine[];
  /** OC-36: absent from an API that does not send it (or sends what this build cannot read): then nothing about credits is shown. */
  credits?: PhotoModelCredits;
  /** OC-37: the server would take a correction now (`limits.canCorrect`). */
  canCorrect?: true;
};
/** OC-36: the vendor's scan credits, and what a start costs per engine. */
export type PhotoModelCredits = { balance: number; start: Record<PhotoModelEngine, number>;
  /** OC-37: what the run's next correction costs (0: free); absent when the server did not say. */
  correction?: number };
/** What one start costs, the balance, and whether the balance is too low for it. */
export type StartPrice = { price: number; balance: number; low: boolean };
export type PhotoSet = { id: string; createdAt: string | null; photoCount: number; missing: CapturePhotoSlot[][] };

const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null);
const text = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);
const date = (value: unknown): string | null => (typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null);
const member = <T extends string>(list: readonly T[], value: unknown): T | null => list.find((known) => known === value) ?? null;
const WORD = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const word = (value: unknown): string | null => (typeof value === 'string' && WORD.test(value) ? value : null);

function versionOf(value: unknown): PhotoModelVersion | null {
  const version = record(value);
  const id = text(version?.id);
  const n = version?.n;
  if (!version || !id || typeof n !== 'number' || !Number.isInteger(n)) return null;
  const renders = (Array.isArray(version.renders) ? version.renders : []).flatMap((item) => {
    const render = record(item);
    const view = word(render?.view);
    const path = text(render?.path);
    return view && path ? [{ view, path }] : [];
  });
  return { id, n, createdAt: date(version.createdAt), accepted: version.accepted === true, renders, ...(text(version.glbPath) ? { hasModel: true as const } : {}) };
}

/** A run as it came over the wire; null for anything this build cannot read. */
export function photoModelRunOf(value: unknown): PhotoModelRun | null {
  const run = record(value);
  const id = text(run?.id);
  const status = member(PHOTO_MODEL_STATUSES, run?.status);
  if (!run || !id || !status) return null;
  return {
    id, status, step: member(PHOTO_MODEL_STEPS, run.step), reason: word(run.reason),
    ...(run.failureClass === 'CONFIGURATION' ? { failureClass: 'CONFIGURATION' as const } : {}), resumeAt: date(run.resumeAt),
    createdAt: date(run.createdAt), canCancel: run.canCancel === true, inReview: run.inReview === true,
    versions: (Array.isArray(run.versions) ? run.versions : []).flatMap((version) => versionOf(version) ?? []),
    engine: member(PHOTO_MODEL_ENGINES, run.engine) ?? 'FAST', ...(date(run.expiresAt) ? { expiresAt: date(run.expiresAt)! } : {}),
    ...(Array.isArray(run.questions) && run.questions.length > 0 ? { openQuestions: run.questions.length } : {}),
    ...(Array.isArray(run.rounds) && record(run.rounds.at(-1))?.state === 'FAILED' ? { lastRoundFailed: true as const } : {}),
  };
}

const wholeNumber = (value: unknown): number | null => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null);
function creditsOf(value: unknown): PhotoModelCredits | null {
  const credits = record(value);
  const start = record(credits?.start);
  const balance = wholeNumber(credits?.balance);
  const fast = wholeNumber(start?.FAST);
  const detailed = wholeNumber(start?.DETAILED);
  const correction = wholeNumber(credits?.correction);
  return balance === null || fast === null || detailed === null ? null
    : { balance, start: { FAST: fast, DETAILED: detailed }, ...(correction === null ? {} : { correction }) };
}

/** OC-36: no engine offered can be paid. False when the credits are not known. */
export const cannotStartAny = (state: Pick<PhotoModelState, 'credits' | 'engines'>): boolean =>
  !!state.credits && state.engines.every((engine) => state.credits!.start[engine] > state.credits!.balance);

/**
 * OC-36: the price of a start that asks for `preferred`: that engine when it is offered, else the server's default
 * (`engines[0]`), as `startEngine` sends it. Null when the credits are not known.
 */
export function startPriceOf(credits: PhotoModelCredits | null | undefined, engines: readonly PhotoModelEngine[] | null | undefined,
  preferred?: PhotoModelEngine | null): StartPrice | null {
  if (!credits) return null;
  const price = credits.start[startEngine(engines, preferred) ?? engines?.[0] ?? 'FAST'];
  return { price, balance: credits.balance, low: price > credits.balance };
}
/**
 * `GET …/photo-model` (and the start's 201) as it came over the wire. OC-17: `engines` keeps the known engines in the
 * server's order, once each; a server before OC-17 (no list, or none known) offers FAST only.
 */
export function photoModelStateOf(value: unknown): PhotoModelState {
  const view = record(value);
  const engines = (Array.isArray(view?.engines) ? view.engines : [])
    .flatMap((engine) => member(PHOTO_MODEL_ENGINES, engine) ?? [])
    .filter((engine, index, all) => all.indexOf(engine) === index);
  const credits = creditsOf(view?.credits);
  return { run: photoModelRunOf(view?.run), canStart: view?.canStart === true, engines: engines.length > 0 ? engines : ['FAST'], ...(credits ? { credits } : {}),
    ...(record(view?.limits)?.canCorrect === true ? { canCorrect: true as const } : {}) };
}

/** OC-17 (spec §9): the vendor has a choice only when the server offers more than one engine. */
export const offersEngineChoice = (engines: readonly PhotoModelEngine[]): boolean => engines.length > 1;

/**
 * OC-17 B3: the engine a start asks for: `preferred` (the vendor's choice) when the server offers a choice that still lists
 * it; otherwise none, so the start sends no body (the server's default, `engines[0]`), as a FAST-only vendor always does.
 */
export function startEngine(engines: readonly PhotoModelEngine[] | null | undefined, preferred: PhotoModelEngine | null | undefined): PhotoModelEngine | undefined {
  if (!engines || !offersEngineChoice(engines) || !preferred) return undefined;
  return engines.includes(preferred) ? preferred : undefined;
}

/** A photo set (the POST's 201 body, or `photoSet` of the GET); null for anything that is not one. */
export function photoSetOf(value: unknown): PhotoSet | null {
  const set = record(value);
  const id = text(set?.id);
  if (!set || !id || !Array.isArray(set.photos)) return null;
  const missing = (Array.isArray(set.missing) ? set.missing : [])
    .map((group) => (Array.isArray(group) ? group.flatMap((slot) => member(CAPTURE_PHOTO_SLOTS, slot) ?? []) : []))
    .filter((group) => group.length > 0);
  return { id, createdAt: date(set.createdAt), photoCount: set.photos.length, missing };
}

// ── Errors ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const CONSENT_CODES: readonly string[] = ['OBJECT_CAPTURE_CONSENT_REQUIRED', 'OBJECT_CAPTURE_CONSENT_OUTDATED'];
/** The feature is not open for this vendor now (switched off, not on the list). Nothing else counts as closed. */
export function photoModelGateClosed(status: number, code: string | null): boolean {
  return (status === 503 && code === 'PHOTO_MODEL_UNAVAILABLE') || (status === 403 && code === 'PHOTO_MODEL_NOT_OPEN');
}
/** Start refusals the screen shows with one line: the code's own sentence (OC-36, `photoModel.startError`), else the generic one (§14 item 5). */
export const PHOTO_MODEL_GENERIC_START_CODES: readonly string[] = [
  'PHOTO_MODEL_PAUSED', 'PHOTO_MODEL_CONSENT_TEXT_UNRELEASED', 'PHOTO_MODEL_RUN_EXISTS', 'PHOTO_SET_BUSY', 'PHOTO_SET_CONSENT_OUTDATED',
];

type Failure = { status: number; code: string; details?: unknown };
export function failureOf(error: unknown): Failure {
  if (error instanceof ApiError) return { status: error.statusCode, code: error.code, details: error.details };
  return { status: 0, code: 'NETWORK_ERROR' };
}
const detailsRecord = (details: unknown) => record(details) ?? {};

// ── Reads ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export type ReadResult<T> = { kind: 'ok'; value: T } | { kind: 'closed'; code: string } | { kind: 'failed'; status: number; code: string };

function readFailure(error: unknown): Exclude<ReadResult<never>, { kind: 'ok' }> {
  const failure = failureOf(error);
  return photoModelGateClosed(failure.status, failure.code) ? { kind: 'closed', code: failure.code } : { kind: 'failed', status: failure.status, code: failure.code };
}

/** `GET vendor/products/:id/photo-model`: the product's live or latest run. */
export async function getPhotoModelRun(productId: string): Promise<ReadResult<PhotoModelState>> {
  try {
    const data = await unwrap<unknown>(client.GET('/api/v1/vendor/products/{productId}/photo-model', { params: { path: { productId } } }));
    return { kind: 'ok', value: photoModelStateOf(data) };
  } catch (error) { return readFailure(error); }
}

/** `GET vendor/products/:id/photo-set`: the product's live set, or null. */
export async function getPhotoSet(productId: string): Promise<ReadResult<PhotoSet | null>> {
  try {
    const data = await unwrap<unknown>(client.GET('/api/v1/vendor/products/{productId}/photo-set', { params: { path: { productId } } }));
    return { kind: 'ok', value: photoSetOf(record(data)?.photoSet) };
  } catch (error) { return readFailure(error); }
}

// ── Upload ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** §6.1: one multipart POST of up to 12 × ~1.2 MB on a phone network. */
export const PHOTO_SET_UPLOAD_TIMEOUT_MS = 180_000;

export type UploadPhoto = { uri: string; slot: CapturePhotoSlot };
export type UploadResult =
  | { kind: 'uploaded'; set: PhotoSet | null }
  | { kind: 'closed'; code: string }
  | { kind: 'consent'; code: string }
  | { kind: 'inReview' }
  /** `code`: TIMEOUT, NETWORK, UNAUTHORIZED, INVALID_PHOTOS (nothing sent), the server's code, or HTTP_ERROR. */
  | { kind: 'failed'; status: number; code: string; detail?: string };

export type UploadDeps = {
  token(): Promise<string | null>;
  refresh(): Promise<string | null>;
  /** The session is still the uploader's. */
  active(): boolean;
  xhr?: () => XMLHttpRequest;
  timeoutMs?: number;
};

function defaultUploadDeps(userId: string): UploadDeps {
  return {
    token: () => useSession.getState().getValidAccessToken(),
    refresh: () => useSession.getState().refresh(),
    active: () => {
      const session = useSession.getState();
      return session.status === 'authenticated' && session.principal?.id === userId;
    },
  };
}

const UPLOAD_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
function replyFailure(reply: XhrReply): { code: string | null } {
  try {
    const json = record(JSON.parse(reply.text));
    const code = json?.code;
    return { code: typeof code === 'string' && UPLOAD_CODE.test(code) ? code : null };
  } catch { return { code: null }; }
}

/**
 * "Yükle": `POST vendor/products/:id/photo-set` with `slots`, `replace=true`, then the photos in the slots' order
 * (xhrPost.ts; React Native `{uri}` parts). §14 item 6: every URI must be one this capture's latest `prepare` returned
 * (`isPreparedUploadUri`) or, OC-28, one the library encoder wrote in this session (`isLibraryUploadUri`); otherwise
 * nothing is sent (INVALID_PHOTOS). 180 s; a 401 refreshes once and sends again (evidenceUpload.ts). No read before
 * a resend (§14 item 1: a resend with replace=true before the start is safe under the product lock). The caller clears
 * the upload copies afterwards, whatever the answer.
 */
export async function uploadPhotoSet(input: { productId: string; captureId: string; userId: string; photos: readonly UploadPhoto[] },
  deps: UploadDeps = defaultUploadDeps(input.userId)): Promise<UploadResult> {
  const { photos } = input;
  const valid = photos.length >= PHOTO_UPLOAD_MIN && photos.length <= PHOTO_UPLOAD_MAX
    && photos.every((photo) => (isPreparedUploadUri(input.captureId, photo.uri) || isLibraryUploadUri(photo.uri)) && (CAPTURE_PHOTO_SLOTS as readonly string[]).includes(photo.slot));
  if (!valid) return { kind: 'failed', status: 0, code: 'INVALID_PHOTOS' };
  // The copies have fixed names (upload/NNN.jpg): prepare/clear refuse BUSY while they are being sent.
  markUploadInFlight(input.captureId, true);
  try {
    return await sendPhotoSet(input, deps, photos);
  } finally {
    markUploadInFlight(input.captureId, false);
  }
}

/**
 * OC-28 §8.3: "Yükle" in append mode: `POST vendor/products/:id/photo-set/photos` with `slots` and 1 to `12 − stored`
 * photos (no `replace`, no required-view check: the set has them). The same guard (prepared or library-pinned URIs only),
 * deadline, 401 refresh and answers as `uploadPhotoSet`; only the set's uploader may append (the server's refusal is mapped).
 */
export async function appendPhotoSet(input: { productId: string; captureId: string; userId: string; photos: readonly UploadPhoto[]; stored: number },
  deps: UploadDeps = defaultUploadDeps(input.userId)): Promise<UploadResult> {
  const { photos } = input;
  const valid = photos.length >= 1 && photos.length + input.stored <= PHOTO_UPLOAD_MAX
    && photos.every((photo) => (isPreparedUploadUri(input.captureId, photo.uri) || isLibraryUploadUri(photo.uri)) && (CAPTURE_PHOTO_SLOTS as readonly string[]).includes(photo.slot));
  if (!valid) return { kind: 'failed', status: 0, code: 'INVALID_PHOTOS' };
  markUploadInFlight(input.captureId, true);
  try {
    return await sendPhotoSet(input, deps, photos, true);
  } finally {
    markUploadInFlight(input.captureId, false);
  }
}

async function sendPhotoSet(input: { productId: string; captureId: string }, deps: UploadDeps, photos: readonly UploadPhoto[], append = false): Promise<UploadResult> {
  const parts: [string, XhrPart][] = [
    ['slots', photoSlotsField(photos)],
    ...(append ? [] : [['replace', 'true'] as [string, XhrPart]]),
    ...photos.map((photo, index): [string, XhrPart] => ['photos', { uri: photo.uri, name: `${String(index).padStart(2, '0')}.jpg`, type: 'image/jpeg' }]),
  ];
  const url = `${API_URL.replace(/\/$/, '')}/vendor/products/${encodeURIComponent(input.productId)}/photo-set${append ? '/photos' : ''}`;
  const send = async (token: string): Promise<XhrReply | UploadResult> => {
    try {
      return await xhrPost(url, token, parts, deps.timeoutMs ?? PHOTO_SET_UPLOAD_TIMEOUT_MS, deps.xhr);
    } catch (error) {
      const failure = error instanceof XhrPostError ? error : new XhrPostError('NETWORK', diagnosticsDetail(String(error)));
      return { kind: 'failed', status: 0, code: failure.code === 'TIMEOUT' ? 'TIMEOUT' : 'NETWORK', ...(failure.detail ? { detail: failure.detail } : {}) };
    }
  };
  const unauthorized: UploadResult = { kind: 'failed', status: 401, code: 'UNAUTHORIZED' };
  let token = await deps.token().catch(() => null);
  if (!token || !deps.active()) return unauthorized;
  let reply = await send(token);
  if ('kind' in reply) return reply;
  if (reply.status === 401) {
    token = await deps.refresh().catch(() => null);
    if (!token || !deps.active()) return unauthorized;
    reply = await send(token);
    if ('kind' in reply) return reply;
    if (reply.status === 401) return unauthorized;
  }
  if (reply.status >= 200 && reply.status < 300) {
    let json: unknown = null;
    try { json = JSON.parse(reply.text); } catch { /* the set is stored; the screen reads it again when it needs to */ }
    return { kind: 'uploaded', set: photoSetOf(json) };
  }
  const { code } = replyFailure(reply);
  if (photoModelGateClosed(reply.status, code) || code === 'PHOTO_MODEL_CONSENT_TEXT_UNRELEASED') return { kind: 'closed', code: code! };
  if (code && CONSENT_CODES.includes(code)) return { kind: 'consent', code };
  if (code === 'PHOTO_MODEL_IN_REVIEW') return { kind: 'inReview' };
  return { kind: 'failed', status: reply.status, code: code ?? 'HTTP_ERROR' };
}

// ── Start ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export type StartResult =
  | { kind: 'started'; state: PhotoModelState }
  /** PHOTO_MODEL_PREVIOUS_RUN_ENDING: try again after `retryAt` (null when the server sent no readable date). */
  | { kind: 'retryAt'; retryAt: string | null }
  | { kind: 'dayLimit' }
  | { kind: 'productLimit' }
  | { kind: 'slotsMissing'; missing: CapturePhotoSlot[][] }
  | { kind: 'inReview' }
  /** PRODUCT_SIZE_REQUIRED: the screen sends the vendor to fix the product's size. */
  | { kind: 'size' }
  /** PHOTO_SET_REQUIRED: no live set (it expired or was withdrawn): upload the photos again. */
  | { kind: 'reupload' }
  /** 403 PHOTO_MODEL_NOT_OPEN / 503 PHOTO_MODEL_UNAVAILABLE. */
  | { kind: 'closed'; code: string }
  | { kind: 'consent'; code: string }
  /** OC-36, 403 VENDOR_SCAN_CREDITS_EXHAUSTED: the balance does not pay for this start. */
  | { kind: 'credits' }
  /** One generic line: PHOTO_MODEL_GENERIC_START_CODES. */
  | { kind: 'generic'; code: string }
  | { kind: 'failed'; status: number; code: string };

/** Maps a start refusal (exported for tests and for the screen's own error paths). */
export function startFailureOf(failure: Failure): Exclude<StartResult, { kind: 'started' }> {
  const { status, code } = failure;
  if (photoModelGateClosed(status, code)) return { kind: 'closed', code };
  switch (code) {
    case 'PHOTO_MODEL_PREVIOUS_RUN_ENDING': return { kind: 'retryAt', retryAt: date(detailsRecord(failure.details).retryAt) };
    case 'PHOTO_MODEL_DAY_LIMIT': return { kind: 'dayLimit' };
    case 'PHOTO_MODEL_PRODUCT_LIMIT': return { kind: 'productLimit' };
    case 'PHOTO_MODEL_IN_REVIEW': return { kind: 'inReview' };
    case 'VENDOR_SCAN_CREDITS_EXHAUSTED': return { kind: 'credits' };
    case 'PRODUCT_SIZE_REQUIRED': return { kind: 'size' };
    case 'PHOTO_SET_REQUIRED': return { kind: 'reupload' };
    case 'PHOTO_SLOTS_MISSING': {
      const raw = detailsRecord(failure.details).missing;
      const missing = (Array.isArray(raw) ? raw : [])
        .map((group) => (Array.isArray(group) ? group.flatMap((slot) => member(CAPTURE_PHOTO_SLOTS, slot) ?? []) : []))
        .filter((group) => group.length > 0);
      return { kind: 'slotsMissing', missing };
    }
    default: break;
  }
  if (CONSENT_CODES.includes(code)) return { kind: 'consent', code };
  if (PHOTO_MODEL_GENERIC_START_CODES.includes(code)) return { kind: 'generic', code };
  return { kind: 'failed', status, code };
}

/** OC-21 (the API's `PHOTO_MODEL_HINT_MAX`): the vendor's material hint is one line of at most 200 characters. */
export const PHOTO_MODEL_HINT_MAX = 200;
/**
 * OC-24: the material hint as the start sends it: control and invisible characters out, one line, trimmed, at most
 * `PHOTO_MODEL_HINT_MAX` characters (code points, as the API counts); null when nothing is left (then no `hint` is sent).
 */
export function startHintOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim();
  return clean === '' ? null : [...clean].slice(0, PHOTO_MODEL_HINT_MAX).join('').trim();
}

/**
 * "Build my model": `POST vendor/products/:id/photo-model` (typed client). The caller marks `startedAt` on `started`.
 * OC-17 (spec §9): with `engine` the body carries `{engine}`; without engine and hint there is no body (the server's
 * default, `engines[0]`), as before. OC-24: the capture's material hint is sent as `hint` (`startHintOf`) only when
 * something is left of it. A refused engine (409 PHOTO_MODEL_ENGINE_UNAVAILABLE) reads as `failed` (the generic line).
 */
export async function startPhotoModel(productId: string, engine?: PhotoModelEngine, hint?: string | null): Promise<StartResult> {
  try {
    // The generated client predates OC-17's optional body (`requestBody?: never` in schema.d.ts, not regenerated since
    // OC-12), so the one body it may carry is typed here; the API accepts no body or `{engine?, hint?}` and nothing else.
    const init = { params: { path: { productId } } };
    const line = startHintOf(hint);
    const body = { ...(engine ? { engine } : {}), ...(line ? { hint: line } : {}) };
    const data = await unwrap<unknown>(client.POST('/api/v1/vendor/products/{productId}/photo-model', engine || line ? { ...init, body } as typeof init : init));
    return { kind: 'started', state: photoModelStateOf(data) };
  } catch (error) { return startFailureOf(failureOf(error)); }
}

// ── Poll ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** §6.3: the web's pace while a run works, for at most 15 minutes; then the keep-going line and "Yenile". */
export const PHOTO_MODEL_POLL_MS = 2_500;
export const PHOTO_MODEL_POLL_LIMIT_MS = 15 * 60_000;
/** OC-17 (spec §5.1 rev 3.1, §13 B3): a DETAILED run may take 9-28 minutes, so its poll goes on for up to 30 minutes. */
export const PHOTO_MODEL_DETAILED_POLL_LIMIT_MS = 30 * 60_000;
/** The poll's limit for the last good read: 30 minutes while it is a DETAILED run, else 15. */
export const photoModelPollLimitMs = (state: PhotoModelState | null): number =>
  (state?.run?.engine === 'DETAILED' ? PHOTO_MODEL_DETAILED_POLL_LIMIT_MS : PHOTO_MODEL_POLL_LIMIT_MS);

export type PollEnd =
  /** The run left WORKING/WAITING_BUDGET, or there is none: `state` is the last read. */
  | { kind: 'stopped'; state: PhotoModelState }
  /** 15 minutes (30 for a DETAILED run) passed while it still worked; `state` is the last good read, if any. */
  | { kind: 'timeout'; state: PhotoModelState | null }
  | { kind: 'closed'; code: string }
  /** A refusal that will not pass by itself (a 4xx other than 408/429). */
  | { kind: 'failed'; status: number; code: string }
  | { kind: 'cancelled' };

export type PollDeps = {
  read(productId: string): Promise<ReadResult<PhotoModelState>>;
  now(): number;
  /** Waits `ms`; resolves early when `cancelled` is called. */
  sleep(ms: number, cancelled: Promise<void>): Promise<void>;
};

const defaultPollDeps: PollDeps = {
  read: getPhotoModelRun,
  now: () => Date.now(),
  sleep: (ms, cancelled) => new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    void cancelled.then(() => { clearTimeout(timer); resolve(); });
  }),
};

/** A read failure the next read may not have (no answer, a 5xx that is not the gate, 408, 429). */
export const transientRead = (status: number) => status === 0 || status === 408 || status === 429 || status >= 500;
/** OC-36: the run is being made or has a model to look at; an accepted model after its review is not (the run stays ACCEPTED). */
export const isOpenRun = (run: PhotoModelRun): boolean => run.inReview || (run.status !== 'ACCEPTED' && PHOTO_MODEL_LIVE_STATUSES.includes(run.status));
export const isPollingStatus = (state: Pick<PhotoModelState, 'run'>): boolean => !!state.run && PHOTO_MODEL_POLL_STATUSES.includes(state.run.status);

/**
 * Reads the run at once and then every 2.5 s while it is WORKING or WAITING_BUDGET, giving each good read to `onState`,
 * for up to `photoModelPollLimitMs` of the last good read (OC-17: 30 minutes for a DETAILED run).
 * A transient failure is skipped (the next read tries again). `cancel()` ends it (the screen loses focus or goes).
 */
export function pollPhotoModel(productId: string, onState: (state: PhotoModelState) => void,
  deps: Partial<PollDeps> = {}): { cancel(): void; done: Promise<PollEnd> } {
  const { read, now, sleep } = { ...defaultPollDeps, ...deps };
  let cancel!: () => void;
  let isCancelled = false;
  const cancelled = new Promise<void>((resolve) => { cancel = () => { isCancelled = true; resolve(); }; });
  const done = (async (): Promise<PollEnd> => {
    const started = now();
    let last: PhotoModelState | null = null;
    for (;;) {
      if (isCancelled) return { kind: 'cancelled' };
      const result = await read(productId);
      if (isCancelled) return { kind: 'cancelled' };
      if (result.kind === 'closed') return result;
      if (result.kind === 'ok') {
        last = result.value;
        onState(result.value);
        if (!isPollingStatus(result.value)) return { kind: 'stopped', state: result.value };
      } else if (!transientRead(result.status)) return result;
      if (now() - started >= photoModelPollLimitMs(last)) return { kind: 'timeout', state: last };
      await sleep(PHOTO_MODEL_POLL_MS, cancelled);
    }
  })();
  return { cancel, done };
}

// ── Render link (§6.4, §14 item 11) ────────────────────────────────────────────────────────────────────────────────

const ID = '[0-9a-fA-F-]{8,64}';
const RENDER_ROUTE = new RegExp(`^/api/v1/vendor/products/${ID}/photo-model/versions/${ID}/renders/[a-z_]+$`);
/**
 * The full URL of a render: the API's origin (API_URL without `/api/v1`, as client.ts) + `render.path`, which already
 * starts with `/api/v1`. Null for a path that is not a render route of this API (another host, a storage link).
 */
export function photoModelRenderUrl(path: unknown, apiUrl: string = API_URL): string | null {
  if (typeof path !== 'string' || !RENDER_ROUTE.test(path)) return null;
  return `${apiUrl.replace(/\/$/, '').replace(/\/api\/v1$/, '')}${path}`;
}

/** The newest version's render of `view` (front by default) as a full URL, or null when no version has one. */
export function newestRenderUrl(run: PhotoModelRun | null, view = 'front', apiUrl: string = API_URL): string | null {
  const versions = [...(run?.versions ?? [])].sort((a, b) => b.n - a.n);
  for (const version of versions) {
    const render = version.renders.find((item) => item.view === view);
    if (render) return photoModelRenderUrl(render.path, apiUrl);
  }
  return null;
}

// ── The pending row (§14 B2) ───────────────────────────────────────────────────────────────────────────────────────

export type PendingAction = 'poll' | 'start' | 'retry' | 'upload';

const time = (value: string | null | undefined): number => (value ? Date.parse(value) : NaN);

/** The binding fields that decide whether a run is this capture's (`runId` is optional: bindings made before OC-16b). */
type OursBinding = Pick<CaptureProductBinding, 'boundAt' | 'setUploadedAt' | 'startedAt'> & { runId?: string | null };

/** OC-16b §2: the phone's marks are its own clock, `createdAt` the server's; a phone slightly ahead must not hide our run. */
export const RUN_OURS_TOLERANCE_MS = 120_000;

/**
 * Whether an ended run is this capture's. With the start's run id (OC-16b) only that run is; without it (a binding made
 * before OC-16b, or a start whose mark was lost) a run made at or after our upload (else our binding), 120 s of clock skew
 * allowed, once we uploaded or started.
 */
export function runIsOurs(binding: OursBinding, run: Pick<PhotoModelRun, 'id' | 'createdAt'>): boolean {
  if (binding.runId) return run.id === binding.runId;
  if (binding.startedAt === null && binding.setUploadedAt === null) return false;
  const runTime = time(run.createdAt);
  const since = time(binding.setUploadedAt ?? binding.boundAt);
  return Number.isFinite(runTime) && Number.isFinite(since) && runTime >= since - RUN_OURS_TOLERANCE_MS;
}

/**
 * What the "pending upload" row does, from the binding and two successful reads (a failed read never reaches here: the
 * screen shows the failure and decides nothing). The server answers the live run, else the latest (possibly ended) one.
 * 1. a live run (WORKING … ACCEPTED) → poll: a start would be refused, an upload (replace=true) would cancel it and still
 *    count toward the product's 3 runs a day;
 * 2. an ended run without a readable `createdAt` → poll (nothing can be decided about it; the screen shows its state);
 * 3. an ended run that is this capture's (`runIsOurs`) → retry: start again on the same set when it is still ours
 *    (`set.id === setId`), else upload;
 * 4. no run, or a run that is not ours (older than this capture's binding/upload, or made while we had not uploaded):
 *    our set still live (`set.id === setId`) → start; otherwise (no set, or a set someone else replaced it with) → upload.
 *    No live run exists here, so replace=true cancels nothing; a model in review answers 409 IN_REVIEW (mapped).
 * Times compare the phone's marks with the server's `createdAt`.
 */
export function pendingRowAction(binding: OursBinding & Pick<CaptureProductBinding, 'setId'>,
  state: PhotoModelState, set: PhotoSet | null): PendingAction {
  const run = state.run;
  const oursSet = !!set && !!binding.setId && set.id === binding.setId;
  if (run) {
    if (PHOTO_MODEL_LIVE_STATUSES.includes(run.status)) return 'poll';
    if (!Number.isFinite(time(run.createdAt))) return 'poll';
    if (runIsOurs(binding, run)) return oursSet ? 'retry' : 'upload';
  }
  return oursSet ? 'start' : 'upload';
}

// ── The failed row (OC-16b §4) ─────────────────────────────────────────────────────────────────────────────────────

/** What "Tekrar dene" does for a failed run: start again (through the pending row's server check), the grid, or nothing. */
export type FailedAction = 'again' | 'photos' | 'none';

/**
 * From the run's vendor reason (`vendor-projection.ts` VENDOR_RUN_REASONS): photos the server could not read → the grid
 * (other stills); the product's spend cap → nothing (the reason line says to ask the team); anything else → again.
 * OC-27 (owner, 2026-12-20): COULD_NOT_BUILD is `again` (the same photos start again), because its approved sentence no
 * longer blames the photos ("Model bu sefer kurulamadı. Yeniden dene; …").
 */
export function failedReasonAction(reason: string | null): FailedAction {
  if (reason === 'PHOTOS_UNREADABLE') return 'photos';
  if (reason === 'PRODUCT_LIMIT') return 'none';
  return 'again';
}

/**
 * A started capture whose run FAILED and is this capture's gets the failed row; null otherwise (not started, a live run,
 * CANCELLED/EXPIRED, no readable `createdAt`, not ours).
 */
export function failedRunAction(binding: OursBinding, state: Pick<PhotoModelState, 'run'>): FailedAction | null {
  const run = state.run;
  if (binding.startedAt === null || !run || run.status !== 'FAILED') return null;
  if (!Number.isFinite(time(run.createdAt)) || !runIsOurs(binding, run)) return null;
  return failedReasonAction(run.reason);
}
