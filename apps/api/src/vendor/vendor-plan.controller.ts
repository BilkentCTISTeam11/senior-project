import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { InteractionType, ModelRequestStatus, PlanAudience, ProductStatus, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { VendorScoped } from '../tenancy/tenant.guard';

/** Quota periods are calendar months (UTC), the same window the 3D model requests use. */
function monthWindow(now = new Date()): { start: Date; end: Date } {
  return {
    start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
    end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
  };
}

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
      select: { planId: true, plan: true },
    });
    const [plans, products, aiUsed, modelsUsed, visualSearchUsed] = await Promise.all([
      this.prisma.planDefinition.findMany({
        where: { audience: PlanAudience.VENDOR },
        orderBy: { sortOrder: 'asc' },
      }),
      this.prisma.product.count({ where: { vendorId, status: ProductStatus.ACTIVE, deletedAt: null } }),
      this.prisma.vendorAiUsage.count({ where: { vendorId, createdAt: { gte: start, lt: end } } }),
      this.prisma.modelRequest.count({
        where: { vendorId, createdAt: { gte: start, lt: end }, status: { not: ModelRequestStatus.REJECTED } },
      }),
      this.prisma.interactionEvent.count({
        where: {
          type: InteractionType.VISUAL_SEARCH,
          createdAt: { gte: start, lt: end },
          product: { vendorId },
        },
      }),
    ]);
    const plan = vendor.plan;
    const usage = [
      { key: 'products', used: products, limit: plan.listingQuota },
      { key: 'ai', used: aiUsed, limit: plan.aiEnabled ? plan.aiAllowance : 0 },
      { key: 'models', used: modelsUsed, limit: plan.modelQuota },
      { key: 'visualSearch', used: visualSearchUsed, limit: plan.visualSearchQuota },
    ];
    return {
      currentPlanId: vendor.planId,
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
