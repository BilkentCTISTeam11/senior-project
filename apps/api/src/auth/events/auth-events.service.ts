import { Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service';
import { type AuthEventType, Prisma, Role } from '../../generated/prisma/client';
import { MailService } from '../../mail/mail.service';
import { PrismaService } from '../../prisma/prisma.service';
import { type ClientInfo, deviceKey, deviceLabel } from './client-info';
import { closeSessions, lockSessions } from './close-sessions';
import { REVOKE_ENDED, REVOKE_REMOTE } from './revoke-reasons';

/** MD6: sign-in records (and the coarse address on refresh tokens) are kept this long. */
export const AUTH_EVENTS_RETENTION_DAYS = 90;
const DAY_MS = 86_400_000;

export interface AuthEventInput {
  userId: string;
  type: AuthEventType;
  reason?: string;
  surface?: string;
  method?: string;
  client?: ClientInfo;
  sessionId?: string;
  actorId?: string;
}

export interface SessionView {
  id: string;
  current: boolean;
  device: string;
  surface: string | null;
  country: string | null;
  signedInAt: string | null;
  lastActiveAt: string;
}

export const sessionClosed = () => new UnauthorizedException({ code: 'SESSION_CLOSED', message: 'This session was closed. Sign in again.' });
export const sessionsOff = () => new NotFoundException({ code: 'SESSIONS_OFF', message: 'The session list is not switched on.' });

/** Where the account owner sees and closes their sessions (the link of the new-device mail). */
export function settingsPathFor(role: Role): string {
  if (role === Role.ADMIN) return '/admin/account';
  if (role === Role.VENDOR_USER) return '/vendor/settings';
  return '/settings';
}

/**
 * M3 (docs/architecture/mobile-admin-vendor-access.md O6): sign-in records, the new-device mail and the session list.
 * Everything here is inert while AUTH_EVENTS=off: no row is written, no mail is sent, the session routes answer 404.
 * A record is written next to the sign-in, never inside it: a failed write is logged and never fails or delays the sign-in.
 */
@Injectable()
export class AuthEventsService {
  private readonly log = new Logger(AuthEventsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly mail: MailService,
  ) {}

  get enabled(): boolean {
    return this.config.authEvents.enabled;
  }

  /** Writes one record; resolves even when the write fails. Callers on the hot path do not await it. */
  async record(input: AuthEventInput, db: Pick<Prisma.TransactionClient, 'authEvent'> = this.prisma): Promise<void> {
    if (!this.enabled) return;
    try {
      await db.authEvent.create({ data: this.row(input) });
    } catch (err) {
      this.log.warn(`auth event not recorded: ${(err as Error)?.name ?? 'error'}`);
    }
  }

  private row(input: AuthEventInput): Prisma.AuthEventUncheckedCreateInput {
    const label = input.client?.deviceLabel;
    return {
      userId: input.userId,
      type: input.type,
      reason: input.reason ?? null,
      surface: input.surface ?? null,
      method: input.method ?? null,
      deviceLabel: label ?? null,
      deviceKey: label ? deviceKey(input.userId, label) : null,
      ipPrefix: input.client?.ipPrefix ?? null,
      country: input.client?.country ?? null,
      sessionId: input.sessionId ?? null,
      actorId: input.actorId ?? null,
    };
  }

  /**
   * A successful sign-in (password, code, registration or invitation): the record, then the new-device check. The device is
   * new when the account signed in before (within the retention period) and neither an earlier record nor a live session
   * carries the same coarse label. The very first record of an account never mails, so switching the flag on is silent.
   */
  async signedIn(user: { id: string; email: string; role: Role }, input: Omit<AuthEventInput, 'userId' | 'type'>): Promise<void> {
    if (!this.enabled) return;
    try {
      const label = input.client?.deviceLabel ?? deviceLabel(undefined);
      const isNew = this.config.authEvents.newDeviceMail ? await this.isNewDevice(user.id, label, input.sessionId) : false;
      await this.record({ ...input, userId: user.id, type: 'SIGN_IN' });
      if (isNew) {
        const account = await this.prisma.user.findUnique({ where: { id: user.id }, select: { email: true, name: true, locale: true } });
        if (account) {
          await this.mail.sendNewDeviceSignIn(
            account.email,
            account.name,
            { at: new Date(), device: label, country: input.client?.country ?? null, settingsPath: settingsPathFor(user.role), role: user.role },
            account.locale,
          );
        }
      }
    } catch (err) {
      this.log.warn(`sign-in follow-up failed: ${(err as Error)?.name ?? 'error'}`);
    }
  }

  async isNewDevice(userId: string, label: string, currentSessionId?: string): Promise<boolean> {
    const since = new Date(Date.now() - AUTH_EVENTS_RETENTION_DAYS * DAY_MS);
    const prior = await this.prisma.authEvent.findMany({
      where: { userId, type: 'SIGN_IN', createdAt: { gte: since } },
      select: { deviceKey: true },
      distinct: ['deviceKey'],
      take: 200,
    });
    if (prior.length === 0) return false;
    const key = deviceKey(userId, label);
    if (prior.some((p) => p.deviceKey === key)) return false;
    const live = await this.prisma.refreshToken.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() }, ...(currentSessionId ? { NOT: { sessionId: currentSessionId } } : {}) },
      select: { userAgent: true },
      take: 200,
    });
    return !live.some((r) => deviceLabel(r.userAgent) === label);
  }

  // ───────────────────────── sessions ─────────────────────────

  /**
   * The account's sessions that are neither expired nor closed, newest sign-in first, each with its latest refresh-token row (two
   * tabs refreshing together leave two live rows of one session). A row from before M3 has no session id; its own id stands in.
   */
  private async openSessions(userId: string, db: Pick<Prisma.TransactionClient, 'refreshToken'>) {
    const rows = await db.refreshToken.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, sessionId: true, surface: true, country: true, userAgent: true, signedInAt: true, createdAt: true },
    });
    const sessions = new Map<string, (typeof rows)[number] & { since: Date }>();
    for (const row of rows) {
      const id = row.sessionId ?? row.id;
      if (!sessions.has(id)) sessions.set(id, { ...row, id, since: row.signedInAt ?? row.createdAt });
    }
    return [...sessions.values()].sort((a, b) => b.since.getTime() - a.since.getTime() || b.createdAt.getTime() - a.createdAt.getTime());
  }

  /** For the account itself and for an admin; at most 100 (reachable only without a limit), the asking session always among them. */
  async list(userId: string, currentSessionId?: string): Promise<SessionView[]> {
    if (!this.enabled) throw sessionsOff();
    const sessions = (await this.openSessions(userId, this.prisma)).filter((s, i) => i < 100 || s.id === currentSessionId);
    return sessions.map((s) => ({
      id: s.id,
      current: !!currentSessionId && s.id === currentSessionId,
      device: deviceLabel(s.userAgent),
      surface: s.surface,
      country: s.country,
      signedInAt: s.signedInAt?.toISOString() ?? null,
      lastActiveAt: s.createdAt.toISOString(),
    }));
  }

  /**
   * GENEL-12 (AUTH_MAX_SESSIONS): called for a sign-in only, in the transaction that wrote its row. Closes the longest unused sessions of
   * the same kind (phone app or web; a refresh is a use) until the limit holds, never `sessionId` itself, and returns their ids for {@link recordLimit}.
   * The lock makes sign-ins of one account wait for each other, so each one counts those before it; it is held to commit.
   */
  async closeOverLimit(tx: Prisma.TransactionClient, userId: string, sessionId: string, surface: string | undefined): Promise<string[]> {
    const limit = this.config.authEvents.maxSessions;
    if (!limit) return [];
    await lockSessions(tx, userId);
    const app = surface === 'app';
    const others = (await this.openSessions(userId, tx)).filter((s) => s.id !== sessionId && (s.surface === 'app') === app);
    others.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const over = others.slice(limit - 1).map((s) => s.id);
    if (over.length) await this.close(userId, { sessionId: over }, tx);
    return over;
  }

  /** After the sign-in committed: one SESSION_CLOSED record per session the limit closed. */
  async recordLimit(userId: string, sessionIds: readonly string[]): Promise<void> {
    for (const sessionId of sessionIds) await this.record({ userId, type: 'SESSION_CLOSED', reason: 'session_limit', sessionId });
  }

  /**
   * Closes sessions of `userId`: one or some (`sessionId`), or all but `keep`, or all ({@link closeSessions}). In the caller's
   * transaction, or in one of its own. Returns how many were closed. Scoped to the account: another account's session id closes nothing.
   * Live rows only, so the theft alarm keeps working for whoever holds a used-up token; a session alone is enough to get here.
   */
  async close(
    userId: string,
    target: { sessionId?: string | string[]; keep?: string },
    tx?: Prisma.TransactionClient,
  ): Promise<number> {
    const which = target.sessionId !== undefined ? { only: [target.sessionId].flat() } : target.keep ? { keep: target.keep } : 'all';
    return tx ? closeSessions(tx, userId, which) : this.prisma.$transaction((own) => closeSessions(own, userId, which));
  }

  /** Whether a session was closed remotely. JwtAuthGuard asks on every request, but only while AUTH_EVENTS=on. */
  async closedRemotely(sessionId: string): Promise<boolean> {
    const row = await this.prisma.refreshToken.findFirst({ where: { sessionId, revokeReason: REVOKE_REMOTE }, select: { id: true } });
    return row !== null;
  }

  /** For a refresh with a revoked token: the session had ended in an ordinary way, so this is no sign of theft. */
  async endedOrdinarily(row: { sessionId: string | null; revokeReason: string | null }): Promise<boolean> {
    return (row.revokeReason !== null && row.revokeReason !== REVOKE_ENDED) || (row.sessionId !== null && (await this.closedRemotely(row.sessionId)));
  }

  // ───────────────────────── retention ─────────────────────────

  /** MD6: records older than 90 days go; so does the coarse address kept on old refresh-token rows. Runs whatever the flag. */
  async purgeExpired(now = new Date()): Promise<{ events: number; tokens: number }> {
    const before = new Date(now.getTime() - AUTH_EVENTS_RETENTION_DAYS * DAY_MS);
    const events = await this.prisma.authEvent.deleteMany({ where: { createdAt: { lt: before } } });
    const tokens = await this.prisma.refreshToken.updateMany({
      where: { createdAt: { lt: before }, OR: [{ ipPrefix: { not: null } }, { country: { not: null } }] },
      data: { ipPrefix: null, country: null },
    });
    return { events: events.count, tokens: tokens.count };
  }
}
