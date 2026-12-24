import { Body, ConflictException, Controller, ForbiddenException, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiConflictResponse, ApiOkResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, Length } from 'class-validator';
import { AuditService } from '../audit/audit.service';
import { type AuthUser } from '../auth/auth.types';
import { MfaNoticesService } from '../auth/mfa/mfa-notices.service';
import { resetMfa } from '../auth/mfa/mfa-reset';
import { MfaService } from '../auth/mfa/mfa.service';
import { StepUp } from '../auth/step-up/step-up.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { isPlatformVendor, PLATFORM_VENDOR_LOCKED } from '../config-lines/platform-owner';
import { Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAreas, NotOnPhone } from './admin-access';

class VendorMfaResetDto {
  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Why, and how the person was checked. For the audit log; not shown to the vendor.' })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(3, 500)
  reason!: string;
}

class VendorMfaResetResponse {
  @ApiProperty({ type: Number }) sessionsClosed!: number;
}

/**
 * GENEL-17 (z8tj1j2xb0): the way back in for a vendor whose sign-in code is lost or was set up by somebody else. The admin checks who
 * is asking first (the dialog says how). Never for an admin (the team page has its own, super admins only) or a customer.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('vendors')
@Controller('admin/vendors/:id/members/:userId/mfa')
export class AdminVendorMfaController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mfa: MfaService,
    private readonly audit: AuditService,
    private readonly notices: MfaNoticesService,
  ) {}

  @Post('reset')
  @StepUp('admin.vendor.mfa_reset')
  @NotOnPhone()
  @HttpCode(200)
  @ApiOperation({ summary: "Remove the sign-in code and recovery codes of a store's owner or member; their sessions are closed and they get a mail (audited)" })
  @ApiOkResponse({ type: VendorMfaResetResponse })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'MFA_NOT_SET_UP or PLATFORM_VENDOR_LOCKED' })
  async reset(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: VendorMfaResetDto,
    @CurrentUser() admin: AuthUser,
  ): Promise<VendorMfaResetResponse> {
    if (this.mfa.modeFor(Role.VENDOR_USER) === 'off') throw new ForbiddenException({ code: 'MFA_DISABLED', message: 'Sign-in codes are not turned on.' });
    if (await isPlatformVendor(this.prisma, id)) throw new ConflictException(PLATFORM_VENDOR_LOCKED);
    const sessionsClosed = await this.prisma.$transaction(async (tx) => {
      const member = await tx.vendorMember.findFirst({
        where: { vendorId: id, userId, user: { role: Role.VENDOR_USER, deletedAt: null } },
        select: { role: true, vendor: { select: { companyName: true } } },
      });
      if (!member) throw new NotFoundException({ code: 'NOT_FOUND', message: 'This account does not belong to the store.' });
      const out = await resetMfa(tx, userId);
      // Rolls everything back; the second of two resets at once ends here too.
      if (!out.hadFactor) throw new ConflictException({ code: 'MFA_NOT_SET_UP', message: 'This account has no sign-in code.' });
      await this.audit.record(
        {
          actorId: admin.id,
          action: 'vendor.mfa_reset',
          targetType: 'vendor',
          targetId: id,
          targetLabel: member.vendor.companyName,
          note: dto.reason,
          metadata: { userId, memberRole: member.role, sessionsClosed: out.sessionsClosed },
        },
        tx,
      );
      return out.sessionsClosed;
    });
    this.mfa.clearAttempts(userId);
    void this.notices.send('reset', userId, { actorId: admin.id });
    return { sessionsClosed };
  }
}
