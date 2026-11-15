import { ApiError } from '@keyif/api-client';
import { fetchServerCapabilities, resetServerCapabilities } from '../api/serverCapabilities';

/**
 * M9-7b S2: `captureQuality` on a captured DETECTOR object is sent only to an API that accepts it. The API lists `capture-quality@1` in `GET /health`
 * `capabilities` once its DTO and schema carry the field; before that the global ValidationPipe (`forbidNonWhitelisted`) would answer 400 to every upload. So the body
 * is stripped unless the capability is reported, and a failed capability request means "not reported" (the next save asks again). `SEND_CAPTURE_QUALITY` is the
 * build switch of the review: false keeps the field off the wire whatever the server says.
 */
export const SEND_CAPTURE_QUALITY = true;
export const CAPTURE_QUALITY_CAPABILITY = 'capture-quality@1';

type WithObjects = { capturedObjects?: readonly object[] };

/** The body without `captureQuality` on any object (and without it on an object the user corrected on the phone: its size and type are the user's). */
export function withoutCaptureQuality<T extends WithObjects>(body: T): T {
  if (!body.capturedObjects?.some((o) => 'captureQuality' in o)) return body;
  return { ...body, capturedObjects: body.capturedObjects.map((o) => { const { captureQuality: _drop, ...rest } = o as Record<string, unknown>; return rest; }) } as T;
}

/** The body as the connected API can take it. Never throws: no answer means the field stays home. */
export async function forServerCaptureQuality<T extends WithObjects>(body: T): Promise<T> {
  if (!body.capturedObjects?.some((o) => 'captureQuality' in o)) return body;
  if (!SEND_CAPTURE_QUALITY) return withoutCaptureQuality(body);
  const capabilities = await fetchServerCapabilities().catch(() => [] as readonly string[]);
  if (!capabilities.includes(CAPTURE_QUALITY_CAPABILITY)) return withoutCaptureQuality(body);
  // A box the user corrected is described by the user now, not by the detector.
  return { ...body, capturedObjects: body.capturedObjects.map((o) => ((o as { userCorrected?: boolean }).userCorrected === true && 'captureQuality' in o ? (({ captureQuality: _d, ...rest }) => rest)(o as Record<string, unknown>) : o)) } as T;
}

/** A 400 of the global ValidationPipe that names `captureQuality` (an API that does not know the field: an older build, or one rolled back after the capability was read). */
export function isCaptureQualityRejection(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.statusCode !== 400) return false;
  const details: unknown[] = Array.isArray(error.details) ? error.details : [];
  return [error.message, ...details].some((text) => typeof text === 'string' ? /captureQuality/.test(text)
    : !!text && typeof text === 'object' && JSON.stringify(text).includes('captureQuality'));
}

/**
 * `post(body)` with `captureQuality` as the connected API can take it. If the API answers 400 about `captureQuality` anyway (the capability list was cached and the API is
 * older now), the remembered capabilities are forgotten and the post is repeated ONCE without the field, so an upload never fails because of it. Used by the single and the
 * home capture post, so neither flow needs a retry of its own.
 */
export async function postWithCaptureQuality<T extends WithObjects, R>(body: T, post: (body: T) => Promise<R>): Promise<R> {
  const shaped = await forServerCaptureQuality(body);
  try {
    return await post(shaped);
  } catch (error) {
    if (shaped === withoutCaptureQuality(shaped) || !isCaptureQualityRejection(error)) throw error;
    resetServerCapabilities();
    return post(withoutCaptureQuality(body));
  }
}
