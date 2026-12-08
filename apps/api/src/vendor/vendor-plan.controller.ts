import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { PlanAudience, Role } from '../generated/prisma/client';
import { VENDOR_APPLICATION_PLAN } from '../bootstrap/plans';
import { isPanelDemoVendorSlug } from '../common/demo-vendors';
import { PrismaService } from '../prisma/prisma.service';
import { VendorScoped } from '../tenancy/tenant.guard';
import { monthWindow, quotaUsage } from './quota-usage';

/**
 * V27 Plan ve Kota [FR-SUB-01, FR-SUB-02, FR-SUB-03]: the plans a vendor can pick from and how much of the
 * current plan has been used. Switching plans stays on `POST vendor/me/plan`.
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'any' })
@Controller('vendor/plan')
export class VendorPlanController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @ApiOperation({ summary: 'Vendor plans, the current plan and this month\'s quota usage' })
  async overview(@VendorId() vendorId: string) {
    const { start, end } = monthWindow();
    const vendor = await this.prisma.vendorProfile.findUniqueOrThrow({
      where: { id: vendorId },
      select: { planId: true, plan: true, status: true, slug: true },
    });
    // P7 (D3): an applicant is offered nothing (no cards, no prices) until listing terms exist; everyone else sees the
    // public plans plus their own current plan, so the imported and platform vendors keep their "current plan" card.
    const application = vendor.plan.code === VENDOR_APPLICATION_PLAN;
    // S4-01 §2: the panel demo store sees no plan name and no price either (no cards; the usage lines stay).
    const planHidden = isPanelDemoVendorSlug(vendor.slug);
    const [plans, usage] = await Promise.all([
      application || planHidden
        ? Promise.resolve([])
        : this.prisma.planDefinition.findMany({
            where: { audience: PlanAudience.VENDOR, OR: [{ isPublic: true }, { id: vendor.planId }] },
            orderBy: { sortOrder: 'asc' },
          }),
      quotaUsage(this.prisma, vendorId, vendor.plan),
    ]);
    return {
      currentPlanId: vendor.planId,
      currentPlanCode: vendor.plan.code,
      application,
      planHidden,
      vendorStatus: vendor.status,
      period: { start, end },
      usage,
      plans: plans.map((p) => ({
        id: p.id,
        code: p.code,
        name: p.name,
        period: p.period,
        price: Number(p.price),
        currency: p.currency,
        listingQuota: p.listingQuota,
        modelQuota: p.modelQuota,
        aiAllowance: p.aiEnabled ? p.aiAllowance : 0,
        visualSearchQuota: p.visualSearchQuota,
      })),
    };
  }
}
