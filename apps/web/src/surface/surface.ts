/**
 * Which experience this web origin serves (docs/architecture/subdomains-partner-admin.md 2.1, 2.4; phase P1).
 *
 * One build serves every host. The host list is baked in at build time through `VITE_SURFACE_HOSTS`, for example
 * `partner=partner.renoda.app;admin=admin.renoda.app;app=m.renoda.app;consumer=renoda.app;default=consumer`.
 * Unset, empty or unreadable means `all` on every host: exactly the single-origin app as it was before the split.
 * A host that is not listed gets `default` (which itself falls back to `all`). The same host-to-surface map lives in
 * `infra/Caddyfile.tunnel` (`map {host} {renoda_surface}`); keep the two in step.
 *
 * This is presentation only. Caddy (by path) and the API (by role and surface) are the controls.
 */

/** The four split surfaces, plus `all` for the legacy, flag-off behaviour. */
export const SURFACES = ['consumer', 'partner', 'admin', 'app', 'all'] as const;
export type Surface = (typeof SURFACES)[number];

/** A surface that can be named as a host in the map (`all` is only ever a default). */
type HostSurface = Exclude<Surface, 'all'>;
const HOST_SURFACES: readonly HostSurface[] = ['consumer', 'partner', 'admin', 'app'];

export interface SurfaceConfig {
  /** Lower-case host name (no port) → its surface. */
  readonly hosts: ReadonlyMap<string, HostSurface>;
  /** The host of each surface, for links to another surface (first host listed for it). */
  readonly hostOf: Readonly<Partial<Record<HostSurface, string>>>;
  /** The surface of any host not in `hosts`. */
  readonly fallback: Surface;
}

/** Flag off: every host is `all`. */
export const LEGACY_SURFACE_CONFIG: SurfaceConfig = Object.freeze({ hosts: new Map(), hostOf: {}, fallback: 'all' });

function isSurface(value: string): value is Surface {
  return (SURFACES as readonly string[]).includes(value);
}

function normaliseHost(host: string): string {
  return host.trim().toLowerCase().replace(/\.$/, '');
}

/** A plain host name: labels of letters, digits and hyphens. No scheme, port, path or wildcard. */
const HOST_PATTERN = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/**
 * Reads `VITE_SURFACE_HOSTS`: `;`-separated `surface=host[,host...]` pairs plus an optional `default=<surface>`.
 * Anything it cannot read (an unknown key, a malformed host, a host listed twice) is ignored rather than guessed, so a
 * typo leaves that host on `default` instead of putting it on the wrong surface. No `default` means `all`.
 */
export function parseSurfaceHosts(raw: string | undefined | null): SurfaceConfig {
  if (!raw || !raw.trim()) return LEGACY_SURFACE_CONFIG;
  const hosts = new Map<string, HostSurface>();
  const hostOf: Partial<Record<HostSurface, string>> = {};
  const duplicates = new Set<string>();
  let fallback: Surface = 'all';
  for (const pair of raw.split(';')) {
    const at = pair.indexOf('=');
    if (at < 0) continue;
    const key = pair.slice(0, at).trim().toLowerCase();
    const value = pair.slice(at + 1).trim();
    if (key === 'default') {
      const surface = value.toLowerCase();
      if (isSurface(surface)) fallback = surface;
      continue;
    }
    if (!(HOST_SURFACES as readonly string[]).includes(key)) continue;
    const surface = key as HostSurface;
    for (const entry of value.split(',')) {
      const host = normaliseHost(entry);
      if (!HOST_PATTERN.test(host)) continue;
      if (hosts.has(host) && hosts.get(host) !== surface) duplicates.add(host);
      else hosts.set(host, surface);
    }
  }
  // A host claimed by two surfaces is ambiguous: neither wins, it gets the default.
  for (const host of duplicates) hosts.delete(host);
  for (const [host, surface] of hosts) hostOf[surface] ??= host;
  return { hosts, hostOf, fallback };
}

/** The surface a host serves. Ports are ignored (`partner.localhost:5173` is `partner.localhost`). */
export function resolveSurface(hostname: string, config: SurfaceConfig): Surface {
  const host = normaliseHost(hostname.replace(/:\d+$/, ''));
  return config.hosts.get(host) ?? config.fallback;
}

/** The build's map (`VITE_SURFACE_HOSTS`, unset in every build today). */
export function buildSurfaceConfig(): SurfaceConfig {
  return parseSurfaceHosts(import.meta.env.VITE_SURFACE_HOSTS as string | undefined);
}

/** The surface of the page that is running now. `all` outside a browser. */
export function currentSurface(config: SurfaceConfig = buildSurfaceConfig()): Surface {
  if (typeof window === 'undefined') return 'all';
  return resolveSurface(window.location.hostname, config);
}

/**
 * A link to `path` on `target`'s host. Returns `path` unchanged (an in-app link) when the split is off, when the page
 * is already on that surface (or on `all`/`app`, which serve every page as today), or when the map names no host for
 * `target`. Otherwise an absolute URL on the target host, same scheme and port as the current page.
 *
 * Not called anywhere in P1; P5/P6 route "Satıcı ol", logout targets and cross-surface links through it.
 */
export function surfaceUrl(
  target: HostSurface,
  path: string,
  config: SurfaceConfig = buildSurfaceConfig(),
  location: Pick<Location, 'hostname' | 'protocol' | 'port'> | undefined = typeof window === 'undefined' ? undefined : window.location,
): string {
  if (!location || config.hosts.size === 0) return path;
  const here = resolveSurface(location.hostname, config);
  if (here === target || here === 'all' || here === 'app') return path;
  const host = config.hostOf[target];
  if (!host) return path;
  const suffix = path.startsWith('/') ? path : `/${path}`;
  return `${location.protocol}//${host}${location.port ? `:${location.port}` : ''}${suffix}`;
}
