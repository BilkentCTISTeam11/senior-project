import { originOf, type WebViewNavigation } from '../embed/bridge';

export type PanelPrefix = '/vendor' | '/admin';
/** A WebView scope: a role panel, one saved home's 3D view (`/embed/home/:id`) or one building's read-only 3D view (`/embed/building/:id`, P3-8a R3-8). */
export type PanelScope = PanelPrefix | `/embed/home/${string}` | `/embed/building/${string}`;

// Explicitly reject ASCII controls before passing URLs to the native platform parser.
// eslint-disable-next-line no-control-regex
const UNSAFE_URL = /[\\\x00-\x1f\x7f]/;

export function isPanelPasswordPath(path: string): boolean {
  const pathname = path.split(/[?#]/)[0]!.replace(/\/+$/, '');
  try {
    const decoded = decodeURIComponent(pathname);
    return decoded === '/vendor/settings/password' || decoded === '/admin/account/password';
  } catch { return false; }
}

/** Document/message URLs can carry arbitrary queries and hashes. Entries stay strictly validated. */
export function isPanelLocation(path: string, prefix: PanelScope): boolean {
  const pathname = path.split(/[?#]/)[0]!;
  return !UNSAFE_URL.test(pathname) && !/[%](?:2e|2f|5c)|\/\/|\/(?:\.\.?)(?:\/|$)/i.test(pathname) &&
    (pathname === prefix || pathname.startsWith(`${prefix}/`)) && !isPanelPasswordPath(path);
}

/** Hermes-safe, intentionally narrow. Encoded separators/dots are rejected even in queries. */
export function isPanelPath(path: unknown, prefix: PanelPrefix): path is string {
  if (typeof path !== 'string' || isPanelPasswordPath(path) || (/[%](?:2e|2f|5c)|\/\//i.test(path) || UNSAFE_URL.test(path))) return false;
  return /^\/(vendor|admin)(\/[A-Za-z0-9_-]+)*\/?(\?[A-Za-z0-9_=&%-]*)?$/.test(path) &&
    (path.split('?')[0] === prefix || path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}?`));
}

const SCAN_PRODUCT_PATH = /^\/vendor\/products\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/[^?#]*)?$/i;

/** The product a vendor panel page belongs to (`/vendor/products/<uuid>` or anything below it), else null. Accepts a path or a full URL. */
export function scanProductIdFromPath(pathOrUrl: string): string | null {
  const path = /^https?:\/\//i.test(pathOrUrl) ? webPath(pathOrUrl) : pathOrUrl;
  const pathname = path.split(/[?#]/)[0]!.replace(/\/+$/, '');
  if (!isPanelLocation(pathname, '/vendor')) return null;
  return SCAN_PRODUCT_PATH.exec(pathname)?.[1]?.toLowerCase() ?? null;
}

function webPath(url: string): string {
  const authority = /^https?:\/\/[^/?#\s]+/i.exec(url)?.[0];
  return authority ? url.slice(authority.length) || '/' : '';
}

export function panelNavigation(url: string, isTopFrame: boolean | undefined, origin: string, prefix: PanelScope): WebViewNavigation {
  if (isTopFrame === false) {
    if (url === 'about:blank') return 'allow';
    return originOf(url) === origin && !UNSAFE_URL.test(url) ? 'allow' : 'block';
  }
  const destination = originOf(url);
  if (!destination || UNSAFE_URL.test(url)) return 'block';
  if (destination !== origin) return 'external';
  return isPanelLocation(webPath(url), prefix) ? 'allow' : 'block';
}

/** New windows have no special-scheme exemptions, including about:blank. */
export function panelOpenWindow(url: string, origin: string, prefix: PanelScope): WebViewNavigation {
  return panelNavigation(url, true, origin, prefix);
}

export function createPanelTrust(origin: string, prefix: PanelScope) {
  let mainUrl: string | null = null;
  const trusted = (url: string) => originOf(url) === origin && isPanelLocation(webPath(url), prefix);
  return {
    reset() { mainUrl = null; },
    loaded(url: string) { mainUrl = trusted(url) ? url : null; },
    navigation(url: string, isTopFrame?: boolean) {
      const decision = panelNavigation(url, isTopFrame, origin, prefix);
      return decision;
    },
    acceptMessage(url: string, isTopFrame?: boolean) {
      if (isTopFrame === false || originOf(url) !== origin) return false;
      // Android supplies only the sender origin. It needs a previously trusted main-frame load.
      if (/^https?:\/\/[^/?#\s]+\/?$/i.test(url)) return mainUrl !== null && trusted(mainUrl);
      if (!trusted(url)) return false;
      // RN WebView exposes the document URL, but cannot reliably identify every sub-frame sender.
      mainUrl = url;
      return true;
    },
    canSend() { return mainUrl !== null && trusted(mainUrl); },
  };
}

export function panelUrl(webUrl: string, path: string, appWeb = false) {
  return `${webUrl.replace(/\/+$/, '')}${path}${appWeb ? `${path.includes('?') ? '&' : '?'}host=app-web` : ''}`;
}

export const CLEAR_PANEL_STORAGE = "localStorage.removeItem('keyif.auth'); true;";

/** A single recovery attempt per opened panel prevents a session-end/reload loop. */
export function createPanelActions(options: {
  prefix: PanelScope;
  send: (message: { type: 'host/back' } | { type: 'auth/token'; accessToken: string }) => void;
  refresh: () => Promise<string | null>;
  signOut: () => Promise<void>;
  reload: () => void;
  close: () => void;
  openPassword: () => void;
}) {
  let recovering = false;
  let triedRecovery = false;
  let disposed = false;
  return {
    dispose() { disposed = true; },
    back() { options.send({ type: 'host/back' }); },
    async nav(path: string) {
      if (disposed) return;
      if (isPanelPasswordPath(path)) { options.openPassword(); return; }
      if (isPanelLocation(path, options.prefix)) return;
      if (path !== '/login') { options.close(); return; }
      if (recovering) return;
      if (triedRecovery) { await options.signOut(); return; }
      triedRecovery = true;
      recovering = true;
      try {
        const token = await options.refresh();
        if (disposed) return;
        if (token) { options.send({ type: 'auth/token', accessToken: token }); options.reload(); }
        else await options.signOut();
      } catch { if (!disposed) await options.signOut(); }
      finally { recovering = false; }
    },
  };
}

/**
 * react-native-webview on Android emits a load start from `doUpdateVisitedHistory` for SPA history changes, with
 * `loading: false` (the page is already complete) and no load end. Treat that as the same document.
 */
export function isSameDocumentHistoryUpdate(platform: string, event: { loading?: boolean }): boolean {
  return platform === 'android' && event.loading === false;
}
