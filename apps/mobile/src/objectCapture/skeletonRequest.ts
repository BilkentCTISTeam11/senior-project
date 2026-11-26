import { useSession } from '../auth/session';
import { API_URL } from '../config';
import type { ProductCaptureFile, ProductCaptureManifest } from './depthCapture';
import { base64Bytes } from './glbMesh';
import { parseSkeletonResult, type SkeletonResult } from './skeletonResult';

/**
 * OC-12 S7a: a finished guided capture → `POST vendor/product-captures/skeleton` → the result card's contract. Only the
 * depth and confidence files of view frames are sent (the server makes the cloud from those alone); the stills never
 * leave the phone. Test stack only: the screen calls this only behind the flag.
 */
export const SKELETON_REQUEST_TIMEOUT_MS = 60_000;

export class SkeletonRequestError extends Error {
  constructor(readonly code: string, readonly status: number) {
    super(code);
  }
}

export type SkeletonRequestDeps = {
  fetch: typeof fetch;
  /** Null or a failure: not signed in (401 UNAUTHORIZED, no request). */
  token(): Promise<string | null>;
  timeoutMs?: number;
};

const defaultDeps = (): SkeletonRequestDeps => ({
  fetch: (...args) => fetch(...args),
  token: () => useSession.getState().getValidAccessToken(),
});

/** The files the request sends: the view frames' depth and confidence files that the source has. */
export function skeletonFiles(manifest: ProductCaptureManifest, files: readonly ProductCaptureFile[]): ProductCaptureFile[] {
  const wanted = new Set(manifest.frames.filter((frame) => frame.role === 'view')
    .flatMap((frame) => [frame.depth?.file, frame.confidence?.file].filter((file): file is string => !!file)));
  const seen = new Set<string>();
  return files.filter((file) => wanted.has(file.name) && !seen.has(file.name) && seen.add(file.name));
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
  const token = await deps.token().catch(() => null);
  if (!token) throw new SkeletonRequestError('UNAUTHORIZED', 401);
  const body = new FormData();
  body.append('manifest', JSON.stringify(manifest));
  for (const file of skeletonFiles(manifest, files)) body.append('files', { uri: file.uri, name: file.name, type: 'application/octet-stream' } as unknown as Blob);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? SKELETON_REQUEST_TIMEOUT_MS);
  try {
    const response = await deps.fetch(`${API_URL.replace(/\/$/, '')}/vendor/product-captures/submit`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body, signal: controller.signal });
    const json: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const code = json && typeof json === 'object' && 'code' in json && typeof json.code === 'string' ? json.code : 'HTTP_ERROR';
      throw new SkeletonRequestError(code, response.status);
    }
    const value = json as { id?: unknown; expiresAt?: unknown } | null;
    if (!value || typeof value.id !== 'string' || typeof value.expiresAt !== 'string') throw new SkeletonRequestError('INVALID_RESPONSE', response.status);
    return { id: value.id, expiresAt: value.expiresAt };
  } catch (error) {
    if (error instanceof SkeletonRequestError) throw error;
    throw new SkeletonRequestError(controller.signal.aborted ? 'TIMEOUT' : 'NETWORK', 0);
  } finally {
    clearTimeout(timer);
  }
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
  const token = await deps.token().catch(() => null);
  if (!token) throw new SkeletonRequestError('UNAUTHORIZED', 401);
  // React Native supplies the boundary: no Content-Type by hand. The text field goes before the files.
  const body = new FormData();
  body.append('manifest', JSON.stringify(manifest));
  for (const file of skeletonFiles(manifest, files)) {
    body.append('files', { uri: file.uri, name: file.name, type: 'application/octet-stream' } as unknown as Blob);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? SKELETON_REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await deps.fetch(`${API_URL.replace(/\/$/, '')}/vendor/product-captures/skeleton${withModel ? '?model=glb' : ''}`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}` }, body, signal: controller.signal,
    });
  } catch {
    clearTimeout(timer);
    throw new SkeletonRequestError(controller.signal.aborted ? 'TIMEOUT' : 'NETWORK', 0);
  }
  // Review nit 8: the deadline covers reading the body too.
  let json: unknown = null;
  try { json = await response.json(); } catch { /* an error can be plain text, or the read was aborted */ }
  clearTimeout(timer);
  if (controller.signal.aborted) throw new SkeletonRequestError('TIMEOUT', 0);
  if (!response.ok) {
    const code = json && typeof json === 'object' && 'code' in json && typeof json.code === 'string' ? json.code : 'HTTP_ERROR';
    throw new SkeletonRequestError(code, response.status);
  }
  const result = parseSkeletonResult(json);
  if (!result) throw new SkeletonRequestError('INVALID_RESPONSE', response.status);
  return { result, model: withModel ? modelOf(json) : null };
}
