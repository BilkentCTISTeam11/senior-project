import { ForbiddenException } from '@nestjs/common';

/**
 * The experience a request came through (docs/architecture/subdomains-partner-admin.md 2.1, 3.2). Caddy sets
 * `X-Renoda-Surface` on every proxied request from its own host map and overwrites whatever the client sent
 * (infra/Caddyfile.tunnel); the API never derives the surface from `Host`.
 *
 * `all` is the legacy single-host behaviour: no surface rule applies. A missing or unknown header is `all`, so a request that
 * did not come through Caddy (local dev, tests without the header) keeps today's behaviour. Rules that GRANT something on a
 * surface (MFA enrollment on `admin`) therefore test for the exact value and never treat `all` as admin; rules that RESTRICT
 * (the phone toolbox on `app`) only apply on the exact value too, which is safe because only Caddy can produce it.
 *
 * The P3a role rule is the exception: it needs to tell an explicit `all` from a missing header, so it reads the header with
 * {@link strictSurfaceFromHeader} (missing or unknown = `null`, fail-closed under `SURFACE_ENFORCEMENT=enforce`).
 */
export const SURFACES = ['consumer', 'partner', 'admin', 'app', 'all'] as const;
export type Surface = (typeof SURFACES)[number];

export const SURFACE_HEADER = 'x-renoda-surface';

/**
 * The strict reading: a known value, or `null` for a missing or unknown header (the request did not come through Caddy's host
 * map). Only the role rule uses it; everything else uses {@link surfaceFromHeader}.
 */
export function strictSurfaceFromHeader(value: string | string[] | undefined): Surface | null {
  const raw = Array.isArray(value) ? value[0] : value;
  const v = raw?.trim().toLowerCase();
  return (SURFACES as readonly string[]).includes(v ?? '') ? (v as Surface) : null;
}

export function surfaceFromHeader(value: string | string[] | undefined): Surface {
  return strictSurfaceFromHeader(value) ?? 'all';
}

/** The surface of an Express-like request. */
export function requestSurface(req: { headers: Record<string, string | string[] | undefined> }): Surface {
  return surfaceFromHeader(req.headers[SURFACE_HEADER]);
}

/** The strict surface of an Express-like request (`null` = missing or unknown header). */
export function strictRequestSurface(req: { headers: Record<string, string | string[] | undefined> }): Surface | null {
  return strictSurfaceFromHeader(req.headers[SURFACE_HEADER]);
}

// ───────────────────────── P3a: which roles may hold a session on which surface ─────────────────────────

/**
 * `SURFACE_ENFORCEMENT` (section 3.2): `off` (default) does not evaluate the role rule at all (today's behaviour), `log` records a
 * violation and lets it through, `enforce` refuses it.
 */
export type SurfaceEnforcement = 'off' | 'log' | 'enforce';

/** The roles of table 2.1, as strings so this module does not depend on the generated Prisma client. */
export type SurfaceRole = 'END_USER' | 'VENDOR_USER' | 'ADMIN';

export interface SurfaceRuleOptions {
  /** `APP_SURFACE_ADMIN` (default true, kept true by D1): admins may hold a session on the phone (`app`). */
  appAdmin: boolean;
}

/**
 * Table 2.1: `END_USER` on `consumer` and `app`, `VENDOR_USER` on `partner` and `app`, `ADMIN` on `admin` and, while
 * `APP_SURFACE_ADMIN` is on (D1), `app`. Every role on `all`; no role on a missing or unknown surface (`null`).
 */
export function roleAllowedOn(role: string, surface: Surface | null, opts: SurfaceRuleOptions): boolean {
  switch (surface) {
    case 'all':
      return true;
    case 'consumer':
      return role === 'END_USER';
    case 'partner':
      return role === 'VENDOR_USER';
    case 'admin':
      return role === 'ADMIN';
    case 'app':
      return role === 'END_USER' || role === 'VENDOR_USER' || (role === 'ADMIN' && opts.appAdmin);
    default:
      return false;
  }
}

/** Where a role signs in on the web: `details.surface` of `WRONG_SURFACE`, so the page can link there. */
export function homeSurface(role: string): 'consumer' | 'partner' | 'admin' {
  if (role === 'VENDOR_USER') return 'partner';
  if (role === 'ADMIN') return 'admin';
  return 'consumer';
}

/** Section 3.2: endpoints that create an account or a session for a fixed role are bound to their surface (`all` passes). */
export type SurfaceEndpoint = 'register' | 'register-vendor' | 'vendor-invite' | 'admin-invite';

const ENDPOINT_SURFACES: Record<SurfaceEndpoint, readonly Surface[]> = {
  register: ['consumer', 'app', 'all'],
  'register-vendor': ['partner', 'app', 'all'],
  'vendor-invite': ['partner', 'app', 'all'],
  'admin-invite': ['admin', 'all'],
};

export function endpointAllowedOn(endpoint: SurfaceEndpoint, surface: Surface | null): boolean {
  return surface !== null && ENDPOINT_SURFACES[endpoint].includes(surface);
}

/**
 * The answer of a check under the switch: `allow` (rule holds, or `off`), `log` (broken, `log`: record and let through),
 * `refuse` (broken, `enforce`). Under `off` the rule is not evaluated, so nothing changes.
 */
export function surfaceVerdict(mode: SurfaceEnforcement, allowed: () => boolean): 'allow' | 'log' | 'refuse' {
  if (mode === 'off' || allowed()) return 'allow';
  return mode === 'log' ? 'log' : 'refuse';
}

/**
 * `403 WRONG_SURFACE`: this account (or this endpoint) belongs to another surface. `details.surface` is where it belongs
 * (`consumer`, `partner` or `admin`), so the page can say so and link there. Never used for an admin account on another
 * surface: that answer stays the caller's generic one, so neither the admin host nor the admin role is revealed.
 */
export function wrongSurfaceError(target: 'consumer' | 'partner' | 'admin'): ForbiddenException {
  return new ForbiddenException({
    code: 'WRONG_SURFACE',
    message: 'This account signs in on another site.',
    details: { surface: target },
  });
}

// ───────────────────────── P3b: CORS and the Origin of cookie requests, per surface ─────────────────────────

/**
 * Section 3.3: the CORS allow-list of a surface (applied under `SURFACE_ENFORCEMENT=enforce`, compared with under `log`). The
 * three browser surfaces are served same-origin through Caddy, so they need no CORS: `[]`. `app` and `all` keep `CORS_ORIGINS`
 * (the Expo web and localhost origins in development; `m.renoda.app` next to `renoda.app` today). A missing or unknown header
 * is the most restrictive case, as in P3a: `[]`.
 */
export function surfaceCorsOrigins(surface: Surface | null, corsOrigins: readonly string[]): string[] {
  return surface === 'app' || surface === 'all' ? [...corsOrigins] : [];
}

/** The `scheme://host[:port]` of an http(s) URL, or `null` for anything else (including the literal `null` Origin). */
export function normalizeOrigin(value: string | undefined | null): string | null {
  const v = value?.trim();
  if (!v || v === 'null') return null;
  try {
    const url = new URL(v);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null;
  } catch {
    return null;
  }
}

export interface SurfaceOrigins {
  /** WEB_PUBLIC_URL. */
  web: string;
  /** PARTNER_PUBLIC_URL (falls back to WEB_PUBLIC_URL). */
  partner: string;
  /** ADMIN_PUBLIC_URL (falls back to WEB_PUBLIC_URL). */
  admin: string;
  /** CORS_ORIGINS. */
  cors: readonly string[];
}

/**
 * Section 3.4: the origins a cookie refresh or logout may come from on a surface, i.e. that surface's public origin. The API has
 * no setting for the phone host (`MOBILE_HOST` is Caddy's), so `app` accepts CORS_ORIGINS (which lists `m.renoda.app`; drop
 * `renoda.app` from it at stage 2 and the consumer site can no longer reach the phone's session). `all` is the legacy shared
 * host and accepts WEB_PUBLIC_URL and CORS_ORIGINS, the origins trusted with credentials today. A missing or unknown surface
 * accepts none.
 */
export function surfaceExpectedOrigins(surface: Surface | null, o: SurfaceOrigins): string[] {
  let list: readonly string[];
  if (surface === 'consumer') list = [o.web];
  else if (surface === 'partner') list = [o.partner];
  else if (surface === 'admin') list = [o.admin];
  else if (surface === 'app') list = [...o.cors];
  else if (surface === 'all') list = [o.web, ...o.cors];
  else list = [];
  return [...new Set(list.map(normalizeOrigin).filter((v): v is string => v !== null))];
}

/**
 * Section 3.4: whether a request that authenticates with the refresh cookie came from a page of the surface itself. It passes
 * with an `Origin` equal to one of `expected`, or with `Sec-Fetch-Site: same-origin` (the fallback for a request without
 * `Origin`). A page cannot set `Sec-Fetch-Site`, and a browser sends `same-origin` only for a page on the very host Caddy mapped
 * to this surface, so it is also accepted when the configured public origin is not (yet) that host (stage 1: PARTNER_PUBLIC_URL
 * unset). Anything else is foreign: another origin (sibling subdomains included), `Origin: null`, or no header at all.
 */
export function cookieOriginAllowed(
  headers: { origin?: string | string[]; secFetchSite?: string | string[] },
  expected: readonly string[],
): boolean {
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  if (first(headers.secFetchSite)?.trim().toLowerCase() === 'same-origin') return true;
  const origin = normalizeOrigin(first(headers.origin));
  return origin !== null && expected.includes(origin);
}

/** `403 ORIGIN_REFUSED`: a cookie refresh or logout that did not come from this site's own page (section 3.4). */
export function originRefusedError(): ForbiddenException {
  return new ForbiddenException({ code: 'ORIGIN_REFUSED', message: 'This request must come from this site.' });
}
