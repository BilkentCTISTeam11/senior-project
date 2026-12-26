import { Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsEmail, IsEnum, IsIn, IsOptional, IsString, Length } from 'class-validator';
import { type Request, type Response } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import { REASON_CODES, type ReasonCode } from '../audit/reason-codes';
import { type AuthUser } from '../auth/auth.types';
import { claimLost } from '../common/claim';
import { CSV_BOM, csvLine } from '../common/csv-write';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { requestSurface } from '../common/surface';
import { Roles } from '../common/decorators/roles.decorator';
import { AppConfigService } from '../config/app-config.service';
import { AdminMemberStatus, AdminRole, Prisma, Role } from '../generated/prisma/client';
import { MailSuppressionService } from '../mail/mail-suppression.service';
import { MailService } from '../mail/mail.service';
import { MfaNoticesService } from '../auth/mfa/mfa-notices.service';
import { closeAllSessions, lockSessions } from '../auth/events/close-sessions';
import { resetMfa } from '../auth/mfa/mfa-reset';
import { MfaService } from '../auth/mfa/mfa.service';
import { PrismaService } from '../prisma/prisma.service';
import { emailReserved, isReservedEmail } from '../common/reserved-identity';
import { ADMIN_AREAS, AdminAreas, NotOnPhone, READ_ONLY_ROLES, ROLE_AREAS } from './admin-access';
import { StepUp } from '../auth/step-up/step-up.guard';

const INVITE_DAYS = 7;
/** Shared with the trigger admin_members_keep_super_admin: changes to super admins run one at a time. */
const SUPER_ADMIN_LOCK = Prisma.sql`SELECT pg_advisory_xact_lock(hashtext('admin_members_super_admin'))`;

export const ROLE_LABELS: Record<AdminRole, string> = {
  SUPER_ADMIN: 'Süper Admin',
  MODERATOR: 'Moderasyon',
  VENDOR_OPS: 'Vendor Operasyonu',
  CONTENT_EDITOR: 'İçerik Editörü',
  ANALYST: 'Analist',
};

class AdminInviteDto {
  @ApiProperty()
  @IsEmail()
  email!: string;

  @ApiProperty({ minLength: 2, maxLength: 80 })
  @IsString()
  @Length(2, 80)
  name!: string;

  @ApiProperty({ enum: AdminRole })
  @IsEnum(AdminRole)
  role!: AdminRole;
}

class RoleDto {
  @ApiProperty({ enum: AdminRole })
  @IsEnum(AdminRole)
  role!: AdminRole;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @Length(0, 500)
  note?: string;
}

class DisableDto {
  @ApiProperty({ enum: REASON_CODES })
  @IsIn(REASON_CODES)
  reasonCode!: ReasonCode;

  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString()
  @Length(3, 500)
  note!: string;
}

class EnableDto {
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString()
  @Length(3, 500)
  note!: string;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/**
 * A14 Admin Kullanıcıları ve Roller [FR-ADM-08]: the admin team, their roles and sessions, and invitations.
 * Only a SUPER_ADMIN changes the team (area `admins`); an ANALYST may look. Nobody changes their own role or
 * account here, and the last active super admin can be neither demoted nor disabled (checked here under a lock
 * and again by a database trigger). 2FA and IP restriction are not part of the platform (K7) and are not shown.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('admins')
@Controller('admin')
export class AdminTeamController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly config: AppConfigService,
    private readonly suppressions: MailSuppressionService,
    private readonly mfa: MfaService,
    private readonly mfaNotices: MfaNoticesService,
  ) {}

  @Get('me')
  @AdminAreas(...ADMIN_AREAS)
  @ApiOperation({ summary: 'The signed-in admin: role, the console areas it covers, read-only or not' })
  async me(@CurrentUser() admin: AuthUser, @Req() request: Request) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: admin.id }, select: { id: true, name: true } });
    const role = admin.adminRole ?? AdminRole.ANALYST;
    // M1: on the phone the reduced list, so the phone's tool list and the console's navigation hide the rest by themselves.
    return {
      ...user, role, areas: admin.adminAreas ?? ROLE_AREAS[role], readOnly: READ_ONLY_ROLES.includes(role),
      ...(role === AdminRole.SUPER_ADMIN && requestSurface(request) !== 'app' && this.config.get('COMMERCE_ENABLED') === 'on' && { commerceAvailable: true }),
      // PRO-V1-8: sent only while the feature is on, so the console shows the supplier report's tab only then.
      ...(this.config.get('EXTERNAL_PRODUCTS_ENABLED') && { externalProductsEnabled: true }),
    };
  }

  @Get('admins')
  @ApiOperation({ summary: 'Members with role, status and open sessions; open invitations; role counts' })
  async list() {
    const now = new Date();
    const [members, invites, sessions, factors] = await Promise.all([
      this.prisma.adminMember.findMany({
        orderBy: [{ status: 'asc' }, { createdAt: 'asc' }],
        include: { user: { select: { id: true, name: true, email: true, createdAt: true } } },
      }),
      this.prisma.adminInvite.findMany({ where: { acceptedAt: null, revokedAt: null }, orderBy: { createdAt: 'desc' } }),
      this.prisma.refreshToken.groupBy({
        by: ['userId'],
        where: { revokedAt: null, expiresAt: { gt: now }, user: { role: Role.ADMIN } },
        _count: { _all: true },
        _max: { createdAt: true },
      }),
      // M2: who has a sign-in code (never the secret).
      this.prisma.userMfa.findMany({ where: { enabledAt: { not: null }, user: { role: Role.ADMIN } }, select: { userId: true } }),
    ]);
    const withFactor = new Set(factors.map((f) => f.userId));
    // Bounce tracking: addresses the mail provider reported as undeliverable (always false while MAIL_BOUNCE_TRACKING=off).
    const undeliverable = await this.suppressions.undeliverable([...members.map((m) => m.user.email), ...invites.map((i) => i.email)]);
    const sessionsBy = new Map(sessions.map((s) => [s.userId, s]));
    const rows = members.map((m) => ({
      userId: m.userId,
      name: m.user.name,
      email: m.user.email,
      role: m.role,
      status: m.status,
      createdAt: m.createdAt,
      disabledAt: m.disabledAt,
      activeSessions: sessionsBy.get(m.userId)?._count._all ?? 0,
      lastSignIn: sessionsBy.get(m.userId)?._max.createdAt ?? null,
      mfaEnabled: withFactor.has(m.userId),
      undeliverable: undeliverable.has(m.user.email.toLowerCase()),
    }));
    const active = rows.filter((r) => r.status === AdminMemberStatus.ACTIVE);
    const weekAgo = new Date(now.getTime() - 7 * 86_400_000);
    const openInvites = invites.map(({ tokenHash: _hash, ...i }) => ({ ...i, expired: i.expiresAt <= now, undeliverable: undeliverable.has(i.email.toLowerCase()) }));
    return {
      members: rows,
      invites: openInvites,
      roles: Object.values(AdminRole).map((role) => ({ role, areas: ROLE_AREAS[role], readOnly: READ_ONLY_ROLES.includes(role), members: active.filter((r) => r.role === role).length })),
      counts: {
        active: active.length,
        superAdmins: active.filter((r) => r.role === AdminRole.SUPER_ADMIN).length,
        disabled: rows.length - active.length,
        pendingInvites: openInvites.filter((i) => !i.expired).length,
        invitesLastWeek: invites.filter((i) => i.createdAt >= weekAgo).length,
        activeSessions: active.reduce((sum, r) => sum + r.activeSessions, 0),
      },
      security: { accessTokenTtl: this.config.jwt.accessTtl, sessionTtl: this.config.jwt.refreshTtl, mfa: this.config.mfa.admin },
    };
  }

  @Get('admins/export.csv')
  @NotOnPhone()
  @ApiOperation({ summary: '"Yetkileri dışa aktar": members, roles and the areas each role covers' })
  async export(@Res() res: Response, @CurrentUser() admin: AuthUser): Promise<void> {
    const members = await this.prisma.adminMember.findMany({ orderBy: { createdAt: 'asc' }, include: { user: { select: { name: true, email: true } } } });
    const lines = [csvLine(['Ad', 'E-posta', 'Rol', 'Alanlar', 'Durum', 'Eklenme'])];
    for (const m of members) {
      lines.push(csvLine([m.user.name, m.user.email, ROLE_LABELS[m.role], ROLE_AREAS[m.role].join(' '), m.status, m.createdAt.toISOString()]));
    }
    await this.audit.record({ actorId: admin.id, action: 'admin.export', targetType: 'admin', targetId: 'team', metadata: { rows: members.length } });
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', 'attachment; filename="renoda-admin-yetkileri.csv"');
    res.send(CSV_BOM + lines.join(''));
  }

  @Post('admins/invites')
  @StepUp('admin.team.invite')
  @ApiOperation({ summary: 'Invite someone to the admin team with a role (e-mail with a 7-day single-use link)' })
  async invite(@Body() dto: AdminInviteDto, @CurrentUser() admin: AuthUser) {
    const email = dto.email.toLowerCase().trim();
    if (isReservedEmail(email)) throw emailReserved(); // CV3-01b S2: system-owned `.invalid` addresses
    if (await this.prisma.user.findUnique({ where: { email }, select: { id: true } })) {
      throw new ConflictException({ code: 'ADMIN_INVITE_EMAIL_TAKEN', message: 'This e-mail already has a Renoda account.' });
    }
    const token = randomBytes(32).toString('base64url');
    try {
      const invite = await this.prisma.$transaction(async (tx) => {
        // An expired invitation does not block a new one.
        await tx.adminInvite.updateMany({ where: { email, acceptedAt: null, revokedAt: null, expiresAt: { lte: new Date() } }, data: { revokedAt: new Date() } });
        const created = await tx.adminInvite.create({
          data: { email, name: dto.name.trim(), role: dto.role, tokenHash: sha256(token), expiresAt: new Date(Date.now() + INVITE_DAYS * 86_400_000), invitedById: admin.id },
        });
        await this.audit.record({ actorId: admin.id, action: 'admin.invite', targetType: 'admin_invite', targetId: created.id, targetLabel: created.name, metadata: { role: created.role } }, tx);
        return created;
      });
      const inviter = await this.prisma.user.findUniqueOrThrow({ where: { id: admin.id }, select: { name: true } });
      void this.mail.sendAdminInvite(email, invite.name, ROLE_LABELS[invite.role], inviter.name, token);
      const { tokenHash: _hash, ...row } = invite;
      return row;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException({ code: 'ADMIN_INVITE_OPEN', message: 'This e-mail already has an open invitation.' });
      }
      throw err;
    }
  }

  @Post('admins/invites/:id/revoke')
  @HttpCode(200)
  @ApiOperation({ summary: 'Withdraw an open invitation; its link stops working' })
  async revokeInvite(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() admin: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.adminInvite.updateMany({ where: { id, acceptedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
      if (claimed.count === 0) {
        throw claimLost((await tx.adminInvite.count({ where: { id } })) > 0, { code: 'ADMIN_INVITE_CLOSED', message: 'This invitation is no longer open.' }, 'Invitation not found.');
      }
      const invite = await tx.adminInvite.findUniqueOrThrow({ where: { id } });
      await this.audit.record({ actorId: admin.id, action: 'admin.invite_revoke', targetType: 'admin_invite', targetId: id, targetLabel: invite.name }, tx);
      return { id, revokedAt: invite.revokedAt };
    });
  }

  @Post('admins/invites/:id/resend')
  @ApiOperation({ summary: '"Yeniden davet et": a new link and 7 more days; the old link stops working' })
  async resendInvite(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() admin: AuthUser) {
    const token = randomBytes(32).toString('base64url');
    const invite = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.adminInvite.updateMany({ where: { id, acceptedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
      if (claimed.count === 0) {
        throw claimLost((await tx.adminInvite.count({ where: { id } })) > 0, { code: 'ADMIN_INVITE_CLOSED', message: 'This invitation is no longer open.' }, 'Invitation not found.');
      }
      const old = await tx.adminInvite.findUniqueOrThrow({ where: { id } });
      const created = await tx.adminInvite.create({
        data: { email: old.email, name: old.name, role: old.role, tokenHash: sha256(token), expiresAt: new Date(Date.now() + INVITE_DAYS * 86_400_000), invitedById: admin.id },
      });
      await this.audit.record({ actorId: admin.id, action: 'admin.invite_resend', targetType: 'admin_invite', targetId: created.id, targetLabel: created.name, metadata: { previous: id } }, tx);
      return created;
    });
    const inviter = await this.prisma.user.findUniqueOrThrow({ where: { id: admin.id }, select: { name: true } });
    void this.mail.sendAdminInvite(invite.email, invite.name, ROLE_LABELS[invite.role], inviter.name, token);
    const { tokenHash: _hash, ...row } = invite;
    return row;
  }

  /**
   * Bounce tracking: "İşareti kaldır" on an invitation whose address the mail provider reported as undeliverable (e.g. the
   * forwarding was set up afterwards). Mails to it go out again; Resend keeps its own suppression list, which the founder
   * clears in the Resend dashboard as well (docs/ops/mail-bounces.md). Audited; the address is not written to the log.
   */
  @Post('admins/invites/:id/clear-undeliverable')
  @HttpCode(200)
  @ApiOperation({ summary: 'Clear the "mail does not reach this address" mark of an invitation (audited)' })
  async clearInviteUndeliverable(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() admin: AuthUser) {
    const invite = await this.prisma.adminInvite.findUnique({ where: { id }, select: { id: true, email: true, name: true } });
    if (!invite) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Invitation not found.' });
    return this.clearMark(invite.email, admin, { targetType: 'admin_invite', targetId: invite.id, targetLabel: invite.name });
  }

  /** The same for a team member's address. */
  @Post('admins/:userId/clear-undeliverable')
  @HttpCode(200)
  @ApiOperation({ summary: 'Clear the "mail does not reach this address" mark of a team member (audited)' })
  async clearMemberUndeliverable(@Param('userId', ParseUUIDPipe) userId: string, @CurrentUser() admin: AuthUser) {
    const member = await this.prisma.adminMember.findUnique({ where: { userId }, include: { user: { select: { email: true, name: true } } } });
    if (!member) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Admin not found.' });
    return this.clearMark(member.user.email, admin, { targetType: 'admin', targetId: userId, targetLabel: member.user.name });
  }

  private async clearMark(email: string, admin: AuthUser, target: { targetType: string; targetId: string; targetLabel: string }) {
    if (!this.suppressions.enabled) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Bounce tracking is off.' });
    const was = await this.suppressions.clear(email);
    if (!was) throw new ConflictException({ code: 'MAIL_NOT_MARKED', message: 'This address is not marked undeliverable.' });
    await this.audit.record({ actorId: admin.id, action: 'mail.undeliverable_clear', ...target, metadata: { reason: was.reason, detail: was.detail } });
    return { cleared: true, reason: was.reason };
  }

  @Patch('admins/:userId/role')
  @StepUp('admin.team.role')
  @ApiOperation({ summary: "Change a member's role (not your own; the last super admin stays one)" })
  async changeRole(@Param('userId', ParseUUIDPipe) userId: string, @Body() dto: RoleDto, @CurrentUser() admin: AuthUser) {
    this.notSelf(admin, userId);
    return this.withLastSuperAdminGuard(async (tx) => {
      const member = await this.member(tx, userId);
      if (member.role === dto.role) return member;
      if (member.role === AdminRole.SUPER_ADMIN && member.status === AdminMemberStatus.ACTIVE) await this.assertAnotherSuperAdmin(tx, userId);
      const updated = await tx.adminMember.update({ where: { userId }, data: { role: dto.role } });
      await this.audit.record(
        { actorId: admin.id, action: 'admin.role', targetType: 'admin', targetId: userId, targetLabel: member.user.name, note: dto.note, metadata: { from: member.role, to: dto.role } },
        tx,
      );
      return updated;
    });
  }

  @Post('admins/:userId/disable')
  @StepUp('admin.team.disable')
  @ApiOperation({ summary: 'Disable a member: refused on every admin request at once; sessions are closed' })
  async disable(@Param('userId', ParseUUIDPipe) userId: string, @Body() dto: DisableDto, @CurrentUser() admin: AuthUser) {
    this.notSelf(admin, userId);
    return this.withLastSuperAdminGuard(async (tx) => {
      const member = await this.member(tx, userId);
      if (member.role === AdminRole.SUPER_ADMIN) await this.assertAnotherSuperAdmin(tx, userId);
      const claimed = await tx.adminMember.updateMany({ where: { userId, status: AdminMemberStatus.ACTIVE }, data: { status: AdminMemberStatus.DISABLED, disabledAt: new Date() } });
      if (claimed.count === 0) throw new ConflictException({ code: 'ADMIN_TRANSITION', message: 'This member is already disabled.' });
      const sessionsClosed = await closeAllSessions(tx, userId);
      await this.audit.record(
        { actorId: admin.id, action: 'admin.disable', targetType: 'admin', targetId: userId, targetLabel: member.user.name, reasonCode: dto.reasonCode, note: dto.note, metadata: { sessionsClosed } },
        tx,
      );
      return tx.adminMember.findUniqueOrThrow({ where: { userId } });
    }, userId);
  }

  @Post('admins/:userId/enable')
  @StepUp('admin.team.enable')
  @ApiOperation({ summary: 'Enable a disabled member again' })
  async enable(@Param('userId', ParseUUIDPipe) userId: string, @Body() dto: EnableDto, @CurrentUser() admin: AuthUser) {
    this.notSelf(admin, userId);
    return this.prisma.$transaction(async (tx) => {
      const member = await this.member(tx, userId);
      const claimed = await tx.adminMember.updateMany({ where: { userId, status: AdminMemberStatus.DISABLED }, data: { status: AdminMemberStatus.ACTIVE, disabledAt: null } });
      if (claimed.count === 0) throw new ConflictException({ code: 'ADMIN_TRANSITION', message: 'This member is already active.' });
      await this.audit.record({ actorId: admin.id, action: 'admin.enable', targetType: 'admin', targetId: userId, targetLabel: member.user.name, note: dto.note }, tx);
      return tx.adminMember.findUniqueOrThrow({ where: { userId } });
    });
  }

  @Post('admins/:userId/sessions/revoke')
  @StepUp('admin.team.sessions_revoke')
  @HttpCode(200)
  @ApiOperation({ summary: '"Oturumları kapat": every refresh token of the member is revoked (access tokens end within their TTL)' })
  async revokeSessions(@Param('userId', ParseUUIDPipe) userId: string, @CurrentUser() admin: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const member = await this.member(tx, userId);
      const closed = await closeAllSessions(tx, userId);
      await this.audit.record({ actorId: admin.id, action: 'admin.sessions_revoke', targetType: 'admin', targetId: userId, targetLabel: member.user.name, metadata: { sessionsClosed: closed } }, tx);
      return { closed };
    });
  }

  @Post('admins/:userId/mfa/reset')
  @StepUp('admin.team.mfa_reset')
  @HttpCode(200)
  @ApiOperation({ summary: 'M2: remove a member\'s sign-in code and recovery codes (lost phone); sessions are closed; the next sign-in sets a new one up' })
  async resetMfa(@Param('userId', ParseUUIDPipe) userId: string, @CurrentUser() admin: AuthUser) {
    // Your own code: use a recovery code, or ask another super admin (or the bootstrap CLI for the last one).
    this.notSelf(admin, userId);
    const out = await this.prisma.$transaction(async (tx) => {
      const member = await this.member(tx, userId);
      const out = await resetMfa(tx, userId);
      await this.audit.record({ actorId: admin.id, action: 'admin.mfa_reset', targetType: 'admin', targetId: userId, targetLabel: member.user.name, metadata: out }, tx);
      return out;
    });
    this.mfa.afterReset(userId);
    if (out.hadFactor) void this.mfaNotices.send('reset', userId, { actorId: admin.id });
    return out;
  }

  private notSelf(admin: AuthUser, userId: string) {
    if (admin.id === userId) throw new ForbiddenException({ code: 'ADMIN_SELF', message: 'Ask another super admin to change your own account.' });
  }

  private async member(tx: Prisma.TransactionClient, userId: string) {
    const member = await tx.adminMember.findUnique({ where: { userId }, include: { user: { select: { name: true } } } });
    if (!member) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Admin not found.' });
    return member;
  }

  private async assertAnotherSuperAdmin(tx: Prisma.TransactionClient, userId: string) {
    const others = await tx.adminMember.count({ where: { role: AdminRole.SUPER_ADMIN, status: AdminMemberStatus.ACTIVE, userId: { not: userId } } });
    if (others === 0) throw new ConflictException({ code: 'ADMIN_LAST_SUPER', message: 'The last active super admin cannot be demoted or disabled.' });
  }

  /**
   * Runs a change under the super-admin lock; the database trigger is the backstop if a check is ever missed. `closesFor`: the account whose
   * sessions the change ends; its lock comes first, as everywhere.
   */
  private async withLastSuperAdminGuard<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>, closesFor?: string): Promise<T> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (closesFor) await lockSessions(tx, closesFor);
        await tx.$executeRaw(SUPER_ADMIN_LOCK);
        return fn(tx);
      });
    } catch (err) {
      if (String((err as Error).message).includes('at least one active super admin')) {
        throw new ConflictException({ code: 'ADMIN_LAST_SUPER', message: 'The last active super admin cannot be demoted or disabled.' });
      }
      throw err;
    }
  }
}
