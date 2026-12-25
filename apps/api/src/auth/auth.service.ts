import { slugBase } from '@keyif/catalog-manifest/tr-fold';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { hashPassword, verifyPassword } from './password';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import { AppConfigService } from '../config/app-config.service';
import {
  type AdminRole,
  ConsentType,
  PlanAudience,
  Prisma,
  Role,
  UserTokenType,
  VendorInviteStatus,
  VendorMemberRole,
  VendorStatus,
} from '../generated/prisma/client';
import { MailService } from '../mail/mail.service';
import { assertMaySignIn } from './account-status';
import { demoVendorsBlocked, mayUseDemoGatedAccount } from '../common/demo-vendors';
import { isPlatformAccount } from '../config-lines/platform-owner';
import { emailReserved, isReservedEmail, RESERVED_VENDOR_SLUGS } from '../common/reserved-identity';
import { SettingsService } from '../settings/settings.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  type AccessTokenPayload,
  type AuthUser,
  type RefreshTokenPayload,
  type TokenPair,
} from './auth.types';
import { type LoginDto, type RegisterUserDto, type RegisterVendorDto } from './dto/auth.dto';
import {
  endpointAllowedOn,
  homeSurface,
  roleAllowedOn,
  type Surface,
  type SurfaceEndpoint,
  surfaceVerdict,
  wrongSurfaceError,
} from '../common/surface';
import { MfaNoticesService } from './mfa/mfa-notices.service';
import { dropStartedSetUp } from './mfa/mfa-reset';
import { type Amr, MfaService, ticketInvalid } from './mfa/mfa.service';
import { AuthEventsService, sessionClosed } from './events/auth-events.service';
import { type ClientInfo } from './events/client-info';
import { closeAllSessions, closeSessions, endAllSessions, lockSessions, PATIENT_TX, replaceSessions, sessionOver, signOutSession } from './events/close-sessions';
import { LoginBackoff } from './events/login-backoff';
import { DeviceService } from './device/device.service';

/**
 * Where and when the session being minted started. M1: `signedInAt` (epoch seconds) is copied forward through rotation.
 * M2: `amr` is how the session was authenticated (`pwd`, plus `otp` once the code was given), also copied forward.
 */
export interface MintContext {
  surface?: Surface;
  /**
   * Subdomains P3a: the strict surface for the role rule (`null` or unset = missing or unknown header, which allows no session
   * under SURFACE_ENFORCEMENT=enforce). `surface` above keeps M1's reading (missing = `all`) for everything else.
   */
  strictSurface?: Surface | null;
  signedInAt?: number;
  amr?: readonly Amr[];
  /** M3: the client (coarse address, country, device label) for the sign-in record and the session list. */
  client?: ClientInfo;
  /** M3: the session being continued (rotation, password change); a sign-in starts a new one. */
  sessionId?: string;
}

interface IssueContext extends MintContext {
  /** `signin`: a password was just verified; `refresh`: rotation; `continue`: a signed-in session changes its password. */
  flow?: 'signin' | 'refresh' | 'continue';
  /**
   * GENEL-20, for every sign-in: the hash the password was checked against (or was set to). When it is no longer the account's at the
   * moment the session is written, `stale` is the answer (default: the caller's refusal).
   */
  proof?: { passwordHash: string; stale?: () => Error };
  /** GENEL-20: the session that a set-up of the code continues; the new one is refused when it was closed meanwhile. */
  follows?: string;
  /** GENEL-20: what belongs to the new session in one step (the old token used up, the password changed), under the account's lock. */
  before?: (tx: Prisma.TransactionClient) => Promise<void>;
  /** The refresh token being rotated. */
  tokenId?: string;
}

const EMAIL_VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;
const INVALID_LINK = { code: 'TOKEN_INVALID', message: 'This link is invalid or has expired.' };

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

const passwordIncorrect = () => new BadRequestException({ code: 'PASSWORD_INCORRECT', message: 'Current password is incorrect.' });

/** The "no such row" answer of `findUniqueOrThrow` (Prisma P2025), or a Nest 404. */
function isNotFound(err: unknown): boolean {
  return (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025') || err instanceof NotFoundException;
}

/** M3: 429 while the per-account wait runs; the body says how long (`details.retryAfterSeconds`). */
function loginDelayed(waitMs: number): HttpException {
  const retryAfterSeconds = Math.max(1, Math.ceil(waitMs / 1000));
  return new HttpException(
    { code: 'LOGIN_DELAYED', message: 'Too many wrong passwords. Wait a little and try again.', details: { retryAfterSeconds } },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

function ttlToSeconds(ttl: string): number {
  const m = /^(\d+)([smhd])$/.exec(ttl);
  if (!m) throw new Error(`Invalid TTL "${ttl}"`);
  const n = Number(m[1]);
  return { s: n, m: n * 60, h: n * 3600, d: n * 86400 }[m[2] as 's' | 'm' | 'h' | 'd'];
}

/** CV2-17 D4: new vendor slugs use the shared Turkish fold (existing vendor slugs are never rewritten). */
function slugify(input: string): string {
  return slugBase(input, 60);
}

@Injectable()
export class AuthService {
  private readonly log = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: AppConfigService,
    private readonly mail: MailService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly mfa: MfaService,
    private readonly events: AuthEventsService,
    private readonly backoff: LoginBackoff,
    private readonly devices: DeviceService,
    private readonly mfaNotices: MfaNoticesService,
  ) {}

  // ───────────────────────── registration ─────────────────────────

  /** FR-ACC-01: end-user account, immediately active, verification e-mail sent. */
  async registerUser(dto: RegisterUserDto, userAgent?: string, ctx: MintContext = {}): Promise<TokenPair> {
    this.assertEndpointSurface('register', ctx);
    const email = dto.email.toLowerCase().trim();
    await this.assertEmailFree(email);
    const passwordHash = await hashPassword(dto.password);
    const plan = await this.defaultPlan(PlanAudience.END_USER);

    const user = await this.prisma.user.create({
      data: {
        email,
        passwordHash,
        name: dto.name.trim(),
        role: Role.END_USER,
        locale: await this.settings.get('locale.default'),
        // AI-12 F5: a new account has no receipts yet, so this month's remaining is the plan's full monthly allowance.
        subscriptions: { create: { planId: plan.id } },
        consents: {
          create: [
            { type: ConsentType.PRIVACY },
            ...(dto.marketingConsent ? [{ type: ConsentType.MARKETING }] : []),
          ],
        },
      },
    });

    await this.issueEmailVerification(user.id, user.email, user.name, user.role, user.locale);
    return this.issueTokens(await this.principal(user.id), userAgent, undefined, { ...ctx, proof: { passwordHash } });
  }

  /** FR-ACC-02: vendor application; account usable but vendor profile stays PENDING until FR-ADM-01. */
  async registerVendor(dto: RegisterVendorDto, userAgent?: string, ctx: MintContext = {}): Promise<TokenPair> {
    this.assertEndpointSurface('register-vendor', ctx);
    const email = dto.email.toLowerCase().trim();
    await this.assertEmailFree(email);
    const passwordHash = await hashPassword(dto.password);
    const plan = await this.defaultPlan(PlanAudience.VENDOR);
    const slug = await this.uniqueVendorSlug(dto.companyName);

    const user = await this.prisma.user.create({
      data: {
        email,
        passwordHash,
        name: dto.name.trim(),
        role: Role.VENDOR_USER,
        locale: await this.settings.get('locale.default'),
        consents: { create: [{ type: ConsentType.PRIVACY }] },
        vendorProfile: {
          create: {
            companyName: dto.companyName.trim(),
            slug,
            taxId: dto.taxId,
            description: dto.description?.trim(),
            contactPhone: dto.contactPhone?.trim(),
            contactEmail: email,
            websiteUrl: dto.websiteUrl?.trim(),
            status: VendorStatus.PENDING,
            planId: plan.id,
            locations: {
              create: {
                name: dto.location.name.trim(),
                address: dto.location.address.trim(),
                city: dto.location.city.trim(),
                district: dto.location.district?.trim(),
                latitude: dto.location.latitude,
                longitude: dto.location.longitude,
              },
            },
          },
        },
      },
      include: { vendorProfile: { select: { id: true } } },
    });

    await this.prisma.vendorMember.create({
      data: { vendorId: user.vendorProfile!.id, userId: user.id, role: VendorMemberRole.OWNER },
    });
    await this.issueEmailVerification(user.id, user.email, user.name, user.role, user.locale);
    void this.mail.sendVendorApplicationReceived(email, dto.companyName);
    if ((await this.settings.get('notify.newVendorApplication')) === 'email') {
      void this.mail.sendVendorApplicationToAdmin(dto.companyName, email);
    }
    return this.issueTokens(await this.principal(user.id), userAgent, undefined, { ...ctx, proof: { passwordHash } });
  }

  // ───────────────────────── vendor team invites (V19) ─────────────────────────

  /** What the invite page shows before the colleague sets a password; never reveals more than the invite itself. */
  async vendorInviteInfo(
    rawToken: string,
    ctx: MintContext = {},
  ): Promise<{ email: string; name: string; companyName: string; jobTitle: string | null; existingAccount: boolean }> {
    this.assertEndpointSurface('vendor-invite', ctx);
    const invite = await this.findOpenInvite(rawToken);
    const existing = await this.prisma.user.findUnique({ where: { email: invite.email }, select: { id: true } });
    return {
      email: invite.email,
      name: invite.name,
      companyName: invite.vendor.companyName,
      jobTitle: invite.jobTitle,
      // A colleague who was removed from a team keeps their account; they join again with their current password.
      existingAccount: existing !== null,
    };
  }

  /**
   * Accepting creates the colleague's account (e-mail is verified by the invite itself) and joins the vendor team.
   * When the address already belongs to a vendor account that has no team any more (the person was removed), that
   * account joins instead: the password has to be the account's own, so an invitation cannot take over an account.
   */
  async acceptVendorInvite(rawToken: string, password: string, userAgent?: string, ctx: MintContext = {}): Promise<TokenPair> {
    this.assertEndpointSurface('vendor-invite', ctx);
    const invite = await this.findOpenInvite(rawToken);
    const existing = await this.prisma.user.findUnique({
      where: { email: invite.email },
      include: { vendorMembership: { select: { id: true } } },
    });
    if (existing) return this.rejoinVendorTeam(invite, existing, password, userAgent, ctx);
    const passwordHash = await hashPassword(password);
    const user = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.vendorInvite.updateMany({
        where: { id: invite.id, status: VendorInviteStatus.PENDING },
        data: { status: VendorInviteStatus.ACCEPTED, acceptedAt: new Date() },
      });
      if (claimed.count !== 1) throw new BadRequestException(INVALID_LINK);
      const created = await tx.user.create({
        data: {
          email: invite.email,
          passwordHash,
          name: invite.name,
          role: Role.VENDOR_USER,
          emailVerified: true,
          consents: { create: [{ type: ConsentType.PRIVACY }] },
        },
      });
      await tx.vendorMember.create({
        data: { vendorId: invite.vendorId, userId: created.id, role: VendorMemberRole.MEMBER, jobTitle: invite.jobTitle },
      });
      return created;
    });
    return this.issueTokens(await this.principal(user.id), userAgent, undefined, { ...ctx, proof: { passwordHash } });
  }

  private async rejoinVendorTeam(
    invite: { id: string; vendorId: string; jobTitle: string | null },
    user: { id: string; role: Role; passwordHash: string; deletedAt: Date | null; vendorMembership: { id: string } | null },
    password: string,
    userAgent?: string,
    ctx: MintContext = {},
  ): Promise<TokenPair> {
    if (user.role !== Role.VENDOR_USER || user.deletedAt || user.vendorMembership) {
      throw new ConflictException({ code: 'EMAIL_TAKEN', message: 'An account with this e-mail already exists.' });
    }
    if (!(await verifyPassword(user.passwordHash, password))) {
      throw new UnauthorizedException({ code: 'INVITE_PASSWORD_WRONG', message: 'That is not the password of this account.' });
    }
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.vendorInvite.updateMany({
        where: { id: invite.id, status: VendorInviteStatus.PENDING },
        data: { status: VendorInviteStatus.ACCEPTED, acceptedAt: new Date() },
      });
      if (claimed.count !== 1) throw new BadRequestException(INVALID_LINK);
      await tx.vendorMember.create({
        data: { vendorId: invite.vendorId, userId: user.id, role: VendorMemberRole.MEMBER, jobTitle: invite.jobTitle },
      });
    });
    return this.issueTokens(await this.principal(user.id), userAgent, undefined, { ...ctx, proof: { passwordHash: user.passwordHash } });
  }

  private async findOpenInvite(rawToken: string) {
    const invite = await this.prisma.vendorInvite.findUnique({
      where: { tokenHash: sha256(rawToken) },
      include: { vendor: { select: { companyName: true } } },
    });
    if (!invite || invite.status !== VendorInviteStatus.PENDING || invite.expiresAt < new Date() || isReservedEmail(invite.email)) {
      throw new BadRequestException(INVALID_LINK);
    }
    return invite;
  }

  // ───────────────────────── admin team invites (A14) ─────────────────────────

  async adminInviteInfo(rawToken: string, ctx: MintContext = {}): Promise<{ email: string; name: string; role: AdminRole }> {
    this.assertEndpointSurface('admin-invite', ctx);
    const invite = await this.findOpenAdminInvite(rawToken);
    return { email: invite.email, name: invite.name, role: invite.role };
  }

  /**
   * Accepting creates a new admin account with the invited role. An address that already has an account is
   * refused: an invitation never turns an existing customer or vendor account into an admin.
   */
  async acceptAdminInvite(rawToken: string, password: string, userAgent?: string, ctx: MintContext = {}): Promise<TokenPair> {
    this.assertEndpointSurface('admin-invite', ctx);
    const invite = await this.findOpenAdminInvite(rawToken);
    const taken = { code: 'EMAIL_TAKEN', message: 'An account with this e-mail already exists.' };
    if (await this.prisma.user.findUnique({ where: { email: invite.email }, select: { id: true } })) throw new ConflictException(taken);
    const passwordHash = await hashPassword(password);
    try {
      const user = await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.adminInvite.updateMany({
          where: { id: invite.id, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
          data: { acceptedAt: new Date() },
        });
        if (claimed.count !== 1) throw new BadRequestException(INVALID_LINK);
        const created = await tx.user.create({
          data: {
            email: invite.email,
            passwordHash,
            name: invite.name,
            role: Role.ADMIN,
            emailVerified: true,
            consents: { create: [{ type: ConsentType.PRIVACY }] },
          },
        });
        await tx.adminMember.create({ data: { userId: created.id, role: invite.role, invitedById: invite.invitedById } });
        await this.audit.record(
          { actorId: created.id, action: 'admin.join', targetType: 'admin', targetId: created.id, targetLabel: created.name, metadata: { role: invite.role, inviteId: invite.id } },
          tx,
        );
        return created;
      });
      return this.issueTokens(await this.principal(user.id), userAgent, undefined, { ...ctx, proof: { passwordHash } });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ConflictException(taken);
      throw err;
    }
  }

  private async findOpenAdminInvite(rawToken: string) {
    const invite = await this.prisma.adminInvite.findUnique({ where: { tokenHash: sha256(rawToken) } });
    if (!invite || invite.acceptedAt || invite.revokedAt || invite.expiresAt < new Date() || isReservedEmail(invite.email)) throw new BadRequestException(INVALID_LINK);
    return invite;
  }

  // ───────────────────────── login / refresh / logout ─────────────────────────

  /** FR-ACC-03: never reveals whether the e-mail or the password was wrong. */
  async login(dto: LoginDto, userAgent?: string, ctx: MintContext = {}): Promise<TokenPair> {
    const email = dto.email.toLowerCase().trim();
    const user = await this.prisma.user.findUnique({ where: { email }, include: { adminMember: { select: { status: true } } } });
    const invalid = new UnauthorizedException({
      code: 'INVALID_CREDENTIALS',
      message: 'E-mail or password is incorrect.',
    });
    // M3 (LOGIN_BACKOFF=on): while a wait runs the password is not checked at all, so guessing gets nowhere; the answer is the
    // same for an address with and without an account.
    const backoff = this.config.authEvents.loginBackoff;
    const ip = ctx.client?.ip;
    if (backoff) {
      const waitMs = this.backoff.retryAfterMs(email, ip);
      if (waitMs > 0) throw loginDelayed(waitMs);
    }
    const failed = (reason: string) => {
      const { waitMs, alarm } = backoff ? this.backoff.fail(email, ip) : { waitMs: 0, alarm: false };
      if (user && !user.deletedAt) {
        void this.events.record({ userId: user.id, type: 'SIGN_IN_FAILED', reason, surface: ctx.surface, client: ctx.client });
        if (waitMs) {
          void this.events.record({ userId: user.id, type: 'SIGN_IN_DELAYED', reason: `${Math.ceil(waitMs / 1000)}s`, surface: ctx.surface, client: ctx.client });
        }
        // Many wrong passwords from many networks: recorded, never refused (that would let a stranger keep the owner out).
        if (alarm) void this.events.record({ userId: user.id, type: 'SIGN_IN_FAILED', reason: 'many_networks', surface: ctx.surface, client: ctx.client });
      }
    };
    if (!user || user.deletedAt) {
      // Constant-time-ish: still run a hash verify so timing does not leak existence.
      await verifyPassword(
        '$argon2id$v=19$m=65536,t=3,p=4$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        dto.password,
      ).catch(() => false);
      failed('password');
      throw invalid;
    }
    const ok = await verifyPassword(user.passwordHash, dto.password);
    if (!ok) {
      failed('password');
      throw invalid;
    }
    if (backoff) this.backoff.succeed(email, ip);
    // Only after the password: a suspension is not revealed to someone who does not know it.
    try {
      assertMaySignIn(user);
    } catch (err) {
      void this.events.record({ userId: user.id, type: 'SIGN_IN_FAILED', reason: 'blocked', surface: ctx.surface, client: ctx.client });
      throw err;
    }
    return this.issueTokens(await this.principal(user.id), userAgent, () => invalid, {
      surface: ctx.surface,
      strictSurface: ctx.strictSurface,
      client: ctx.client,
      proof: { passwordHash: user.passwordHash },
    });
  }

  /**
   * Rotating refresh: the presented token is revoked and a new pair is issued. M5: a session bound to a phone key must also carry
   * the key's signature over the token (`deviceSignature`, checked by {@link DeviceService.checkRefresh} before rotation).
   */
  async refresh(refreshToken: string, userAgent?: string, ctx: MintContext & { deviceSignature?: string } = {}): Promise<TokenPair> {
    let payload: RefreshTokenPayload;
    try {
      payload = await this.jwt.verifyAsync<RefreshTokenPayload>(refreshToken, {
        secret: this.config.jwt.refreshSecret,
      });
      if (payload.typ !== 'refresh') throw new Error('wrong type');
    } catch {
      throw new UnauthorizedException({ code: 'REFRESH_INVALID', message: 'Session expired.' });
    }

    const row = await this.prisma.refreshToken.findUnique({ where: { id: payload.jti } });
    // M9-3D: the holder of a genuine refresh token of a deleted account gets an explicit answer (the phone wipes its local copies
    // only on this code; any other expiry keeps them). Only `deleted_at` produces it: a revoked or expired token does not.
    if (row && row.tokenHash === sha256(refreshToken)) {
      const owner = await this.prisma.user.findUnique({ where: { id: row.userId }, select: { deletedAt: true } });
      if (owner?.deletedAt) throw new UnauthorizedException({ code: 'ACCOUNT_DELETED', message: 'This account was deleted.' });
    }
    if (!row || row.revokedAt || row.expiresAt < new Date() || row.tokenHash !== sha256(refreshToken)) {
      // Reuse of a revoked token means theft: revoke the whole family for this user. M3: a session closed remotely is not a theft
      // signal (the closed device simply presents its last token, or an older one when an answer got lost); it is refused without
      // touching the other sessions.
      if (row?.revokedAt && !(await this.events.endedOrdinarily(row))) {
        await this.prisma.$transaction((tx) => endAllSessions(tx, row.userId), PATIENT_TX);
        this.log.warn({ userId: row.userId }, 'refresh token reuse detected; sessions revoked');
        void this.events.record({ userId: row.userId, type: 'TOKEN_REUSE', surface: ctx.surface, client: ctx.client, sessionId: row.sessionId ?? undefined });
      }
      throw new UnauthorizedException({ code: 'REFRESH_INVALID', message: 'Session expired.' });
    }

    // M5: after the token is proven genuine and live, before it is rotated, so a refused refresh does not consume it.
    await this.devices.checkRefresh({
      userId: row.userId,
      sessionId: payload.sid ?? row.sessionId ?? undefined,
      mintedSurface: row.surface,
      refreshToken,
      signature: ctx.deviceSignature,
      surface: ctx.surface,
      client: ctx.client,
    });
    const expired = () => new UnauthorizedException({ code: 'REFRESH_INVALID', message: 'Session expired.' });
    // P3a: before rotation, so a refresh refused for its surface does not consume the token (a retry would otherwise look like
    // reuse and close every session of the account). Read only while the switch is on; `issueTokens` checks again.
    if (this.config.surfaceRule.mode !== 'off') {
      const owner = await this.prisma.user.findUnique({ where: { id: row.userId }, select: { role: true } });
      if (owner) this.assertRoleSurface(owner.role, ctx, expired, 'refresh', row.userId);
    }
    // S4-01 (amendment 1): a demo account refused here (in production; the panel demo store off `partner`) is refused before
    // rotation, whatever SURFACE_ENFORCEMENT says, so the refusal neither burns the token nor looks like reuse on a retry.
    // `issueTokens` checks again.
    let principal: AuthUser | undefined;
    if (demoVendorsBlocked()) {
      // Only a vanished account is a refusal here; any other failure (database down) propagates, the token untouched.
      principal = await this.principal(row.userId).catch((err: unknown) => {
        if (isNotFound(err)) return undefined;
        throw err;
      });
      if (!principal || (await this.isBlockedDemoAccount(principal, true, ctx.strictSurface ?? null))) throw expired();
    }
    // GENEL-20: used up together with writing the new token, so no closing falls between the two. Not conditional: two tabs that refresh
    // at the same moment both go on, as before.
    const useUp = async (tx: Prisma.TransactionClient) => void (await tx.refreshToken.update({ where: { id: row.id }, data: { revokedAt: new Date() } }));
    try {
      const account = await this.prisma.user.findUnique({ where: { id: row.userId }, include: { adminMember: { select: { status: true } } } });
      if (!account || account.deletedAt) throw expired();
      assertMaySignIn(account);
      // M1: the sign-in time travels through rotation, so a session cap counts from the sign-in, not from the last refresh.
      return await this.issueTokens(principal ?? (await this.principal(row.userId)), userAgent, expired, {
        surface: ctx.surface,
        strictSurface: ctx.strictSurface,
        signedInAt: payload.sat,
        amr: payload.amr ?? ['pwd'],
        flow: 'refresh',
        client: ctx.client,
        // M3: the session id travels like `sat`; a row or token from before M3 adopts a new one here.
        sessionId: payload.sid ?? row.sessionId ?? undefined,
        tokenId: row.id,
        before: useUp,
      });
    } catch (err) {
      // A refresh that is refused ends its session, as always; any other failure leaves the token as it was.
      if (err instanceof HttpException) await this.prisma.refreshToken.updateMany({ where: { id: row.id, revokedAt: null }, data: { revokedAt: new Date() } });
      throw err;
    }
  }

  async logout(refreshToken: string | undefined): Promise<void> {
    if (!refreshToken) return;
    let payload: RefreshTokenPayload;
    try {
      payload = await this.jwt.verifyAsync<RefreshTokenPayload>(refreshToken, {
        secret: this.config.jwt.refreshSecret,
        ignoreExpiration: true,
      });
    } catch {
      return; // not one of our tokens: nothing to end
    }
    try {
      const ended = await this.prisma.$transaction((tx) => signOutSession(tx, payload.sub, payload.jti), PATIENT_TX);
      // M5: the session is over; its phone key goes with it (only when this token really ended it).
      if (ended) await this.devices.forgetSession(payload.sid);
    } catch (err) {
      // The browser forgets the session all the same, so the answer stays; only the kind of error, its text may name the row.
      this.log.warn({ userId: payload.sub, error: (err as Error)?.name ?? 'error', code: (err as { code?: string })?.code }, 'sign-out failed; the session may still be open');
    }
  }

  /** The work is detached so known and unknown addresses get the same immediate response. */
  forgotPassword(email: string): void {
    void Promise.resolve()
      .then(async () => {
        const user = await this.prisma.user.findUnique({
          where: { email: email.toLowerCase().trim() },
        });
        if (!user || user.deletedAt) return;
        // CV3-01b §3.3: no reset link for the platform line owner (the same silent answer as an unknown address).
        if (await isPlatformAccount(this.prisma, user.id)) return;
        const raw = await this.prisma.$transaction((tx) =>
          this.issuePasswordResetToken(tx, user.id),
        );
        await this.sendPasswordResetMail(user.email, user.name, raw, user.role, user.locale);
      })
      .catch((err: unknown) => this.log.error({ err }, 'password reset request failed'));
  }

  /**
   * Revokes the user's open reset links and creates a fresh one on the caller's transaction client, so the token row
   * commits (or rolls back) together with the caller's other writes (CV2-16b1a bind-owner). Returns the raw token; only
   * its hash is stored. Mail it with {@link sendPasswordResetMail} after the commit.
   */
  async issuePasswordResetToken(
    tx: Prisma.TransactionClient,
    userId: string,
    now = new Date(),
  ): Promise<string> {
    const raw = randomBytes(32).toString('base64url');
    await tx.userToken.updateMany({
      where: { userId, type: UserTokenType.PASSWORD_RESET, usedAt: null },
      data: { usedAt: now },
    });
    await tx.userToken.create({
      data: {
        userId,
        type: UserTokenType.PASSWORD_RESET,
        tokenHash: sha256(raw),
        expiresAt: new Date(now.getTime() + PASSWORD_RESET_TTL_MS),
      },
    });
    return raw;
  }

  /** Sends the reset link for a raw token from {@link issuePasswordResetToken}; `role` picks the link's site (subdomains P2). */
  sendPasswordResetMail(email: string, name: string, rawToken: string, role: Role, locale = 'tr'): Promise<void> {
    return this.mail.sendPasswordReset(email, name, rawToken, role, locale);
  }

  /** P3a: a link is accepted only on a surface that allows its owner's role (else the generic invalid-link answer, token kept). */
  async resetPassword(rawToken: string, password: string, ctx: MintContext = {}): Promise<void> {
    const hash = sha256(rawToken);
    const passwordHash = await hashPassword(password);
    await this.prisma.$transaction(async (tx) => {
      // The account's lock before anything is read that counts or written.
      const owner = await tx.userToken.findUnique({ where: { tokenHash: hash }, select: { userId: true } });
      if (owner) await lockSessions(tx, owner.userId);
      const row = await tx.userToken.findUnique({
        where: { tokenHash: hash },
        include: { user: true },
      });
      const now = new Date();
      if (
        !row ||
        row.type !== UserTokenType.PASSWORD_RESET ||
        row.usedAt ||
        row.expiresAt <= now ||
        row.user.deletedAt ||
        (await isPlatformAccount(tx, row.userId)) ||
        !this.linkAllowedOn(row.user.role, ctx, 'reset-password', row.userId)
      ) {
        throw new BadRequestException(INVALID_LINK);
      }
      const claimed = await tx.userToken.updateMany({
        where: { id: row.id, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (claimed.count !== 1) throw new BadRequestException(INVALID_LINK);
      await tx.user.update({
        where: { id: row.userId },
        data: { passwordHash, emailVerified: true },
      });
      // GENEL-17: closed, not deleted, so an access token of somebody else stops now and not after its minutes.
      await closeAllSessions(tx, row.userId);
      await dropStartedSetUp(tx, row.userId);
      await tx.userToken.updateMany({
        where: { userId: row.userId, type: UserTokenType.PASSWORD_RESET, usedAt: null },
        data: { usedAt: now },
      });
    });
  }

  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    userAgent?: string,
    ctx: MintContext = {},
  ): Promise<TokenPair> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!(await verifyPassword(user.passwordHash, currentPassword))) throw passwordIncorrect();
    if (currentPassword === newPassword) {
      throw new BadRequestException({
        code: 'PASSWORD_UNCHANGED',
        message: 'Choose a different password.',
      });
    }
    const passwordHash = await hashPassword(newPassword);
    // The new session keeps the old one's sign-in time and methods: a password change neither adds the code nor restarts the cap.
    return this.issueTokens(await this.principal(userId), userAgent, undefined, {
      surface: ctx.surface,
      strictSurface: ctx.strictSurface,
      amr: ctx.amr ?? ['pwd'],
      signedInAt: ctx.signedInAt,
      flow: 'continue',
      client: ctx.client,
      sessionId: ctx.sessionId,
      before: async (tx) => {
        const changed = await tx.user.updateMany({ where: { id: userId, passwordHash: user.passwordHash }, data: { passwordHash } });
        if (changed.count !== 1) throw passwordIncorrect();
        // The password is proven, so the used-up rows are marked too (before GENEL-20 every row was deleted here).
        await closeSessions(tx, userId, ctx.sessionId ? { keep: ctx.sessionId } : 'all', { usedUp: true });
        // This session goes on with the new token; its older ones are refused without the alarm.
        await replaceSessions(tx, userId, { usedUp: true });
        await dropStartedSetUp(tx, userId);
      },
    });
  }

  // ───────────────────────── e-mail verification ─────────────────────────

  /** P3a: like reset, the link is accepted only on a surface that allows its owner's role. */
  async verifyEmail(rawToken: string, ctx: MintContext = {}): Promise<void> {
    const row = await this.prisma.userToken.findUnique({ where: { tokenHash: sha256(rawToken) }, include: { user: { select: { role: true } } } });
    if (
      !row ||
      row.type !== UserTokenType.EMAIL_VERIFY ||
      row.usedAt ||
      row.expiresAt < new Date() ||
      !this.linkAllowedOn(row.user.role, ctx, 'verify-email', row.userId)
    ) {
      throw new BadRequestException({ code: 'TOKEN_INVALID', message: 'This link is invalid or has expired.' });
    }
    await this.prisma.$transaction([
      this.prisma.userToken.update({ where: { id: row.id }, data: { usedAt: new Date() } }),
      this.prisma.user.update({ where: { id: row.userId }, data: { emailVerified: true } }),
    ]);
  }

  async resendVerification(userId: string): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.emailVerified) return;
    await this.issueEmailVerification(user.id, user.email, user.name, user.role, user.locale);
  }

  // ───────────────────────── second factor (M2) ─────────────────────────

  /**
   * The second step of a sign-in: the ticket proves the password, the code (or a recovery code) the factor. Tokens carry
   * `amr: [pwd, otp]` and the sign-in time of the password step.
   */
  async verifyMfa(ticket: string, input: { code?: string; recoveryCode?: string }, userAgent?: string, ctx: MintContext = {}): Promise<TokenPair> {
    const t = await this.mfa.readTicket(ticket, 'login');
    const account = await this.signInAccount(t.sub);
    try {
      await this.mfa.verify(account.id, t.jti, input);
    } catch (err) {
      void this.events.record({ userId: account.id, type: 'MFA_FAILED', reason: input.recoveryCode ? 'recovery_code' : 'mfa_code', surface: ctx.surface, client: ctx.client });
      throw err;
    }
    return this.issueTokens(await this.principal(account.id), userAgent, undefined, {
      surface: ctx.surface,
      strictSurface: ctx.strictSurface,
      signedInAt: t.sat,
      amr: ['pwd', 'otp'],
      client: ctx.client,
      proof: { passwordHash: t.passwordHash, stale: ticketInvalid },
    });
  }

  /** Setting the factor up from an enrollment ticket (sign-in) or from a signed-in session (which re-enters its password). */
  async startMfaEnrollment(input: { ticket?: string; userId?: string; password?: string }, ctx: MintContext = {}) {
    const { account, ticket } = await this.enrollmentAccount(input);
    const proof = ticket ? { passwordHash: ticket.passwordHash, stale: ticketInvalid } : { passwordHash: account.passwordHash, stale: passwordIncorrect };
    return this.mfa.startEnrollment(account, ctx.surface ?? 'all', proof);
  }

  async confirmMfaEnrollment(
    input: { ticket?: string; userId?: string; code: string },
    userAgent?: string,
    ctx: MintContext = {},
  ): Promise<TokenPair & { recoveryCodes: string[] }> {
    const { account, ticket } = await this.enrollmentAccount(input, false);
    const passwordHash = ticket?.passwordHash ?? account.passwordHash;
    const recoveryCodes = await this.mfa.confirmEnrollment({ ...account, passwordHash }, ctx.surface ?? 'all', ticket?.jti ?? `session:${account.id}`, input.code, ctx.sessionId);
    void this.mfaNotices.send('set_up', account.id, { client: ctx.client, surface: ctx.surface });
    const tokens = await this.issueTokens(await this.principal(account.id), userAgent, undefined, {
      surface: ctx.surface,
      strictSurface: ctx.strictSurface,
      signedInAt: ticket?.sat,
      amr: ['pwd', 'otp'],
      client: ctx.client,
      proof: { passwordHash, stale: ticketInvalid },
      follows: ctx.sessionId,
    });
    return { ...tokens, recoveryCodes };
  }

  private async enrollmentAccount(input: { ticket?: string; userId?: string; password?: string }, needPassword = true) {
    if (input.ticket) {
      const ticket = await this.mfa.readTicket(input.ticket, 'enroll');
      return { account: await this.signInAccount(ticket.sub), ticket };
    }
    if (!input.userId) throw new UnauthorizedException({ code: 'AUTH_REQUIRED', message: 'Sign in required.' });
    const account = await this.signInAccount(input.userId);
    if (needPassword && !(input.password && (await verifyPassword(account.passwordHash, input.password)))) {
      throw passwordIncorrect();
    }
    return { account, ticket: undefined };
  }

  /** The account behind a ticket or session, still allowed to sign in (a suspension after the password step is honoured). */
  private async signInAccount(userId: string) {
    const account = await this.prisma.user.findUnique({ where: { id: userId }, include: { adminMember: { select: { status: true } } } });
    if (!account || account.deletedAt) throw new UnauthorizedException({ code: 'MFA_TICKET_INVALID', message: 'This sign-in step expired. Sign in again.' });
    assertMaySignIn(account);
    return account;
  }

  // ───────────────────────── internals ─────────────────────────

  /** Builds the principal embedded in access tokens. */
  async principal(userId: string): Promise<AuthUser> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: { vendorMembership: { select: { role: true, vendor: { select: { id: true, status: true } } } } },
    });
    const membership = user.vendorMembership;
    return {
      id: user.id,
      email: user.email,
      role: user.role,
      vendorId: membership?.vendor.id,
      vendorStatus: membership?.vendor.status,
      vendorRole: membership?.role,
    };
  }

  /**
   * Owner decision 2026-11-30: in production the development seed's demo vendors (common/demo-vendors.ts) never get a
   * token, by their e-mail domain or by their store's seed slug (a team member of such a store included). S4-01: the panel
   * demo store's team gets one only on the `partner` surface (`strictSurface`), its sample customers never.
   */
  private async isBlockedDemoAccount(user: AuthUser, blocked = demoVendorsBlocked(), strictSurface: Surface | null = null): Promise<boolean> {
    if (!blocked) return false;
    if (!mayUseDemoGatedAccount({ email: user.email }, blocked)) return true;
    if (!user.vendorId) return false;
    const vendor = await this.prisma.vendorProfile.findUnique({
      where: { id: user.vendorId },
      select: { slug: true, user: { select: { email: true } } },
    });
    // Fail closed: a vendor id that no longer resolves gets no token here either.
    if (!vendor) return true;
    return !mayUseDemoGatedAccount({ email: user.email, vendorSlug: vendor.slug, vendorOwnerEmail: vendor.user.email }, blocked, strictSurface);
  }

  /**
   * The one place tokens are minted. CV3-01b §3.3 / review S3: an account bound to a platform vendor never gets a token,
   * whatever its password or status say, on every present and future path (sign-in, refresh, invite accept, password
   * change). `refused` is the caller's own answer (login: the wrong-password answer, so the account is not revealed).
   *
   * M1: an admin session on the phone (`app` surface) ends `APP_ADMIN_SESSION_TTL` after its sign-in, however often it is
   * refreshed: the sign-in time is carried in the refresh token (`sat`) and both expiries are cut at it. A refresh on the phone
   * of an admin token that has no sign-in time (issued before this rule) is refused while the cap is set. The same token
   * refreshed on another surface is not capped.
   *
   * M2: before anything is minted, the second-factor gate ({@link MfaService.gate}) decides whether this session needs the
   * code: a sign-in gets a ticket instead of tokens (401, so an old client fails closed and no cookie is set), a refresh or a
   * password change of a session without the code is refused.
   *
   * GENEL-20: the row is written under the account's lock, after {@link assertStillAllowed}.
   */
  private async issueTokens(
    user: AuthUser,
    userAgent?: string,
    refused: () => Error = () => new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: 'E-mail or password is incorrect.' }),
    ctx: IssueContext = {},
  ): Promise<TokenPair> {
    if (await isPlatformAccount(this.prisma, user.id)) throw refused();
    if (await this.isBlockedDemoAccount(user, demoVendorsBlocked(), ctx.strictSurface ?? null)) throw refused();
    // P3a: before the second-factor gate, so a session that may not exist on this surface never gets a code ticket either.
    this.assertRoleSurface(user.role, ctx, refused, ctx.flow ?? 'signin', user.id);
    const { accessSecret, refreshSecret } = this.config.jwt;
    const nowS = Math.floor(Date.now() / 1000);
    const flow = ctx.flow ?? 'signin';
    const signedInAt = flow === 'refresh' ? ctx.signedInAt : (ctx.signedInAt ?? nowS);
    const amr: readonly Amr[] = ctx.amr ?? ['pwd'];
    await this.mfa.gate(user, { flow, amr, surface: ctx.surface ?? 'all', signedInAt: signedInAt ?? nowS, passwordHash: ctx.proof?.passwordHash }, refused);
    let accessSeconds = ttlToSeconds(this.config.jwt.accessTtl);
    let refreshSeconds = ttlToSeconds(this.config.jwt.refreshTtl);
    const cap = this.config.appAdmin.sessionTtl;
    if (cap && ctx.surface === 'app' && user.role === Role.ADMIN) {
      if (signedInAt === undefined) throw refused();
      const left = signedInAt + ttlToSeconds(cap) - nowS;
      if (left <= 0) throw refused();
      accessSeconds = Math.min(accessSeconds, left);
      refreshSeconds = Math.min(refreshSeconds, left);
    }
    // M3: always stamped (whatever AUTH_EVENTS says), so the session list works the moment it is switched on.
    // GENEL-12: a password change can come from a closed session whose access token still lives; its id stays closed for good.
    const over = flow === 'continue' && (await sessionOver(this.prisma, { sessionId: ctx.sessionId }));
    // While the guard refuses closed sessions, this one was closed after the request came in.
    if (over && this.events.enabled && (await this.events.closedRemotely(ctx.sessionId!))) throw sessionClosed();
    const reuseId = flow === 'refresh' || (flow === 'continue' && !over);
    const sessionId = (reuseId ? ctx.sessionId : undefined) ?? randomUUID();
    const accessPayload: AccessTokenPayload = {
      sub: user.id,
      email: user.email,
      role: user.role,
      vendorId: user.vendorId,
      vendorStatus: user.vendorStatus,
      vendorRole: user.vendorRole,
      amr: [...amr],
      ...(signedInAt !== undefined ? { sat: signedInAt } : {}),
      sid: sessionId,
      typ: 'access',
    };
    const accessToken = await this.jwt.signAsync(accessPayload, {
      secret: accessSecret,
      expiresIn: accessSeconds,
    });

    const jti = randomBytes(16).toString('hex');
    const refreshPayload: RefreshTokenPayload = {
      sub: user.id,
      jti,
      typ: 'refresh',
      amr: [...amr],
      ...(signedInAt !== undefined ? { sat: signedInAt } : {}),
      sid: sessionId,
    };
    const refreshToken = await this.jwt.signAsync(refreshPayload, {
      secret: refreshSecret,
      expiresIn: refreshSeconds,
    });
    const data: Prisma.RefreshTokenUncheckedCreateInput = {
      id: jti,
      userId: user.id,
      tokenHash: sha256(refreshToken),
      expiresAt: new Date(Date.now() + refreshSeconds * 1000),
      userAgent: userAgent?.slice(0, 250),
      sessionId,
      signedInAt: signedInAt !== undefined ? new Date(signedInAt * 1000) : null,
      surface: ctx.surface ?? null,
      // The coarse address only while the sign-in records are on (the 90-day retention clears it, MD6).
      ...(this.events.enabled ? { ipPrefix: ctx.client?.ipPrefix ?? null, country: ctx.client?.country ?? null } : {}),
    };

    const closed = await this.prisma.$transaction(async (tx) => {
      await lockSessions(tx, user.id);
      await this.assertStillAllowed(tx, user, { ...ctx, flow, amr, sessionId: reuseId ? sessionId : undefined }, refused);
      await ctx.before?.(tx);
      await tx.refreshToken.create({ data });
      return flow === 'signin' ? this.events.closeOverLimit(tx, user.id, sessionId, ctx.surface) : [];
      // Patient: giving up early would sign the person out.
    }, PATIENT_TX);
    if (flow !== 'signin') return { accessToken, refreshToken, expiresIn: accessSeconds };
    void this.events.signedIn(user, { surface: ctx.surface, method: amr.join('+'), client: ctx.client, sessionId });
    void this.events.recordLimit(user.id, closed);
    return { accessToken, refreshToken, expiresIn: accessSeconds };
  }

  /**
   * GENEL-20: under the account's lock, right before a session is written. What allowed it was read earlier, and a closing may have come
   * in between: then it finds here what that closing changed. "Close all sessions" changes nothing on the account, so a sign-in (not a
   * refresh) that finishes after it is simply the next sign-in.
   */
  private async assertStillAllowed(tx: Prisma.TransactionClient, user: AuthUser, ctx: IssueContext & { amr: readonly Amr[] }, refused: () => Error): Promise<void> {
    const account = await tx.user.findUnique({
      where: { id: user.id },
      include: { adminMember: { select: { status: true } }, vendorMembership: { select: { vendorId: true } }, mfa: { select: { enabledAt: true } } },
    });
    if (!account || account.deletedAt) throw refused();
    assertMaySignIn(account);
    const stale = ctx.proof?.stale ?? refused;
    if (ctx.proof && account.passwordHash !== ctx.proof.passwordHash) throw stale();
    // The session this one continues was closed or signed out (GENEL-12: by the limit or from the list, too); it stays closed.
    if (await sessionOver(tx, { sessionId: ctx.follows ?? ctx.sessionId, tokenId: ctx.tokenId })) throw ctx.flow === 'refresh' ? refused() : sessionClosed();
    if (ctx.flow === 'refresh') return;
    // Another address (bind-owner) or no longer in the store.
    if (account.email !== user.email || account.vendorMembership?.vendorId !== user.vendorId) throw refused();
    const codeOn = !!account.mfa?.enabledAt;
    // GENEL-17: the code may have been reset since it was accepted; a session that claims it must not outlive it.
    if (ctx.amr.includes('otp') && !codeOn) throw stale();
    // The other way round: a code was set up since the password was checked.
    if (ctx.flow === 'signin' && !ctx.amr.includes('otp') && codeOn && this.mfa.modeFor(user.role) !== 'off') throw refused();
  }

  // ───────────────────────── surface rule (subdomains P3a) ─────────────────────────

  /**
   * The role rule of section 3.2 at token issue. Refused under `enforce`: `403 WRONG_SURFACE` with the account's own surface for a
   * customer or vendor (reached only after the password was verified, like the suspension answer); for an admin, or when the
   * header is missing, the caller's own `refused()` (login: the wrong-password answer, refresh: an ordinary expiry), so neither
   * the admin role nor the admin host is revealed.
   */
  private assertRoleSurface(role: Role, ctx: MintContext, refused: () => Error, flow: string, userId: string): void {
    const rule = this.config.surfaceRule;
    const surface = ctx.strictSurface ?? null;
    const verdict = surfaceVerdict(rule.mode, () => roleAllowedOn(role, surface, rule));
    if (verdict === 'allow') return;
    if (verdict === 'log') {
      this.log.warn({ flow, role, surface: surface ?? 'none', userId }, 'surface rule would refuse this session');
      return;
    }
    if (flow === 'signin') void this.events.record({ userId, type: 'SIGN_IN_FAILED', reason: 'wrong_surface', surface: ctx.surface, client: ctx.client });
    if (role === Role.ADMIN || surface === null) throw refused();
    throw wrongSurfaceError(homeSurface(role));
  }

  /** Registration and invite endpoints only on their own surface (section 3.2), checked before anything is written. */
  private assertEndpointSurface(endpoint: SurfaceEndpoint, ctx: MintContext): void {
    const surface = ctx.strictSurface ?? null;
    const verdict = surfaceVerdict(this.config.surfaceRule.mode, () => endpointAllowedOn(endpoint, surface));
    if (verdict === 'allow') return;
    if (verdict === 'log') {
      this.log.warn({ route: endpoint, surface: surface ?? 'none' }, 'surface rule would refuse this endpoint');
      return;
    }
    // An admin invite off the admin surface looks like a dead link, so the admin host is not revealed.
    if (endpoint === 'admin-invite') throw new BadRequestException(INVALID_LINK);
    throw wrongSurfaceError(endpoint === 'register' ? 'consumer' : 'partner');
  }

  /** Reset and verification links: may the owner's role use this surface? (The caller answers with the generic invalid link.) */
  private linkAllowedOn(role: Role, ctx: MintContext, route: string, userId: string): boolean {
    const rule = this.config.surfaceRule;
    const surface = ctx.strictSurface ?? null;
    const verdict = surfaceVerdict(rule.mode, () => roleAllowedOn(role, surface, rule));
    if (verdict === 'log') this.log.warn({ route, role, surface: surface ?? 'none', userId }, 'surface rule would refuse this link');
    return verdict !== 'refuse';
  }

  private async issueEmailVerification(userId: string, email: string, name: string, role: Role, locale: string): Promise<void> {
    const raw = randomBytes(32).toString('base64url');
    await this.prisma.userToken.create({
      data: {
        userId,
        type: UserTokenType.EMAIL_VERIFY,
        tokenHash: sha256(raw),
        expiresAt: new Date(Date.now() + EMAIL_VERIFY_TTL_MS),
      },
    });
    await this.mail.sendEmailVerification(email, name, raw, role, locale);
  }

  private async assertEmailFree(email: string): Promise<void> {
    if (isReservedEmail(email)) throw emailReserved();
    const exists = await this.prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (exists) {
      throw new ConflictException({ code: 'EMAIL_TAKEN', message: 'An account with this e-mail already exists.' });
    }
  }

  private async defaultPlan(audience: PlanAudience) {
    const plan = await this.prisma.planDefinition.findFirst({
      where: { audience, isDefault: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    if (!plan) throw new Error(`No default ${audience} plan seeded`);
    return plan;
  }

  private async uniqueVendorSlug(companyName: string): Promise<string> {
    const base = slugify(companyName) || 'vendor';
    for (let i = 0; i < 20; i++) {
      const candidate = i === 0 ? base : `${base}-${i + 1}`;
      // A system-owned store slug is never handed to a registration (the next free suffix is used instead).
      if (RESERVED_VENDOR_SLUGS.has(candidate)) continue;
      const taken = await this.prisma.vendorProfile.findUnique({ where: { slug: candidate }, select: { id: true } });
      if (!taken) return candidate;
    }
    return `${base}-${randomBytes(3).toString('hex')}`;
  }
}

export { Prisma as _PrismaNamespace };
