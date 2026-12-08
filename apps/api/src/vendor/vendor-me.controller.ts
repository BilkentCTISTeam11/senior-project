import { Body, Controller, Get, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { VendorRole } from '../common/decorators/vendor-role.decorator';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { Role, type VendorMemberRole } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { VendorScoped } from '../tenancy/tenant.guard';

import { VendorMeResponse } from './vendor-me.response';
import { StepUp } from '../auth/step-up/step-up.guard';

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
    return {
      id: vendor.id,
      companyName: vendor.companyName,
      slug: vendor.slug,
      status: vendor.status,
      decisionReason: vendor.decisionReason,
      decidedAt: vendor.decidedAt?.toISOString() ?? null,
      memberRole,
      locations: vendor.locations.map(({ id, name, address, city, district, latitude }) => ({
        id, name, address, city, district, latitude,
      })),
      _count: { products: vendor._count.products, inquiries: vendor._count.inquiries },
      entitlements: {
        plan: { name: entitlements.plan.name, code: entitlements.plan.code },
        planHidden: entitlements.planHidden,
        activeListings: { used: entitlements.activeListings.used, limit: entitlements.activeListings.limit },
      },
    };
  }

  @VendorScoped({ access: 'draft', ownerOnly: true })
  @Post('plan')
  @StepUp('vendor.plan')
  @ApiOperation({
    summary: 'Switch vendor plan — entitlements change directly, no payment (FR-SUB-02, CON-02); 403 PLAN_CHANGE_NOT_ALLOWED for the panel demo store',
  })
  switchPlan(@VendorId() vendorId: string, @Body() dto: SwitchVendorPlanDto) {
    return this.entitlements.switchVendorPlan(vendorId, dto.planCode);
  }
}
