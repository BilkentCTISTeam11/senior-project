import { useSession } from '../auth/session';
import { API_URL } from '../config';
import { diagnosticsDetail, serverCode, xhrPost, XhrPostError, type XhrPart, type XhrReply } from './xhrPost';
import { PRODUCT_CAPTURE_SIDES, PRODUCT_CAPTURE_TEMPLATES, type ProductCaptureSide, type ProductCaptureSize } from './depthCapture';

/**
 * OC-12 §20.1-20.3 (docs/tasks/capture/OC-12-measured-skeleton.md): the guided capture's two AI calls, test stack only.
 * `POST {API_URL}/vendor/product-captures/ai`, multipart: the field `request` (JSON) first, then the `images` (JPEG crops
 * of the product, 768 px on the long side, made on the phone by `prepareProductCaptureAiImage`).
 * - `recognise`, after the first two view stills: the product's name, its parts and the template that models it.
 * - `guide`, after each later still: whether it was blurred, the parts it shows and the next view or part.
 * The answers are parsed strictly; anything else is an error, and on any error the phone uses its own rules (the AI is
 * never required to finish a capture). No image is ever logged. OC-12 §21.6: the diagnostics line takes an answer's
 * template, parts, confidence, faces and the first 120 characters of its reason (the model's text only, never the
 * vendor's hint or product name).
 *
 * OC-12 §21.2 (capture flow v3): every answer names the product's face each still mostly shows (`face`: front, back,
 * left, right, top, bottom (§23 P1.7) or unknown, as a person facing the product's front names it), the camera's angle round the product from
 * its front (`faceYawDeg`, -180…180) and its confidence (0-1): `guide` for its one still, `recognise` one per image sent.
 */

/** The closed list of part roles an answer may name (the fit templates' roles and the armchair's cushion). */
export const AI_ROLES = ['runner', 'bend', 'upright', 'arm', 'seat', 'back', 'leg', 'body', 'plinth', 'door', 'cushion'] as const;
export type AiRole = (typeof AI_ROLES)[number];
export const AI_TEMPLATES = [...PRODUCT_CAPTURE_TEMPLATES, 'none'] as const;
export type AiTemplate = (typeof AI_TEMPLATES)[number];
/**
 * §21.2: the faces an answer may name (a person facing the front names what a still mostly shows). OC-12 §23 P1.7: the
 * bottom too (a still from under the product). P1 follow-up 3: the manifest's faces (depthCapture.ts `PRODUCT_CAPTURE_FACES`)
 * have it too: a bottom label goes to its frame as `bottom` (guidedController.ts `manifestFace`) and counts in the coverage.
 */
export const AI_FACES = ['front', 'back', 'left', 'right', 'top', 'bottom', 'unknown'] as const;
export type AiFace = (typeof AI_FACES)[number];
/** One still's face: the side it mostly shows, the camera's angle round the product from its front (degrees) and the confidence. */
export type AiFaceReading = { face: AiFace; faceYawDeg: number; faceConfidence: number };

/** §20.1: the name call's deadline; §20.1.4: the guidance call's (after it, the phone's rules choose). */
export const RECOGNISE_TIMEOUT_MS = 5000;
export const GUIDE_TIMEOUT_MS = 4000;
/** The crops' long side (px). */
export const AI_IMAGE_EDGE = 768;
export const MAX_PRODUCT_LENGTH = 40;
export const MAX_RECOGNISE_REASON = 200;
export const MAX_GUIDE_REASON = 120;
/** The server's limits for an image: JPEG, at most 1 MB and 1024 px on the long side (the phone sends 768 px). */
export const AI_IMAGE_MAX_BYTES = 1024 * 1024;
export const AI_IMAGE_MAX_EDGE = 1024;

/** `faces`: one per image sent, in the order sent. */
export type RecogniseAnswer = { product: string; parts: AiRole[]; template: AiTemplate; confidence: number; reason: string; faces: AiFaceReading[] };
export type GuideNext = { side: ProductCaptureSide } | { part: AiRole };
export type GuideAnswer = { blurred: boolean; partsSeen: AiRole[]; next: GuideNext | null; reason: string | null } & AiFaceReading;
/** An answer with the server's measured cost (USD) and time (ms). */
export type CaptureAiReply<T> = { answer: T; usd: number; ms: number };

/**
 * The `request` field. The server's reader (packages/photo-model/src/fit/capture-ai.ts `parseCaptureAiRequest`) refuses
 * unknown keys and a `confirmedSize` of null, so a size not confirmed is left out (the phone's brief said `| null`).
 * `locale` is the language the answer's product name comes in; `product` (guide) is the name call's answer.
 */
export type AiLocale = 'tr' | 'en';
export type RecogniseRequest = { kind: 'recognise'; locale: AiLocale; hints: Record<string, string>; confirmedSize?: ProductCaptureSize };
export type GuideRequest = {
  kind: 'guide'; locale: AiLocale; coverage: { sidesSeen: ProductCaptureSide[]; partsSeen: string[] }; parts: string[]; product?: string;
};

/**
 * `code` is the server's (`AI_NOT_OPEN`, `AI_BUDGET`, ...), `NETWORK`, `TIMEOUT` (our deadline), `HTTP_ERROR` or
 * `INVALID_RESPONSE`. `detail` (device test 2) is the diagnostics line's short reason: the native error text, the
 * deadline or `HTTP <status>`; never a URL, a token or a body (xhrPost.ts `diagnosticsDetail`).
 */
export class CaptureAiError extends Error {
  constructor(readonly code: string, readonly status: number, readonly detail = '') {
    super(code);
  }
}

/**
 * The answers after which this capture stops calling the AI at all: it is off (404), closed to the account or without
 * the consent (403), signed out (401) or out of budget (AI_BUDGET).
 */
export const AI_OFF_CODES = ['NOT_FOUND', 'AI_NOT_OPEN', 'AI_BUDGET', 'UNAUTHORIZED'] as const;
export function aiTurnedOff(error: unknown): boolean {
  if (!(error instanceof CaptureAiError)) return false;
  return error.status === 401 || error.status === 403 || error.status === 404 || (AI_OFF_CODES as readonly string[]).includes(error.code);
}

export type CaptureAiDeps = {
  /** The request object (tests pass a fake); `new XMLHttpRequest()` by default. */
  xhr?: () => XMLHttpRequest;
  /** Null or a failure: not signed in (UNAUTHORIZED, no request). */
  token(): Promise<string | null>;
  timeoutMs?: number;
};

const defaultDeps = (): CaptureAiDeps => ({
  token: () => useSession.getState().getValidAccessToken(),
});

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === 'string' && (list as readonly string[]).includes(value);
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const CODE = /^[A-Z][A-Z0-9_]{0,31}$/;
// The product name is shown on the line: one line, no control characters and no bidi embedding, override or isolate
// controls (U+202A-202E, U+2066-2069), as the server's reader.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;

/** Distinct roles of the closed list; null otherwise. */
function rolesOf(value: unknown): AiRole[] | null {
  if (!Array.isArray(value) || !value.every((role) => oneOf(AI_ROLES, role)) || new Set(value).size !== value.length) return null;
  return [...(value as AiRole[])];
}
/** Exactly these keys (as the server's readers: unknown keys are refused). */
const hasExactly = (value: Json, keys: readonly string[]) =>
  keys.every((key) => Object.prototype.hasOwnProperty.call(value, key)) && Object.keys(value).every((key) => keys.includes(key));
/** A non-empty one-line string of at most `max` characters, trimmed; null when it is not one (the server's `text`). */
function textOf(value: unknown, max: number): string | null {
  if (typeof value !== 'string' || value.length > max || CONTROL.test(value)) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}
/** §21.2: `{face, faceYawDeg, faceConfidence}` read from `value` (exactly those keys when `exact`); null otherwise. */
function faceOf(value: Json, exact: boolean): AiFaceReading | null {
  if (exact && !hasExactly(value, ['face', 'faceYawDeg', 'faceConfidence'])) return null;
  const { face, faceYawDeg, faceConfidence } = value;
  if (!oneOf(AI_FACES, face) || !isFiniteNumber(faceYawDeg) || faceYawDeg < -180 || faceYawDeg > 180) return null;
  if (!isFiniteNumber(faceConfidence) || faceConfidence < 0 || faceConfidence > 1) return null;
  return { face, faceYawDeg, faceConfidence };
}
/** The most images a recognise call sends (and so the most faces its answer has). */
export const MAX_RECOGNISE_IMAGES = 2;
function costOf(value: Json): { usd: number; ms: number } | null {
  return isFiniteNumber(value.usd) && value.usd >= 0 && isFiniteNumber(value.ms) && value.ms >= 0 ? { usd: value.usd, ms: value.ms } : null;
}

/**
 * The 200 body of a `recognise` call: `{ kind: "recognise", answer, usd, ms }`. The answer is read by the same rules as
 * the server's `parseRecognition` (packages/photo-model/src/fit/capture-ai.ts): exactly `product` (1-40 characters, one
 * line), `parts` (distinct roles of the closed list), `template` (a capture template or "none"), `confidence` (0-1),
 * `reason` (1-200 characters) and `faces` (§21.2: 1-2 of exactly `{face, faceYawDeg, faceConfidence}`; with `imageCount`,
 * the images sent, exactly that many, as the server's `parseRecognition(value, imageCount)`); anything else is null.
 */
export function parseRecogniseResponse(value: unknown, imageCount?: number): CaptureAiReply<RecogniseAnswer> | null {
  if (!isRecord(value) || value.kind !== 'recognise' || !isRecord(value.answer)) return null;
  const cost = costOf(value);
  const answer = value.answer;
  if (!cost || !hasExactly(answer, ['product', 'parts', 'template', 'confidence', 'reason', 'faces'])) return null;
  const product = textOf(answer.product, MAX_PRODUCT_LENGTH);
  const reason = textOf(answer.reason, MAX_RECOGNISE_REASON);
  const roles = rolesOf(answer.parts);
  const { template, confidence } = answer;
  if (product === null || reason === null || !roles || !oneOf(AI_TEMPLATES, template)) return null;
  if (!isFiniteNumber(confidence) || confidence < 0 || confidence > 1) return null;
  if (!Array.isArray(answer.faces) || answer.faces.length < 1 || answer.faces.length > MAX_RECOGNISE_IMAGES
    || (imageCount !== undefined && answer.faces.length !== imageCount)) return null;
  const faces = answer.faces.map((face) => (isRecord(face) ? faceOf(face, true) : null));
  if (faces.some((face) => face === null)) return null;
  return { answer: { product, parts: roles, template, confidence, reason, faces: faces as AiFaceReading[] }, ...cost };
}

/**
 * The 200 body of a `guide` call: `{ kind: "guide", answer, usd, ms }`, the answer read as the server's `parseGuidance`:
 * exactly `blurred`, `partsSeen` (distinct roles), `next`, which is null or exactly `{side, reason}` or `{part, reason}`
 * (the reason 1-120 characters, kept as the answer's `reason`), and §21.2's `face`, `faceYawDeg` and `faceConfidence`;
 * anything else is null.
 */
export function parseGuideResponse(value: unknown): CaptureAiReply<GuideAnswer> | null {
  if (!isRecord(value) || value.kind !== 'guide' || !isRecord(value.answer)) return null;
  const cost = costOf(value);
  const answer = value.answer;
  if (!cost || !hasExactly(answer, ['blurred', 'partsSeen', 'next', 'face', 'faceYawDeg', 'faceConfidence']) || typeof answer.blurred !== 'boolean') return null;
  const roles = rolesOf(answer.partsSeen);
  const face = faceOf(answer, false);
  if (!roles || !face) return null;
  const raw = answer.next;
  if (raw === null) return { answer: { blurred: answer.blurred, partsSeen: roles, next: null, reason: null, ...face }, ...cost };
  if (!isRecord(raw)) return null;
  const reason = textOf(raw.reason, MAX_GUIDE_REASON);
  if (reason === null) return null;
  let next: GuideNext | null = null;
  if (hasExactly(raw, ['side', 'reason']) && oneOf(PRODUCT_CAPTURE_SIDES, raw.side)) next = { side: raw.side };
  else if (hasExactly(raw, ['part', 'reason']) && oneOf(AI_ROLES, raw.part)) next = { part: raw.part };
  if (!next) return null;
  return { answer: { blurred: answer.blurred, partsSeen: roles, next, reason, ...face }, ...cost };
}

/** The server's range for a confirmed size, per axis (m); a size outside it is not sent. */
const sizeFits = (size: ProductCaptureSize) => [size.width, size.depth, size.height].every((v) => isFiniteNumber(v) && v >= 0.05 && v <= 5);

/** The server's hint rules: at most 8, keys `a-z` and `_` (up to 32), values one line of 1-200 characters, trimmed. */
const HINT_KEY = /^[a-z][a-z_]{0,31}$/;
export const MAX_AI_HINTS = 8;
export function aiHints(hints: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(hints)) {
    const clean = textOf(value, 200);
    if (HINT_KEY.test(key) && clean !== null && Object.keys(out).length < MAX_AI_HINTS) out[key] = clean;
  }
  return out;
}

export type AiImage = { uri: string };

async function post(request: RecogniseRequest | GuideRequest | Record<string, never>, images: readonly AiImage[], timeoutMs: number, deps: CaptureAiDeps): Promise<unknown> {
  const token = await deps.token().catch(() => null);
  if (!token) throw new CaptureAiError('UNAUTHORIZED', 401);
  // Device test 2: XMLHttpRequest with React Native's `{uri}` file parts (xhrPost.ts); the text field goes before the files.
  const parts: [string, XhrPart][] = [['request', JSON.stringify(request)],
    ...images.map((image, i): [string, XhrPart] => ['images', { uri: image.uri, name: `image-${i}.jpg`, type: 'image/jpeg' }])];
  let reply: XhrReply;
  try {
    reply = await xhrPost(`${API_URL.replace(/\/$/, '')}/vendor/product-captures/ai`, token, parts, deps.timeoutMs ?? timeoutMs, deps.xhr);
  } catch (error) {
    const failure = error instanceof XhrPostError ? error : new XhrPostError('NETWORK', diagnosticsDetail(String(error)));
    throw new CaptureAiError(failure.code === 'TIMEOUT' ? 'TIMEOUT' : 'NETWORK', 0, failure.detail);
  }
  if (reply.status < 200 || reply.status >= 300) {
    throw new CaptureAiError(serverCode(reply.text, CODE) ?? 'HTTP_ERROR', reply.status, `HTTP ${reply.status}`);
  }
  try { return JSON.parse(reply.text) as unknown; } catch { return null; }
}

/** The name call with the first two view stills' crops, the vendor's hints and the size confirmed in AR (or null). */
export async function requestRecognise(images: readonly AiImage[], hints: Record<string, string>, confirmedSize: ProductCaptureSize | null,
  locale: AiLocale = 'tr', deps: CaptureAiDeps = defaultDeps()): Promise<CaptureAiReply<RecogniseAnswer>> {
  const request: RecogniseRequest = { kind: 'recognise', locale, hints: aiHints(hints),
    ...(confirmedSize && sizeFits(confirmedSize) ? { confirmedSize: { width: confirmedSize.width, depth: confirmedSize.depth, height: confirmedSize.height } } : {}) };
  const sent = images.slice(0, MAX_RECOGNISE_IMAGES);
  // §21.2: one face per image sent, in their order.
  const reply = parseRecogniseResponse(await post(request, sent, RECOGNISE_TIMEOUT_MS, deps), sent.length);
  if (!reply) throw new CaptureAiError('INVALID_RESPONSE', 200);
  return reply;
}

/** The guidance call with the latest still's crop, the coverage so far, the parts to see and the product's name (if known). */
export async function requestGuide(image: AiImage, coverage: GuideRequest['coverage'], parts: readonly string[], product: string | null = null,
  locale: AiLocale = 'tr', deps: CaptureAiDeps = defaultDeps()): Promise<CaptureAiReply<GuideAnswer>> {
  const request: GuideRequest = { kind: 'guide', locale, coverage: { sidesSeen: [...coverage.sidesSeen], partsSeen: [...coverage.partsSeen] },
    parts: [...parts], ...(product ? { product } : {}) };
  const reply = parseGuideResponse(await post(request, [image], GUIDE_TIMEOUT_MS, deps));
  if (!reply) throw new CaptureAiError('INVALID_RESPONSE', 200);
  return reply;
}

export const PROBE_TIMEOUT_MS = 5000;
/**
 * OC-12 P2.5 review: the recorder's one free probe of the AI test route, an empty multipart (`request: '{}'`, no images).
 * The server answers it after its allow-list check (the gate interceptor) and the consent check, and refuses it with 400
 * AI_REQUEST_INVALID before anything is reserved in the ledger or sent to a model. Resolves to null (an unexpected 2xx) or
 * throws the CaptureAiError, as the other calls.
 */
export async function probeCaptureAi(deps: CaptureAiDeps = defaultDeps()): Promise<null> {
  await post({}, [], PROBE_TIMEOUT_MS, deps);
  return null;
}

/**
 * OC-12 §21.6: an answer's reason for the diagnostics line: its first 120 characters, trimmed (the native line refuses
 * trailing white space), or null when nothing is left or when the native `detail` rule would refuse the whole line (a URL
 * or a bearer token; control characters never pass the answer's reader).
 */
export const AI_REASON_LOG_LENGTH = 120;
export function aiReasonForLog(reason: string | null): string | null {
  if (!reason) return null;
  const cut = Array.from(reason).slice(0, AI_REASON_LOG_LENGTH).join('').trim();
  return cut === '' || cut.includes('://') || /bearer\s+\S/i.test(cut) ? null : cut;
}

/** An error's code for the line and the diagnostics (an upper-case word), else `UNKNOWN`. */
export function captureAiErrorCode(error: unknown): string {
  return error instanceof CaptureAiError && CODE.test(error.code) ? error.code : 'UNKNOWN';
}
