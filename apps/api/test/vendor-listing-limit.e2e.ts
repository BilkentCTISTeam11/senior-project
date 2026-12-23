import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EntitlementsService } from '../src/entitlements/entitlements.service';
import { adminToken, bearer, createTestApp, loginAs, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

/**
 * GENEL-06 (docs/tasks/GENEL-06-listing-limit-race.md): the active listing limit (FR-SUB-03) holds for simultaneous
 * `POST /vendor/products/:id/activate` requests, for the owner and the members of a store together and beside a plan switch.
 */
describe('active listing limit under simultaneous requests', () => {
  let t: TestApp;
  let vendorId: string;
  let categoryId: string;
  let owner: string;
  let member: string;
  const api = '/api/v1/vendor';
  const stamp = unique('limit');
  const emails: string[] = [];
  const planCode = { one: `vendor_one_${stamp}`, unlimited: `vendor_unlimited_${stamp}` };
  const planId: Record<string, string> = {};
  let seq = 0;

  beforeAll(async () => {
    t = await createTestApp();
    const vendor = await registerVendor(t, `Sınır Mağazası ${stamp}`);
    const staff = await registerUser(t);
    emails.push(vendor.email, staff.email);
    vendorId = (await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: vendor.email } } })).id;
    await t.http().post(`/api/v1/admin/vendors/${vendorId}/approve`).set(bearer(await adminToken(t))).send({}).expect(201);
    const user = await t.prisma.user.update({ where: { email: staff.email }, data: { role: 'VENDOR_USER' } });
    await t.prisma.vendorMember.create({ data: { vendorId, userId: user.id, role: 'MEMBER' } });
    owner = await loginAs(t, vendor.email, vendor.password);
    member = await loginAs(t, staff.email, staff.password);

    categoryId = (await t.prisma.category.create({ data: { name: `Sınır ${stamp}`, slug: stamp, depth: 0 } })).id;
    const free = await t.prisma.planDefinition.findUniqueOrThrow({ where: { code: 'vendor_free' } });
    expect(free.listingQuota).toBe(10);
    planId.free = free.id;
    for (const [key, listingQuota] of [['one', 1], ['unlimited', null]] as const)
      planId[key] = (await t.prisma.planDefinition.create({ data: { code: planCode[key], audience: 'VENDOR', name: key, isPublic: false, listingQuota } })).id;
  });

  beforeEach(async () => {
    await t.prisma.product.deleteMany({ where: { vendorId } });
  });

  afterAll(async () => {
    if (!t) return;
    try {
      await t.prisma.product.deleteMany({ where: { vendorId } });
      await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
      await t.prisma.category.deleteMany({ where: { slug: stamp } });
      await t.prisma.planDefinition.deleteMany({ where: { code: { in: Object.values(planCode) } } });
    } finally {
      await t.close();
    }
  });

  const onPlan = (key: 'free' | 'one' | 'unlimited') => t.prisma.vendorProfile.update({ where: { id: vendorId }, data: { planId: planId[key]! } });
  /** `count` listings that are ready to publish (they have a photograph). */
  const listings = async (count: number, status: 'ACTIVE' | 'DRAFT'): Promise<string[]> => {
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const n = ++seq;
      const product = await t.prisma.product.create({
        data: {
          vendorId, categoryId, name: `Ürün ${n} ${stamp}`, slug: `${stamp}-${n}`, price: 10, width: 1, height: 1, depth: 1, status,
          images: { create: { objectKey: `test/${stamp}-${n}.jpg`, url: `http://127.0.0.1/${stamp}-${n}.jpg`, width: 10, height: 10, sortOrder: 0 } },
        },
      });
      ids.push(product.id);
    }
    return ids;
  };
  const activate = async (id: string, token = owner) => t.http().post(`${api}/products/${id}/activate`).set(bearer(token));
  const activeCount = () => t.prisma.product.count({ where: { vendorId, status: 'ACTIVE', deletedAt: null } });
  const statuses = (all: { status: number }[]) => all.map((r) => r.status).sort();

  it('free plan, 10 of 10 active, one switched off: two at once fill the free place once, for the owner and a member together', async () => {
    await onPlan('free');
    const active = await listings(10, 'ACTIVE');
    const [extra] = await listings(1, 'DRAFT');
    for (let round = 0; round < 5; round++) {
      const off = active[round]!;
      await t.http().post(`${api}/products/${off}/deactivate`).set(bearer(owner)).expect(201);
      const both = await Promise.all([activate(off, owner), activate(extra!, member)]);
      expect(statuses(both), `round ${round}`).toEqual([201, 403]);
      expect(await activeCount()).toBe(10);
      const refused = both.find((r) => r.status === 403)!;
      expect(refused.body).toMatchObject({
        code: 'QUOTA_EXCEEDED',
        message: 'Your current plan does not allow this. Compare plans to continue.',
        details: { action: 'listing.activate', used: 11, limit: 10 },
      });
      await t.prisma.product.update({ where: { id: off }, data: { status: 'ACTIVE' } });
      await t.prisma.product.update({ where: { id: extra! }, data: { status: 'DRAFT' } });
    }
  });

  it('limit 1: five at once leave one active listing', async () => {
    await onPlan('one');
    const drafts = await listings(5, 'DRAFT');
    const all = await Promise.all(drafts.map((id, i) => activate(id, i % 2 ? member : owner)));
    expect(statuses(all)).toEqual([201, 403, 403, 403, 403]);
    expect(await activeCount()).toBe(1);
  });

  it('the same listing sent several times at once takes one place and every answer is the active listing', async () => {
    await onPlan('one');
    const [id] = await listings(1, 'DRAFT');
    const all = await Promise.all([activate(id!), activate(id!, member), activate(id!), activate(id!, member)]);
    expect(statuses(all)).toEqual([201, 201, 201, 201]);
    expect(all.map((r) => r.body.status)).toEqual(['ACTIVE', 'ACTIVE', 'ACTIVE', 'ACTIVE']);
    expect(await activeCount()).toBe(1);
  });

  it('an active listing of a store above its limit still answers as active; another one is refused', async () => {
    await onPlan('one');
    const [first] = await listings(2, 'ACTIVE');
    const [draft] = await listings(1, 'DRAFT');
    expect((await activate(first!)).body.status).toBe('ACTIVE');
    const refused = await activate(draft!);
    expect(refused.status).toBe(403);
    expect(refused.body.details).toMatchObject({ used: 3, limit: 1 });
  });

  it('a plan without a limit publishes every simultaneous request', async () => {
    await onPlan('unlimited');
    const drafts = await listings(12, 'DRAFT');
    expect(statuses(await Promise.all(drafts.map((id) => activate(id))))).toEqual(drafts.map(() => 201));
    expect(await activeCount()).toBe(12);
  });

  it('an activation sent while a plan switch is open waits for it and is checked against the new plan', async () => {
    await onPlan('free');
    await listings(1, 'ACTIVE');
    const [draft] = await listings(1, 'DRAFT');
    let answer!: ReturnType<typeof activate>;
    await t.app.get(EntitlementsService).switchVendorPlan(vendorId, planCode.one, {
      by: 'admin',
      inTx: async () => {
        answer = activate(draft!);
        await new Promise((resolve) => setTimeout(resolve, 500));
      },
    });
    expect((await answer).status).toBe(403);
    expect(await activeCount()).toBe(1);
  });

  it('activations, plan switches and a store rename at the same time end without a deadlock or a server error', async () => {
    await onPlan('free');
    const drafts = await listings(14, 'DRAFT');
    const service = t.app.get(EntitlementsService);
    const rename = async (n: number) => t.http().patch(`${api}/profile`).set(bearer(owner)).send({ companyName: `Sınır Mağazası ${n} ${stamp}` });
    const [answers, renames] = await Promise.all([
      Promise.all(drafts.map((id, i) => activate(id, i % 2 ? member : owner))),
      Promise.all([rename(1), rename(2)]),
      service.switchVendorPlan(vendorId, planCode.unlimited, { by: 'admin' }).then(() => service.switchVendorPlan(vendorId, 'vendor_free', { by: 'admin' })),
    ]);
    expect(renames.map((r) => r.status)).toEqual([200, 200]);
    expect(answers.filter((r) => r.status !== 201 && r.status !== 403)).toEqual([]);
    expect(await activeCount()).toBe(answers.filter((r) => r.status === 201).length);
  });
});
