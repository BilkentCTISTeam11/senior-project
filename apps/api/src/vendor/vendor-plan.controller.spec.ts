import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service';
import type { VendorScanCreditsService } from '../billing/vendor-scan-credits.service';
import { VendorPlanController } from './vendor-plan.controller';

/** S6-5: GET /vendor/plan shows the vendor plans with USD prices and scan credits, and the scan balance; an applicant sees neither. */
describe('S6-5 VendorPlanController', () => {
  const planRow = (code: string, extra: Record<string, unknown> = {}) => ({
    id: code, code, name: code, period: code.endsWith('annual') ? 'ANNUAL' : 'MONTHLY', price: 0, currency: 'TRY', priceUsdCents: null,
    scanCreditsMonthly: 0, listingQuota: 200, modelQuota: 5, aiEnabled: true, aiAllowance: 30, visualSearchQuota: 500, ...extra,
  });
  const setup = (current: ReturnType<typeof planRow>) => {
    const findMany = vi.fn(async () => [
      planRow('vendor_pro_monthly', { priceUsdCents: 4900, scanCreditsMonthly: 200 }),
      planRow('vendor_business_annual', { priceUsdCents: 149000, scanCreditsMonthly: 700, listingQuota: 1000 }),
    ]);
    const prisma = {
      vendorProfile: { findUniqueOrThrow: vi.fn(async () => ({ planId: current.id, plan: current, status: 'APPROVED' })) },
      planDefinition: { findMany },
      product: { count: vi.fn(async () => 3) },
      vendorAiUsage: { count: vi.fn(async () => 0) },
      modelRequest: { count: vi.fn(async () => 0) },
      interactionEvent: { count: vi.fn(async () => 0) },
    };
    const scan = { balance: vi.fn(async () => ({ balance: 190, monthly: 200, nextExpiry: { at: new Date('2027-03-01T00:00:00Z'), amount: 190 } })) };
    return { controller: new VendorPlanController(prisma as unknown as PrismaService, scan as unknown as VendorScanCreditsService), findMany, scan };
  };

  it('lists the public vendor plans (plus the current one) with USD prices, listings and monthly scan credits, and the scan balance', async () => {
    const { controller, findMany, scan } = setup(planRow('vendor_pro_monthly', { priceUsdCents: 4900, scanCreditsMonthly: 200 }));
    const res = await controller.overview('v1');
    expect(findMany).toHaveBeenCalledWith({ where: { audience: 'VENDOR', OR: [{ isPublic: true }, { id: 'vendor_pro_monthly' }] }, orderBy: { sortOrder: 'asc' } });
    expect(scan.balance).toHaveBeenCalledWith('v1');
    expect(res.application).toBe(false);
    expect(res.scanCredits).toEqual({ balance: 190, monthly: 200, nextExpiry: { at: '2027-03-01T00:00:00.000Z', amount: 190 } });
    expect(res.plans).toEqual([
      expect.objectContaining({ code: 'vendor_pro_monthly', priceUsdCents: 4900, listingQuota: 200, scanCreditsMonthly: 200 }),
      expect.objectContaining({ code: 'vendor_business_annual', priceUsdCents: 149000, listingQuota: 1000, scanCreditsMonthly: 700 }),
    ]);
    expect(res.usage.map((u) => u.key)).toEqual(['products', 'ai', 'models', 'visualSearch']);
  });

  it('a vendor that is not approved (the service answers null) shows null scan credits but keeps its cards', async () => {
    const { controller, scan } = setup(planRow('vendor_pro_monthly', { priceUsdCents: 4900, scanCreditsMonthly: 200 }));
    scan.balance.mockResolvedValueOnce(null as never);
    const res = await controller.overview('v1');
    expect(res.scanCredits).toBeNull();
    expect(res.plans).toHaveLength(2);
  });

  it('an applicant gets no cards, no prices and no scan balance (the service answers null for a vendor that is not APPROVED)', async () => {
    const { controller, findMany, scan } = setup(planRow('vendor_application', { listingQuota: 0 }));
    scan.balance.mockResolvedValueOnce(null as never);
    const res = await controller.overview('v1');
    expect(res).toMatchObject({ application: true, plans: [], scanCredits: null });
    expect(findMany).not.toHaveBeenCalled();
  });

  it('OC-36: an approved vendor on any plan sees the credits an admin gave', async () => {
    const { controller, scan } = setup(planRow('vendor_application', { listingQuota: 0 }));
    scan.balance.mockResolvedValueOnce({ balance: 40, monthly: 0, granted: 40, nextExpiry: null } as never);
    expect((await controller.overview('v1')).scanCredits).toEqual({ balance: 40, monthly: 0, granted: 40, nextExpiry: null });
  });
});
