import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiQuery, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { Role, VendorStatus } from '../generated/prisma/client';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';

class DecisionDto {
  @ApiPropertyOptional({ maxLength: 500, description: 'Shown to the applicant (required when rejecting).' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

class RejectDto {
  @ApiProperty({ maxLength: 500, description: 'Shown to the applicant.' })
  @IsString()
  @MaxLength(500)
  reason!: string;
}

/** FR-ADM-01 — the only M-priority admin function in the First Increment. */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/vendors')
export class AdminVendorsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'List vendor applications/accounts by status' })
  @ApiQuery({ name: 'status', enum: VendorStatus, required: false })
  async list(@Query('status') status?: VendorStatus) {
    const vendors = await this.prisma.vendorProfile.findMany({
      where: status ? { status } : undefined,
      orderBy: { createdAt: 'desc' },
      include: {
        user: { select: { email: true, name: true, emailVerified: true } },
        locations: true,
        plan: { select: { code: true, name: true, listingQuota: true } },
        _count: { select: { products: true } },
      },
    });
    return vendors.map((v) => ({ ...v, averageRating: Number(v.averageRating) }));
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
  @ApiOperation({ summary: 'Approve a pending vendor application; applicant is notified' })
  async approve(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DecisionDto, @CurrentUser() admin: AuthUser) {
    return this.decide(id, VendorStatus.APPROVED, admin, dto.reason);
  }

  @Post(':id/reject')
  @ApiOperation({ summary: 'Reject a pending vendor application with a reason; applicant is notified' })
  async reject(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectDto, @CurrentUser() admin: AuthUser) {
    return this.decide(id, VendorStatus.REJECTED, admin, dto.reason);
  }

  @Post(':id/suspend')
  @ApiOperation({ summary: 'Suspend an approved vendor (listings hidden, portal read-only)' })
  async suspend(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectDto, @CurrentUser() admin: AuthUser) {
    return this.decide(id, VendorStatus.SUSPENDED, admin, dto.reason);
  }

  private async decide(id: string, status: VendorStatus, admin: AuthUser, reason?: string) {
    const vendor = await this.prisma.vendorProfile.findUnique({ where: { id }, include: { user: true } });
    if (!vendor) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Vendor not found.' });
    const updated = await this.prisma.vendorProfile.update({
      where: { id },
      data: { status, decisionReason: reason ?? null, decidedAt: new Date(), decidedById: admin.id },
    });
    if (status === VendorStatus.APPROVED || status === VendorStatus.REJECTED) {
      void this.mail.sendVendorDecision(
        vendor.user.email,
        vendor.companyName,
        status === VendorStatus.APPROVED,
        reason,
      );
    }
    return { id: updated.id, status: updated.status, decidedAt: updated.decidedAt };
  }
}
