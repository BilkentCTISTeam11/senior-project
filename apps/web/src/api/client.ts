/**
 * Thin fetch wrapper for the versioned REST API (NFR-MNT-07: one shared contract).
 * - Attaches the bearer token from the auth store.
 * - On 401 TOKEN_INVALID, refreshes once via the httpOnly cookie and retries.
 * - M4: on 403 STEP_UP_REQUIRED, asks for the fresh check (auth/stepUp.ts) and retries once if it passed.
 * - Normalises errors into ApiError { statusCode, code, message, details }.
 * - P6: on the admin host (behind Cloudflare Access), an Access "sign in again" answer reloads the page once (accessExpiry.ts).
 */
import { type Principal, useAuthStore } from '../auth/auth.store';
import { hostSupportsStepUp, requestHostRefresh } from '../embed/bootstrap';
import { purgeAllResume } from '../editor/ai/aiResume';
import { clearAllPendingTrays } from '../editor/pendingPlacements';
import { isEmbedded } from '../embed/host';
import { methodOf, requestStepUp } from '../auth/stepUp';
import { ACCESS_EXPIRED, accessAwareFetch } from './accessExpiry';

export const API_BASE = '/api/v1';

export interface ApiErrorBody {
  statusCode: number;
  code: string;
  message: string;
  details?: unknown;
  /** CV2-19 C: the field/target a validation refusal names (e.g. `SURFACE_PRODUCT_INVALID` carries `FLOOR` or `WALL`). */
  field?: string;
}

// M2: SESSION_MFA_REQUIRED: an admin session opened without the sign-in code, after the code became required.
// M3: SESSION_CLOSED: this session was signed out from another device's session list or by an admin.
const SESSION_ENDED = new Set(['ACCOUNT_SUSPENDED', 'ADMIN_DISABLED', 'VENDOR_MEMBERSHIP_ENDED', 'SESSION_MFA_REQUIRED', 'SESSION_CLOSED']);

/** A24/A14/V19: the account was suspended, the admin disabled or the team member removed mid-session. */
const endSessionIfRevoked = (code: string | undefined) => {
  if (SESSION_ENDED.has(code ?? '')) {
    purgeAllResume(); // AI-06: a stored AI request must not outlive a revoked session
    clearAllPendingTrays(); // M9-1f N5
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

/** P6: the Access session on the admin host ran out; the page is reloading (or already tried once). */
const accessExpired = () =>
  new ApiError({ statusCode: 0, code: ACCESS_EXPIRED, message: 'The Cloudflare Access session has expired. Reload the page.' });

/** Every credentialed request goes through here; off the admin surface it is plain `fetch`. */
const send = (url: string, init: RequestInit, credentialed = true) => accessAwareFetch(url, init, credentialed, accessExpired);

let refreshInFlight: Promise<boolean> | null = null;

async function tryRefresh(): Promise<boolean> {
  // Embedded in the mobile app: the app is the only refresher; no cookie request (M0-05).
  if (isEmbedded()) return requestHostRefresh();
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        // An Access expiry throws here (caught below): the session itself is kept, the page reloads.
        const res = await send(`${API_BASE}/auth/refresh`, {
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

/**
 * M4: a risky action answered 403 STEP_UP_REQUIRED: ask for the fresh check (one prompt for all waiting requests) and run the
 * request once more if it passed. Otherwise, or if the retry is refused again, the original answer stands.
 */
async function waitWithSignal<T>(task: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return task;
  let cancel: (() => void) | undefined;
  try {
    const aborted = new Promise<never>((_resolve, reject) => {
      cancel = () => reject(signal.reason);
      if (signal.aborted) cancel();
      else signal.addEventListener('abort', cancel, { once: true });
    });
    return await Promise.race([task, aborted]);
  } finally {
    if (cancel) signal.removeEventListener('abort', cancel);
  }
}

async function passStepUp(res: Response, run: () => Promise<Response>, signal?: AbortSignal): Promise<Response> {
  if (res.status !== 403) return res;
  const body = (await res.clone().json().catch(() => null)) as Partial<ApiErrorBody> | null;
  signal?.throwIfAborted();
  if (body?.code !== 'STEP_UP_REQUIRED') return res;
  if (isEmbedded() && !hostSupportsStepUp()) {
    // An app build without the native prompt: say what to do instead of a bare refusal.
    return new Response(JSON.stringify({ ...body, code: 'STEP_UP_APP_UPDATE' }), { status: 403, headers: { 'content-type': 'application/json' } });
  }
  return (await waitWithSignal(requestStepUp(methodOf(body.details)), signal)) ? run() : res;
}

export interface RequestOptions extends Omit<RequestInit, 'body'> {
  body?: unknown;
  /** Skip the bearer header (login/register). */
  anonymous?: boolean;
  /**
   * Truly public reads: omit cookies/bearer and never attempt a refresh. Such a call never carries the Cloudflare Access
   * cookie, so on a host behind Access it always fails (subdomains-partner-admin.md 3.8): do not use it from admin or
   * vendor pages.
   */
  auth?: boolean;
  /** Keep a sensitive request and its retries bound to the account and tenant that submitted it. */
  principalScope?: Pick<Principal, 'id' | 'vendorId'>;
}

export function api<T = unknown>(path: string, options?: RequestOptions): Promise<T> {
  return apiRequest<T>(path, options);
}

export function apiBlob(path: string, options?: RequestOptions): Promise<Blob> {
  return apiRequest<Blob>(path, options, (response) => response.blob());
}

async function apiRequest<T>(path: string, options: RequestOptions = {}, read?: (response: Response) => Promise<T>): Promise<T> {
  const { body, anonymous, auth = true, headers, principalScope, signal, ...rest } = options;
  const multipart = body instanceof FormData;
  const scope = principalScope ? new AbortController() : undefined;
  const cancel = () => scope?.abort();
  const matches = (principal: Principal | null) => principal?.id === principalScope?.id && principal?.vendorId === principalScope?.vendorId;
  const unsubscribe = principalScope && useAuthStore.subscribe(({ principal }) => { if (!matches(principal)) cancel(); });
  if (principalScope && (signal?.aborted || !matches(useAuthStore.getState().principal))) cancel();
  if (scope) signal?.addEventListener('abort', cancel, { once: true });
  const checkScope = () => scope?.signal.throwIfAborted();
  const run = async (): Promise<Response> => {
    checkScope();
    const token = anonymous || !auth ? null : useAuthStore.getState().accessToken;
    return send(`${API_BASE}${path}`, {
      ...rest,
      signal: scope?.signal ?? signal,
      credentials: auth ? 'include' : 'omit',
      headers: {
        ...(body !== undefined && !multipart ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(headers as Record<string, string> | undefined),
      },
      body: multipart ? body : body !== undefined ? JSON.stringify(body) : undefined,
    }, auth);
  };

  try {
    let res = await run();
    checkScope();
    if (res.status === 401 && !anonymous && auth) {
      const refreshed = await waitWithSignal(tryRefresh(), scope?.signal);
      if (refreshed) res = await run();
      checkScope();
    }
    if (!anonymous && auth) res = await passStepUp(res, run, scope?.signal);
    checkScope();

    if (res.status === 204) return undefined as T;
    if (res.ok && read) {
      const result = await read(res);
      checkScope();
      return result;
    }
    const text = await res.text();
    checkScope();
    const data: unknown = text ? JSON.parse(text) : undefined;
    if (!res.ok) {
      const b = (data ?? {}) as Partial<ApiErrorBody>;
      // A24/A14/V19: terminate a revoked session.
      if (!anonymous) endSessionIfRevoked(b.code);
      throw new ApiError({ statusCode: b.statusCode ?? res.status, code: b.code ?? 'ERROR',
        message: b.message ?? res.statusText, details: b.details, field: b.field });
    }
    return data as T;
  } finally {
    unsubscribe?.();
    if (scope) signal?.removeEventListener('abort', cancel);
  }
}

/** Multipart counterpart to api(); the browser owns the content-type boundary. */
export async function apiUpload<T = unknown>(path: string, formData: FormData): Promise<T> {
  const run = (): Promise<Response> => {
    const token = useAuthStore.getState().accessToken;
    return send(`${API_BASE}${path}`, {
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
  res = await passStepUp(res, run);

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
    return send(`${API_BASE}${path}`, {
      credentials: 'include',
      headers: token ? { authorization: `Bearer ${token}` } : undefined,
    });
  };
  let res = await run();
  if (res.status === 401 && (await tryRefresh())) res = await run();
  res = await passStepUp(res, run);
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

export const isApiError = (e: unknown): e is ApiError => e instanceof ApiError;
