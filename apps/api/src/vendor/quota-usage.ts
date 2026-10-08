import { InteractionType, ModelRequestStatus, type PlanDefinition, ProductStatus } from '../generated/prisma/client';
import { type PrismaService } from '../prisma/prisma.service';

/** Quota periods are calendar months (UTC), the same window the 3D model requests use. */
export function monthWindow(now = new Date()): { start: Date; end: Date } {
  return {
    start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
    end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
  };
}

export interface QuotaUsage {
  key: 'products' | 'ai' | 'models' | 'visualSearch';
  used: number;
  limit: number | null;
}

/**
 * V27 / A25: how much of the plan a vendor used this month. Shared by the vendor's plan page and the admin
 * vendor detail so both show the same numbers. AI usage is read from VendorAiUsage as it is (0 while the
 * AI assistant is not built).
 */
export async function quotaUsage(
  prisma: PrismaService,
  vendorId: string,
  plan: Pick<PlanDefinition, 'listingQuota' | 'aiEnabled' | 'aiAllowance' | 'modelQuota' | 'visualSearchQuota'>,
  now = new Date(),
): Promise<QuotaUsage[]> {
  const { start, end } = monthWindow(now);
  const [products, aiUsed, modelsUsed, visualSearchUsed] = await Promise.all([
    prisma.product.count({ where: { vendorId, status: ProductStatus.ACTIVE, deletedAt: null } }),
    prisma.vendorAiUsage.count({ where: { vendorId, createdAt: { gte: start, lt: end } } }),
    prisma.modelRequest.count({
      where: { vendorId, createdAt: { gte: start, lt: end }, status: { not: ModelRequestStatus.REJECTED } },
    }),
    prisma.interactionEvent.count({
      where: { type: InteractionType.VISUAL_SEARCH, createdAt: { gte: start, lt: end }, product: { vendorId } },
    }),
  ]);
  return [
    { key: 'products', used: products, limit: plan.listingQuota },
    { key: 'ai', used: aiUsed, limit: plan.aiEnabled ? plan.aiAllowance : 0 },
    { key: 'models', used: modelsUsed, limit: plan.modelQuota },
    { key: 'visualSearch', used: visualSearchUsed, limit: plan.visualSearchQuota },
  ];
}
