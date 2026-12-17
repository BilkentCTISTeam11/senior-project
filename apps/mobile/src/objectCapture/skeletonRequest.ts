import { useSession } from '../auth/session';
import { API_URL } from '../config';
import { isRecordingUri, type ProductCaptureFile, type ProductCaptureManifest } from './depthCapture';
import { base64Bytes } from './glbMesh';
import { parseSkeletonResult, type SkeletonResult } from './skeletonResult';
import { diagnosticsDetail, serverCode, xhrPost, XhrPostError, type XhrPart, type XhrReply } from './xhrPost';

/**
 * OC-12 S7a: a finished guided capture → `POST vendor/product-captures/skeleton` → the result card's contract. Only the
 * depth and confidence files of view frames are sent (the server makes the cloud from those alone); the stills never
 * leave the phone. Test stack only: the screen calls this only behind the flag.
 */
export const SKELETON_REQUEST_TIMEOUT_MS = 60_000;

/** `detail` (device test 2): the diagnostics line's short reason (xhrPost.ts); never a URL, a token or a body. */
export class SkeletonRequestError extends Error {
  constructor(readonly code: string, readonly status: number, readonly detail = '') {
    super(code);
  }
}

export type SkeletonRequestDeps = {
  /** The request object (tests pass a fake); `new XMLHttpRequest()` by default. */
  xhr?: () => XMLHttpRequest;
  /** Null or a failure: not signed in (401 UNAUTHORIZED, no request). */
  token(): Promise<string | null>;
  timeoutMs?: number;
};

const defaultDeps = (): SkeletonRequestDeps => ({
  token: () => useSession.getState().getValidAccessToken(),
});

/**
 * The files the request sends: the view frames' depth and confidence files that the source has. OC-12 P2.5: never a file
 * under the recordings folder (`isRecordingUri`), whatever its name.
 */
export function skeletonFiles(manifest: ProductCaptureManifest, files: readonly ProductCaptureFile[]): ProductCaptureFile[] {
  const wanted = new Set(manifest.frames.filter((frame) => frame.role === 'view')
    .flatMap((frame) => [frame.depth?.file, frame.confidence?.file].filter((file): file is string => !!file)));
  const seen = new Set<string>();
  return files.filter((file) => wanted.has(file.name) && !isRecordingUri(file.uri) && !seen.has(file.name) && seen.add(file.name));
}

function modelOf(json: unknown): Uint8Array | null {
  const model = json && typeof json === 'object' && 'model' in json ? (json as { model: unknown }).model : null;
  if (!model || typeof model !== 'object' || (model as { format?: unknown }).format !== 'glb') return null;
  const base64 = (model as { base64?: unknown }).base64;
  if (typeof base64 !== 'string' || base64.length === 0) return null;
  try { return base64Bytes(base64); } catch { return null; }
}

/**
 * "Onaya gönder" (test stack only; the server refuses it elsewhere): the same body to `vendor/product-captures/submit`.
 * Resolves the stored submission's id and expiry; throws `SkeletonRequestError` with the server's code (NOT_FOUND while the
 * test switch is off, SUBMIT_NOT_OPEN off the test list, SUBMIT_NOT_READY, …), NETWORK or TIMEOUT.
 */
export async function submitCapture(manifest: ProductCaptureManifest, files: readonly ProductCaptureFile[],
  deps: SkeletonRequestDeps = defaultDeps()): Promise<{ id: string; expiresAt: string }> {
  const { status, json } = await post('submit', manifest, files, deps);
  const value = json as { id?: unknown; expiresAt?: unknown } | null;
  if (!value || typeof value.id !== 'string' || typeof value.expiresAt !== 'string') throw new SkeletonRequestError('INVALID_RESPONSE', status, 'invalid answer');
  return { id: value.id, expiresAt: value.expiresAt };
}

/**
 * Device test 2: one multipart POST through XMLHttpRequest (xhrPost.ts): the manifest field first, then the view frames'
 * depth and confidence files as React Native `{uri}` parts. Resolves a 2xx answer's status and JSON (null when it is not
 * JSON); throws `SkeletonRequestError` with the server's code (or HTTP_ERROR), NETWORK or TIMEOUT.
 */
async function post(path: string, manifest: ProductCaptureManifest, files: readonly ProductCaptureFile[],
  deps: SkeletonRequestDeps): Promise<{ status: number; json: unknown }> {
  const token = await deps.token().catch(() => null);
  if (!token) throw new SkeletonRequestError('UNAUTHORIZED', 401);
  const parts: [string, XhrPart][] = [['manifest', JSON.stringify(manifest)],
    ...skeletonFiles(manifest, files).map((file): [string, XhrPart] => ['files', { uri: file.uri, name: file.name, type: 'application/octet-stream' }])];
  let reply: XhrReply;
  try {
    reply = await xhrPost(`${API_URL.replace(/\/$/, '')}/vendor/product-captures/${path}`, token, parts, deps.timeoutMs ?? SKELETON_REQUEST_TIMEOUT_MS, deps.xhr);
  } catch (error) {
    const failure = error instanceof XhrPostError ? error : new XhrPostError('NETWORK', diagnosticsDetail(String(error)));
    throw new SkeletonRequestError(failure.code === 'TIMEOUT' ? 'TIMEOUT' : 'NETWORK', 0, failure.detail);
  }
  if (reply.status < 200 || reply.status >= 300) {
    // The server's code as it is (any string, as before); HTTP_ERROR without one.
    throw new SkeletonRequestError(serverCode(reply.text, /^[\s\S]*$/u) ?? 'HTTP_ERROR', reply.status, `HTTP ${reply.status}`);
  }
  let json: unknown = null;
  try { json = JSON.parse(reply.text); } catch { /* not JSON: the caller's reader refuses it */ }
  return { status: reply.status, json };
}

/** The result only (no model). */
export async function requestSkeletonResult(manifest: ProductCaptureManifest, files: readonly ProductCaptureFile[],
  deps: SkeletonRequestDeps = defaultDeps()): Promise<SkeletonResult> {
  return (await requestSkeleton(manifest, files, deps, false)).result;
}

/**
 * The result and, with `withModel`, the preview's model (`?model=glb`): the GLB bytes of a done, matching fit, else null.
 * A model that is not valid base64 is dropped (the card then has no preview), never an error.
 * Throws `SkeletonRequestError` (code `NETWORK`, `TIMEOUT`, the server's code, or `INVALID_RESPONSE`).
 */
export async function requestSkeleton(manifest: ProductCaptureManifest, files: readonly ProductCaptureFile[],
  deps: SkeletonRequestDeps = defaultDeps(), withModel = true): Promise<{ result: SkeletonResult; model: Uint8Array | null }> {
  const { status, json } = await post(`skeleton${withModel ? '?model=glb' : ''}`, manifest, files, deps);
  const result = parseSkeletonResult(json);
  if (!result) throw new SkeletonRequestError('INVALID_RESPONSE', status, 'invalid answer');
  // §12.4 (§22.3 W1.4): a template that did not fit has no model, even if one came.
  return { result, model: withModel && result.stage === 'done' && result.templateMatch ? modelOf(json) : null };
}
