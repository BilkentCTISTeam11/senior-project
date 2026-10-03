import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
    const row = { email: v.email, password: v.password, token: v.accessToken, id: me.body.id as string };
    vendors.push(row);
    return row;
  }

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    const root = await t.prisma.category.create({ data: { name: `Test ${stamp}`, slug: `test-${stamp}`, depth: 0 } });
    const mid = await t.prisma.category.create({ data: { name: 'Orta', slug: `orta-${stamp}`, depth: 1, parentId: root.id } });
    const leaf = await t.prisma.category.create({ data: { name: 'Yaprak', slug: `yaprak-${stamp}`, depth: 2, parentId: mid.id } });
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
    expect(me.body.status).toBe('PENDING');
    expect(me.body.memberRole).toBe('OWNER');
    const members = await t.prisma.vendorMember.findMany({ where: { vendorId: v.id } });
    expect(members).toHaveLength(1);
  });

  it('a PENDING applicant can prepare a draft product but cannot publish it', async () => {
    const v = vendors[0]!;
    const created = await t.http().post('/api/v1/vendor/products').set(bearer(v.token)).send(product()).expect(201);
    await t.http().get('/api/v1/vendor/products').set(bearer(v.token)).expect(200);
    const res = await t
      .http()
      .post(`/api/v1/vendor/products/${created.body.id}/activate`)
      .set(bearer(v.token))
      .expect(403);
    expect(res.body.code ?? res.body.message?.code).toBe('VENDOR_NOT_APPROVED');
  });

  it('a REJECTED vendor is read-only; the decision is visible immediately with the old token', async () => {
    const v = await newVendor();
    await t.http().post(`/api/v1/admin/vendors/${v.id}/reject`).set(bearer(admin)).send({ reason: 'Eksik belge' }).expect(201);
    // Same access token as before the decision (no re-login).
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.token)).expect(200);
    expect(me.body.status).toBe('REJECTED');
    expect(me.body.decisionReason).toBe('Eksik belge');
    await t.http().get('/api/v1/vendor/products').set(bearer(v.token)).expect(200);
    const write = await t.http().post('/api/v1/vendor/products').set(bearer(v.token)).send(product()).expect(403);
    expect(write.body.code ?? write.body.message?.code).toBe('VENDOR_READ_ONLY');
  });

  it('a SUSPENDED vendor loses write access at once but keeps read access', async () => {
    const v = await newVendor();
    await t.http().post(`/api/v1/admin/vendors/${v.id}/approve`).set(bearer(admin)).send({}).expect(201);
    const token = await loginAs(t, v.email, v.password);
    await t.http().post('/api/v1/vendor/products').set(bearer(token)).send(product()).expect(201);
    await t.http().post(`/api/v1/admin/vendors/${v.id}/suspend`).set(bearer(admin)).send({ reason: 'Politika' }).expect(201);
    await t.http().get('/api/v1/vendor/products').set(bearer(token)).expect(200);
    await t.http().post('/api/v1/vendor/products').set(bearer(token)).send(product()).expect(403);
    await t.http().get('/api/v1/vendor/inquiries').set(bearer(token)).expect(200);
  });

  it('an invited MEMBER works with products but not with owner-only settings', async () => {
    const owner = await newVendor();
    await t.http().post(`/api/v1/admin/vendors/${owner.id}/approve`).set(bearer(admin)).send({}).expect(201);
    const ownerToken = await loginAs(t, owner.email, owner.password);

    // Team invitations arrive with V19; until then the membership row is created directly.
    const staff = await registerUser(t);
    memberUserEmails.push(staff.email);
    const user = await t.prisma.user.update({ where: { email: staff.email }, data: { role: 'VENDOR_USER' } });
    await t.prisma.vendorMember.create({ data: { vendorId: owner.id, userId: user.id, role: 'MEMBER' } });
    const memberToken = await loginAs(t, staff.email, staff.password);

    const me = await t.http().get('/api/v1/vendor/me').set(bearer(memberToken)).expect(200);
    expect(me.body.id).toBe(owner.id);
    expect(me.body.memberRole).toBe('MEMBER');
    await t.http().post('/api/v1/vendor/products').set(bearer(memberToken)).send(product()).expect(201);

    const plan = await t.http().post('/api/v1/vendor/me/plan').set(bearer(memberToken)).send({ planCode: 'vendor_free' }).expect(403);
    expect(plan.body.code ?? plan.body.message?.code).toBe('VENDOR_OWNER_ONLY');
    await t
      .http()
      .post('/api/v1/vendor/locations')
      .set(bearer(memberToken))
      .send({ name: 'Yeni', address: 'Adres 1', city: 'İstanbul' })
      .expect(403);

    // The owner is unaffected.
    await t.http().post('/api/v1/vendor/locations').set(bearer(ownerToken)).send({ name: 'Yeni', address: 'Adres 1', city: 'İstanbul' }).expect(201);
  });

  it('the inbox follows the live account: a suspended vendor cannot reply, a removed member loses the thread', async () => {
    const v = await newVendor();
    await t.http().post(`/api/v1/admin/vendors/${v.id}/approve`).set(bearer(admin)).send({}).expect(201);
    const token = await loginAs(t, v.email, v.password);
    const customer = await registerUser(t);
    memberUserEmails.push(customer.email);
    const customerRow = await t.prisma.user.findUniqueOrThrow({ where: { email: customer.email } });
    const thread = await t.prisma.inquiryThread.create({ data: { userId: customerRow.id, vendorId: v.id } });
    await t.prisma.message.create({ data: { threadId: thread.id, senderId: customerRow.id, body: 'Merhaba' } });

    const unread = await t.http().get('/api/v1/inquiries/unread-count').set(bearer(token)).expect(200);
    expect(unread.body.unread).toBe(1);
    await t.http().post(`/api/v1/inquiries/${thread.id}/messages`).set(bearer(token)).send({ body: 'Merhaba, yardımcı olabilir miyim?' }).expect(201);

    await t.http().post(`/api/v1/admin/vendors/${v.id}/suspend`).set(bearer(admin)).send({ reason: 'Politika' }).expect(201);
    const blocked = await t.http().post(`/api/v1/inquiries/${thread.id}/messages`).set(bearer(token)).send({ body: 'Yazmaya devam' }).expect(403);
    expect(blocked.body.code).toBe('VENDOR_READ_ONLY');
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
});
