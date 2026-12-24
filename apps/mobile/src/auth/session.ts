import { ApiError, type TokenPair } from '@keyif/api-client';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import { create } from 'zustand';
import { API_URL } from '../config';
import { queryClient } from '../api/queryClient';
import { tokenStorage } from './tokenStorage';
import { CLIENT_TIMEOUT_HEADER, fetchWithoutNativeCacheBuster } from '../api/nativeFetch';
import { bindDeviceKey, deviceMarker, deviceSignatureFor, forgetDeviceKey, loadDeviceMarker, retryPendingBind } from './deviceKey';

export interface Principal {
  id: string;
  email: string;
  role: 'END_USER' | 'VENDOR_USER' | 'ADMIN';
  vendorId?: string;
  vendorStatus?: string;
}

/** Six digits from the authenticator app, or one of the recovery codes. */
export type MfaAnswer = { code: string } | { recoveryCode: string };

interface SessionState {
  status: 'booting' | 'guest' | 'authenticated';
  accessToken: string | null;
  accessExpiresAt: number | null;
  principal: Principal | null;
  bootstrap: () => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  /** M2c (GENEL-18): the code after the password. Aborting `signal` means the person left: nobody is signed in then. */
  verifyMfa: (ticket: string, answer: MfaAnswer, signal: AbortSignal) => Promise<void>;
  /** `signal`: the person may leave while the tokens are being stored; no device key is made for that session then. */
  adoptTokens: (pair: TokenPair, signal?: AbortSignal) => Promise<void>;
  logout: () => Promise<void>;
  getValidAccessToken: () => Promise<string | null>;
  refresh: () => Promise<string | null>;
  onUnauthorized: () => Promise<void>;
}

const authUrl = (path: string) => `${API_URL.replace(/\/$/, '')}/auth/${path}`;
let refreshFlight: Promise<string | null> | null = null;
let bootstrapFlight: Promise<void> | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let logoutFlight: Promise<void> | null = null;
let loggingOut = false;
let loggingIn = false;
let expiredEmitted = false;
let transientRefreshFailure = false;
let latestRefreshToken: string | null = null;
let pendingPair: { pair: TokenPair; issuedAt: number } | null = null;
let retryStoredSession = false;
let lastAdoptedAt = 0;
/** `deleted`: the server said ACCOUNT_DELETED (the only signal that lets the phone wipe local data). */
export type SessionEndReason = 'expired' | 'suspended' | 'deleted';
const expiredListeners = new Set<(reason: SessionEndReason, ownerKey: string | null) => void>();
let sessionVersion = 0;
const installedKey = 'keyif.installed';

/** `ownerKey`: the account whose session ended, when it is known. */
export function onSessionExpired(listener: (reason: SessionEndReason, ownerKey: string | null) => void) {
  expiredListeners.add(listener);
  return () => { expiredListeners.delete(listener); };
}

/** The account a refresh token belongs to; at a cold start nothing else names it. */
function refreshTokenOwner(token: string): string | null {
  try {
    const claims = JSON.parse(atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown>;
    return typeof claims.sub === 'string' && claims.sub ? claims.sub : null;
  } catch {
    return null;
  }
}

function decodePrincipal(token: string): Principal {
  try {
    const payload = token.split('.')[1];
    if (!payload) throw new Error('Missing JWT payload');
    const claims = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown>;
    if (typeof claims.sub !== 'string' || typeof claims.email !== 'string' ||
      !['END_USER', 'VENDOR_USER', 'ADMIN'].includes(String(claims.role))) {
      throw new Error('Invalid JWT claims');
    }
    return {
      id: claims.sub,
      email: claims.email,
      role: claims.role as Principal['role'],
      ...(typeof claims.vendorId === 'string' ? { vendorId: claims.vendorId } : {}),
      ...(typeof claims.vendorStatus === 'string' ? { vendorStatus: claims.vendorStatus } : {}),
    };
  } catch {
    throw new ApiError(0, 'INVALID_TOKEN', 'Invalid access token');
  }
}

export async function postAuth<T>(path: string, body: object, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetchWithoutNativeCacheBuster(authUrl(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(options.timeoutMs ? { [CLIENT_TIMEOUT_HEADER]: String(options.timeoutMs) } : {}) },
      credentials: 'omit',
      cache: 'no-store',
      body: JSON.stringify(body),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch (error) {
    throw new ApiError(0, 'NETWORK_ERROR', error instanceof Error ? error.message : 'Network request failed');
  }
  if (response.ok) return (response.status === 204 ? undefined : await response.json()) as T;
  const bodyError: unknown = await response.json().catch(() => null);
  const detail = bodyError && typeof bodyError === 'object' ? bodyError as Record<string, unknown> : {};
  throw new ApiError(response.status, typeof detail.code === 'string' ? detail.code : `HTTP_${response.status}`,
    typeof detail.message === 'string' ? detail.message : response.statusText || `HTTP ${response.status}`, detail.details);
}

function cancelRefreshTimer() {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = null;
}

function scheduleRefresh(expiresAt: number) {
  cancelRefreshTimer();
  refreshTimer = setTimeout(() => {
    void useSession.getState().refresh().catch(() => {
      // Keep the token and retry when the app returns to the foreground or a request needs it.
    });
  }, Math.max(0, expiresAt - Date.now() - 60_000));
}

function setPair(pair: TokenPair, set: (state: Partial<SessionState>) => void, issuedAt = Date.now()) {
  const expiresAt = issuedAt + pair.expiresIn * 1000;
  const principal = decodePrincipal(pair.accessToken);
  const previous = useSession.getState().principal;
  if (previous && previous.id !== principal.id) queryClient.clear();
  sessionVersion += 1;
  expiredEmitted = false;
  transientRefreshFailure = false;
  retryStoredSession = false;
  set({ status: 'authenticated', accessToken: pair.accessToken, accessExpiresAt: expiresAt, principal });
  return expiresAt;
}

async function clearSession(emitExpired: boolean, set: (state: Partial<SessionState>) => void, reason: SessionEndReason = 'expired', ownerKey: string | null = null) {
  sessionVersion += 1;
  cancelRefreshTimer();
  latestRefreshToken = null;
  pendingPair = null;
  retryStoredSession = false;
  set({ status: 'guest', accessToken: null, accessExpiresAt: null, principal: null });
  queryClient.clear();
  // M5: the session's device key ends with it (a no-op without the native module).
  void forgetDeviceKey();
  if (emitExpired && !expiredEmitted) {
    expiredEmitted = true;
    expiredListeners.forEach((listener) => listener(reason, ownerKey));
  }
  try {
    await tokenStorage.clear();
    return null;
  } catch (error) {
    return error;
  }
}

async function readLatestToken() {
  if (latestRefreshToken) return latestRefreshToken;
  latestRefreshToken = await tokenStorage.get();
  return latestRefreshToken;
}

async function persistPending(set: (state: Partial<SessionState>) => void, schedule = true) {
  const pending = pendingPair;
  if (!pending) return;
  await tokenStorage.set(pending.pair.refreshToken);
  if (pendingPair === pending) {
    pendingPair = null;
    const expiresAt = setPair(pending.pair, set, pending.issuedAt);
    if (schedule) scheduleRefresh(expiresAt);
    return expiresAt;
  }
}

async function prepareFirstInstall() {
  if (await AsyncStorage.getItem(installedKey)) return;
  latestRefreshToken = null;
  pendingPair = null;
  await tokenStorage.clear();
  // M5: the iOS keychain survives a reinstall; a key from the previous install must not sign for a new one.
  await forgetDeviceKey();
  await AsyncStorage.setItem(installedKey, '1');
}

/** A code check may take longer than other requests: after 20 seconds the screen says so and goes on waiting. */
const MFA_TIMEOUT_MS = 60_000;

/** Nobody uses this session: it does not stay open on the server. Best effort. */
const closeOnServer = (pair: TokenPair) => { void postAuth<void>('logout', { refreshToken: pair.refreshToken }).catch(() => {}); };
const left = () => new ApiError(0, 'NETWORK_ERROR', 'Aborted');

/**
 * GENEL-18: the tokens of a code check are adopted completely or not at all. When the person leaves while they are being stored, or
 * the secure store refuses them, that session is closed and everything is as before the check: nothing is left that the next return
 * to the foreground would sign in (the code is used up, so the person starts from a new one either way).
 */
async function adoptUnlessLeft(pair: TokenPair, signal: AbortSignal): Promise<void> {
  // A refresh of the account that is signed in ends first: its old token is used up, and putting that one back would look like a theft.
  while (refreshFlight) await refreshFlight.catch(() => null);
  if (signal.aborted) {
    closeOnServer(pair);
    throw left();
  }
  const before = { token: latestRefreshToken, adoptedAt: lastAdoptedAt };
  const drop = () => { if (pendingPair?.pair === pair) pendingPair = null; };
  signal.addEventListener('abort', drop);
  try {
    await useSession.getState().adoptTokens(pair, signal);
    if (signal.aborted) throw left();
  } catch (error) {
    drop();
    if (useSession.getState().accessToken === pair.accessToken) await clearSession(false, useSession.setState);
    else if (latestRefreshToken === pair.refreshToken) { // else another sign-in has stored its own meanwhile
      latestRefreshToken = before.token;
      lastAdoptedAt = before.adoptedAt;
      await (before.token ? tokenStorage.set(before.token) : tokenStorage.clear()).catch(() => {});
    }
    closeOnServer(pair); // last: an app that is killed in between must not keep a closed session's token
    throw error;
  } finally {
    signal.removeEventListener('abort', drop);
  }
}

/** A sign-in: no refresh runs beside it, and the tokens it brings are adopted. */
async function signInWith(
  request: () => Promise<TokenPair>, adopt: (pair: TokenPair) => Promise<void> = (pair) => useSession.getState().adoptTokens(pair),
): Promise<void> {
  const get = useSession.getState;
  loggingIn = true;
  cancelRefreshTimer();
  try {
    if (refreshFlight) await refreshFlight.catch(() => null);
    const pair = await request();
    await adopt(pair);
  } finally {
    loggingIn = false;
    const expiry = get().accessExpiresAt;
    if (get().status === 'authenticated' && expiry && !refreshTimer) scheduleRefresh(expiry);
  }
}

export const useSession = create<SessionState>((set, get) => ({
  status: 'booting', accessToken: null, accessExpiresAt: null, principal: null,
  bootstrap: () => {
    if (get().status !== 'booting') return Promise.resolve();
    if (!bootstrapFlight) bootstrapFlight = (async () => {
      try {
        await prepareFirstInstall();
        await loadDeviceMarker();
        const stored = await readLatestToken();
        if (stored) await get().refresh();
        else set({ status: 'guest' });
      } catch (error) {
        // Offline launch should show the guest UI; keep the token for the next active state.
        retryStoredSession = !!latestRefreshToken;
        set({ status: 'guest', accessToken: null, accessExpiresAt: null, principal: null });
        throw error;
      }
    })().finally(() => { bootstrapFlight = null; });
    return bootstrapFlight;
  },
  login: (email, password) => signInWith(() => postAuth<TokenPair>('login', { email, password }).catch((error: unknown) => {
    // The password was right and a code is asked: the return from the authenticator app must not bring an older stored session back.
    if (error instanceof ApiError && error.code === 'MFA_REQUIRED') retryStoredSession = false;
    throw error;
  })),
  verifyMfa: (ticket, answer, signal) => signInWith(async () => {
    const pair = await postAuth<TokenPair>('mfa/verify', { ticket, ...answer }, { signal, timeoutMs: MFA_TIMEOUT_MS })
      // An answer that breaks off while it is read is as lost as one that never came.
      .catch((error: unknown) => { throw error instanceof ApiError ? error : new ApiError(0, 'NETWORK_ERROR', 'Unreadable answer'); });
    if (!signal.aborted) return pair;
    closeOnServer(pair); // the answer crossed the way out
    throw left();
  }, (pair) => adoptUnlessLeft(pair, signal)),
  adoptTokens: async (pair, signal) => {
    if (refreshFlight) await refreshFlight.catch(() => null);
    cancelRefreshTimer();
    latestRefreshToken = pair.refreshToken;
    pendingPair = { pair, issuedAt: Date.now() };
    // M5: set before the status flips, so the app lock sees this as a fresh sign-in.
    lastAdoptedAt = Date.now();
    const expiresAt = await persistPending(set, false);
    if (expiresAt !== undefined) scheduleRefresh(expiresAt);
    if (signal?.aborted) return;
    // M5: a new session binds a fresh device key (best effort, in the background; the same session keeps its key).
    void bindDeviceKey(pair.accessToken);
  },
  logout: () => {
    if (!logoutFlight) {
      loggingOut = true;
      cancelRefreshTimer();
      logoutFlight = (async () => {
        // A rotation in progress must finish before choosing the token to revoke.
        if (refreshFlight) await refreshFlight.catch(() => null);
        let requestError: unknown = null;
        try {
          const token = await readLatestToken();
          if (token) await postAuth<void>('logout', { refreshToken: token });
        } catch (error) {
          requestError = error;
        }
        const clearError = await clearSession(false, set);
        if (requestError) throw requestError;
        if (clearError) throw clearError;
      })().finally(() => { loggingOut = false; logoutFlight = null; });
    }
    return logoutFlight;
  },
  getValidAccessToken: async () => {
    if (loggingOut) return null;
    const state = get();
    if (state.status !== 'authenticated') return null;
    // A fresh token is usable even while login() is still finishing (queries start as soon as the
    // state flips to authenticated); only a refresh must wait for login to settle.
    if (state.accessToken && state.accessExpiresAt && state.accessExpiresAt - Date.now() >= 60_000) {
      transientRefreshFailure = false;
      return state.accessToken;
    }
    if (loggingIn) return null;
    return get().refresh();
  },
  refresh: () => {
    if (loggingOut) return refreshFlight ?? Promise.resolve(null);
    if (loggingIn) return refreshFlight ?? Promise.resolve(null);
    if (!refreshFlight) refreshFlight = (async () => {
      let version = sessionVersion;
      let ownerKey: string | null = null;
      try {
        const hadPending = !!pendingPair;
        await persistPending(set);
        const token = await readLatestToken();
        if (!token) {
          await clearSession(false, set);
          return null;
        }
        ownerKey = refreshTokenOwner(token);
        const state = get();
        if (hadPending && state.accessToken && state.accessExpiresAt && state.accessExpiresAt - Date.now() >= 60_000) {
          return state.accessToken;
        }
        version = sessionVersion;
        // M5: a bind that did not reach the server is retried while the access token works; a bound key signs the refresh.
        if (deviceMarker()?.state === 'pending') await retryPendingBind(state.accessToken);
        const signing = deviceSignatureFor(token);
        const deviceSignature = signing === undefined ? undefined : await signing;
        if (version !== sessionVersion) return null;
        const pair = await postAuth<TokenPair>('refresh', deviceSignature ? { refreshToken: token, deviceSignature } : { refreshToken: token });
        if (version !== sessionVersion) return null;
        // Rotation is destructive on the server: persist its replacement before exposing access.
        latestRefreshToken = pair.refreshToken;
        pendingPair = { pair, issuedAt: Date.now() };
        await persistPending(set);
        return pair.accessToken;
      } catch (error) {
        if (version !== sessionVersion) return null;
        if (error instanceof ApiError && error.statusCode === 403 && error.code === 'ACCOUNT_SUSPENDED') {
          await clearSession(!loggingOut, set, 'suspended');
          return null;
        }
        if (error instanceof ApiError && error.statusCode === 401) {
          await clearSession(!loggingOut, set, error.code === 'ACCOUNT_DELETED' ? 'deleted' : 'expired', ownerKey);
          return null;
        }
        transientRefreshFailure = true;
        throw error;
      }
    })().finally(() => { refreshFlight = null; });
    return refreshFlight;
  },
  onUnauthorized: async () => {
    // The shared client also calls this after a transient refresh failure.
    if (loggingOut || transientRefreshFailure || get().status !== 'authenticated') return;
    const token = await readLatestToken().catch(() => null);
    if (token) await postAuth<void>('logout', { refreshToken: token }).catch(() => {});
    await clearSession(true, set);
  },
}));

export function handleAppStateChange(state: string) {
  if (state !== 'active') return;
  const session = useSession.getState();
  if (session.status === 'authenticated' && session.accessExpiresAt &&
    session.accessExpiresAt - Date.now() < 120_000) {
    return session.refresh().then(() => {}).catch(() => {});
  } else if (session.status === 'booting') {
    return session.bootstrap().catch(() => {});
  } else if (session.status === 'guest' && retryStoredSession) {
    return session.refresh().then(() => {}).catch(() => {});
  } else if (pendingPair) {
    return persistPending(useSession.setState).catch(() => {});
  }
}

AppState.addEventListener('change', handleAppStateChange);

export const getSessionVersion = () => sessionVersion;
/** M5: when tokens from a sign-in, registration or password change were last adopted (the app lock skips a fresh sign-in). */
export const getLastAdoptedAt = () => lastAdoptedAt;

export async function signOutSuspended(version: number) {
  if (version !== sessionVersion || loggingOut || useSession.getState().status !== 'authenticated') return;
  // clearSession advances the version synchronously, so parallel failures sign out and emit once.
  await clearSession(true, useSession.setState, 'suspended');
}
