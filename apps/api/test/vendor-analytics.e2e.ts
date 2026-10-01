import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminToken, bearer, createTestApp, loginAs, registerVendor, unique, type TestApp } from './helpers/app';

const DAY = 86_400_000;

/** V16 analytics overview and V28 performance: counts, change against the previous period, funnel, tenant scope. */
describe('Vendor analytics', () => {
  let t: TestApp;
  let admin: string;
  let a: string;
  let b: string;
  let aVendorId: string;
  let categoryId: string;
  let lamp: string;
  let table: string;
  let foreign: string;
  const stamp = unique('an');
  const vendorIds: string[] = [];
  const emails: string[] = [];

  async function approvedVendor(label: string): Promise<{ token: string; vendorId: string }> {
    const v = await registerVendor(t, `Test Vendor ${stamp} ${label}`);
    emails.push(v.email);
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
    vendorIds.push(me.body.id);
    await t.http().post(`/api/v1/admin/vendors/${me.body.id}/approve`).set(bearer(admin)).send({}).expect(201);
    return { token: await loginAs(t, v.email, v.password), vendorId: me.body.id as string };
  }

  const newProduct = async (token: string, name: string): Promise<string> => {
    const res = await t
      .http()
      .post('/api/v1/vendor/products')
      .set(bearer(token))
      .send({ name, categoryId, price: 100, width: 1, depth: 1, height: 1, anchorType: 'FLOOR' })
      .expect(201);
    return res.body.id as string;
  };

  const events = async (productId: string, type: 'VIEW' | 'FAVOURITE' | 'PLACE' | 'INQUIRY', count: number, daysAgo: number) => {
    await t.prisma.interactionEvent.createMany({
      data: Array.from({ length: count }, () => ({ productId, type, createdAt: new Date(Date.now() - daysAgo * DAY) })),
    });
  };

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    const leaf = await t.prisma.category.create({ data: { name: `Yaprak ${stamp}`, slug: `yaprak-${stamp}`, depth: 2 } });
    categoryId = leaf.id;
    ({ token: a, vendorId: aVendorId } = await approvedVendor('A'));
    ({ token: b } = await approvedVendor('B'));
    lamp = await newProduct(a, `Lamba ${stamp}`);
    table = await newProduct(a, `Sehpa ${stamp}`);
    foreign = await newProduct(b, `Yabancı ${stamp}`);

    // Current 30 days: lamp 10 views / 4 favourites / 3 placements / 2 inquiries, table 5 views / 1 placement.
    await events(lamp, 'VIEW', 10, 2);
    await events(lamp, 'FAVOURITE', 4, 3);
    await events(lamp, 'PLACE', 3, 5);
    await events(lamp, 'INQUIRY', 2, 5);
    await events(table, 'VIEW', 5, 10);
    await events(table, 'PLACE', 1, 12);
    // Previous 30 days (31–60 days ago): 10 views in total.
    await events(lamp, 'VIEW', 10, 40);
    // Another vendor's traffic and an old event must not leak in.
    await events(foreign, 'VIEW', 99, 1);
    await events(lamp, 'VIEW', 7, 100);
  });

  afterAll(async () => {
    await t.prisma.interactionEvent.deleteMany({ where: { productId: { in: [lamp, table, foreign] } } });
    await t.prisma.product.deleteMany({ where: { vendorId: { in: vendorIds } } });
    await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    await t.prisma.category.deleteMany({ where: { id: categoryId } });
    await t.close();
  });

  it('counts the vendor\'s own events with the change against the previous period', async () => {
    const res = await t.http().get('/api/v1/vendor/analytics').set(bearer(a)).expect(200);
    expect(res.body.metrics.views).toEqual({ value: 15, delta: 50 });
    expect(res.body.metrics.favourites.value).toBe(4);
    expect(res.body.metrics.inquiries.value).toBe(2);
    // 2 inquiries over 15 views = 13.3 %
    expect(res.body.metrics.conversion.value).toBe(13.3);
    expect(res.body.funnel.map((f: { key: string }) => f.key)).toEqual(['views', 'favourites', 'placements', 'inquiries']);
    expect(res.body.funnel.map((f: { count: number }) => f.count)).toEqual([15, 4, 4, 2]);
  });

  it('lists the most viewed products and a zero-filled daily trend', async () => {
    const res = await t.http().get('/api/v1/vendor/analytics').set(bearer(a)).expect(200);
    expect(res.body.topProducts[0]).toMatchObject({ id: lamp, views: 10, placements: 3 });
    expect(res.body.topProducts[1]).toMatchObject({ id: table, views: 5 });
    expect(res.body.range.bucket).toBe('day');
    expect(res.body.trend.length).toBeGreaterThanOrEqual(30);
    const total = res.body.trend.reduce((sum: number, p: { views: number }) => sum + p.views, 0);
    expect(total).toBe(15);
  });

  it('filters by product and by period, and uses weekly buckets for 90 days', async () => {
    const one = await t.http().get(`/api/v1/vendor/analytics?productId=${table}`).set(bearer(a)).expect(200);
    expect(one.body.metrics.views.value).toBe(5);
    expect(one.body.topProducts).toHaveLength(1);
    const week = await t.http().get('/api/v1/vendor/analytics?days=7').set(bearer(a)).expect(200);
    expect(week.body.metrics.views.value).toBe(10);
    const wide = await t.http().get('/api/v1/vendor/analytics?days=90').set(bearer(a)).expect(200);
    expect(wide.body.range.bucket).toBe('week');
    expect(wide.body.metrics.views.value).toBe(25);
    await t.http().get('/api/v1/vendor/analytics?days=45').set(bearer(a)).expect(400);
  });

  it('never exposes another vendor\'s products or traffic', async () => {
    await t.http().get(`/api/v1/vendor/analytics?productId=${foreign}`).set(bearer(a)).expect(404);
    const other = await t.http().get('/api/v1/vendor/analytics').set(bearer(b)).expect(200);
    expect(other.body.metrics.views.value).toBe(99);
    expect(other.body.products.map((p: { id: string }) => p.id)).toEqual([foreign]);
  });

  it('performance: placements, open and answered inquiries, top placed products', async () => {
    const buyer = await t.prisma.user.create({ data: { email: `buyer-${stamp}@test.local`, passwordHash: 'x', name: 'Alıcı' } });
    const owner = await t.prisma.vendorMember.findFirstOrThrow({ where: { vendorId: aVendorId }, select: { userId: true } });
    try {
      const open = await t.prisma.inquiryThread.create({ data: { userId: buyer.id, vendorId: aVendorId, productId: lamp } });
      const answered = await t.prisma.inquiryThread.create({ data: { userId: buyer.id, vendorId: aVendorId, productId: lamp } });
      await t.prisma.message.create({ data: { threadId: open.id, senderId: buyer.id, body: 'Merhaba' } });
      await t.prisma.message.create({ data: { threadId: answered.id, senderId: buyer.id, body: 'Merhaba' } });
      await t.prisma.message.create({ data: { threadId: answered.id, senderId: owner.userId, body: 'Merhaba, yardımcı olayım' } });

      const res = await t.http().get('/api/v1/vendor/analytics/performance').set(bearer(a)).expect(200);
      expect(res.body.metrics.placements.value).toBe(4);
      expect(res.body.metrics.openInquiries).toBe(2);
      expect(res.body.funnel.map((f: { key: string }) => f.key)).toEqual(['views', 'placements', 'inquiries', 'replied']);
      expect(res.body.funnel[3].count).toBe(1);
      expect(res.body.topPlaced[0]).toMatchObject({ id: lamp, placements: 3, inquiries: 2 });
      expect(res.body.metrics.rating.value).toBeNull();
    } finally {
      await t.prisma.inquiryThread.deleteMany({ where: { userId: buyer.id } });
      await t.prisma.user.delete({ where: { id: buyer.id } });
    }
  });
});
