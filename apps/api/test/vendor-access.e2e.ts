import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  adminToken,
  bearer,
  createTestApp,
  loginAs,
  registerUser,
  registerVendor,
  unique,
  type TestApp,
} from './helpers/app';

// This suite opens more accounts than the per-minute registration limit allows (read when AppModule loads).
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

function expectVendorOverviewOnly(body: Record<string, unknown>) {
  expect(Object.keys(body).sort()).toEqual(['id', 'companyName', 'slug', 'status', 'decisionReason', 'decidedAt', 'memberRole', 'locations', '_count', 'entitlements'].sort());
  for (const key of ['taxId', 'decidedById', 'reviewChecklist', 'documentsRequestNote', 'planId', 'averageRating']) expect(body).not.toHaveProperty(key);
  const entitlements = body.entitlements as { plan: Record<string, unknown> };
  expect(Object.keys(entitlements.plan).sort()).toEqual(['code', 'name']);
  for (const location of body.locations as Record<string, unknown>[]) {
    expect(Object.keys(location).sort()).toEqual(['id', 'name', 'address', 'city', 'district', 'latitude'].sort());
    expect(location).not.toHaveProperty('longitude');
  }
}

/**
 * Vendor portal access model (V01/V02/V19): the account status and the membership role are read
 * live on every request, PENDING applicants may prepare drafts, REJECTED/SUSPENDED accounts are
 * read-only, and invited MEMBERs cannot touch owner-only settings.
 */
describe('vendor account status and membership role', () => {
  let t: TestApp;
  let admin: string;
  const stamp = unique('va');
  let categoryIds: string[] = [];
  let leafId: string;
  const vendors: { email: string; password: string; token: string; id: string }[] = [];
  const memberUserEmails: string[] = [];

  const product = () => ({
    name: `Test koltuk ${stamp}`,
    description: 'Vendor access test ürünü — en az yirmi karakter açıklama.',
    categoryId: leafId,
    price: 1200,
    width: 1,
    depth: 1,
    height: 1,
    anchorType: 'FLOOR',
    materials: ['kadife'],
    colours: ['kırmızı'],
    styleTags: ['modern'],
    variants: [],
  });

  async function newVendor() {
    const v = await registerVendor(t, `Test Vendor ${stamp} ${vendors.length}`);
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
    const row = {
      email: v.email,
      password: v.password,
      token: v.accessToken,
      id: me.body.id as string,
    };
    vendors.push(row);
    return row;
  }

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    const root = await t.prisma.category.create({
      data: { name: `Test ${stamp}`, slug: `test-${stamp}`, depth: 0 },
    });
    const mid = await t.prisma.category.create({
      data: { name: 'Orta', slug: `orta-${stamp}`, depth: 1, parentId: root.id },
    });
    const leaf = await t.prisma.category.create({
      data: { name: 'Yaprak', slug: `yaprak-${stamp}`, depth: 2, parentId: mid.id },
    });
    leafId = leaf.id;
    categoryIds = [leaf.id, mid.id, root.id];
  });

  afterAll(async () => {
    // Test-stamped rows are removed without asking (project rule): products, vendors, member users, categories.
    const ids = vendors.map((v) => v.id);
    await t.prisma.product.deleteMany({ where: { vendorId: { in: ids } } });
    await t.prisma.user.deleteMany({
      where: { OR: [{ email: { in: [...vendors.map((v) => v.email), ...memberUserEmails] } }] },
    });
    await t.prisma.category.deleteMany({ where: { id: { in: categoryIds } } });
    await t.close();
  });

  it('registration makes the applicant the OWNER and exposes it on vendor/me', async () => {
    const v = await newVendor();
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.token)).expect(200);
    expect(me.body).toEqual({ id: expect.any(String), companyName: expect.any(String), slug: expect.any(String), status: 'PENDING', decisionReason: null, decidedAt: null, memberRole: 'OWNER', locations: [{ id: expect.any(String), name: 'Merkez', address: 'Moda Cad. 1', city: 'İstanbul', district: 'Kadıköy', latitude: 40.98 }], _count: { products: 0, inquiries: 0 }, entitlements: { plan: { name: expect.any(String), code: expect.any(String) }, activeListings: { used: 0, limit: expect.any(Number) }, planHidden: false, scanCredits: null } });
    expectVendorOverviewOnly(me.body);
    expect(me.body.status).toBe('PENDING');
    expect(me.body.memberRole).toBe('OWNER');
    const members = await t.prisma.vendorMember.findMany({ where: { vendorId: v.id } });
    expect(members).toHaveLength(1);
  });

  it('a PENDING applicant cannot add products, one by one or from CSV, until it is approved', async () => {
    const v = vendors[0]!;
    const created = await t
      .http()
      .post('/api/v1/vendor/products')
      .set(bearer(v.token))
      .send(product())
      .expect(403);
    expect(created.body.code).toBe('VENDOR_NOT_APPROVED');
    const csv = await t
      .http()
      .post('/api/v1/vendor/imports')
      .set(bearer(v.token))
      .attach('file', Buffer.from('name\nKoltuk\n'), 'urunler.csv')
      .expect(403);
    expect(csv.body.code).toBe('VENDOR_NOT_APPROVED');
    await t.http().get('/api/v1/vendor/products').set(bearer(v.token)).expect(200);
    await t.http().get('/api/v1/vendor/imports').set(bearer(v.token)).expect(200);

    // Once approved, the same account (same token) adds and publishes products.
    await t
      .http()
      .post(`/api/v1/admin/vendors/${v.id}/approve`)
      .set(bearer(admin))
      .send({})
      .expect(201);
    await t.http().post('/api/v1/vendor/products').set(bearer(v.token)).send(product()).expect(201);
  });

  it('a REJECTED vendor is read-only; the decision is visible immediately with the old token', async () => {
    const v = await newVendor();
    await t
      .http()
      .post(`/api/v1/admin/vendors/${v.id}/reject`)
      .set(bearer(admin))
      .send({ reason: 'Eksik belge' })
      .expect(201);
    // Same access token as before the decision (no re-login).
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.token)).expect(200);
    expect(me.body.status).toBe('REJECTED');
    expect(me.body.decisionReason).toBe('Eksik belge');
    await t.http().get('/api/v1/vendor/products').set(bearer(v.token)).expect(200);
    const create = await t
      .http()
      .post('/api/v1/vendor/products')
      .set(bearer(v.token))
      .send(product())
      .expect(403);
    expect(create.body.code).toBe('VENDOR_NOT_APPROVED');
    const write = await t
      .http()
      .post('/api/v1/vendor/locations')
      .set(bearer(v.token))
      .send({ name: 'Yeni', address: 'Adres 1', city: 'İstanbul' })
      .expect(403);
    expect(write.body.code ?? write.body.message?.code).toBe('VENDOR_READ_ONLY');
  });

  it('a SUSPENDED vendor loses write access at once but keeps read access', async () => {
    const v = await newVendor();
    await t
      .http()
      .post(`/api/v1/admin/vendors/${v.id}/approve`)
      .set(bearer(admin))
      .send({})
      .expect(201);
    const token = await loginAs(t, v.email, v.password);
    await t.http().post('/api/v1/vendor/products').set(bearer(token)).send(product()).expect(201);
    await t
      .http()
      .post(`/api/v1/admin/vendors/${v.id}/suspend`)
      .set(bearer(admin))
      .send({ reason: 'Politika' })
      .expect(201);
    const suspended = await t.http().get('/api/v1/vendor/me').set(bearer(token)).expect(200);
    expectVendorOverviewOnly(suspended.body);
    expect(suspended.body).toMatchObject({ status: 'SUSPENDED', decisionReason: 'Politika' });
    expect(suspended.body.decidedAt).toBe(new Date(suspended.body.decidedAt).toISOString());
    await t.http().get('/api/v1/vendor/products').set(bearer(token)).expect(200);
    await t.http().post('/api/v1/vendor/products').set(bearer(token)).send(product()).expect(403);
    await t.http().get('/api/v1/vendor/inquiries').set(bearer(token)).expect(200);
  });

  it('the product search folds Turkish letters and never shows another store\'s rows', async () => {
    const mine = await newVendor();
    const other = await newVendor();
    for (const v of [mine, other]) await t.http().post(`/api/v1/admin/vendors/${v.id}/approve`).set(bearer(admin)).send({}).expect(201);
    const create = (token: string, name: string) => t.http().post('/api/v1/vendor/products').set(bearer(token)).send({ ...product(), name }).expect(201);
    await create(mine.token, `IŞIKLI Gümüş Masa ${stamp}`);
    await create(mine.token, `Sandalye ${stamp}`);
    await create(other.token, `Işıklı gümüş masa başka ${stamp}`);
    const list = (q: string, extra: Record<string, unknown> = {}) =>
      t.http().get('/api/v1/vendor/products').query({ q, ...extra }).set(bearer(mine.token)).expect(200);

    const found = await list('  masa isikli gumus  ');
    expect(found.body.items.map((p: { name: string }) => p.name)).toEqual([`IŞIKLI Gümüş Masa ${stamp}`]);
    expect(found.body.total).toBe(1);
    expect(found.body.counts.all).toBe(2);
    expect((await list('ışıklı', { status: 'ACTIVE' })).body.total).toBe(0);
    expect((await list('%')).body.total).toBe(0);
    expect((await list('   ')).body.total).toBe(2);
  });

  it('an invited MEMBER works with products but not with owner-only settings', async () => {
    const owner = await newVendor();
    await t
      .http()
      .post(`/api/v1/admin/vendors/${owner.id}/approve`)
      .set(bearer(admin))
      .send({})
      .expect(201);
    const ownerToken = await loginAs(t, owner.email, owner.password);

    // Team invitations arrive with V19; until then the membership row is created directly.
    const staff = await registerUser(t);
    memberUserEmails.push(staff.email);
    const user = await t.prisma.user.update({
      where: { email: staff.email },
      data: { role: 'VENDOR_USER' },
    });
    await t.prisma.vendorMember.create({
      data: { vendorId: owner.id, userId: user.id, role: 'MEMBER' },
    });
    const memberToken = await loginAs(t, staff.email, staff.password);

    const me = await t.http().get('/api/v1/vendor/me').set(bearer(memberToken)).expect(200);
    expect(me.body.id).toBe(owner.id);
    expect(me.body.memberRole).toBe('MEMBER');
    expectVendorOverviewOnly(me.body);
    await t
      .http()
      .post('/api/v1/vendor/products')
      .set(bearer(memberToken))
      .send(product())
      .expect(201);

    const plan = await t
      .http()
      .post('/api/v1/vendor/me/plan')
      .set(bearer(memberToken))
      .send({ planCode: 'vendor_free' })
      .expect(403);
    expect(plan.body.code ?? plan.body.message?.code).toBe('VENDOR_OWNER_ONLY');
    await t
      .http()
      .post('/api/v1/vendor/locations')
      .set(bearer(memberToken))
      .send({ name: 'Yeni', address: 'Adres 1', city: 'İstanbul' })
      .expect(403);

    // The owner is unaffected.
    await t
      .http()
      .post('/api/v1/vendor/locations')
      .set(bearer(ownerToken))
      .send({ name: 'Yeni', address: 'Adres 1', city: 'İstanbul' })
      .expect(201);
  });

  it('the inbox follows the live account: a suspended vendor cannot reply, a removed member loses the thread', async () => {
    const v = await newVendor();
    await t
      .http()
      .post(`/api/v1/admin/vendors/${v.id}/approve`)
      .set(bearer(admin))
      .send({})
      .expect(201);
    const token = await loginAs(t, v.email, v.password);
    const customer = await registerUser(t);
    memberUserEmails.push(customer.email);
    const customerRow = await t.prisma.user.findUniqueOrThrow({ where: { email: customer.email } });
    const thread = await t.prisma.inquiryThread.create({
      data: { userId: customerRow.id, vendorId: v.id },
    });
    await t.prisma.message.create({
      data: { threadId: thread.id, senderId: customerRow.id, body: 'Merhaba' },
    });

    const unread = await t
      .http()
      .get('/api/v1/inquiries/unread-count')
      .set(bearer(token))
      .expect(200);
    expect(unread.body.unread).toBe(1);
    await t
      .http()
      .post(`/api/v1/inquiries/${thread.id}/messages`)
      .set(bearer(token))
      .send({ body: 'Merhaba, yardımcı olabilir miyim?' })
      .expect(201);

    await t
      .http()
      .post(`/api/v1/admin/vendors/${v.id}/suspend`)
      .set(bearer(admin))
      .send({ reason: 'Politika' })
      .expect(201);
    // Suspension preserves reads but stops replies.
    await t
      .http()
      .post(`/api/v1/inquiries/${thread.id}/messages`)
      .set(bearer(token))
      .send({ body: 'Yazmaya devam' })
      .expect(403).expect((res) => expect(res.body.code).toBe('VENDOR_READ_ONLY'));
    await t.http().get(`/api/v1/inquiries/${thread.id}`).set(bearer(token)).expect(200);

    // Removing the membership takes the thread away immediately, even with a still-valid token.
    await t.prisma.vendorMember.deleteMany({ where: { vendorId: v.id } });
    await t.http().get(`/api/v1/inquiries/${thread.id}`).set(bearer(token)).expect(404);
  });

  it('an end user or a vendor without membership is refused on vendor routes', async () => {
    const u = await registerUser(t);
    memberUserEmails.push(u.email);
    await t.http().get('/api/v1/vendor/me').set(bearer(u.accessToken)).expect(403);
    await t.http().get('/api/v1/vendor/me').expect(401);
  });

  it('vendor accounts have no customer side, whatever the vendor status or team role', async () => {
    const pending = await newVendor();
    const approved = await newVendor();
    await t
      .http()
      .post(`/api/v1/admin/vendors/${approved.id}/approve`)
      .set(bearer(admin))
      .send({})
      .expect(201);
    const suspended = await newVendor();
    await t
      .http()
      .post(`/api/v1/admin/vendors/${suspended.id}/approve`)
      .set(bearer(admin))
      .send({})
      .expect(201);
    await t
      .http()
      .post(`/api/v1/admin/vendors/${suspended.id}/suspend`)
      .set(bearer(admin))
      .send({ reason: 'Politika' })
      .expect(201);
    const staff = await registerUser(t);
    memberUserEmails.push(staff.email);
    const staffRow = await t.prisma.user.update({
      where: { email: staff.email },
      data: { role: 'VENDOR_USER' },
    });
    await t.prisma.vendorMember.create({
      data: { vendorId: approved.id, userId: staffRow.id, role: 'MEMBER' },
    });
    const tokens = [
      pending.token,
      await loginAs(t, approved.email, approved.password),
      await loginAs(t, suspended.email, suspended.password),
      await loginAs(t, staff.email, staff.password),
    ];
    const productId =
      (await t.http().get('/api/v1/products').expect(200)).body.items[0]?.id ??
      '00000000-0000-4000-8000-000000000000';

    const customerCalls: [string, string, Record<string, unknown>?][] = [
      ['get', '/api/v1/rooms'],
      ['post', '/api/v1/rooms/rect', { name: 'Oda', ceilingHeight: 2.6, width: 4, depth: 4 }],
      ['get', '/api/v1/designs'],
      ['get', '/api/v1/favorites'],
      ['post', `/api/v1/favorites/${productId}`, {}],
      ['get', '/api/v1/inquiries'],
      ['post', '/api/v1/inquiries', { vendorId: approved.id, body: 'Kendi mağazama soru' }],
      ['post', '/api/v1/users/me/plan', { planCode: 'user_free' }],
      ['patch', '/api/v1/users/me/onboarding', { seen: true }],
    ];
    for (const token of tokens) {
      for (const [method, path, body] of customerCalls) {
        const req =
          method === 'get'
            ? t.http().get(path)
            : method === 'post'
              ? t.http().post(path)
              : t.http().patch(path);
        const res = await req.set(bearer(token)).send(body ?? {});
        expect(res.status, `${method.toUpperCase()} ${path}`).toBe(403);
        expect(res.body.code).toBe('ROLE_FORBIDDEN');
      }
      // The vendor side, the shared thread routes and the public catalog keep working.
      await t.http().get('/api/v1/vendor/me').set(bearer(token)).expect(200);
      await t.http().get('/api/v1/inquiries/unread-count').set(bearer(token)).expect(200);
      await t.http().get('/api/v1/rooms/templates').set(bearer(token)).expect(200);
      await t.http().get('/api/v1/products').set(bearer(token)).expect(200);
      // Reading the account no longer subscribes a vendor to an end-user plan (the MEMBER keeps the one from its customer days).
      const me = await t.http().get('/api/v1/users/me').set(bearer(token)).expect(200);
      const subscriptions = await t.prisma.userSubscription.count({
        where: { userId: me.body.id },
      });
      expect(subscriptions).toBe(token === tokens[3] ? 1 : 0);
    }

    // Customers and guests are unaffected.
    const customer = await registerUser(t);
    memberUserEmails.push(customer.email);
    await t.http().get('/api/v1/rooms').set(bearer(customer.accessToken)).expect(200);
    await t.http().get('/api/v1/favorites').set(bearer(customer.accessToken)).expect(200);
    await t.http().get('/api/v1/inquiries').set(bearer(customer.accessToken)).expect(200);
    await t.http().get('/api/v1/rooms/templates').expect(200);
    await t.http().get('/api/v1/rooms').expect(401);
  });
});
