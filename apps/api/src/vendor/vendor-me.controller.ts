import { Body, Controller, Get, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { VendorRole } from '../common/decorators/vendor-role.decorator';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { VENDOR_APPLICATION_PLAN } from '../bootstrap/plans';
import { VendorScanCreditsService } from '../billing/vendor-scan-credits.service';
import { Role, type VendorMemberRole } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { VendorScoped } from '../tenancy/tenant.guard';

import { VendorMeResponse } from './vendor-me.response';
import { StepUp } from '../auth/step-up/step-up.guard';
import { AppConfigService } from '../config/app-config.service';
import { vendorCanReadCommerce } from '../commerce/panel-access';

class SwitchVendorPlanDto {
  @ApiProperty({ example: 'vendor_pro_monthly' })
  @IsString()
  @Length(3, 60)
  planCode!: string;
}

/** Vendor's own profile, application status and quota (visible while PENDING too). */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'any' })
@Controller('vendor/me')
export class VendorMeController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
    private readonly scanCredits: VendorScanCreditsService,
    private readonly config: AppConfigService,
  ) {}

  @Get()
  @ApiOkResponse({ type: VendorMeResponse })
  @ApiOperation({ summary: 'Own vendor profile with status, plan and listing quota' })
  async me(@VendorId() vendorId: string, @VendorRole() memberRole: VendorMemberRole) {
    const [vendor, entitlements] = await Promise.all([
      this.prisma.vendorProfile.findUniqueOrThrow({
        where: { id: vendorId },
        include: { locations: true, _count: { select: { products: true, inquiries: true } } },
      }),
      this.entitlements.forVendor(vendorId),
    ]);
    // S6-5: the scan-credit balance (null for an applicant and for a vendor that is not APPROVED).
    const scan = entitlements.planHidden || entitlements.plan.code === VENDOR_APPLICATION_PLAN ? null : await this.scanCredits.balance(vendorId);
    return {
      id: vendor.id,
      companyName: vendor.companyName,
      slug: vendor.slug,
      status: vendor.status,
      decisionReason: vendor.decisionReason,
      decidedAt: vendor.decidedAt?.toISOString() ?? null,
      memberRole,
      ...(memberRole === 'OWNER' && this.config.get('COMMERCE_ENABLED') === 'on' && vendorCanReadCommerce(vendor.status, vendor.slug) && { commerceAvailable: true }),
      locations: vendor.locations.map(({ id, name, address, city, district, latitude }) => ({
        id, name, address, city, district, latitude,
      })),
      _count: { products: vendor._count.products, inquiries: vendor._count.inquiries },
      entitlements: {
        plan: { name: entitlements.plan.name, code: entitlements.plan.code },
        planHidden: entitlements.planHidden,
        activeListings: { used: entitlements.activeListings.used, limit: entitlements.activeListings.limit },
        scanCredits: scan && { balance: scan.balance, monthly: scan.monthly },
      },
    };
  }

  @VendorScoped({ access: 'draft', ownerOnly: true })
  @Post('plan')
  @StepUp('vendor.plan')
  @ApiOperation({ summary: 'Switch vendor plan; paid plans answer PLAN_ADMIN_ONLY while payments are off; the panel demo store answers PLAN_CHANGE_NOT_ALLOWED' })
  switchPlan(@VendorId() vendorId: string, @Body() dto: SwitchVendorPlanDto) {
    return this.entitlements.switchVendorPlan(vendorId, dto.planCode);
  }
}
