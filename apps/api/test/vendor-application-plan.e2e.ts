import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminToken, bearer, createTestApp, loginAs, registerVendor, unique, type TestApp } from './helpers/app';

/**
 * P7 (founder decision D3, docs/architecture/subdomains-partner-admin.md): a vendor sign-up is an application. It gets
 * the hidden zero-listing plan, is offered no plan and no price, and cannot pick one itself. The imported and platform
 * vendors (today the open catalogue, Renoda Studio and Erkanlar) stay on `vendor_free` with their listings.
 * The upgrade of a database that already has vendors is S9 of test/run-migration-chain.cjs.
 */
describe('P7 vendor application plan (D3)', () => {
  let t: TestApp;
  let admin: string;
  let categoryId: string;
  const stamp = unique('p7');
  const emails: string[] = [];
  const vendorIds: string[] = [];

  const vendorOf = async (token: string) => {
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(token)).expect(200);
    vendorIds.push(me.body.id);
    return me.body as { id: string; status: string; entitlements: { plan: { code: string }; activeListings: { used: number; limit: number | null } } };
  };
  const approve = (vendorId: string) => t.http().post(`/api/v1/admin/vendors/${vendorId}/approve`).set(bearer(admin)).send({}).expect(201);
  const draftWithImage = async (token: string, name: string): Promise<string> => {
    const res = await t
      .http()
      .post('/api/v1/vendor/products')
      .set(bearer(token))
      .send({ name, categoryId, price: 100, width: 1, depth: 1, height: 1, anchorType: 'FLOOR' })
      .expect(201);
    await t.prisma.productImage.create({ data: { productId: res.body.id, objectKey: `p7/${res.body.id}.jpg`, url: `http://localhost/p7/${res.body.id}.jpg` } });
    return res.body.id as string;
  };

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    const leaf = await t.prisma.category.create({ data: { name: `Yaprak ${stamp}`, slug: `yaprak-${stamp}`, depth: 2 } });
    categoryId = leaf.id;
  });

  afterAll(async () => {
    if (!t) return;
    try {
      await t.prisma.product.deleteMany({ where: { vendorId: { in: vendorIds } } });
      await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
      if (categoryId) await t.prisma.category.deleteMany({ where: { id: categoryId } });
    } finally {
      await t.close();
    }
  });

  it('the plan data: one hidden VENDOR default with zero listings; vendor_free hidden and not default', async () => {
    const vendorDefaults = await t.prisma.planDefinition.findMany({ where: { audience: 'VENDOR', isDefault: true } });
    expect(vendorDefaults).toEqual([
      expect.objectContaining({ code: 'vendor_application', isPublic: false, listingQuota: 0, modelQuota: 0, visualSearchQuota: 0, aiEnabled: false, aiAllowance: 0 }),
    ]);
    expect(await t.prisma.planDefinition.findUniqueOrThrow({ where: { code: 'vendor_free' } })).toMatchObject({ isDefault: false, isPublic: false });
  });

  it('the public plan list shows no vendor plan at all (S6 §4.7: vendor prices are never public)', async () => {
    const vendor = await t.http().get('/api/v1/plans?audience=VENDOR').expect(200);
    expect(vendor.body.plans).toEqual([]);
    const all = (await t.http().get('/api/v1/plans').expect(200)).body.plans.map((p: { code: string }) => p.code);
    expect(all.filter((code: string) => code.startsWith('vendor_'))).toEqual([]);
    // The customer plans are listed.
    expect(all).toContain('user_free');
  });

  describe('a self-registered vendor', () => {
    let token: string;
    let vendorId: string;

    beforeAll(async () => {
      const v = await registerVendor(t, `P7 Başvuru ${stamp}`, { plan: 'application' });
      emails.push(v.email);
      token = v.accessToken;
      const me = await vendorOf(token);
      vendorId = me.id;
      expect(me).toMatchObject({ status: 'PENDING', entitlements: { plan: { code: 'vendor_application' }, activeListings: { used: 0, limit: 0 } } });
    });

    it('is offered no plan and no price on the plan page', async () => {
      const res = await t.http().get('/api/v1/vendor/plan').set(bearer(token)).expect(200);
      expect(res.body).toMatchObject({ application: true, currentPlanCode: 'vendor_application', vendorStatus: 'PENDING', plans: [] });
      const products = res.body.usage.find((u: { key: string }) => u.key === 'products');
      expect(products).toMatchObject({ used: 0, limit: 0 });
    });

    it('cannot pick a plan itself: not the free plan, not a paid one', async () => {
      for (const planCode of ['vendor_free', 'vendor_pro_monthly']) {
        const res = await t.http().post('/api/v1/vendor/me/plan').set(bearer(token)).send({ planCode }).expect(403);
        expect(res.body.code).toBe('PLAN_APPLICATION_PENDING');
      }
      const me = await vendorOf(token);
      expect(me.entitlements.plan.code).toBe('vendor_application');
    });

    it('once approved it still lists nothing until listing terms exist', async () => {
      await approve(vendorId);
      const approved = await loginAs(t, emails[0]!, 'password123');
      const productId = await draftWithImage(approved, `P7 taslak ${stamp}`);
      const res = await t.http().post(`/api/v1/vendor/products/${productId}/activate`).set(bearer(approved)).expect(403);
      expect(res.body.code).toBe('QUOTA_EXCEEDED');
      const plan = await t.http().get('/api/v1/vendor/plan').set(bearer(approved)).expect(200);
      expect(plan.body).toMatchObject({ application: true, vendorStatus: 'APPROVED', plans: [] });
    });
  });

  describe('the live vendors (imported / platform, on vendor_free)', () => {
    const live = ['Renoda Açık Katalog', 'Renoda Studio', 'Erkanlar'];
    const vendors: { name: string; token: string; id: string }[] = [];

    beforeAll(async () => {
      for (const name of live) {
        // `registerVendor` puts the account on vendor_free, as the importer and the seed do.
        const v = await registerVendor(t, `${name} ${stamp}`);
        emails.push(v.email);
        const me = await vendorOf(v.accessToken);
        await approve(me.id);
        vendors.push({ name, token: await loginAs(t, v.email, v.password), id: me.id });
      }
    });

    it('keep their plan, their listings and can still publish', async () => {
      for (const v of vendors) {
        const first = await draftWithImage(v.token, `${v.name} ürün 1 ${stamp}`);
        await t.http().post(`/api/v1/vendor/products/${first}/activate`).set(bearer(v.token)).expect(201);
        const me = await vendorOf(v.token);
        expect(me.entitlements).toEqual({ plan: expect.objectContaining({ code: 'vendor_free' }), activeListings: { used: 1, limit: 10 }, planHidden: false, scanCredits: { balance: 0, monthly: 0 } });
      }
    });

    it('see their own current plan on the plan page, and the free plan is not offered to others', async () => {
      for (const v of vendors) {
        const res = await t.http().get('/api/v1/vendor/plan').set(bearer(v.token)).expect(200);
        expect(res.body).toMatchObject({ application: false, currentPlanCode: 'vendor_free' });
        const codes = res.body.plans.map((p: { code: string }) => p.code);
        expect(codes).toContain('vendor_free');
        expect(codes).not.toContain('vendor_application');
        expect(res.body.plans.find((p: { code: string }) => p.code === 'vendor_free').id).toBe(res.body.currentPlanId);
      }
    });

    it('a hidden plan is never self-service (the application plan is refused); re-picking the current plan is a no-op', async () => {
      const v = vendors[0]!;
      const toApplication = await t.http().post('/api/v1/vendor/me/plan').set(bearer(v.token)).send({ planCode: 'vendor_application' }).expect(403);
      expect(toApplication.body.code).toBe('PLAN_UNKNOWN');
      // Choosing the current plan again is a no-op, not a refusal.
      await t.http().post('/api/v1/vendor/me/plan').set(bearer(v.token)).send({ planCode: 'vendor_free' }).expect(201);
      expect((await vendorOf(v.token)).entitlements.plan.code).toBe('vendor_free');
      const plans = await t.prisma.vendorProfile.findMany({ where: { id: { in: vendors.map((x) => x.id) } }, select: { plan: { select: { code: true } } } });
      expect(plans.map((p) => p.plan.code)).toEqual(['vendor_free', 'vendor_free', 'vendor_free']);
    });

    it('S6 §4.9: a paid plan is PLAN_ADMIN_ONLY for the store itself; an admin assigns it, audited', async () => {
      const v = vendors[1]!;
      for (const planCode of ['vendor_pro_monthly', 'vendor_business_annual']) {
        const res = await t.http().post('/api/v1/vendor/me/plan').set(bearer(v.token)).send({ planCode }).expect(403);
        expect(res.body.code).toBe('PLAN_ADMIN_ONLY');
      }
      expect((await vendorOf(v.token)).entitlements.plan.code).toBe('vendor_free');
      await t.http().post(`/api/v1/admin/vendors/${v.id}/plan`).set(bearer(admin)).send({ planCode: 'vendor_pro_monthly', note: 'S6 e2e' }).expect(201);
      expect((await vendorOf(v.token)).entitlements).toMatchObject({ plan: { code: 'vendor_pro_monthly' }, activeListings: { limit: 200 } });
      const audit = await t.prisma.adminAuditLog.findFirst({ where: { action: 'vendor.plan', targetId: v.id }, orderBy: { createdAt: 'desc' } });
      expect(audit).toMatchObject({ targetType: 'vendor', note: 'S6 e2e', metadata: { from: 'vendor_free', to: 'vendor_pro_monthly' } });
      await t.http().post(`/api/v1/admin/vendors/${v.id}/plan`).set(bearer(admin)).send({ planCode: 'user_pro_monthly' }).expect(403);
      // Back to the platform plan (admin), so later suites see the seeded state.
      await t.http().post(`/api/v1/admin/vendors/${v.id}/plan`).set(bearer(admin)).send({ planCode: 'vendor_free' }).expect(201);
      expect((await vendorOf(v.token)).entitlements.plan.code).toBe('vendor_free');
    });
  });
});
