/** Shared origin trust and native injection helpers for editor and role panels. */
import type { HostToWeb } from '../editor/protocol';

/** `scheme://host[:port]` of an absolute http(s) URL, lower-cased; null otherwise. */
export function originOf(url: string): string | null {
  const match = /^(https?):\/\/([^/?#\s]+)/i.exec(url);
  return match ? `${match[1]!.toLowerCase()}://${match[2]!.toLowerCase()}` : null;
}

export function isAllowedWebOrigin(url: string | null, allowedOrigin: string): boolean {
  return url !== null && originOf(url) === allowedOrigin;
}

export type WebViewNavigation = 'allow' | 'external' | 'block';

/** Only the editor origin may become the top-level document that owns the native bridge. */
export function webViewNavigation(url: string, isTopFrame: boolean | undefined, allowedOrigin: string): WebViewNavigation {
  if (isAllowedWebOrigin(url, allowedOrigin)) return 'allow';
  if (isTopFrame === false) {
    if (/^(about|blob|data):/i.test(url)) return 'allow';
    return 'block';
  }
  return originOf(url) ? 'external' : 'block';
}

/** Tracks the main document trusted by the native bridge across loads and navigation attempts. */
export function createWebViewTrust(allowedOrigin: string) {
  let lastKnownUrl: string | null = null;
  return {
    reset(): void { lastKnownUrl = null; },
    navigation(url: string, isTopFrame: boolean | undefined): WebViewNavigation {
      const decision = webViewNavigation(url, isTopFrame, allowedOrigin);
      if (isTopFrame !== false) lastKnownUrl = null;
      return decision;
    },
    loaded(url: string): void { lastKnownUrl = url; },
    acceptMessage(url: string): boolean {
      if (!isAllowedWebOrigin(url, allowedOrigin)) return false;
      lastKnownUrl = url;
      return true;
    },
    canSend(): boolean { return isAllowedWebOrigin(lastKnownUrl, allowedOrigin); },
  };
}

/** Guard every script at execution time as well as checking trust before injection. */
export function originGuardedScript(origin: string, script: string): string {
  return `if (location.origin === ${JSON.stringify(origin)}) { ${script} } true;`;
}

/**
 * Editor may pre-load a token; panels supply only locale and deliver auth on ready. `stepUp: true` (M4, panels) tells the page
 * that this build answers `auth/stepUp` with a native prompt; a page in an older build tells the person to update instead.
 * `shareImage: true` (GENEL-09, editor) says the same for `image/begin`.
 */
export function injectedBootstrap(host: { accessToken?: string; locale: string; stepUp?: boolean; shareImage?: boolean }, origin: string): string {
  return originGuardedScript(origin, `window.__KEYIF_HOST__ = ${JSON.stringify(host)};`);
}

export function hostMessageScript(message: HostToWeb, origin: string): string {
  return originGuardedScript(origin, `window.__keyifHostReceive && window.__keyifHostReceive(${JSON.stringify(message)});`);
}
