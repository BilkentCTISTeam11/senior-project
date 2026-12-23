/**
 * Embed mode (M0-05): the editor running inside the mobile app — react-native-webview on a phone,
 * or an <iframe> on the Expo web build (QA only, URL has `host=app-web`).
 */
import { parseHostToWeb, type HostToWeb, type WebToHost } from './protocol';

declare global {
  interface Window {
    /** Injected by react-native-webview. */
    ReactNativeWebView?: { postMessage: (message: string) => void };
    /** Injected by the app before any page script runs (native only). */
    /** `stepUp`: M4, this app build answers `auth/stepUp` with its own prompt (older builds do not set it). */
    /** `shareImage`: GENEL-09, this app build takes a picture in parts (`image/begin`); older builds do not set it. */
    __KEYIF_HOST__?: { accessToken?: string | null; locale?: string; stepUp?: boolean; shareImage?: boolean };
    /** The native host delivers messages by calling this through injectJavaScript. */
    __keyifHostReceive?: (raw: unknown) => void;
  }
}

/** Expo web dev server port. Production iframe parents require VITE_EMBED_PARENT_ORIGINS. */
export const EXPO_WEB_PORT = 8081;

export function parentOriginsFor(development: boolean, pageUrl: string, configured: string): string[] {
  const explicit = configured.split(',').map((value) => value.trim()).filter((value) => {
    try {
      const parsed = new URL(value);
      return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.origin === value;
    } catch {
      return false;
    }
  });
  if (!development) return [...new Set(explicit)];
  const page = new URL(pageUrl);
  return [...new Set([...explicit, 'http://localhost:8081', `${page.protocol}//${page.hostname}:${EXPO_WEB_PORT}`])];
}

export function allowedParentOrigins(): string[] {
  return parentOriginsFor(import.meta.env.DEV, window.location.href, import.meta.env.VITE_EMBED_PARENT_ORIGINS ?? '');
}

let embedded = false;

export function trustedIframeEmbed(host: string | null, framed: boolean, trustedParentOrigin: string | null): boolean {
  return host === 'app-web' && framed && trustedParentOrigin !== null;
}

/** Once embedded, always embedded for this page (in-editor navigation may drop the query string). */
export function isEmbedded(): boolean {
  if (embedded || typeof window === 'undefined') return embedded;
  embedded = !!window.ReactNativeWebView || trustedIframeEmbed(
    new URLSearchParams(window.location.search).get('host'),
    window.self !== window.top,
    parentOrigin(),
  );
  return embedded;
}

/** Tests only. */
export function resetEmbedForTests(): void {
  embedded = false;
  handlers.clear();
  window.removeEventListener('message', onWindowMessage);
  delete window.__keyifHostReceive;
  installed = false;
}

export function allowedParentOrigin(ancestor: string | undefined, referrerUrl: string, allowed: readonly string[]): string | null {
  if (ancestor) return allowed.includes(ancestor) ? ancestor : null;
  try {
    const referrer = referrerUrl ? new URL(referrerUrl).origin : null;
    return referrer && allowed.includes(referrer) ? referrer : null;
  } catch {
    return null;
  }
}

function parentOrigin(): string | null {
  return allowedParentOrigin(window.location.ancestorOrigins?.[0], document.referrer, allowedParentOrigins());
}

export function postToHost(message: WebToHost): void {
  if (!isEmbedded()) return;
  if (window.ReactNativeWebView) {
    window.ReactNativeWebView.postMessage(JSON.stringify(message));
    return;
  }
  if (window.parent === window) return;
  const origin = parentOrigin();
  if (origin) window.parent.postMessage(message, origin);
  else if (import.meta.env.DEV) console.warn('[embed] no allowed parent origin; message dropped', message);
}

type Handler = (message: HostToWeb) => void;
const handlers = new Set<Handler>();
let installed = false;

function dispatch(raw: unknown): void {
  const message = parseHostToWeb(raw);
  if (!message) {
    if (import.meta.env.DEV) console.warn('[embed] ignored invalid host message', raw);
    return;
  }
  for (const handler of [...handlers]) handler(message);
}

/** Expo web iframe: postMessage from an allowed parent origin only. */
function onWindowMessage(event: MessageEvent): void {
  if (window.ReactNativeWebView || event.source !== window.parent || window.parent === window) return;
  if (!allowedParentOrigins().includes(event.origin)) return;
  dispatch(event.data);
}

function install(): void {
  if (installed) return;
  installed = true;
  // Native: the app calls window.__keyifHostReceive(msg) via injectJavaScript.
  window.__keyifHostReceive = dispatch;
  window.addEventListener('message', onWindowMessage);
}

export function onHostMessage(handler: Handler): () => void {
  install();
  handlers.add(handler);
  return () => {
    handlers.delete(handler);
  };
}
