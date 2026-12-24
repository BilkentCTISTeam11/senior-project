import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsEmail, IsObject, IsOptional, IsString, Length, MaxLength } from 'class-validator';
import { createHash, randomBytes } from 'node:crypto';
import { type Request } from 'express';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { type Prisma, Role, VendorInviteStatus, VendorMemberRole } from '../generated/prisma/client';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { emailReserved, isReservedEmail } from '../common/reserved-identity';
import { VendorScoped } from '../tenancy/tenant.guard';
import { TenantService } from '../tenancy/tenant.service';
import { StepUp } from '../auth/step-up/step-up.guard';

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const NOTIFICATION_EVENTS = ['newInquiry', 'newMessage', 'criticalStock', 'newReview', 'weeklyReport'] as const;
export const NOTIFICATION_CHANNELS = ['off', 'panel', 'email', 'email_panel', 'instant', 'digest'] as const;
type NotificationPrefs = Record<(typeof NOTIFICATION_EVENTS)[number], (typeof NOTIFICATION_CHANNELS)[number]>;

const DEFAULT_PREFS: NotificationPrefs = {
  newInquiry: 'email_panel',
  newMessage: 'instant',
  criticalStock: 'email',
  newReview: 'digest',
  weeklyReport: 'email',
};

class VendorTeamInviteDto {
  @ApiProperty({ example: 'Emre Aydın' })
  @IsString()
  @Length(2, 80)
  name!: string;

  @ApiProperty({ example: 'emre@magaza.com' })
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiPropertyOptional({ example: 'Ürün yöneticisi' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  jobTitle?: string;
}

class UpdateMemberDto {
  @ApiProperty({ maxLength: 60 })
  @IsString()
  @MaxLength(60)
  jobTitle!: string;
}

class NotificationPrefsDto {
  @ApiProperty({ description: 'Channel per event: newInquiry, newMessage, criticalStock, newReview, weeklyReport' })
  @IsObject()
  prefs!: Record<string, string>;
}

/**
 * V19 Ekip & Ayarlar [FR-MOB-14]: the vendor team (owner + invited colleagues), invitations by e-mail and each
 * member's own notification preferences. Only the OWNER manages the team; every member reads it.
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'draft' })
@Controller('vendor/team')
export class VendorTeamController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    private readonly mail: MailService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Team members and pending invitations' })
  async overview(@VendorId() vendorId: string, @CurrentUser() user: AuthUser) {
    const [members, invites] = await Promise.all([
      this.prisma.vendorMember.findMany({
        where: { vendorId },
        orderBy: { createdAt: 'asc' },
        include: { user: { select: { name: true, email: true } } },
      }),
      this.prisma.vendorInvite.findMany({
        where: { vendorId, status: VendorInviteStatus.PENDING },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    const now = new Date();
    return {
      members: members.map((m) => ({
        id: m.id,
        name: m.user.name,
        email: m.user.email,
        role: m.role,
        jobTitle: m.jobTitle,
        self: m.userId === user.id,
        joinedAt: m.createdAt,
      })),
      invites: invites.map((i) => ({
        id: i.id,
        name: i.name,
        email: i.email,
        jobTitle: i.jobTitle,
        expiresAt: i.expiresAt,
        expired: i.expiresAt < now,
      })),
    };
  }

  @VendorScoped({ access: 'draft', ownerOnly: true })
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('invites')
  @StepUp('vendor.team.invite')
  @ApiOperation({ summary: 'Invite a colleague by e-mail; the link lets them create their account' })
  async invite(@VendorId() vendorId: string, @Body() dto: VendorTeamInviteDto, @CurrentUser() user: AuthUser) {
    const email = dto.email.toLowerCase().trim();
    if (isReservedEmail(email)) throw emailReserved(); // CV3-01b S2: system-owned `.invalid` addresses
    // A vendor account that no longer belongs to any team (the person was removed) can be invited again.
    const taken = await this.prisma.user.findUnique({
      where: { email },
      select: { role: true, deletedAt: true, vendorMembership: { select: { id: true } } },
    });
    if (taken && (taken.role !== Role.VENDOR_USER || taken.deletedAt || taken.vendorMembership)) {
      throw new ConflictException({ code: 'EMAIL_TAKEN', message: 'An account with this e-mail already exists.' });
    }
    const raw = randomBytes(32).toString('base64url');
    const invite = await this.prisma.$transaction(async (tx) => {
      // GENEL-13: an address has one open invitation across all stores, so the lock is on the address, not on the store's row.
      // The e-mail goes out after the commit.
      await this.claimAddress(tx, email);
      return tx.vendorInvite.create({
        data: {
          vendorId,
          email,
          name: dto.name.trim(),
          jobTitle: dto.jobTitle?.trim() || null,
          tokenHash: sha256(raw),
          expiresAt: new Date(Date.now() + INVITE_TTL_MS),
          invitedById: user.id,
        },
      });
    });
    await this.sendInvite(invite, raw, vendorId, user.id);
    return { id: invite.id, email: invite.email, name: invite.name, jobTitle: invite.jobTitle, expiresAt: invite.expiresAt };
  }

  @VendorScoped({ access: 'draft', ownerOnly: true })
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('invites/:id/resend')
  @ApiOperation({ summary: 'Send a pending invitation again with a fresh link and expiry' })
  async resend(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const invite = await this.tenant.assertOwned(await this.prisma.vendorInvite.findUnique({ where: { id } }), vendorId, {
      user,
      resourceType: 'VendorInvite',
      method: req.method,
      path: req.originalUrl,
    });
    if (invite.status !== VendorInviteStatus.PENDING) {
      throw new ConflictException({ code: 'INVITE_CLOSED', message: 'This invitation is no longer open.' });
    }
    const raw = randomBytes(32).toString('base64url');
    const updated = await this.prisma.$transaction(async (tx) => {
      // An expired invitation comes alive again, and the address may have a newer one by now.
      await this.claimAddress(tx, invite.email, id);
      const [row] = await tx.vendorInvite.updateManyAndReturn({
        where: { id, status: VendorInviteStatus.PENDING },
        data: { tokenHash: sha256(raw), expiresAt: new Date(Date.now() + INVITE_TTL_MS) },
      });
      if (!row) throw new ConflictException({ code: 'INVITE_CLOSED', message: 'This invitation is no longer open.' });
      return row;
    });
    await this.sendInvite(updated, raw, vendorId, user.id);
    return { id: updated.id, expiresAt: updated.expiresAt };
  }

  /** Holds the address to the end of the transaction; refuses when an open invitation (other than `own`) exists in any store. */
  private async claimAddress(tx: Prisma.TransactionClient, email: string, own?: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`vendor-invite:${email}`}, 0))`;
    const pending = await tx.vendorInvite.findFirst({
      where: { email, status: VendorInviteStatus.PENDING, expiresAt: { gt: new Date() }, ...(own && { id: { not: own } }) },
    });
    if (pending) throw new ConflictException({ code: 'INVITE_PENDING', message: 'This e-mail already has a pending invitation.' });
  }

  @VendorScoped({ access: 'draft', ownerOnly: true })
  @Delete('invites/:id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Withdraw a pending invitation' })
  async revoke(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<void> {
    const invite = await this.tenant.assertOwned(await this.prisma.vendorInvite.findUnique({ where: { id } }), vendorId, {
      user,
      resourceType: 'VendorInvite',
      method: req.method,
      path: req.originalUrl,
    });
    if (invite.status === VendorInviteStatus.PENDING) {
      await this.prisma.vendorInvite.update({ where: { id }, data: { status: VendorInviteStatus.REVOKED } });
    }
  }

  @VendorScoped({ access: 'draft', ownerOnly: true })
  @Patch('members/:id')
  @ApiOperation({ summary: 'Change a member\'s job title' })
  async updateMember(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateMemberDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.tenant.assertOwned(await this.prisma.vendorMember.findUnique({ where: { id } }), vendorId, {
      user,
      resourceType: 'VendorMember',
      method: req.method,
      path: req.originalUrl,
    });
    const updated = await this.prisma.vendorMember.update({ where: { id }, data: { jobTitle: dto.jobTitle.trim() || null } });
    return { id: updated.id, jobTitle: updated.jobTitle };
  }

  @VendorScoped({ access: 'draft', ownerOnly: true })
  @Delete('members/:id')
  @StepUp('vendor.team.remove')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove a member; their sessions end immediately' })
  async removeMember(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<void> {
    const member = await this.tenant.assertOwned(await this.prisma.vendorMember.findUnique({ where: { id } }), vendorId, {
      user,
      resourceType: 'VendorMember',
      method: req.method,
      path: req.originalUrl,
    });
    if (member.role === VendorMemberRole.OWNER) {
      throw new BadRequestException({ code: 'OWNER_CANNOT_BE_REMOVED', message: 'The account owner cannot be removed.' });
    }
    await this.prisma.$transaction([
      this.prisma.vendorMember.delete({ where: { id } }),
      this.prisma.refreshToken.updateMany({ where: { userId: member.userId, revokedAt: null }, data: { revokedAt: new Date() } }),
    ]);
  }

  @Get('notifications')
  @ApiOperation({ summary: 'My notification preferences (defaults filled in)' })
  async notifications(@CurrentUser() user: AuthUser) {
    const member = await this.prisma.vendorMember.findUniqueOrThrow({ where: { userId: user.id }, select: { notificationPrefs: true } });
    return { events: NOTIFICATION_EVENTS, channels: NOTIFICATION_CHANNELS, prefs: { ...DEFAULT_PREFS, ...((member.notificationPrefs as object | null) ?? {}) } };
  }

  @Put('notifications')
  @ApiOperation({ summary: 'Save my notification preferences' })
  async saveNotifications(@CurrentUser() user: AuthUser, @Body() dto: NotificationPrefsDto) {
    const prefs: Partial<NotificationPrefs> = {};
    for (const [event, channel] of Object.entries(dto.prefs)) {
      if (!(NOTIFICATION_EVENTS as readonly string[]).includes(event) || !(NOTIFICATION_CHANNELS as readonly string[]).includes(channel)) {
        throw new BadRequestException({ code: 'PREFS_INVALID', message: `Unknown notification setting ${event}.` });
      }
      prefs[event as keyof NotificationPrefs] = channel as NotificationPrefs[keyof NotificationPrefs];
    }
    const merged = { ...DEFAULT_PREFS, ...prefs };
    await this.prisma.vendorMember.update({ where: { userId: user.id }, data: { notificationPrefs: merged } });
    return { prefs: merged };
  }

  private async sendInvite(
    invite: { email: string; name: string },
    rawToken: string,
    vendorId: string,
    inviterId: string,
  ): Promise<void> {
    const [vendor, inviter] = await Promise.all([
      this.prisma.vendorProfile.findUniqueOrThrow({ where: { id: vendorId }, select: { companyName: true } }),
      this.prisma.user.findUniqueOrThrow({ where: { id: inviterId }, select: { name: true } }),
    ]);
    await this.mail.sendVendorInvite(invite.email, invite.name, vendor.companyName, inviter.name, rawToken);
  }
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
