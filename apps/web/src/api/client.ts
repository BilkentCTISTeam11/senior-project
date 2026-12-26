/**
 * Thin fetch wrapper for the versioned REST API (NFR-MNT-07: one shared contract).
 * - Attaches the bearer token from the auth store.
 * - On 401 TOKEN_INVALID, refreshes once via the httpOnly cookie and retries; one tab at a time (GENEL-22).
 * - M4: on 403 STEP_UP_REQUIRED, asks for the fresh check (auth/stepUp.ts) and retries once if it passed.
 * - Normalises errors into ApiError { statusCode, code, message, details }.
 * - P6: on the admin host (behind Cloudflare Access), an Access "sign in again" answer reloads the page once (accessExpiry.ts).
 */
import { endSessionHere, hasExpiredSessionOnLoad, isLive, lastToken, otherPerson, type Principal, storedToken, useAuthStore } from '../auth/auth.store';
import { hostSupportsStepUp, requestHostRefresh } from '../embed/bootstrap';
import { purgeAllResume } from '../editor/ai/aiResume';
import { clearAllPendingTrays } from '../editor/pendingPlacements';
import { isEmbedded } from '../embed/host';
import { clearSampleLists } from '../projects/sampleList.store';
import { clearRoomDraft } from '../rooms/roomDraft';
import { methodOf, requestStepUp } from '../auth/stepUp';
import { ACCESS_EXPIRED, accessAwareFetch } from './accessExpiry';
import { withAuthLock } from './authLock';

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
    clearRoomDraft(); // GENEL-02
    clearSampleLists(); // PRO-V1-25
    endSessionHere();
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

/** P6: the Access session on the admin host ran out; the page is reloading (or already tried once). */
const accessExpired = () =>
  new ApiError({ statusCode: 0, code: ACCESS_EXPIRED, message: 'The Cloudflare Access session has expired. Reload the page.' });

/** Every credentialed request goes through here; off the admin surface it is plain `fetch`. */
const send = (url: string, init: RequestInit, credentialed = true) => accessAwareFetch(url, init, credentialed, accessExpired);

/** The requests, besides the refresh, whose answer changes the refresh cookie. */
const CHANGES_COOKIE = new Set([
  '/auth/login',
  '/auth/logout',
  '/auth/register',
  '/auth/register-vendor',
  '/auth/vendor-invites/accept',
  '/auth/admin-invites/accept',
  '/auth/mfa/verify',
  '/auth/mfa/enroll/confirm',
  '/auth/change-password',
]);

/** A refresh takes the server 25 s at most (its wait for the account's lock included). */
const REFRESH_LIMIT_MS = 30_000;
const LOGOUT_WAIT_MS = 2_000;

/** Under the lock. True: the API gave a new token. False: look at the store, another tab may have had one. */
async function refresh(): Promise<boolean> {
  const { accessToken: mine, setTokens, clear, follow } = useAuthStore.getState();
  // Also without a token of its own the tab still belongs to the person it was signed in as: their data may be on the page.
  const who = mine ?? lastToken();
  const before = storedToken();
  if (who && before !== undefined && (!before || otherPerson(before, who))) {
    follow(null); // signed out in another tab, or somebody else is signed in there
    return false;
  }
  if (before && before !== who && isLive(before)) {
    follow(before);
    return false;
  }
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), REFRESH_LIMIT_MS);
  try {
    // An Access expiry throws here (caught below): the session itself is kept, the page reloads.
    const res = await send(`${API_BASE}/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      keepalive: true, // the new cookie must arrive even when the page goes away meanwhile
      signal: limit.signal,
    });
    const pair = res.ok ? ((await res.json()) as TokenPair) : null;
    if (useAuthStore.getState().accessToken !== mine) return false; // signed in or out in this tab meanwhile
    const now = storedToken();
    if (now !== undefined && now !== before) follow(now && !otherPerson(now, who) ? now : null);
    else if (pair && otherPerson(pair.accessToken, who ?? before ?? null)) follow(null);
    else if (pair) {
      setTokens(pair);
      return true;
    } else if (res.status === 401 || res.status === 403) clear();
  } catch {
    // No answer: the session is kept as it is, like after a server error.
  } finally {
    clearTimeout(timer);
  }
  return false;
}

let refreshInFlight: Promise<boolean> | null = null;

/**
 * After a 401 to a request sent with the token `refused` for the person of the token `who`. False: do not send it again. `taken`: again,
 * with a token this request did not fetch.
 */
async function tryRefresh(refused: string | null, who: string | null): Promise<false | 'renewed' | 'taken'> {
  // Embedded in the mobile app: the app is the only refresher; no cookie request (M0-05).
  if (isEmbedded()) return (await requestHostRefresh()) && 'renewed';
  let renewed = false;
  if (useAuthStore.getState().accessToken === refused) {
    refreshInFlight ??= withAuthLock(refresh).finally(() => {
      refreshInFlight = null;
    });
    renewed = await refreshInFlight;
  }
  const token = useAuthStore.getState().accessToken;
  // Never sent again as somebody else.
  if (!token || otherPerson(token, who)) return false;
  if (renewed) return 'renewed';
  return token !== refused && 'taken';
}

/**
 * Silently renews a session on cold reload when localStorage holds an expired access token (> 15 min)
 * while the 30-day httpOnly refresh cookie may still be valid. No-op for guests, logged-out tabs and embedded WebViews.
 */
export async function restoreSession(): Promise<boolean> {
  if (isEmbedded() || !hasExpiredSessionOnLoad()) return false;
  const store = useAuthStore.getState();
  if (store.principal) return true;
  store.setRestoring(true);
  try {
    return Boolean(await tryRefresh(null, lastToken()));
  } finally {
    useAuthStore.getState().setRestoring(false);
  }
}

/** Runs a request, and after a 401 once more with a renewed session. A `taken` token may be refused as well: then a refresh of its own follows. */
async function withSession<R extends { status: number }>(run: () => Promise<R>, signal?: AbortSignal): Promise<R> {
  let outcome: Awaited<ReturnType<typeof tryRefresh>> = 'taken';
  for (;;) {
    const token = useAuthStore.getState().accessToken;
    const who = token ?? lastToken();
    const res = await run();
    if (res.status !== 401 || outcome === 'renewed') return res;
    outcome = await waitWithSignal(tryRefresh(token, who), signal);
    if (outcome) continue;
    // Still signed in: the refresh got no answer that decides. The 401 would read as an ended session.
    if (token && token === useAuthStore.getState().accessToken && !isEmbedded())
      throw new ApiError({ statusCode: 503, code: 'SERVER_UNREACHABLE', message: 'The session could not be renewed right now.' });
    return res;
  }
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

/**
 * Authenticated bytes (OC-09 W7: a scan's shoot photos, which the API sends as JPEG through itself and never as a
 * storage link; private order photos). An `<img>` cannot load an API path: the request needs the bearer header, so the
 * bytes are fetched here and the caller shows them through an object URL, which it must revoke. Never from, and never
 * into, the HTTP cache unless the caller says otherwise: these routes answer `private, no-store`. Errors are the API's
 * JSON, as in `api()`; a refusal without a JSON body (a proxy's) still carries the status.
 */
export function apiBlob(path: string, options?: RequestOptions): Promise<Blob> {
  return apiRequest<Blob>(path, { cache: 'no-store', ...options }, (response) => response.blob());
}

function parsedOrUndefined(text: string): unknown {
  try { return JSON.parse(text); } catch { return undefined; }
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

  const locked = () => withAuthLock(run, path === '/auth/logout' ? LOGOUT_WAIT_MS : undefined);
  const ask = CHANGES_COOKIE.has(path) && !isEmbedded() ? () => waitWithSignal(locked(), scope?.signal ?? signal ?? undefined) : run;

  try {
    let res = anonymous || !auth ? await ask() : await withSession(ask, scope?.signal);
    checkScope();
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
    // A byte read's refusal may have no JSON body (OC-09 W7); `api()` itself parses as before.
    const data: unknown = !text ? undefined : read && !res.ok ? parsedOrUndefined(text) : JSON.parse(text);
    if (!res.ok) {
      const b = (data ?? {}) as Partial<ApiErrorBody>;
      // A24/A14/V19: terminate a revoked session.
      if (!anonymous) endSessionIfRevoked(b.code);
      throw new ApiError({ statusCode: b.statusCode ?? res.status, code: b.code ?? 'ERROR',
        message: b.message ?? res.statusText, details: b.details, field: b.field },
        { retryAfterSeconds: retryAfterSecondsOf(res.headers?.get('retry-after')) });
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

  const res = await passStepUp(await withSession(run), run);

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

  const res = await withSession(run);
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
    return send(`${API_BASE}${path}`, {
      credentials: 'include',
      headers: token ? { authorization: `Bearer ${token}` } : undefined,
    });
  };
  const res = await passStepUp(await withSession(run), run);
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
