/**
 * Embed-mode startup, called from main.tsx before the first render. The app owns the session:
 * the web side only receives access tokens and never calls /auth/refresh itself.
 */
import { useAuthStore } from '../auth/auth.store';
import i18n from '../i18n';
import { isEmbedded, onHostMessage, postToHost } from './host';

export function bootstrapEmbed(): void {
  if (!isEmbedded()) return;
  // A token persisted by an earlier session (or by the normal web app on this origin) is never trusted.
  useAuthStore.getState().clear();
  const injected = window.__KEYIF_HOST__;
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
