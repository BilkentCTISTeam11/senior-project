/**
 * Thin fetch wrapper for the versioned REST API (NFR-MNT-07: one shared contract).
 * - Attaches the bearer token from the auth store.
 * - On 401 TOKEN_INVALID, refreshes once via the httpOnly cookie and retries.
 * - Normalises errors into ApiError { statusCode, code, message, details }.
 */
import { useAuthStore } from '../auth/auth.store';
import { requestHostRefresh } from '../embed/bootstrap';
import { purgeAllResume } from '../editor/ai/aiResume';
import { clearAllPendingTrays } from '../editor/pendingPlacements';
import { isEmbedded } from '../embed/host';

export const API_BASE = '/api/v1';

export interface ApiErrorBody {
  statusCode: number;
  code: string;
  message: string;
  details?: unknown;
  /** CV2-19 C: the field/target a validation refusal names (e.g. `SURFACE_PRODUCT_INVALID` carries `FLOOR` or `WALL`). */
  field?: string;
}

const SESSION_ENDED = new Set(['ACCOUNT_SUSPENDED', 'ADMIN_DISABLED', 'VENDOR_MEMBERSHIP_ENDED']);

/** A24/A14/V19: the account was suspended, the admin disabled or the team member removed mid-session. */
const endSessionIfRevoked = (code: string | undefined) => {
  if (SESSION_ENDED.has(code ?? '')) {
    purgeAllResume(); // AI-06: a stored AI request must not outlive a revoked session
    clearAllPendingTrays(); // M9-1f N5
    useAuthStore.getState().clear();
  }
};

/**
 * The seconds a `Retry-After` header asks for (a number of seconds or an HTTP date), at most an hour; null without
 * one or for a value that is neither.
 */
export function retryAfterSecondsOf(header: string | null | undefined, now = Date.now()): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  // A signed or decimal number is neither form (and `Date.parse` would read "-5" as a year).
  if (/^[+-]?[\d.]+$/.test(trimmed) && !/^\d+$/.test(trimmed)) return null;
  const seconds = /^\d+$/.test(trimmed) ? Number(trimmed) : (Date.parse(trimmed) - now) / 1000;
  if (!Number.isFinite(seconds)) return null;
  return Math.min(3600, Math.max(0, Math.ceil(seconds)));
}

export class ApiError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;
  readonly field?: string;
  /** From the answer's `Retry-After` header (a 429, a 503): how long to wait before asking again. */
  readonly retryAfterSeconds?: number;
  constructor(body: ApiErrorBody, { retryAfterSeconds }: { retryAfterSeconds?: number | null } = {}) {
    super(body.message);
    this.name = 'ApiError';
    this.statusCode = body.statusCode;
    this.code = body.code;
    this.details = body.details;
    if (typeof retryAfterSeconds === 'number') this.retryAfterSeconds = retryAfterSeconds;
    // The server puts the offending field under `details` (HttpExceptionFilter.toBody); a top-level `field` is accepted too.
    const detailField = typeof body.details === 'object' && body.details !== null ? (body.details as { field?: unknown }).field : undefined;
    const field = typeof detailField === 'string' ? detailField : body.field;
    if (typeof field === 'string') this.field = field;
  }
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

let refreshInFlight: Promise<boolean> | null = null;

async function tryRefresh(): Promise<boolean> {
  // Embedded in the mobile app: the app is the only refresher; no cookie request (M0-05).
  if (isEmbedded()) return requestHostRefresh();
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const res = await fetch(`${API_BASE}/auth/refresh`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        });
        if (!res.ok) {
          useAuthStore.getState().clear();
          return false;
        }
        const pair = (await res.json()) as TokenPair;
        useAuthStore.getState().setTokens(pair);
        return true;
      } catch {
        return false;
      } finally {
        refreshInFlight = null;
      }
    })();
  }
  return refreshInFlight;
}

export interface RequestOptions extends Omit<RequestInit, 'body'> {
  body?: unknown;
  /** Skip the bearer header (login/register). */
  anonymous?: boolean;
  /** Truly public reads: omit cookies/bearer and never attempt a refresh. */
  auth?: boolean;
}

export async function api<T = unknown>(path: string, options: RequestOptions = {}): Promise<T> {
  const { body, anonymous, auth = true, headers, ...rest } = options;
  const run = async (): Promise<Response> => {
    const token = anonymous || !auth ? null : useAuthStore.getState().accessToken;
    return fetch(`${API_BASE}${path}`, {
      ...rest,
      credentials: auth ? 'include' : 'omit',
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(headers as Record<string, string> | undefined),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  };

  let res = await run();
  if (res.status === 401 && !anonymous && auth) {
    const refreshed = await tryRefresh();
    if (refreshed) res = await run();
  }

  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const data: unknown = text ? JSON.parse(text) : undefined;
  if (!res.ok) {
    const b = (data ?? {}) as Partial<ApiErrorBody>;
    // A24/A14/V19: the account was suspended, the admin disabled or the team member removed mid-session; the session is over.
    if (!anonymous) endSessionIfRevoked(b.code);
    throw new ApiError(
      {
        statusCode: b.statusCode ?? res.status,
        code: b.code ?? 'ERROR',
        message: b.message ?? res.statusText,
        details: b.details,
        field: b.field,
      },
      { retryAfterSeconds: retryAfterSecondsOf(res.headers?.get('retry-after')) },
    );
  }
  return data as T;
}

/** Multipart counterpart to api(); the browser owns the content-type boundary. */
export async function apiUpload<T = unknown>(path: string, formData: FormData): Promise<T> {
  const run = (): Promise<Response> => {
    const token = useAuthStore.getState().accessToken;
    return fetch(`${API_BASE}${path}`, {
      method: 'POST',
      credentials: 'include',
      headers: token ? { authorization: `Bearer ${token}` } : undefined,
      body: formData,
    });
  };

  let res = await run();
  if (res.status === 401) {
    const refreshed = await tryRefresh();
    if (refreshed) res = await run();
  }

  const text = await res.text();
  const data: unknown = text ? JSON.parse(text) : undefined;
  if (!res.ok) {
    const b = (data ?? {}) as Partial<ApiErrorBody>;
    endSessionIfRevoked(b.code);
    throw new ApiError({
      statusCode: b.statusCode ?? res.status,
      code: b.code ?? 'ERROR',
      message: b.message ?? res.statusText,
      details: b.details,
      field: b.field,
    });
  }
  return data as T;
}

/**
 * `apiUpload()` with the share of the body sent so far (OC-10a part 11: up to twelve photos of 2 MB on a phone line).
 * `fetch` cannot report upload progress, so this one request goes through XMLHttpRequest; the bearer header, the single
 * refresh on 401 and the error shape are the same. `onProgress` gets a number from 0 to 1, or null when the browser
 * cannot tell the total.
 */
export async function apiUploadWithProgress<T = unknown>(path: string, formData: FormData, onProgress: (sent: number | null) => void): Promise<T> {
  const run = (): Promise<{ status: number; statusText: string; text: string; retryAfter: string | null }> =>
    new Promise((resolve, reject) => {
      const token = useAuthStore.getState().accessToken;
      const request = new XMLHttpRequest();
      request.open('POST', `${API_BASE}${path}`);
      request.withCredentials = true;
      if (token) request.setRequestHeader('authorization', `Bearer ${token}`);
      request.upload.onprogress = (event) => onProgress(event.lengthComputable && event.total > 0 ? Math.min(1, event.loaded / event.total) : null);
      request.onload = () =>
        resolve({ status: request.status, statusText: request.statusText, text: request.responseText, retryAfter: request.getResponseHeader('retry-after') });
      request.onerror = () => reject(new TypeError('Network request failed'));
      request.onabort = () => reject(new TypeError('Network request aborted'));
      request.send(formData);
    });

  let res = await run();
  if (res.status === 401 && (await tryRefresh())) res = await run();
  let data: unknown;
  try {
    data = res.text ? JSON.parse(res.text) : undefined;
  } catch {
    // A proxy's HTML error page: the status below still tells what happened.
    data = undefined;
  }
  if (res.status < 200 || res.status >= 300) {
    const b = (data ?? {}) as Partial<ApiErrorBody>;
    endSessionIfRevoked(b.code);
    throw new ApiError(
      { statusCode: b.statusCode ?? res.status, code: b.code ?? 'ERROR', message: b.message ?? res.statusText, details: b.details, field: b.field },
      { retryAfterSeconds: retryAfterSecondsOf(res.retryAfter) },
    );
  }
  return data as T;
}

/**
 * Authenticated file download (admin CSV exports): the request needs the bearer header, so a plain link cannot
 * be used. The browser saves the response under the server's file name.
 */
export async function apiDownload(path: string, fallbackName: string): Promise<void> {
  const run = (): Promise<Response> => {
    const token = useAuthStore.getState().accessToken;
    return fetch(`${API_BASE}${path}`, {
      credentials: 'include',
      headers: token ? { authorization: `Bearer ${token}` } : undefined,
    });
  };
  let res = await run();
  if (res.status === 401 && (await tryRefresh())) res = await run();
  if (!res.ok) {
    const b = ((await res.json().catch(() => ({}))) ?? {}) as Partial<ApiErrorBody>;
    endSessionIfRevoked(b.code);
    throw new ApiError({
      statusCode: b.statusCode ?? res.status,
      code: b.code ?? 'ERROR',
      message: b.message ?? res.statusText,
    });
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * Authenticated bytes (OC-09 W7: a scan's shoot photos, which the API sends as JPEG through itself and never as a
 * storage link). An `<img>` cannot load an API path: the request needs the bearer header, so the bytes are fetched
 * here and the caller shows them through an object URL, which it must revoke. Errors are the API's JSON, as in `api()`.
 */
export async function apiBlob(path: string, options: { signal?: AbortSignal } = {}): Promise<Blob> {
  const run = (): Promise<Response> => {
    const token = useAuthStore.getState().accessToken;
    return fetch(`${API_BASE}${path}`, {
      credentials: 'include',
      // Never from, and never into, the HTTP cache: the route answers `private, no-store`.
      cache: 'no-store',
      signal: options.signal,
      headers: token ? { authorization: `Bearer ${token}` } : undefined,
    });
  };
  let res = await run();
  if (res.status === 401 && (await tryRefresh())) res = await run();
  if (!res.ok) {
    const b = ((await res.json().catch(() => ({}))) ?? {}) as Partial<ApiErrorBody>;
    endSessionIfRevoked(b.code);
    throw new ApiError(
      { statusCode: b.statusCode ?? res.status, code: b.code ?? 'ERROR', message: b.message ?? res.statusText, details: b.details },
      { retryAfterSeconds: retryAfterSecondsOf(res.headers?.get('retry-after')) },
    );
  }
  return res.blob();
}

export const isApiError = (e: unknown): e is ApiError => e instanceof ApiError;
