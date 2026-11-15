import {
  captureAdviceListOf, captureRouteOf, captureScanBlockersOf,
  type CaptureAdvice, type CaptureRoute, type CaptureScanBlocker,
} from '@keyif/scene-schema';
import { client } from '../api/client';
import { useSession } from '../auth/session';
import { API_URL } from '../config';
import type { PhonePhoto } from './photos';

/** How long the scan waits for the stored pre-check before it goes on without asking. */
export const PRECHECK_TIMEOUT_MS = 2_000;

export type ScanWarning = { blockers: CaptureScanBlocker[] };

/**
 * OC-09 M1b: the product's stored pre-check, read only to know whether to ask "scan anyway" once (OC-00 plan rule: a
 * scan blocker is a warning and never disables scanning). A warning only when the server says `scanWarning: true`;
 * no pre-check, an error, a timeout or any other shape gives null, and the scan goes on as without a pre-check.
 * Blockers this build does not know are left out (`captureScanBlockersOf`). Never throws.
 */
export async function loadScanWarning(productId: string, timeoutMs = PRECHECK_TIMEOUT_MS): Promise<ScanWarning | null> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => { controller.abort(); resolve(null); }, timeoutMs);
  });
  const read = (async (): Promise<ScanWarning | null> => {
    const { data, error } = await client.GET('/api/v1/vendor/products/{productId}/capture-precheck', {
      params: { path: { productId } }, signal: controller.signal,
    });
    if (error || !data) return null;
    const precheck = (data as { precheck?: unknown }).precheck;
    if (!precheck || typeof precheck !== 'object' || Array.isArray(precheck)) return null;
    const { scanWarning, blockers } = precheck as { scanWarning?: unknown; blockers?: unknown };
    return scanWarning === true ? { blockers: captureScanBlockersOf(blockers) } : null;
  })().catch(() => null);
  try { return await Promise.race([read, timeout]); }
  finally { clearTimeout(timer); }
}

/** OC-08c's limits on the phone's side: one or two photos per check. */
export const PRECHECK_MAX_PHOTOS = 2;
/** The server's model call is at most 20 s, plus a few seconds of lease retries. */
export const PRECHECK_POST_TIMEOUT_MS = 45_000;

/**
 * What the phone shows of a pre-check answer (OC-08 part 2, 08c; OC-06 06f "a route and advice codes"): codes and booleans
 * only, each through the shared lists; what this build does not know is left out. The photo slots and the missing views
 * belong to the photo route (OC-10a) and are not read here.
 */
export type PrecheckAnswer = { route: CaptureRoute | null; scanWarning: boolean; blockers: CaptureScanBlocker[]; advice: CaptureAdvice[] };

export function precheckAnswerOf(value: unknown): PrecheckAnswer | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const answer = value as { route?: unknown; scanWarning?: unknown; blockers?: unknown; advice?: unknown };
  return {
    route: captureRouteOf(answer.route), scanWarning: answer.scanWarning === true,
    blockers: captureScanBlockersOf(answer.blockers), advice: captureAdviceListOf(answer.advice),
  };
}

function post(token: string, productId: string, photos: PhonePhoto[], timeoutMs: number): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve) => {
    const request = new XMLHttpRequest();
    let settled = false;
    const finish = (status: number, body: unknown = null) => {
      if (settled) return;
      settled = true;
      request.onload = null; request.onerror = null; request.ontimeout = null; request.onabort = null;
      resolve({ status, body });
    };
    request.open('POST', `${API_URL.replace(/\/$/, '')}/vendor/products/${encodeURIComponent(productId)}/capture-precheck`);
    request.timeout = timeoutMs;
    request.withCredentials = false;
    request.setRequestHeader('Authorization', `Bearer ${token}`);
    // React Native supplies the boundary: no Content-Type by hand. `source` is left to its default, PHOTOS.
    const body = new FormData();
    photos.slice(0, PRECHECK_MAX_PHOTOS).forEach((photo, index) => {
      body.append('photos', { uri: photo.uri, name: `${index}.jpg`, type: 'image/jpeg' } as unknown as Blob);
    });
    request.onload = () => {
      let parsed: unknown = null;
      try { parsed = JSON.parse(request.responseText); } catch { /* an error can be plain text */ }
      finish(request.status, parsed);
    };
    request.onerror = () => finish(0);
    request.ontimeout = () => finish(0);
    request.onabort = () => finish(0);
    request.send(body);
  });
}

/**
 * OC-06 06f: sends one or two of the vendor's photos to `POST …/capture-precheck` (OC-08c). Null for any failure (an error
 * answer, a network error, a timeout, a session that is not the user's, another shape): the screen then says the check is
 * not available now and the scan goes on. One refresh on a 401, as the uploads do. Never throws.
 */
export async function runPrecheck(productId: string, photos: PhonePhoto[], timeoutMs = PRECHECK_POST_TIMEOUT_MS): Promise<PrecheckAnswer | null> {
  if (!photos.length) return null;
  try {
    const userId = useSession.getState().principal?.id;
    const same = () => useSession.getState().status === 'authenticated' && useSession.getState().principal?.id === userId;
    let token = await useSession.getState().getValidAccessToken();
    if (!token || !userId || !same()) return null;
    let answer = await post(token, productId, photos, timeoutMs);
    if (answer.status === 401) {
      token = await useSession.getState().refresh();
      if (!token || !same()) return null;
      answer = await post(token, productId, photos, timeoutMs);
    }
    return answer.status === 200 && same() ? precheckAnswerOf(answer.body) : null;
  } catch { return null; }
}
