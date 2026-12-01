import { type CanActivate, type ExecutionContext, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { type Request } from 'express';
import { IS_PUBLIC_KEY } from '../../common/decorators/public.decorator';
import { homeSurface, roleAllowedOn, strictRequestSurface, surfaceVerdict, wrongSurfaceError } from '../../common/surface';
import { AppConfigService } from '../../config/app-config.service';
import { PrismaService } from '../../prisma/prisma.service';
import { suspendedError, suspendedUntil } from '../account-status';
import { AuthEventsService } from '../events/auth-events.service';
import { type AccessTokenPayload, type AuthUser } from '../auth.types';

/**
 * Global bearer-token guard (FR-ACC-03). Public routes still get `req.user`
 * populated when a valid token is present, so guests and members share handlers.
 * The account is read on every authenticated request (A24, ?F): a suspension or deletion applies at once,
 * not when the access token expires.
 *
 * Subdomains P3a (SURFACE_ENFORCEMENT): the token's role must be allowed on the request's surface (common/surface.ts). On a public
 * route a wrong-surface token is a guest; elsewhere it is `403 WRONG_SURFACE`, except an admin token or a missing header, which
 * get the ordinary `401 TOKEN_INVALID` so the admin role is not revealed off the admin surface.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  private readonly log = new Logger(JwtAuthGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly config: AppConfigService,
    private readonly prisma: PrismaService,
    private readonly events: AuthEventsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const req = context.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    const token = extractBearer(req);

    if (!token) {
      if (isPublic) return true;
      throw new UnauthorizedException({ code: 'AUTH_REQUIRED', message: 'Sign in required.' });
    }

    let payload: AccessTokenPayload;
    try {
      payload = await this.jwt.verifyAsync<AccessTokenPayload>(token, {
        secret: this.config.jwt.accessSecret,
      });
      if (payload.typ !== 'access') throw new Error('wrong token type');
    } catch {
      if (isPublic) return true;
      throw new UnauthorizedException({ code: 'TOKEN_INVALID', message: 'Session expired. Sign in again.' });
    }

    const account = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: { deletedAt: true, status: true, suspendedUntil: true },
    });
    if (!account || account.deletedAt) {
      if (isPublic) return true;
      // M9-3D: a deleted account says so (only `deleted_at` does); an unknown id stays an ordinary expiry.
      if (account?.deletedAt) throw new UnauthorizedException({ code: 'ACCOUNT_DELETED', message: 'This account was deleted.' });
      throw new UnauthorizedException({ code: 'TOKEN_INVALID', message: 'Session expired. Sign in again.' });
    }
    const until = suspendedUntil(account);
    if (until !== undefined) {
      // Browsing stays open to a suspended person as a guest; anything that needs the account is refused.
      if (isPublic) return true;
      throw suspendedError(until);
    }
    // M3: a session closed from the session list (or by an admin) stops here at once, not when its access token expires.
    if (payload.sid && this.events.enabled && (await this.events.closedRemotely(payload.sid))) {
      if (isPublic) return true;
      throw new UnauthorizedException({ code: 'SESSION_CLOSED', message: 'This session was closed. Sign in again.' });
    }
    const rule = this.config.surfaceRule;
    const surface = strictRequestSurface(req);
    const verdict = surfaceVerdict(rule.mode, () => roleAllowedOn(payload.role, surface, rule));
    if (verdict === 'log') {
      this.log.warn({ route: `${req.method} ${req.route?.path ?? req.path}`, role: payload.role, surface: surface ?? 'none', userId: payload.sub }, 'surface rule would refuse this session');
    } else if (verdict === 'refuse') {
      if (isPublic) return true;
      // Same answers as at token issue: an admin token, or a request that did not come through Caddy, gets an ordinary expiry.
      if (payload.role === 'ADMIN' || surface === null) throw new UnauthorizedException({ code: 'TOKEN_INVALID', message: 'Session expired. Sign in again.' });
      throw wrongSurfaceError(homeSurface(payload.role));
    }
    req.user = {
      id: payload.sub,
      email: payload.email,
      role: payload.role,
      vendorId: payload.vendorId,
      vendorStatus: payload.vendorStatus,
      vendorRole: payload.vendorRole,
      amr: payload.amr,
      sat: payload.sat,
      sid: payload.sid,
    };
    return true;
  }
}

function extractBearer(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (!header) return undefined;
  const [scheme, value] = header.split(' ');
  return scheme?.toLowerCase() === 'bearer' && value ? value : undefined;
}
