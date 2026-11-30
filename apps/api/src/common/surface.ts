/**
 * The experience a request came through (docs/architecture/subdomains-partner-admin.md 2.1, 3.2). Caddy sets
 * `X-Renoda-Surface` on every proxied request from its own host map and overwrites whatever the client sent
 * (infra/Caddyfile.tunnel); the API never derives the surface from `Host`.
 *
 * `all` is the legacy single-host behaviour: no surface rule applies. A missing or unknown header is `all`, so a request that
 * did not come through Caddy (local dev, tests without the header) keeps today's behaviour. Rules that GRANT something on a
 * surface (MFA enrollment on `admin`) therefore test for the exact value and never treat `all` as admin; rules that RESTRICT
 * (the phone toolbox on `app`) only apply on the exact value too, which is safe because only Caddy can produce it.
 */
export const SURFACES = ['consumer', 'partner', 'admin', 'app', 'all'] as const;
export type Surface = (typeof SURFACES)[number];

export const SURFACE_HEADER = 'x-renoda-surface';

export function surfaceFromHeader(value: string | string[] | undefined): Surface {
  const raw = Array.isArray(value) ? value[0] : value;
  const v = raw?.trim().toLowerCase();
  return (SURFACES as readonly string[]).includes(v ?? '') ? (v as Surface) : 'all';
}

/** The surface of an Express-like request. */
export function requestSurface(req: { headers: Record<string, string | string[] | undefined> }): Surface {
  return surfaceFromHeader(req.headers[SURFACE_HEADER]);
}
