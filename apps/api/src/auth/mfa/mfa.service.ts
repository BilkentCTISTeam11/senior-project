import { createHash, createHmac, randomBytes } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuditService } from '../../audit/audit.service';
import { type Surface } from '../../common/surface';
import { AppConfigService } from '../../config/app-config.service';
import { Role } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { PerUserRateCounter } from '../../rate-limit/per-user-throttle';
import { AuthEventsService, sessionClosed } from '../events/auth-events.service';
import { lockSessions, replaceSessions, sessionOver } from '../events/close-sessions';
import { openSecret, sealSecret } from './mfa-crypto';
import { base32Encode, matchTotp, newTotpSecret, otpauthUri } from './totp';

/** Authentication methods recorded in the tokens (`amr`, RFC 8176 names): password, one-time code. */
export type Amr = 'pwd' | 'otp';
export type MfaMode = 'off' | 'optional' | 'required';
export type TicketPurpose = 'login' | 'enroll';

/** The short-lived proof that the password was right, exchanged for tokens once the code is given (or set up). */
interface TicketPayload {
  sub: string;
  typ: 'mfa';
  purpose: TicketPurpose;
  /** Sign-in time (epoch seconds): the session that follows counts its cap (M1) from the password step. */
  sat: number;
  jti: string;
  /** GENEL-20: what the ticket was made from ({@link MfaService.fingerprint}): a new password or a code reset makes it worthless. */
  fp: string;
  /** Epoch milliseconds; compared with the last code reset. */
  at: number;
}

export const MFA_TICKET_TTL_SECONDS = 300;
export const RECOVERY_CODE_COUNT = 10;
/** Wrong codes allowed per ticket and per account before the attempts are refused for the rest of the window. */
export const TICKET_ATTEMPTS = 5;
export const ACCOUNT_ATTEMPTS = 10;
const TICKET_WINDOW_MS = MFA_TICKET_TTL_SECONDS * 1000;
const ACCOUNT_WINDOW_MS = 15 * 60_000;
const ISSUER = 'Renoda';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
/** The mark of an enrollment ticket that completed a set-up (GENEL-01). Its own key: clearing the attempt counters leaves it. */
const spentKey = (attemptKey: string) => `mfa:spent:${attemptKey}`;
/** Recovery codes are typed by hand: case, spaces and dashes do not matter. */
export const normalizeRecoveryCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

const tooMany = () =>
  new HttpException({ code: 'MFA_TOO_MANY_ATTEMPTS', message: 'Too many wrong codes. Wait a few minutes and sign in again.' }, HttpStatus.TOO_MANY_REQUESTS);
const wrongCode = () => new UnauthorizedException({ code: 'MFA_CODE_INVALID', message: 'That code is not right.' });
const alreadyEnabled = () => new ConflictException({ code: 'MFA_ALREADY_ENABLED', message: 'A sign-in code is already set up for this account.' });
/** The one answer to a ticket that is expired, spent or older than the account's password or code. */
export const ticketInvalid = () => new UnauthorizedException({ code: 'MFA_TICKET_INVALID', message: 'This sign-in step expired. Sign in again.' });

/**
 * M2 (docs/architecture/mobile-admin-vendor-access.md O2): the second factor. The rule lives where tokens are minted
 * (AuthService.issueTokens calls {@link gate}), so sign-in, refresh, invite acceptance and password change are all covered.
 * Mandatory for admins when MFA_ADMIN=required, on every surface; asked of a vendor who set one up when MFA_VENDOR=optional.
 * Admins set it up only on the admin surface (behind Access).
 */
@Injectable()
export class MfaService {
  private readonly log = new Logger(MfaService.name);
  /** When a code was last reset, for as long as a ticket from before lives. In process, like the spent tickets. */
  private readonly resets = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: AppConfigService,
    private readonly counter: PerUserRateCounter,
    private readonly audit: AuditService,
    private readonly events: AuthEventsService,
  ) {}

  modeFor(role: Role): MfaMode {
    const { admin, vendor } = this.config.mfa;
    if (role === Role.ADMIN) return admin;
    if (role === Role.VENDOR_USER) return vendor;
    return 'off';
  }

  async enrolled(userId: string): Promise<boolean> {
    const row = await this.prisma.userMfa.findUnique({ where: { userId }, select: { enabledAt: true } });
    return !!row?.enabledAt;
  }

  /** Whether a session of this account must carry `otp`. `off` never asks, even if a factor was set up earlier. */
  async required(userId: string, role: Role): Promise<boolean> {
    const mode = this.modeFor(role);
    if (mode === 'off') return false;
    return mode === 'required' || (await this.enrolled(userId));
  }

  /**
   * Called before any token is minted. `signin`: a password was just verified; an account that needs the factor gets a
   * ticket instead of tokens (401 MFA_REQUIRED), or, if it must set one up, an enrollment ticket on the admin surface (401
   * MFA_ENROLL_REQUIRED) and a refusal anywhere else for admins (403 MFA_ENROLL_ON_CONSOLE). `refresh` and `continue` (password
   * change): a session without `otp` that now needs it is refused with the caller's answer, so sessions from before the flag end.
   * `passwordHash`: the hash the password of this sign-in was checked against; the ticket holds only as long as it is the account's.
   */
  async gate(
    user: { id: string; role: Role },
    ctx: { flow: 'signin' | 'refresh' | 'continue'; amr: readonly Amr[]; surface: Surface; signedInAt: number; passwordHash?: string },
    refused: () => Error,
  ): Promise<void> {
    if (ctx.amr.includes('otp')) return;
    const mode = this.modeFor(user.role);
    if (mode === 'off') return;
    const enrolled = await this.enrolled(user.id);
    if (!enrolled && mode !== 'required') return;
    if (ctx.flow !== 'signin') throw refused();
    if (enrolled) {
      const ticket = await this.issueTicket(user.id, 'login', ctx.signedInAt, ctx.passwordHash);
      throw new UnauthorizedException({ code: 'MFA_REQUIRED', message: 'Enter the code from your authenticator app.', details: { ticket, methods: ['totp', 'recovery'] } });
    }
    if (!this.mayEnrollOn(user.role, ctx.surface)) {
      throw new ForbiddenException({ code: 'MFA_ENROLL_ON_CONSOLE', message: 'Set up your sign-in code on the admin console first.' });
    }
    const ticket = await this.issueTicket(user.id, 'enroll', ctx.signedInAt, ctx.passwordHash);
    throw new UnauthorizedException({ code: 'MFA_ENROLL_REQUIRED', message: 'Set up a sign-in code to continue.', details: { ticket } });
  }

  /** Admins set the factor up only on the admin surface (Caddy's ADMIN_HOST, behind Access); `all` is never the admin surface. */
  mayEnrollOn(role: Role, surface: Surface): boolean {
    if (role === Role.ADMIN) return surface === 'admin';
    return this.modeFor(role) !== 'off';
  }

  private async issueTicket(userId: string, purpose: TicketPurpose, signedInAt: number, passwordHash = ''): Promise<string> {
    const at = Date.now();
    const factor = await this.prisma.userMfa.findUnique({ where: { userId }, select: { secretEnc: true, enabledAt: true } });
    const payload: TicketPayload = { sub: userId, typ: 'mfa', purpose, sat: signedInAt, jti: randomBytes(12).toString('hex'), fp: this.fingerprint(purpose, passwordHash, factor), at };
    return this.jwt.signAsync(payload, { secret: this.config.jwt.accessSecret, expiresIn: MFA_TICKET_TTL_SECONDS });
  }

  /**
   * Keyed, so the ticket tells nothing about the stored hash. A ticket for the code also names the code that is on (its sealed secret is
   * new with every set-up); one for setting a code up cannot, the set-up itself changes it.
   */
  private fingerprint(purpose: TicketPurpose, passwordHash: string, factor: { secretEnc: string; enabledAt: Date | null } | null): string {
    const code = purpose === 'login' && factor?.enabledAt ? factor.secretEnc : '';
    return createHmac('sha256', this.config.jwt.accessSecret).update(`mfa-ticket\n${purpose}\n${passwordHash}\n${code}`).digest('base64url');
  }

  /**
   * An enrollment ticket that already completed a set-up is spent. While that factor is on the answer is MFA_ALREADY_ENABLED (the
   * answer to the confirm may have been lost, and the entry in the app is the right one); after a reset it is refused as expired.
   * GENEL-20: so is every ticket from before a new password or a code reset. Returns the password hash the ticket was compared with.
   */
  async readTicket(ticket: string, purpose: TicketPurpose): Promise<TicketPayload & { passwordHash: string }> {
    let payload: TicketPayload;
    try {
      payload = await this.jwt.verifyAsync<TicketPayload>(ticket, { secret: this.config.jwt.accessSecret });
      if (payload.typ !== 'mfa' || payload.purpose !== purpose || !payload.jti) throw new Error('wrong ticket');
    } catch {
      throw ticketInvalid();
    }
    const account = await this.prisma.user.findUnique({ where: { id: payload.sub }, select: { passwordHash: true, mfa: { select: { secretEnc: true, enabledAt: true } } } });
    if (!account || payload.fp !== this.fingerprint(purpose, account.passwordHash, account.mfa) || (this.resets.get(payload.sub) ?? -1) >= payload.at) throw ticketInvalid();
    if (purpose === 'enroll' && this.counter.isBlocked(spentKey(payload.jti), 1)) throw account.mfa?.enabledAt ? alreadyEnabled() : ticketInvalid();
    return { ...payload, passwordHash: account.passwordHash };
  }

  /**
   * Checks a code (or a recovery code) for an enrolled account. Attempts are counted per ticket and per account (wrong codes
   * only); once either limit is used up every attempt is refused until its window ends. A code is never accepted twice: the
   * accepted step must be newer than the stored one (atomic update). A recovery code is claimed atomically and only once.
   */
  async verify(userId: string, attemptKey: string, input: { code?: string; recoveryCode?: string }): Promise<'totp' | 'recovery'> {
    const ticketKey = `mfa:t:${attemptKey}`;
    const accountKey = `mfa:u:${userId}`;
    if (this.counter.isBlocked(ticketKey, TICKET_ATTEMPTS) || this.counter.isBlocked(accountKey, ACCOUNT_ATTEMPTS)) throw tooMany();
    const fail = (): never => {
      const t = this.counter.hit(ticketKey, TICKET_ATTEMPTS, TICKET_WINDOW_MS);
      const a = this.counter.hit(accountKey, ACCOUNT_ATTEMPTS, ACCOUNT_WINDOW_MS);
      this.log.warn({ userId }, 'wrong sign-in code');
      if (!t.allowed || !a.allowed) throw tooMany();
      throw wrongCode();
    };
    const row = await this.prisma.userMfa.findUnique({ where: { userId } });
    if (!row?.enabledAt) throw ticketInvalid();

    let method: 'totp' | 'recovery';
    if (input.recoveryCode) {
      const hash = sha256(normalizeRecoveryCode(input.recoveryCode));
      const claimed = await this.prisma.mfaRecoveryCode.updateMany({ where: { userId, codeHash: hash, usedAt: null }, data: { usedAt: new Date() } });
      if (claimed.count !== 1) fail();
      method = 'recovery';
    } else {
      const step = matchTotp(this.open(row), (input.code ?? '').trim(), Date.now());
      if (step === null) fail();
      const claimed = await this.prisma.userMfa.updateMany({
        where: { userId, enabledAt: { not: null }, OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: step! } }] },
        data: { lastUsedStep: step! },
      });
      if (claimed.count !== 1) fail(); // replayed (or an older) code
      method = 'totp';
    }
    this.counter.clear(ticketKey);
    this.counter.clear(accountKey);
    return method;
  }

  /**
   * After a reset: wrong codes typed before it must not hold up the new set-up, and tickets from before it are refused. In process, like the
   * counters.
   */
  afterReset(userId: string): void {
    const now = Date.now();
    for (const [id, at] of this.resets) if (at < now - TICKET_WINDOW_MS) this.resets.delete(id);
    this.resets.set(userId, now);
    this.counter.clear(`mfa:u:${userId}`);
    this.counter.clear(`mfa:t:session:${userId}`);
  }

  /**
   * Starts (or restarts) setting the factor up: a new secret, stored sealed and not yet enabled. Shown to the caller once.
   * GENEL-20: `proof` is the hash the password (or the ticket) was good for; when a new password was set since, nothing is written and `stale`
   * is the answer. Under the account's lock, so it cannot write back what a new password has just removed.
   */
  async startEnrollment(user: { id: string; email: string; role: Role }, surface: Surface, proof: { passwordHash: string; stale: () => Error }): Promise<{ secret: string; otpauthUri: string }> {
    this.assertMayEnroll(user.role, surface);
    const secret = newTotpSecret();
    const sealed = sealSecret(secret, user.id, this.currentKey());
    await this.prisma.$transaction(async (tx) => {
      await lockSessions(tx, user.id);
      const account = await tx.user.findUnique({ where: { id: user.id }, select: { passwordHash: true, mfa: { select: { enabledAt: true } } } });
      if (account?.passwordHash !== proof.passwordHash) throw proof.stale();
      if (account.mfa?.enabledAt) throw alreadyEnabled();
      await tx.userMfa.upsert({
        where: { userId: user.id },
        create: { userId: user.id, ...sealed },
        update: { ...sealed, enabledAt: null, lastUsedStep: null },
      });
    });
    return { secret: base32Encode(secret), otpauthUri: otpauthUri(secret, ISSUER, user.email) };
  }

  /**
   * Confirms the set-up with a first code: the factor is enabled, ten recovery codes replace any old ones, and every other
   * session of the account is closed (it was not signed in with the factor). Returns the recovery codes, shown once.
   * GENEL-12: the others are closed as `remote`, so a phone that refreshes its old session later is refused without the theft
   * alarm (which would close the new session). `currentSessionId`, the session doing the set-up, is revoked as `replaced`, which
   * raises no alarm either (the answer with the new tokens may get lost): its access
   * token must last until the answer with the new tokens is there, or a request running beside it would sign the person out.
   * GENEL-20: `user.passwordHash` is the one the ticket was good for, or the one at the start of this call. After a new password (which also
   * removes the started set-up), or when the session was closed meanwhile, nothing is switched on. Only live rows are marked: whoever holds
   * a stolen session must not silence the theft alarm with a set-up.
   */
  async confirmEnrollment(user: { id: string; role: Role; name?: string; passwordHash: string }, surface: Surface, attemptKey: string, code: string, currentSessionId?: string): Promise<string[]> {
    this.assertMayEnroll(user.role, surface);
    const ticketKey = `mfa:t:${attemptKey}`;
    const accountKey = `mfa:u:${user.id}`;
    if (this.counter.isBlocked(ticketKey, TICKET_ATTEMPTS) || this.counter.isBlocked(accountKey, ACCOUNT_ATTEMPTS)) throw tooMany();
    const row = await this.prisma.userMfa.findUnique({ where: { userId: user.id } });
    if (!row) throw new ConflictException({ code: 'MFA_ENROLL_NOT_STARTED', message: 'Start the set-up again.' });
    if (row.enabledAt) throw alreadyEnabled();
    const step = matchTotp(this.open(row), code.trim(), Date.now());
    if (step === null) {
      const t = this.counter.hit(ticketKey, TICKET_ATTEMPTS, TICKET_WINDOW_MS);
      const a = this.counter.hit(accountKey, ACCOUNT_ATTEMPTS, ACCOUNT_WINDOW_MS);
      if (!t.allowed || !a.allowed) throw tooMany();
      throw wrongCode();
    }
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => {
      const raw = base32Encode(randomBytes(7)).slice(0, 10);
      return `${raw.slice(0, 5)}-${raw.slice(5)}`;
    });
    await this.prisma.$transaction(async (tx) => {
      // First, as in `resetMfa`: the two write the same rows in a different order.
      await lockSessions(tx, user.id);
      const account = await tx.user.findUnique({ where: { id: user.id }, select: { passwordHash: true } });
      if (account?.passwordHash !== user.passwordHash) throw ticketInvalid();
      if (currentSessionId && (await sessionOver(tx, { sessionId: currentSessionId }))) throw sessionClosed();
      const claimed = await tx.userMfa.updateMany({ where: { userId: user.id, enabledAt: null, secretEnc: row.secretEnc }, data: { enabledAt: new Date(), lastUsedStep: step } });
      if (claimed.count !== 1) throw new ConflictException({ code: 'MFA_ENROLL_NOT_STARTED', message: 'Start the set-up again.' });
      await tx.mfaRecoveryCode.deleteMany({ where: { userId: user.id } });
      await tx.mfaRecoveryCode.createMany({ data: codes.map((c) => ({ userId: user.id, codeHash: sha256(normalizeRecoveryCode(c)) })) });
      await this.events.close(user.id, currentSessionId ? { keep: currentSessionId } : {}, tx);
      await replaceSessions(tx, user.id);
      if (user.role === Role.ADMIN) {
        await this.audit.record({ actorId: user.id, action: 'admin.mfa_enroll', targetType: 'admin', targetId: user.id, targetLabel: user.name ?? null }, tx);
      }
    });
    // Only now: a wrong code or a failed write leaves the ticket usable. In process, like the attempt counters (a session's key is never read back).
    this.counter.hit(spentKey(attemptKey), 1, TICKET_WINDOW_MS);
    this.counter.clear(ticketKey);
    this.counter.clear(accountKey);
    return codes;
  }

  async status(userId: string, role: Role): Promise<{ mode: MfaMode; enabled: boolean; required: boolean; recoveryCodesLeft: number }> {
    const [row, left] = await Promise.all([
      this.prisma.userMfa.findUnique({ where: { userId }, select: { enabledAt: true } }),
      this.prisma.mfaRecoveryCode.count({ where: { userId, usedAt: null } }),
    ]);
    const mode = this.modeFor(role);
    return { mode, enabled: !!row?.enabledAt, required: mode === 'required', recoveryCodesLeft: row?.enabledAt ? left : 0 };
  }

  private assertMayEnroll(role: Role, surface: Surface): void {
    if (this.modeFor(role) === 'off') throw new ForbiddenException({ code: 'MFA_DISABLED', message: 'Sign-in codes are not turned on.' });
    if (!this.mayEnrollOn(role, surface)) {
      throw new ForbiddenException({ code: 'MFA_ENROLL_ON_CONSOLE', message: 'Set up your sign-in code on the admin console first.' });
    }
  }

  private currentKey() {
    const key = this.config.mfa.keys.current;
    // The env schema requires the key while a flag is on; reaching here without one is a configuration error.
    if (!key) throw new Error('MFA_ENCRYPTION_KEY is not set');
    return key;
  }

  private open(row: { userId: string; secretEnc: string; keyId: string }): Buffer {
    const { current, previous } = this.config.mfa.keys;
    return openSecret(row.secretEnc, row.keyId, row.userId, [current, previous]);
  }
}
