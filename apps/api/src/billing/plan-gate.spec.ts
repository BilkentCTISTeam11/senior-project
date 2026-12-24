import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminUsersController } from '../admin/admin-users.controller';
import { AdminVendorsController } from '../admin/admin-vendors.controller';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { PlansController } from '../plans/plans.controller';
import type { PrismaService } from '../prisma/prisma.service';
import { UsersController } from '../users/users.controller';
import { CREDIT_COSTS } from './catalogue';
import { assertSelfServePlan, isPaidPlan } from './plan-gate';

const row = (code: string, over: Record<string, unknown> = {}) => ({
  id: code, code, name: code, audience: 'END_USER', period: code === 'user_free' ? 'NONE' : 'MONTHLY', isDefault: code === 'user_free', isPublic: true,
  price: code === 'user_free' ? 0 : 999, priceUsdCents: code === 'user_free' ? null : 1999, currency: 'TRY', monthlyCredits: code === 'user_free' ? 20 : 400,
  modes: ['fast', 'auto'], roomQuota: 3, placementQuota: 10, placementTotalQuota: 30, captureEnabled: true, sortOrder: 0,
  aiDailyAttempts: 10, chatDailyMessages: 30, aiMonthlyCostCapCents: 50, chatTiers: ['fast'], designQuota: 3, buildingQuota: 0, listingQuota: null, aiAllowance: 20,
  ...over,
});

describe('S6 §4.9 self-service plan gate', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('a free plan passes; a paid one (TL or USD price) is PLAN_ADMIN_ONLY while payments are off', () => {
    expect(isPaidPlan({ price: 0 as never, priceUsdCents: null })).toBe(false);
    expect(isPaidPlan({ price: 0 as never, priceUsdCents: 4900 })).toBe(true);
    expect(() => assertSelfServePlan({ price: 0 as never, priceUsdCents: null }, {})).not.toThrow();
    expect(() => assertSelfServePlan({ price: 999 as never, priceUsdCents: 1999 }, { PAYMENTS_ENABLED: 'false' })).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: 'PLAN_ADMIN_ONLY' }) }));
    expect(() => assertSelfServePlan({ price: 0 as never, priceUsdCents: 4900 }, {})).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: 'PLAN_ADMIN_ONLY' }) }));
  });

  it('with PAYMENTS_ENABLED=true a paid plan is still never granted for free: no checkout exists (503)', () => {
    expect(() => assertSelfServePlan({ price: 999 as never, priceUsdCents: 1999 }, { PAYMENTS_ENABLED: 'true' })).toThrow(expect.objectContaining({ status: 503, response: expect.objectContaining({ code: 'PAYMENTS_UNAVAILABLE' }) }));
  });

  const usersController = (plans: Record<string, ReturnType<typeof row>>) => {
    const prisma = { planDefinition: { findUnique: vi.fn(async ({ where }: { where: { code: string } }) => plans[where.code] ?? null) } };
    const entitlements = { switchUserPlan: vi.fn(async () => ({ refundQuote: null })) };
    return { controller: new UsersController(prisma as never, entitlements as never, 1, {} as never, {} as never, {} as never, {} as never), entitlements };
  };
  const customer = { id: 'u1' } as never;

  it('POST /users/me/plan accepts only the default free plan', async () => {
    const { controller, entitlements } = usersController({ user_free: row('user_free'), user_pro_monthly: row('user_pro_monthly'), user_custom: row('user_custom', { isDefault: false }), user_hidden: row('user_hidden', { isDefault: false, isPublic: false, price: 999 }), vendor_pro_monthly: row('vendor_pro_monthly', { audience: 'VENDOR' }) });
    await expect(controller.switchPlan(customer, { planCode: 'user_free' })).resolves.toEqual({ refundQuote: null });
    expect(entitlements.switchUserPlan).toHaveBeenCalledWith('u1', 'user_free');
    await expect(controller.switchPlan(customer, { planCode: 'user_pro_monthly' })).rejects.toMatchObject({ status: 403, response: { code: 'PLAN_ADMIN_ONLY' } });
    await expect(controller.switchPlan(customer, { planCode: 'user_custom' })).rejects.toMatchObject({ status: 403, response: { code: 'PLAN_ADMIN_ONLY' } });
    await expect(controller.switchPlan(customer, { planCode: 'vendor_pro_monthly' })).rejects.toMatchObject({ response: { code: 'PLAN_UNKNOWN' } });
    // A hidden plan is unknown, even a paid one (checked before the admin-only gate).
    await expect(controller.switchPlan(customer, { planCode: 'user_hidden' })).rejects.toMatchObject({ response: { code: 'PLAN_UNKNOWN' } });
    await expect(controller.switchPlan(customer, { planCode: 'nope' })).rejects.toMatchObject({ response: { code: 'PLAN_UNKNOWN' } });
    expect(entitlements.switchUserPlan).toHaveBeenCalledTimes(1);
  });
});

describe('S6 §4.9 vendor plan switch', () => {
  const vendorService = (current: string, target: ReturnType<typeof row>) => {
    const update = vi.fn(async () => ({}));
    const tx = {
      $queryRaw: vi.fn(async () => []),
      planDefinition: { findUnique: vi.fn(async () => target) },
      vendorProfile: {
        findUniqueOrThrow: vi.fn(async () => ({
          planId: current, slug: 'shop', status: 'PENDING',
          plan: { id: current, code: current, scanCreditsMonthly: 0 },
        })),
        update,
      },
    };
    const prisma = {
      vendorProfile: { findUniqueOrThrow: vi.fn(async () => ({ plan: { id: target.id, code: target.code, name: target.name, period: target.period, listingQuota: 200 } })) },
      product: { count: vi.fn(async () => 0) },
      $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    return { service: new EntitlementsService(prisma as unknown as PrismaService, {} as never), update, tx };
  };
  const vendorPro = row('vendor_pro_monthly', { audience: 'VENDOR', price: 0, priceUsdCents: 4900 });

  it('the store itself gets PLAN_ADMIN_ONLY for every paid plan while payments are off', async () => {
    const { service, update } = vendorService('vendor_free_x', vendorPro);
    await expect(service.switchVendorPlan('v1', 'vendor_pro_monthly')).rejects.toMatchObject({ response: { code: 'PLAN_ADMIN_ONLY' } });
    expect(update).not.toHaveBeenCalled();
  });

  it('an applicant still gets PLAN_APPLICATION_PENDING on its own; an admin may assign it a paid plan, audited in the same transaction', async () => {
    const own = vendorService('vendor_application', vendorPro);
    await expect(own.service.switchVendorPlan('v1', 'vendor_pro_monthly')).rejects.toMatchObject({ response: { code: 'PLAN_APPLICATION_PENDING' } });
    const admin = vendorService('vendor_application', vendorPro);
    const inTx = vi.fn(async () => undefined);
    await admin.service.switchVendorPlan('v1', 'vendor_pro_monthly', { by: 'admin', inTx });
    // S6-5: the switch restarts the plan month the scan-credit grants count from.
    expect(admin.update).toHaveBeenCalledWith({ where: { id: 'v1' }, data: { planId: 'vendor_pro_monthly', planStartedAt: expect.any(Date) } });
    expect(inTx).toHaveBeenCalledWith(admin.tx, { from: { id: 'vendor_application', code: 'vendor_application' }, to: { id: 'vendor_pro_monthly', code: 'vendor_pro_monthly' } });
  });
});

describe('S6 §4.9 admin plan assignment', () => {
  it('POST /admin/users/:id/plan switches any END_USER plan and audits from, to and the quote in the switch transaction', async () => {
    const prisma = {
      systemSetting: { findUnique: vi.fn(async () => null) },
      user: { findFirst: vi.fn(async () => ({ id: 'u1', name: 'Ada' })) },
      vendorProfile: { findFirst: vi.fn(async () => null) },
    };
    const audit = { record: vi.fn(async () => undefined) };
    const tx = { marker: true };
    const quote = { currency: 'USD', perCreditE4: 500, unusedPlanCredits: 250, refundMinor: 1250, moneyMoves: false };
    const entitlements = {
      switchUserPlan: vi.fn(async (_id: string, _code: string, inTx: (t: unknown, c: unknown) => Promise<void>) => {
        await inTx(tx, { from: { id: 'f', code: 'user_free' }, to: { id: 'p', code: 'user_pro_monthly' }, refundQuote: quote });
        return { plan: { code: 'user_pro_monthly' }, refundQuote: quote };
      }),
    };
    const controller = new AdminUsersController(prisma as never, audit as never, {} as never, {} as never, entitlements as never);
    vi.spyOn(controller as unknown as { customer: (id: string) => Promise<unknown> }, 'customer').mockResolvedValue({ id: 'u1', name: 'Ada' });
    const out = await controller.assignPlan('u1', { planCode: 'user_pro_monthly', note: ' trial ' }, { id: 'admin', adminRole: 'SUPER_ADMIN' } as never);
    expect(out).toMatchObject({ plan: { code: 'user_pro_monthly' } });
    expect(entitlements.switchUserPlan).toHaveBeenCalledWith('u1', 'user_pro_monthly', expect.any(Function));
    expect(audit.record).toHaveBeenCalledWith(
      { actorId: 'admin', action: 'user.plan', targetType: 'user', targetId: 'u1', targetLabel: 'Ada', note: 'trial', metadata: { from: 'user_free', to: 'user_pro_monthly', refundQuote: quote } },
      tx,
    );
  });

  it('plan grants are SUPER_ADMIN only (the settings area is held by other writing roles too)', async () => {
    const entitlements = { switchUserPlan: vi.fn(), switchVendorPlan: vi.fn() };
    const users = new AdminUsersController({} as never, {} as never, {} as never, {} as never, entitlements as never);
    const vendors = new AdminVendorsController({} as never, {} as never, {} as never, {} as never, {} as never, entitlements as never, {} as never);
    const editor = { id: 'a2', adminRole: 'MODERATOR' } as never;
    await expect(users.assignPlan('u1', { planCode: 'user_pro_monthly' }, editor)).rejects.toMatchObject({ response: { code: 'ADMIN_AREA_FORBIDDEN' } });
    await expect(vendors.assignPlan('v1', { planCode: 'vendor_pro_monthly' }, editor)).rejects.toMatchObject({ response: { code: 'ADMIN_AREA_FORBIDDEN' } });
    expect(entitlements.switchUserPlan).not.toHaveBeenCalled(); expect(entitlements.switchVendorPlan).not.toHaveBeenCalled();
  });

  it('POST /admin/vendors/:id/plan assigns as admin and audits in the switch transaction', async () => {
    const prisma = { vendorProfile: { findUnique: vi.fn(async () => ({ companyName: 'Mobilya A.Ş.' })) }, systemSetting: { findUnique: vi.fn(async () => null) } };
    const audit = { record: vi.fn(async () => undefined) };
    const tx = { marker: true };
    const entitlements = {
      switchVendorPlan: vi.fn(async (_id: string, _code: string, options: { by: string; inTx: (t: unknown, c: unknown) => Promise<void> }) => {
        await options.inTx(tx, { from: { id: 'a', code: 'vendor_application' }, to: { id: 'b', code: 'vendor_business_monthly' } });
        return { plan: { code: 'vendor_business_monthly' } };
      }),
    };
    const controller = new AdminVendorsController(prisma as never, {} as never, audit as never, {} as never, {} as never, entitlements as never, {} as never);
    const platform = await import('../config-lines/platform-owner');
    vi.spyOn(platform, 'isPlatformVendor').mockResolvedValue(false);
    await controller.assignPlan('v1', { planCode: 'vendor_business_monthly' }, { id: 'admin', adminRole: 'SUPER_ADMIN' } as never);
    expect(entitlements.switchVendorPlan).toHaveBeenCalledWith('v1', 'vendor_business_monthly', expect.objectContaining({ by: 'admin' }));
    expect(audit.record).toHaveBeenCalledWith(
      { actorId: 'admin', action: 'vendor.plan', targetType: 'vendor', targetId: 'v1', targetLabel: 'Mobilya A.Ş.', note: undefined, metadata: { from: 'vendor_application', to: 'vendor_business_monthly' } },
      tx,
    );
  });
});

describe('S6 §4.8 GET /plans', () => {
  const controller = (rows: ReturnType<typeof row>[]) => {
    const findMany = vi.fn(async () => rows);
    return { list: new PlansController({ planDefinition: { findMany } } as never), findMany };
  };

  it('lists public END_USER plans with the whitelisted fields only, plus the credit price list', async () => {
    const { list, findMany } = controller([row('user_free'), row('user_pro_monthly')]);
    const out = await list.list();
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { isPublic: true, audience: 'END_USER' } }));
    expect(Object.keys(out.plans[0]!).sort()).toEqual(['captureEnabled', 'code', 'currency', 'isDefault', 'modes', 'monthlyCredits', 'name', 'period', 'placementQuota', 'placementTotalQuota', 'price', 'priceUsdCents', 'roomQuota', 'sortOrder']);
    expect(JSON.stringify(out)).not.toMatch(/aiDailyAttempts|chatDailyMessages|aiMonthlyCostCapCents|chatTiers|designQuota|buildingQuota|aiAllowance|listingQuota/);
    expect(out.plans[1]).toMatchObject({ code: 'user_pro_monthly', price: 999, priceUsdCents: 1999, monthlyCredits: 400 });
    expect(out.creditCosts).toEqual(CREDIT_COSTS);
    expect(out).toMatchObject({ defaultMode: 'auto', jobModes: { chat_message: ['fast', 'auto', 'balanced', 'strong'] }, addon: { blockCredits: 100, blockPriceUsdCents: 600 } });
  });

  it('answers audience=VENDOR (or any other audience) with an empty list and never reads vendor rows', async () => {
    const { list, findMany } = controller([row('vendor_pro_monthly', { audience: 'VENDOR' })]);
    expect((await list.list('VENDOR')).plans).toEqual([]);
    expect((await list.list('ANYTHING')).plans).toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
    expect((await list.list('END_USER')).plans).toHaveLength(1);
  });
});
