import { Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsEnum, IsIn, IsOptional, IsString, Length, MaxLength } from 'class-validator';
import { AuditService } from '../audit/audit.service';
import { REASON_CODES, type ReasonCode } from '../audit/reason-codes';
import { type AuthUser } from '../auth/auth.types';
import { claimLost } from '../common/claim';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { PageQueryDto, pageArgs, paged } from '../common/pagination';
import { type Prisma, Role, VendorStatus } from '../generated/prisma/client';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';

class DecisionDto {
  @ApiPropertyOptional({ maxLength: 500, description: 'Shown to the applicant.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @ApiPropertyOptional({ enum: REASON_CODES })
  @IsOptional()
  @IsIn(REASON_CODES)
  reasonCode?: ReasonCode;
}

class RejectDto {
  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Shown to the applicant.' })
  @IsString()
  @Length(3, 500)
  reason!: string;

  @ApiPropertyOptional({ enum: REASON_CODES })
  @IsOptional()
  @IsIn(REASON_CODES)
  reasonCode?: ReasonCode;
}

class ListVendorsQuery extends PageQueryDto {
  @ApiPropertyOptional({ enum: VendorStatus })
  @IsOptional()
  @IsEnum(VendorStatus)
  status?: VendorStatus;

  @ApiPropertyOptional({ maxLength: 100, description: 'Store name, contact name, e-mail or tax number' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ enum: ['newest', 'oldest'], default: 'newest' })
  @IsOptional()
  @IsIn(['newest', 'oldest'])
  sort?: 'newest' | 'oldest';
}

type VendorAction = 'approve' | 'reject' | 'suspend' | 'reinstate' | 'reopen';

/** The only moves these endpoints make; anything else answers 409 VENDOR_TRANSITION. */
const TRANSITIONS: Record<VendorAction, { from: VendorStatus; to: VendorStatus }> = {
  approve: { from: VendorStatus.PENDING, to: VendorStatus.APPROVED },
  reject: { from: VendorStatus.PENDING, to: VendorStatus.REJECTED },
  suspend: { from: VendorStatus.APPROVED, to: VendorStatus.SUSPENDED },
  // A04 "Yeniden aç": a suspension is lifted, or a rejected application goes back to the queue.
  reinstate: { from: VendorStatus.SUSPENDED, to: VendorStatus.APPROVED },
  reopen: { from: VendorStatus.REJECTED, to: VendorStatus.PENDING },
};

/** FR-ADM-01 — vendor applications and accounts (A01–A05). */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/vendors')
export class AdminVendorsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Vendor applications/accounts: filter, search and page in SQL' })
  async list(@Query() query: ListVendorsQuery) {
    const q = query.q?.trim();
    const where: Prisma.VendorProfileWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(q
        ? {
            OR: [
              { companyName: { contains: q, mode: 'insensitive' } },
              { taxId: { contains: q } },
              { user: { email: { contains: q, mode: 'insensitive' } } },
              { user: { name: { contains: q, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.vendorProfile.findMany({
        where,
        orderBy: [{ createdAt: query.sort === 'oldest' ? 'asc' : 'desc' }, { id: 'asc' }],
        ...pageArgs(query),
        include: {
          user: { select: { email: true, name: true, emailVerified: true } },
          locations: true,
          plan: { select: { code: true, name: true, listingQuota: true } },
          _count: { select: { products: true } },
        },
      }),
      this.prisma.vendorProfile.count({ where }),
    ]);
    return paged(
      rows.map((v) => ({ ...v, averageRating: Number(v.averageRating) })),
      total,
      query,
    );
  }

  @Get(':id')
  @ApiOperation({ summary: 'Vendor application detail' })
  async detail(@Param('id', ParseUUIDPipe) id: string) {
    const vendor = await this.prisma.vendorProfile.findUnique({
      where: { id },
      include: {
        user: { select: { email: true, name: true, emailVerified: true, createdAt: true } },
        locations: true,
        plan: true,
        decidedBy: { select: { id: true, name: true } },
      },
    });
    if (!vendor) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Vendor not found.' });
    return { ...vendor, averageRating: Number(vendor.averageRating), plan: { ...vendor.plan, price: Number(vendor.plan.price) } };
  }

  @Post(':id/approve')
  @ApiOperation({ summary: 'Approve a pending application (PENDING → APPROVED); the applicant is notified' })
  approve(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DecisionDto, @CurrentUser() admin: AuthUser) {
    return this.decide(id, 'approve', admin, dto.reason, dto.reasonCode);
  }

  @Post(':id/reject')
  @ApiOperation({ summary: 'Reject a pending application with a reason (PENDING → REJECTED); the applicant is notified' })
  reject(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectDto, @CurrentUser() admin: AuthUser) {
    return this.decide(id, 'reject', admin, dto.reason, dto.reasonCode);
  }

  @Post(':id/suspend')
  @ApiOperation({ summary: 'Suspend an approved vendor (APPROVED → SUSPENDED): listings hidden, portal read-only' })
  suspend(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectDto, @CurrentUser() admin: AuthUser) {
    return this.decide(id, 'suspend', admin, dto.reason, dto.reasonCode);
  }

  @Post(':id/reinstate')
  @ApiOperation({ summary: 'Lift a suspension (SUSPENDED → APPROVED) with a reason; the vendor is notified' })
  reinstate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectDto, @CurrentUser() admin: AuthUser) {
    return this.decide(id, 'reinstate', admin, dto.reason, dto.reasonCode);
  }

  @Post(':id/reopen')
  @ApiOperation({ summary: 'Send a rejected application back to review (REJECTED → PENDING) with a reason' })
  reopen(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectDto, @CurrentUser() admin: AuthUser) {
    return this.decide(id, 'reopen', admin, dto.reason, dto.reasonCode);
  }

  private async decide(id: string, action: VendorAction, admin: AuthUser, reason?: string, reasonCode?: ReasonCode) {
    const { from, to } = TRANSITIONS[action];
    const note = reason?.trim() || null;
    const decidedAt = new Date();
    const vendor = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.vendorProfile.updateMany({
        where: { id, status: from },
        // A reopened application waits again; the old rejection text must not read as the current decision.
        data: { status: to, decisionReason: action === 'reopen' ? null : note, decidedAt, decidedById: admin.id },
      });
      if (claimed.count === 0) {
        const exists = (await tx.vendorProfile.count({ where: { id } })) > 0;
        throw claimLost(exists, { code: 'VENDOR_TRANSITION', message: `Only a ${from} vendor can be ${to.toLowerCase()}.` }, 'Vendor not found.');
      }
      const row = await tx.vendorProfile.findUniqueOrThrow({
        where: { id },
        select: { id: true, companyName: true, status: true, decidedAt: true, user: { select: { email: true } } },
      });
      await this.audit.record(
        { actorId: admin.id, action: `vendor.${action}`, targetType: 'vendor', targetId: id, targetLabel: row.companyName, reasonCode, note, metadata: { from, to } },
        tx,
      );
      return row;
    });

    if (action === 'suspend') void this.mail.sendVendorSuspended(vendor.user.email, vendor.companyName, note ?? undefined);
    else if (action === 'reopen') void this.mail.sendVendorReopened(vendor.user.email, vendor.companyName);
    else void this.mail.sendVendorDecision(vendor.user.email, vendor.companyName, action !== 'reject', action === 'reject' ? (note ?? undefined) : undefined);
    return { id: vendor.id, status: vendor.status, decidedAt: vendor.decidedAt };
  }
}
