/**
 * App side of the web-editor bridge (M0-05 spike). Pure helpers only; the screens and
 * useEditorBridge wire them to the WebView / iframe.
 */
import { COMPOSE_PARAM_MAX } from '@keyif/scene-schema';

export { parseHostToWeb, parseWebToHost, type HostToWeb, type WebToHost } from './protocol';

/** App destinations the web editor can ask for. */
export type PlannedAction = 'plans' | 'product' | 'vendor' | 'messageVendor';

export type NavTarget =
  | { kind: 'close' }
  | { kind: 'placeCompose'; productId: string; compose: string }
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
  if (pathname === '/rooms') {
    // MOD-4: "place the configured group". The draft itself is validated by the editor; only its size is checked here.
    const place = queryParam(query, 'place');
    const compose = queryParam(query, 'compose');
    if (isValidDesignId(place) && compose && compose.length <= COMPOSE_PARAM_MAX) {
      return { kind: 'placeCompose', productId: place, compose };
    }
  }
  // '/rooms' and everything else, including an invalid `/rooms?place&compose` nav (bad UUID, missing or over-long
  // compose), is `close`: the configure screen ignores it (it never pops the navigator), the editor closes as before.
  // Back to My Rooms.
  return { kind: 'close' };
}

export function isValidDesignId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export { originOf, isAllowedWebOrigin, webViewNavigation, createWebViewTrust, injectedBootstrap, hostMessageScript, type WebViewNavigation } from '../embed/bridge';

export type EditorLinkOptions = { panel?: string; focus?: string };
export function isValidEditorPanel(value: unknown): value is 'dimensions' | 'openings' | 'structures' {
  return value === 'dimensions' || value === 'openings' || value === 'structures';
}
export function editorLinkQuery(options: EditorLinkOptions): string {
  return `${isValidEditorPanel(options.panel) ? `&panel=${encodeURIComponent(options.panel)}` : ''}${isValidDesignId(options.focus) ? `&focus=${encodeURIComponent(options.focus)}` : ''}`;
}

/** CV2-16c2: only the literal `1` asks the editor for the default ceiling spots of a new room. */
export function isNewRoomFlag(value: unknown): boolean {
  return value === '1' || value === true;
}
/** CV2-16c2: the editor route query of a new room (`newRoom=1`, then a validated `place`), as the creation screens open it. */
export function newRoomEditorSearch(place: unknown, compose?: unknown): string {
  const query = placementQuery(place, compose);
  return `?newRoom=1${query ? `&${query}` : ''}`;
}

/** MOD-4: a draft is only forwarded together with a product to place, and only within the size cap. */
export function validCompose(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= COMPOSE_PARAM_MAX ? value : undefined;
}
/** `place=<uuid>[&compose=<enc>]` (no leading `&`), or '' without a valid place. */
export function placementAmp(place: unknown, compose?: unknown): string {
  const query = placementQuery(place, compose);
  return query ? `&${query}` : '';
}
export function placementQuery(place: unknown, compose?: unknown): string {
  if (!isValidDesignId(place)) return '';
  const draft = validCompose(compose);
  return `place=${place}${draft ? `&compose=${encodeURIComponent(draft)}` : ''}`;
}

export function editorUrl(
  webUrl: string,
  designId: string,
  options: { perf: boolean; appWeb?: boolean; place?: string; compose?: string; newRoom?: boolean } & EditorLinkOptions,
): string {
  const base = webUrl.replace(/\/+$/, '');
  const query = `perf=${options.perf ? 1 : 0}${options.appWeb ? '&host=app-web' : ''}${options.newRoom ? '&newRoom=1' : ''}${placementAmp(options.place, options.compose)}`;
  return `${base}/editor/${encodeURIComponent(designId)}?${query}${editorLinkQuery(options)}`;
}
