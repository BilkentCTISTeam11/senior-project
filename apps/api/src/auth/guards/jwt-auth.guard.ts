import { type CanActivate, type ExecutionContext, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { type Request } from 'express';
import { IS_PUBLIC_KEY } from '../../common/decorators/public.decorator';
import { demoVendorsBlocked, PANEL_DEMO_VENDOR_SLUGS } from '../../common/demo-vendors';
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
 *
 * S4-01 (amendment 2): in production a token of the panel demo store's team (common/demo-vendors.ts) is valid only on the
 * `partner` surface, whatever SURFACE_ENFORCEMENT says: elsewhere it is a guest on a public route and an ordinary
 * `401 TOKEN_INVALID` otherwise. The team is the token's vendor (by id) or its user (the store's owner or a member, for a
 * VENDOR_USER token without `vendorId`). The store's vendor and team user ids are read by slug and kept for
 * {@link PANEL_DEMO_IDS_TTL_MS}; an empty result for {@link PANEL_DEMO_IDS_NEGATIVE_TTL_MS}.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  private readonly log = new Logger(JwtAuthGuard.name);
  /**
   * Vendor ids of the panel demo store(s), resolved by slug, and the user ids of their owners and members (both empty while
   * no such store exists); `null` until first needed. Refreshed once `until` has passed.
   */
  private panelDemoIds: PanelDemoIds | null = null;
  /** The lookup in flight, shared by concurrent requests. */
  private panelDemoIdsLoading: Promise<PanelDemoIds> | null = null;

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
    const surface = strictRequestSurface(req);
    if (
      demoVendorsBlocked() &&
      surface !== 'partner' &&
      (payload.vendorId || payload.role === 'VENDOR_USER') &&
      (await this.isPanelDemoTeam(payload.sub, payload.vendorId))
    ) {
      if (isPublic) return true;
      throw new UnauthorizedException({ code: 'TOKEN_INVALID', message: 'Session expired. Sign in again.' });
    }
    const rule = this.config.surfaceRule;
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

  /**
   * True when the token's vendor is a panel demo store, or its user is that store's owner or a member (a VENDOR_USER token
   * minted without `vendorId`). A found store is kept for {@link PANEL_DEMO_IDS_TTL_MS}; an empty answer (no such store yet)
   * for {@link PANEL_DEMO_IDS_NEGATIVE_TTL_MS}, so a store seeded later is seen within a minute. Concurrent requests share one
   * in-flight lookup.
   */
  private async isPanelDemoTeam(userId: string, vendorId: string | undefined): Promise<boolean> {
    const cached = this.panelDemoIds && this.panelDemoIds.until > Date.now() ? this.panelDemoIds : await this.loadPanelDemoIds();
    return (vendorId !== undefined && cached.ids.has(vendorId)) || cached.userIds.has(userId);
  }

  private loadPanelDemoIds(): Promise<PanelDemoIds> {
    this.panelDemoIdsLoading ??= (async () => {
      try {
        const rows = await this.prisma.vendorProfile.findMany({
          where: { slug: { in: [...PANEL_DEMO_VENDOR_SLUGS] } },
          select: { id: true, userId: true, members: { select: { userId: true } } },
        });
        const loaded: PanelDemoIds = {
          ids: new Set(rows.map((r) => r.id)),
          userIds: new Set(rows.flatMap((r) => [r.userId, ...r.members.map((m) => m.userId)])),
          until: Date.now() + (rows.length ? PANEL_DEMO_IDS_TTL_MS : PANEL_DEMO_IDS_NEGATIVE_TTL_MS),
        };
        this.panelDemoIds = loaded;
        return loaded;
      } finally {
        this.panelDemoIdsLoading = null;
      }
    })();
    return this.panelDemoIdsLoading;
  }
}

type PanelDemoIds = { ids: ReadonlySet<string>; userIds: ReadonlySet<string>; until: number };

/** How long the panel demo store's vendor ids are cached (the slug never changes; a new store is seen within this time). */
export const PANEL_DEMO_IDS_TTL_MS = 5 * 60 * 1000;
/** How long an empty lookup (no panel demo store) is cached, so unseeded environments do not query on every request. */
export const PANEL_DEMO_IDS_NEGATIVE_TTL_MS = 60_000;

function extractBearer(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (!header) return undefined;
  const [scheme, value] = header.split(' ');
  return scheme?.toLowerCase() === 'bearer' && value ? value : undefined;
}
