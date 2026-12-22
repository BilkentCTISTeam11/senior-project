import { ForbiddenException, HttpException, HttpStatus, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service';
import { PrismaService } from '../../prisma/prisma.service';
import { PerUserRateCounter } from '../../rate-limit/per-user-throttle';
import { type AuthUser } from '../auth.types';
import { AuthEventsService } from '../events/auth-events.service';
import { type ClientInfo } from '../events/client-info';
import { MfaService } from '../mfa/mfa.service';
import { verifyPassword } from '../password';

export type StepUpMode = 'off' | 'log' | 'enforce';
/** What the fresh check asks for. The server decides; a client's choice is never trusted. */
export type StepUpMethod = 'totp' | 'password';

/** How long a passed check (or a sign-in) counts as fresh. O5: "a factor check in the last few minutes". */
export const STEP_UP_WINDOW_SECONDS = 300;
const WINDOW_MS = STEP_UP_WINDOW_SECONDS * 1000;
/** Wrong passwords allowed per account in 15 minutes (wrong codes are counted by MfaService, shared with sign-in). */
export const STEP_UP_PASSWORD_ATTEMPTS = 10;
const PASSWORD_WINDOW_MS = 15 * 60_000;
/** Upper bound on remembered checks (one per session that passed in the last five minutes); the oldest go first. */
const MAX_ELEVATIONS = 10_000;

export const stepUpOff = () => new NotFoundException({ code: 'STEP_UP_OFF', message: 'Step-up checks are not switched on.' });

/**
 * M4 (docs/architecture/mobile-admin-vendor-access.md O5): a fresh check before risky actions (`@StepUp()` routes).
 *
 * A session is "fresh" for five minutes after it passed `/auth/step-up`, or after it signed in (a sign-in is a full check; for an
 * account that needs the sign-in code, only a sign-in with the code counts). The passed check is remembered in process, keyed by
 * the account and M3's session id (`sid`, stable through refresh rotation), so the access token does not change and every client
 * of that session (the app and its WebView panels) is fresh at once. One API replica, like the login backoff: a restart forgets
 * the checks and the next risky action asks again (fails closed).
 *
 * The check is the sign-in code (M2's TOTP, with its replay protection and attempt limits) when the account needs one
 * (`MfaService.required`), else the password.
 */
@Injectable()
export class StepUpService {
  private readonly log = new Logger(StepUpService.name);
  /** `${userId}:${sid}` → epoch ms until which the session counts as fresh. Insertion order = age (re-inserted on renewal). */
  private readonly elevations = new Map<string, number>();
  /** Tests move the clock. */
  now: () => number = Date.now;

  constructor(
    private readonly config: AppConfigService,
    private readonly prisma: PrismaService,
    private readonly mfa: MfaService,
    private readonly events: AuthEventsService,
    private readonly counter: PerUserRateCounter,
  ) {}

  get mode(): StepUpMode {
    return this.config.stepUp;
  }

  async methodFor(user: Pick<AuthUser, 'id' | 'role'>): Promise<StepUpMethod> {
    return (await this.mfa.required(user.id, user.role)) ? 'totp' : 'password';
  }

  /** Until when this session counts as fresh (epoch ms), or null. */
  async freshUntil(user: AuthUser): Promise<number | null> {
    const now = this.now();
    let until: number | null = null;
    if (user.sid) {
      const stored = this.elevations.get(key(user.id, user.sid));
      if (stored !== undefined && stored > now) until = stored;
    }
    if (user.sat) {
      const signedIn = user.sat * 1000 + WINDOW_MS;
      if (signedIn > now && signedIn > (until ?? 0)) {
        // A sign-in with the password alone is not fresh for an account whose check is the code.
        const counts = user.amr?.includes('otp') || (await this.methodFor(user)) === 'password';
        if (counts) until = signedIn;
      }
    }
    return until;
  }

  /**
   * POST /auth/step-up. Wrong codes and passwords answer 403 (never 401: clients refresh and retry or sign out on 401).
   * Returns until when the session is fresh.
   */
  async verify(user: AuthUser, input: { code?: string; password?: string }, client?: ClientInfo, surface?: string): Promise<number> {
    if (this.mode === 'off') throw stepUpOff();
    // A token from before M3 has no session id: a refresh adopts one (clients refresh on 401 and try again).
    if (!user.sid) throw new UnauthorizedException({ code: 'TOKEN_INVALID', message: 'Session expired. Sign in again.' });
    const method = await this.methodFor(user);
    const audit = { userId: user.id, sessionId: user.sid, client, surface };
    if (method === 'totp') {
      if (!input.code) throw codeInvalid();
      try {
        await this.mfa.verify(user.id, `stepup:${user.sid}`, { code: input.code });
      } catch (err) {
        if (err instanceof HttpException && err.getStatus() === HttpStatus.TOO_MANY_REQUESTS) throw err;
        void this.events.record({ ...audit, type: 'STEP_UP_FAILED', reason: 'mfa_code', method: 'otp' });
        throw codeInvalid();
      }
    } else {
      const accountKey = `stepup:pwd:${user.id}`;
      if (this.counter.isBlocked(accountKey, STEP_UP_PASSWORD_ATTEMPTS)) throw tooMany();
      const row = await this.prisma.user.findUnique({ where: { id: user.id }, select: { passwordHash: true } });
      const ok = !!row?.passwordHash && !!input.password && (await verifyPassword(row.passwordHash, input.password));
      if (!ok) {
        const hit = this.counter.hit(accountKey, STEP_UP_PASSWORD_ATTEMPTS, PASSWORD_WINDOW_MS);
        void this.events.record({ ...audit, type: 'STEP_UP_FAILED', reason: 'password', method: 'pwd' });
        if (!hit.allowed) throw tooMany();
        throw passwordInvalid();
      }
      this.counter.clear(accountKey);
    }
    const until = this.elevate(user.id, user.sid);
    void this.events.record({ ...audit, type: 'STEP_UP', method: method === 'totp' ? 'otp' : 'pwd' });
    return until;
  }

  /** STEP_UP=log: the request goes ahead; what enforce would have asked is recorded. Never fails the request. */
  wouldAsk(user: AuthUser, route: string, surface?: string): void {
    if (this.events.enabled) void this.events.record({ userId: user.id, type: 'STEP_UP_WOULD_ASK', reason: route, sessionId: user.sid, surface });
    else this.log.log({ userId: user.id, route }, 'step-up would have been asked (STEP_UP=log)');
  }

  required(method: StepUpMethod): ForbiddenException {
    return new ForbiddenException({
      code: 'STEP_UP_REQUIRED',
      message: method === 'totp' ? 'Enter the code from your authenticator app to continue.' : 'Enter your password to continue.',
      details: { method, windowSeconds: STEP_UP_WINDOW_SECONDS },
    });
  }

  private elevate(userId: string, sid: string): number {
    const now = this.now();
    const until = now + WINDOW_MS;
    const k = key(userId, sid);
    this.elevations.delete(k);
    this.elevations.set(k, until);
    // Expired entries are at the front (insertion order = age); drop them, then the oldest if still over the bound.
    for (const [old, at] of this.elevations) {
      if (at > now && this.elevations.size <= MAX_ELEVATIONS) break;
      this.elevations.delete(old);
    }
    return until;
  }

  /** Number of remembered checks (tests). */
  get size(): number {
    return this.elevations.size;
  }
}

const key = (userId: string, sid: string) => `${userId}:${sid}`;
const codeInvalid = () => new ForbiddenException({ code: 'STEP_UP_CODE_INVALID', message: 'That code is not right.' });
const passwordInvalid = () => new ForbiddenException({ code: 'STEP_UP_PASSWORD_INVALID', message: 'That password is not right.' });
const tooMany = () =>
  new HttpException({ code: 'STEP_UP_TOO_MANY_ATTEMPTS', message: 'Too many wrong attempts. Wait a few minutes and try again.' }, HttpStatus.TOO_MANY_REQUESTS);
