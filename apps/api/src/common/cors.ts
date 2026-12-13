import { type INestApplication, Logger, type LoggerService } from '@nestjs/common';
import type { CorsOptions, CorsOptionsDelegate } from '@nestjs/common/interfaces/external/cors-options.interface';
import { type Request } from 'express';
import { type AppConfigService } from '../config/app-config.service';
import { redactUrl } from './redact-url';
import { strictRequestSurface, surfaceCorsOrigins, surfaceVerdict } from './surface';

/**
 * Subdomains P3b (docs/architecture/subdomains-partner-admin.md 3.3): the API's CORS options for one request, under
 * `SURFACE_ENFORCEMENT`.
 * - `off` (default): exactly today's options, `{ origin: CORS_ORIGINS, credentials: true }`, whatever the surface header says.
 * - `log`: the same options (the response does not change); a line is logged when a cross-origin request's origin is on
 *   today's list but not on its surface's list, i.e. when `enforce` would stop answering it.
 * - `enforce`: the surface's own list ({@link surfaceCorsOrigins}): none on consumer, partner and admin (same-origin through
 *   Caddy), CORS_ORIGINS on app and all, none without the header. An origin that is not listed gets no
 *   `Access-Control-Allow-Origin`, exactly as an unlisted origin does today.
 */
export function corsOptionsFor(
  req: Pick<Request, 'headers' | 'method' | 'originalUrl'>,
  config: Pick<AppConfigService, 'corsOrigins' | 'surfaceRule'>,
  log: Pick<LoggerService, 'warn'>,
): CorsOptions {
  const base = config.corsOrigins;
  const mode = config.surfaceRule.mode;
  if (mode === 'off') return { origin: base, credentials: true };
  const surface = strictRequestSurface(req);
  const allowed = surfaceCorsOrigins(surface, base);
  const origin = req.headers.origin;
  // A same-origin request needs no CORS (the browser ignores the headers), so it is not what `enforce` would break.
  const sameOrigin = req.headers['sec-fetch-site'] === 'same-origin';
  const verdict = surfaceVerdict(mode, () => sameOrigin || !origin || !base.includes(origin) || allowed.includes(origin));
  if (verdict === 'log') {
    log.warn({ origin, surface: surface ?? 'none', method: req.method, route: redactUrl(req.originalUrl) }, 'surface CORS rule would refuse this origin');
  }
  return { origin: mode === 'enforce' ? allowed : base, credentials: true };
}

/** Applies {@link corsOptionsFor} to every request (main.ts, and the e2e test app so preflights are tested for real). */
export function configureCors(app: INestApplication, config: AppConfigService, log: Pick<LoggerService, 'warn'> = new Logger('Cors')): void {
  const delegate: CorsOptionsDelegate<Request> = (req, cb) => cb(null, corsOptionsFor(req, config, log));
  app.enableCors(delegate);
}
