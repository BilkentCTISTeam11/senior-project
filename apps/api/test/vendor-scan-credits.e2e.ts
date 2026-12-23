import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VendorScanCreditsService } from '../src/billing/vendor-scan-credits.service';
import { adminToken, bearer, createTestApp, registerVendor, unique, type TestApp } from './helpers/app';

/**
 * S6-5 (docs/tasks/plans/S6-00-plans-credits.md §4.7): vendor scan credits against the real database. An admin assigns
 * Satıcı Pro (the store cannot pick a paid plan itself), the month's grant appears once, a spend takes 10 and a refund gives
 * them back. No endpoint charges yet, so the spend goes through the exported service.
 */
describe('S6-5 vendor scan credits', () => {
  let t: TestApp;
  let admin: string;
  let scan: VendorScanCreditsService;
  const emails: string[] = [];
  let vendorId: string;
  let token: string;

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    scan = t.app.get(VendorScanCreditsService);
    const v = await registerVendor(t, `S6-5 Tarama ${unique('s65')}`);
    emails.push(v.email);
    token = v.accessToken;
    vendorId = (await t.http().get('/api/v1/vendor/me').set(bearer(token)).expect(200)).body.id;
  });

  const approve = () => t.http().post(`/api/v1/admin/vendors/${vendorId}/approve`).set(bearer(admin)).send({}).expect(201);
  const assign = (planCode: string) =>
    t.http().post(`/api/v1/admin/vendors/${vendorId}/plan`).set(bearer(admin)).send({ planCode, note: 'S6-5 e2e' }).expect(201);

  afterAll(async () => {
    if (!t) return;
    try {
      await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    } finally {
      await t.close();
    }
  });

  it('a PENDING vendor on Satıcı Pro gets no grants: null scan credits, VENDOR_NOT_APPROVED on spend', async () => {
    await assign('vendor_pro_monthly');
    const plan = await t.http().get('/api/v1/vendor/plan').set(bearer(token)).expect(200);
    expect(plan.body).toMatchObject({ application: true, scanCredits: null, plans: [] });
    expect((await t.http().get('/api/v1/vendor/me').set(bearer(token)).expect(200)).body.entitlements.scanCredits).toBeNull();
    await expect(scan.spend(vendorId, { kind: 'product_scan', operationKey: 'e2e:pending' })).rejects.toMatchObject({ response: { code: 'VENDOR_NOT_APPROVED' } });
    expect(await t.prisma.vendorScanGrant.count({ where: { vendorId } })).toBe(0);
    await assign('vendor_free');
    await approve();
  });

  it('an approved vendor on vendor_free has no scan credits and cannot spend', async () => {
    const plan = await t.http().get('/api/v1/vendor/plan').set(bearer(token)).expect(200);
    expect(plan.body.scanCredits).toEqual({ balance: 0, monthly: 0, granted: 0, nextExpiry: null });
    await expect(scan.spend(vendorId, { kind: 'product_scan', operationKey: 'e2e:free' }))
      .rejects.toMatchObject({ response: { code: 'VENDOR_SCAN_CREDITS_EXHAUSTED', needed: 10, balance: 0 } });
  });

  it('Satıcı Pro assigned by an admin: balance 200; spend 10 → 190; refund → 200; both idempotent', async () => {
    await assign('vendor_pro_monthly');
    const profile = await t.prisma.vendorProfile.findUniqueOrThrow({ where: { id: vendorId }, select: { planStartedAt: true } });
    expect(profile.planStartedAt).toBeInstanceOf(Date);

    const plan = await t.http().get('/api/v1/vendor/plan').set(bearer(token)).expect(200);
    expect(plan.body).toMatchObject({ application: false, currentPlanCode: 'vendor_pro_monthly', scanCredits: { balance: 200, monthly: 200 } });
    expect(plan.body.scanCredits.nextExpiry.amount).toBe(200);
    const pro = plan.body.plans.find((p: { code: string }) => p.code === 'vendor_pro_monthly');
    expect(pro).toMatchObject({ price: 2499, priceUsdCents: 4900, listingQuota: 200, scanCreditsMonthly: 200 });
    expect(plan.body.plans.find((p: { code: string }) => p.code === 'vendor_business_annual')).toMatchObject({ price: 75990, priceUsdCents: 149000, listingQuota: 1000, scanCreditsMonthly: 700 });
    // Reading again grants nothing more (one grant for the month).
    await t.http().get('/api/v1/vendor/plan').set(bearer(token)).expect(200);
    expect(await t.prisma.vendorScanGrant.count({ where: { vendorId } })).toBe(1);

    const first = await scan.spend(vendorId, { kind: 'product_scan', operationKey: 'e2e:scan:1' });
    expect(first).toMatchObject({ charged: true, spend: { amount: 10, status: 'SPENT' } });
    expect((await scan.spend(vendorId, { kind: 'product_scan', operationKey: 'e2e:scan:1' })).charged).toBe(false);
    expect((await scan.balance(vendorId))?.balance).toBe(190);
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(token)).expect(200);
    expect(me.body.entitlements.scanCredits).toEqual({ balance: 190, monthly: 200 });

    expect(await scan.refund(vendorId, 'e2e:scan:1')).toEqual({ refunded: true });
    expect(await scan.refund(vendorId, 'e2e:scan:1')).toEqual({ refunded: false });
    expect((await scan.balance(vendorId))?.balance).toBe(200);
    await expect(scan.spend(vendorId, { kind: 'product_scan', operationKey: 'e2e:scan:1' })).rejects.toMatchObject({ status: 409, response: { code: 'SCAN_OPERATION_REFUNDED' } });
  });

  it('concurrent first reads grant the month once (the vendor lock), and the DB refuses a remaining above the amount', async () => {
    await t.prisma.vendorScanGrant.deleteMany({ where: { vendorId } });
    const results = await Promise.all(Array.from({ length: 5 }, () => scan.balance(vendorId)));
    expect(results.map((r) => r?.balance)).toEqual([200, 200, 200, 200, 200]);
    expect(await t.prisma.vendorScanGrant.count({ where: { vendorId } })).toBe(1);
    const grant = await t.prisma.vendorScanGrant.findFirstOrThrow({ where: { vendorId } });
    await expect(t.prisma.vendorScanGrant.update({ where: { id: grant.id }, data: { remaining: grant.amount + 1 } })).rejects.toThrow();
  });

  it('Satıcı Pro since two months back → 600; Business assigned mid-month → +500 in the current month only', async () => {
    await t.prisma.vendorScanSpend.deleteMany({ where: { vendorId } });
    await t.prisma.vendorScanGrant.deleteMany({ where: { vendorId } });
    const now = new Date();
    const current = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
    const twoBack = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 10));
    await t.prisma.vendorProfile.update({ where: { id: vendorId }, data: { planStartedAt: twoBack } });
    expect((await t.http().get('/api/v1/vendor/plan').set(bearer(token)).expect(200)).body.scanCredits).toMatchObject({ balance: 600, monthly: 200 });
    const before = await t.prisma.vendorScanGrant.findMany({ where: { vendorId }, orderBy: { periodStart: 'asc' } });
    expect(before.map((g) => g.amount)).toEqual([200, 200, 200]);

    await assign('vendor_business_monthly');
    const plan = (await t.http().get('/api/v1/vendor/plan').set(bearer(token)).expect(200)).body;
    expect(plan).toMatchObject({ currentPlanCode: 'vendor_business_monthly', scanCredits: { balance: 1100, monthly: 700 } });
    const after = await t.prisma.vendorScanGrant.findMany({ where: { vendorId }, orderBy: [{ periodStart: 'asc' }, { createdAt: 'asc' }] });
    expect(after.map((g) => [g.periodStart.getTime() === current, g.amount])).toEqual([[false, 200], [false, 200], [true, 200], [true, 500]]);
    await assign('vendor_pro_monthly');
  });

  it('the public plan list never shows a vendor plan', async () => {
    const codes = (await t.http().get('/api/v1/plans').expect(200)).body.plans.map((p: { code: string }) => p.code);
    expect(codes.filter((c: string) => c.startsWith('vendor_'))).toEqual([]);
    expect((await t.http().get('/api/v1/plans?audience=VENDOR').expect(200)).body.plans).toEqual([]);
  });
});
