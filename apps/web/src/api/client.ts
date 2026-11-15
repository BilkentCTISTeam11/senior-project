/**
 * Thin fetch wrapper for the versioned REST API (NFR-MNT-07: one shared contract).
 * - Attaches the bearer token from the auth store.
 * - On 401 TOKEN_INVALID, refreshes once via the httpOnly cookie and retries.
 * - Normalises errors into ApiError { statusCode, code, message, details }.
 */
import { useAuthStore } from '../auth/auth.store';
import { requestHostRefresh } from '../embed/bootstrap';
import { purgeAllResume } from '../editor/ai/aiResume';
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
    useAuthStore.getState().clear();
  }
};

export class ApiError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;
  readonly field?: string;
  constructor(body: ApiErrorBody) {
    super(body.message);
    this.name = 'ApiError';
    this.statusCode = body.statusCode;
    this.code = body.code;
    this.details = body.details;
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
    throw new ApiError({ statusCode: b.statusCode ?? res.status, code: b.code ?? 'ERROR', message: b.message ?? res.statusText, details: b.details });
  }
  return res.blob();
}

export const isApiError = (e: unknown): e is ApiError => e instanceof ApiError;
