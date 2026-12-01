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
