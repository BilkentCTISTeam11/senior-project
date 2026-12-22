import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { PlanAudience, Role, VendorStatus } from '../generated/prisma/client';
import { VENDOR_APPLICATION_PLAN } from '../bootstrap/plans';
import { isPanelDemoVendorSlug } from '../common/demo-vendors';
import { PrismaService } from '../prisma/prisma.service';
import { VendorScanCreditsService } from '../billing/vendor-scan-credits.service';
import { VendorScoped } from '../tenancy/tenant.guard';
import { monthWindow, quotaUsage } from './quota-usage';

/**
 * V27 Plan ve Kota [FR-SUB-01, FR-SUB-02, FR-SUB-03]: the vendor plans, the current plan and how much of it has been used.
 * S6-5 (§4.7): the only place a vendor sees vendor prices (TRY and USD; `GET /plans` never lists vendor rows) and its scan-credit
 * balance. Paid plans are assigned by an admin while payments are off (`POST /admin/vendors/:id/plan`).
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'any' })
@Controller('vendor/plan')
export class VendorPlanController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scanCredits: VendorScanCreditsService,
  ) {}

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
    const application = vendor.status === VendorStatus.PENDING || vendor.plan.code === VENDOR_APPLICATION_PLAN;
    // S4-01 §2: the panel demo store sees no plan name and no price either (no cards; the usage lines stay).
    const planHidden = isPanelDemoVendorSlug(vendor.slug);
    const [plans, usage, scan] = await Promise.all([
      application || planHidden
        ? Promise.resolve([])
        : this.prisma.planDefinition.findMany({
            where: { audience: PlanAudience.VENDOR, OR: [{ isPublic: true }, { id: vendor.planId }] },
            orderBy: { sortOrder: 'asc' },
          }),
      quotaUsage(this.prisma, vendorId, vendor.plan),
      planHidden ? Promise.resolve(null) : this.scanCredits.balance(vendorId),
    ]);
    return {
      currentPlanId: vendor.planId,
      currentPlanCode: vendor.plan.code,
      application,
      planHidden,
      vendorStatus: vendor.status,
      period: { start, end },
      usage,
      /** S6-5: scan credits (null for an applicant or a vendor that is not APPROVED). Unused credits stay spendable for 3 months. */
      scanCredits: scan && {
        balance: scan.balance,
        monthly: scan.monthly,
        granted: scan.granted,
        nextExpiry: scan.nextExpiry && { at: scan.nextExpiry.at.toISOString(), amount: scan.nextExpiry.amount },
      },
      plans: plans.map((p) => ({
        id: p.id,
        code: p.code,
        name: p.name,
        period: p.period,
        price: Number(p.price),
        currency: p.currency,
        priceUsdCents: p.priceUsdCents,
        scanCreditsMonthly: p.scanCreditsMonthly,
        listingQuota: p.listingQuota,
        modelQuota: p.modelQuota,
        aiAllowance: p.aiEnabled ? p.aiAllowance : 0,
        visualSearchQuota: p.visualSearchQuota,
      })),
    };
  }
}
