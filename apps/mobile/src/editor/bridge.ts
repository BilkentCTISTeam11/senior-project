/**
 * App side of the web-editor bridge (M0-05 spike). Pure helpers only; the screens and
 * useEditorBridge wire them to the WebView / iframe.
 */
import type { HostToWeb } from './protocol';

export { parseHostToWeb, parseWebToHost, type HostToWeb, type WebToHost } from './protocol';

/** App destinations the web editor can ask for. */
export type PlannedAction = 'plans' | 'product' | 'vendor' | 'messageVendor';

export type NavTarget =
  | { kind: 'close' }
  | { kind: 'route'; href: string; action: PlannedAction; param?: string };

/**
 * Until an action is listed here the editor closes and a toast names the planned action.
 * Plans handles placement-quota notices; messageVendor opens design inquiries.
 */
export const BUILT_ACTIONS: ReadonlySet<PlannedAction> = new Set<PlannedAction>(['plans', 'messageVendor']);

const SLUG = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/;

function queryParam(query: string, name: string): string | undefined {
  for (const pair of query.split('&')) {
    const [key, value = ''] = pair.split('=');
    if (key === name) {
      try {
        return decodeURIComponent(value.replace(/\+/g, ' '));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/** Maps a web path the editor tried to navigate to onto an app route. Unknown paths close the editor. */
export function mapWebPathToRoute(path: string, state?: unknown): NavTarget {
  const [rawPath = '', query = ''] = path.split('#')[0]!.split('?');
  const pathname = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath;
  if (pathname === '/plans') {
    const quota = queryParam(query, 'reason') === 'quota' || (state !== null && typeof state === 'object' && 'reason' in state && state.reason === 'quota');
    return { kind: 'route', href: quota ? '/plans?reason=quota' : '/plans', action: 'plans' };
  }
  const product = /^\/p\/([^/]+)$/.exec(pathname)?.[1];
  if (product && SLUG.test(product)) {
    return { kind: 'route', href: `/product/${product}`, action: 'product', param: product };
  }
  const vendor = /^\/v\/([^/]+)$/.exec(pathname)?.[1];
  if (vendor && SLUG.test(vendor)) {
    return { kind: 'route', href: `/vendor/${vendor}`, action: 'vendor', param: vendor };
  }
  if (pathname === '/messages/new') {
    const design = queryParam(query, 'design');
    if (isValidDesignId(design)) {
      return { kind: 'route', href: `/messages/new?design=${design}`, action: 'messageVendor', param: design };
    }
    // Use a fixed invalid route to show the not-found state without forwarding untrusted input.
    return { kind: 'route', href: '/messages/new?design=', action: 'messageVendor' };
  }
  // '/rooms' and everything else: back to My Rooms.
  return { kind: 'close' };
}

export function isValidDesignId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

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

export function editorUrl(
  webUrl: string,
  designId: string,
  options: { perf: boolean; appWeb?: boolean; place?: string },
): string {
  const base = webUrl.replace(/\/+$/, '');
  const query = `perf=${options.perf ? 1 : 0}${options.appWeb ? '&host=app-web' : ''}${isValidDesignId(options.place) ? `&place=${options.place}` : ''}`;
  return `${base}/editor/${encodeURIComponent(designId)}?${query}`;
}

/** Runs before any page script: the web side reads it in embed/bootstrap.ts. */
export function injectedBootstrap(host: { accessToken: string; locale: string }): string {
  return `window.__KEYIF_HOST__ = ${JSON.stringify(host)}; true;`;
}

/** Delivers a message into the page (react-native-webview injectJavaScript). */
export function hostMessageScript(message: HostToWeb): string {
  return `window.__keyifHostReceive && window.__keyifHostReceive(${JSON.stringify(message)}); true;`;
}
