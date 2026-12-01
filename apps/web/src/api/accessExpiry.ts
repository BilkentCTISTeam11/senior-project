/**
 * Cloudflare Access session expiry on the admin host (docs/architecture/subdomains-partner-admin.md 3.8; phase P6).
 *
 * `admin.renoda.app` sits behind Cloudflare Access (12-hour session, D7). When that session runs out, Access answers
 * every request, API calls included, with a redirect to its own login page on another origin. `fetch` cannot follow
 * that: with `redirect: 'manual'` the answer is an opaque redirect, and if something in between hands back HTML instead,
 * it is HTML where JSON was expected. Either way the only cure is a full page load, which shows the Access prompt.
 *
 * Rules:
 * - Active only where the surface map says `admin`. Every other host (and every host while `VITE_SURFACE_HOSTS` is unset)
 *   sends exactly the requests it sent before, with no new fetch option.
 * - Reload at most once. The guard lives in `sessionStorage` (it has to survive the reload) and is re-armed only when a
 *   credentialed call gets a real API answer at least `REARM_AFTER_MS` after that reload (an Access session lasts 12 hours,
 *   so a real second expiry is far later). A second hit before that, or no storage at all, does not reload: the call fails
 *   with `ACCESS_EXPIRED`, which the page shows as an error. So even a host where some calls answer and one keeps
 *   answering with a redirect reloads at most once per cooling period, never in a loop.
 * - Cloudflare's own error pages (rate limit 429, 413, 5xx/524) are HTML too; they are not Access expiry and are left alone.
 * - Only credentialed calls (`auth !== false`) are judged. A call made with `credentials: 'omit'` never carries the Access
 *   cookie, so behind Access it always looks expired and would reload for nothing. No file under the admin or vendor
 *   folders makes such a call; keep it that way (3.8).
 */
import { currentSurface, type Surface } from '../surface/surface';

export const ACCESS_EXPIRED = 'ACCESS_EXPIRED';
const GUARD_KEY = 'renoda.accessReload';
/** How long after a reload a real API answer must come before the next expiry may reload again. */
export const REARM_AFTER_MS = 10 * 60_000;

export interface AccessExpiryEnv {
  surface: () => Surface;
  storage: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  reload: () => void;
  now: () => number;
}

const browserEnv: AccessExpiryEnv = {
  surface: () => currentSurface(),
  storage: () => (typeof window === 'undefined' ? null : window.sessionStorage),
  reload: () => window.location.reload(),
  now: () => Date.now(),
};

let env: AccessExpiryEnv = browserEnv;

/** Tests only: swap the surface, storage and reload. `undefined` restores the browser's. */
export function setAccessExpiryEnvForTests(next: Partial<AccessExpiryEnv> | undefined): void {
  env = next ? { ...browserEnv, ...next } : browserEnv;
}

/** Whether this page is on the Access-protected admin surface. */
export function accessGuarded(): boolean {
  return env.surface() === 'admin';
}

/** Extra fetch options on the admin surface: see the redirect instead of following it to the Access login. */
export function accessFetchInit(credentialed: boolean): Pick<RequestInit, 'redirect'> {
  return credentialed && accessGuarded() ? { redirect: 'manual' } : {};
}

/**
 * Is this answer Access saying "sign in again" rather than our API? An opaque redirect (we asked for `manual`), a
 * redirect status we did not follow, or an HTML page with a success or 401/403 status (Access's own sign-in or denial
 * page). The API itself only ever answers JSON, an empty body or a file. HTML with any other error status is one of
 * Cloudflare's error pages (rate limit, too large, origin down): not an expiry, so no reload.
 */
export function looksLikeAccessExpiry(res: Response): boolean {
  if (res.type === 'opaqueredirect') return true;
  if (res.status >= 300 && res.status < 400) return true;
  const html = /\btext\/html\b/i.test(res.headers.get('content-type') ?? '');
  return html && (res.status < 300 || res.status === 401 || res.status === 403);
}

/** A real answer from the API on the admin surface: once the cooling period is over, the next expiry may reload again. */
export function noteApiReached(): void {
  if (!accessGuarded()) return;
  try {
    const storage = env.storage();
    const armedAt = Number(storage?.getItem(GUARD_KEY) ?? NaN);
    // Unreadable stamp: treat it as old, so a stray value cannot block the reload for ever.
    if (storage && (!Number.isFinite(armedAt) || env.now() - armedAt >= REARM_AFTER_MS)) storage.removeItem(GUARD_KEY);
  } catch {
    // Storage blocked: nothing was armed either.
  }
}

/**
 * The Access session is over: reload once to go through the Access prompt. Returns true when a reload was started (the
 * caller should then wait for the page to go away); false when it already tried, or cannot remember that it tried.
 */
export function reloadForAccess(): boolean {
  let storage: ReturnType<AccessExpiryEnv['storage']>;
  try {
    storage = env.storage();
    if (!storage || storage.getItem(GUARD_KEY)) return false;
    storage.setItem(GUARD_KEY, String(env.now()));
    // A storage that drops the write (some private modes) would let the next page reload again: check it stuck.
    if (!storage.getItem(GUARD_KEY)) return false;
  } catch {
    return false;
  }
  env.reload();
  return true;
}

/**
 * Credentialed fetch on any surface. Off the admin surface it is plain `fetch`. On it, a redirect or HTML answer starts the
 * one-time reload and the call fails with `onExpired()` (an `ACCESS_EXPIRED` error) instead of being parsed as the API's.
 */
export async function accessAwareFetch(
  input: string,
  init: RequestInit,
  credentialed: boolean,
  onExpired: () => Error,
): Promise<Response> {
  if (!credentialed || !accessGuarded()) return fetch(input, init);
  const res = await fetch(input, { ...init, ...accessFetchInit(true) });
  if (looksLikeAccessExpiry(res)) {
    reloadForAccess();
    throw onExpired();
  }
  noteApiReached();
  return res;
}
