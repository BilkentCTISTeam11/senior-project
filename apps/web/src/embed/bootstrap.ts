/**
 * Embed-mode startup, called from main.tsx before the first render. The app owns the session:
 * the web side only receives access tokens and never calls /auth/refresh itself.
 */
import { useAuthStore } from '../auth/auth.store';
import i18n from '../i18n';
import { isEmbedded, onHostMessage, postToHost } from './host';

let stepUpSupported = false;

/** M4: whether the app that hosts this page can ask for the fresh check (set from the injected bootstrap). */
export function hostSupportsStepUp(): boolean {
  return stepUpSupported;
}

export function bootstrapEmbed(): void {
  if (!isEmbedded()) return;
  // A token persisted by an earlier session (or by the normal web app on this origin) is never trusted.
  useAuthStore.getState().clear();
  const injected = window.__KEYIF_HOST__;
  stepUpSupported = injected?.stepUp === true;
  if (injected?.accessToken) useAuthStore.getState().setTokens({ accessToken: injected.accessToken });
  if (injected?.locale === 'tr' || injected?.locale === 'en') void i18n.changeLanguage(injected.locale);

  onHostMessage((message) => {
    if (message.type === 'auth/token') {
      if (message.accessToken) useAuthStore.getState().setTokens({ accessToken: message.accessToken });
      else useAuthStore.getState().clear();
    } else if (message.type === 'locale') {
      void i18n.changeLanguage(message.lng);
    } else if (message.type === 'error' && import.meta.env.DEV) {
      console.warn('[embed] host error:', message.message);
    }
  });
}

let refreshInFlight: Promise<boolean> | null = null;
let requestSeq = 0;

/**
 * Asks the host for a new access token (api/client.ts tryRefresh in embed mode). Resolves true once
 * an `auth/token` with a token arrives, false on `accessToken: null` or after the timeout.
 */
export function requestHostRefresh(timeoutMs = 10_000): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = new Promise<boolean>((resolve) => {
      let unsubscribe = (): void => {};
      const timer = setTimeout(() => finish(false), timeoutMs);
      function finish(ok: boolean): void {
        clearTimeout(timer);
        unsubscribe();
        refreshInFlight = null;
        resolve(ok);
      }
      // Registered after bootstrapEmbed's handler, so the store already holds the token when this runs.
      unsubscribe = onHostMessage((message) => {
        if (message.type === 'auth/token') finish(message.accessToken !== null);
      });
      postToHost({ type: 'auth/refresh', requestId: `r${++requestSeq}-${Date.now()}` });
    });
  }
  return refreshInFlight;
}

let stepUpSeq = 0;

/**
 * M4: asks the app for the fresh check (auth/stepUp.ts in embed mode). The app shows its own prompt, calls POST /auth/step-up
 * with its session and answers `auth/stepUpResult` with the same id (after a fresh `auth/token` when it passed). Resolves false
 * when cancelled, on failure or after the timeout (the person may take a while to open the authenticator app).
 */
export function requestHostStepUp(method: 'totp' | 'password', timeoutMs = 180_000): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const requestId = `s${++stepUpSeq}-${Date.now()}`;
    let unsubscribe = (): void => {};
    const timer = setTimeout(() => finish(false), timeoutMs);
    function finish(ok: boolean): void {
      clearTimeout(timer);
      unsubscribe();
      resolve(ok);
    }
    unsubscribe = onHostMessage((message) => {
      if (message.type === 'auth/stepUpResult' && message.requestId === requestId) finish(message.ok);
    });
    postToHost({ type: 'auth/stepUp', requestId, method });
  });
}

/** Tests only. */
export function setHostStepUpSupportForTests(value: boolean): void {
  stepUpSupported = value;
}
