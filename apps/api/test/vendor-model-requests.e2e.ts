import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminToken, bearer, createTestApp, loginAs, registerVendor, unique, type TestApp } from './helpers/app';

/** V31: Tier 1 model requests — photos, per-month plan quota, tenant isolation and the admin queue. */
describe('Tier 1 model requests', () => {
  let t: TestApp;
  let admin: string;
  let a: string;
  let b: string;
  const stamp = unique('mr');
  const vendorIds: string[] = [];
  const emails: string[] = [];
  let categoryId: string;
  const products: string[] = [];
  let photo: Buffer;
  let requestId: string;

  async function approvedVendor(label: string): Promise<string> {
    const v = await registerVendor(t, `Test Vendor ${stamp} ${label}`);
    emails.push(v.email);
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
    vendorIds.push(me.body.id);
    await t.http().post(`/api/v1/admin/vendors/${me.body.id}/approve`).set(bearer(admin)).send({}).expect(201);
    return loginAs(t, v.email, v.password);
  }

  const newProduct = async (token: string, name: string): Promise<string> => {
    const res = await t
      .http()
      .post('/api/v1/vendor/products')
      .set(bearer(token))
      .send({ name, categoryId, price: 100, width: 1, depth: 1, height: 1, anchorType: 'FLOOR' })
      .expect(201);
    products.push(res.body.id);
    return res.body.id as string;
  };

  const submit = (token: string, productId: string, count: number, note?: string) => {
    let req = t.http().post('/api/v1/vendor/model-requests').set(bearer(token)).field('productId', productId);
    if (note) req = req.field('note', note);
    for (let i = 0; i < count; i++) req = req.attach('photos', photo, `ref-${i}.jpg`);
    return req;
  };

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    const leaf = await t.prisma.category.create({ data: { name: `Yaprak ${stamp}`, slug: `yaprak-${stamp}`, depth: 2 } });
    categoryId = leaf.id;
    photo = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#b8afa4' } }).jpeg().toBuffer();
    a = await approvedVendor('A');
    b = await approvedVendor('B');
  });

  afterAll(async () => {
    await t.prisma.product.deleteMany({ where: { vendorId: { in: vendorIds } } });
    await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    await t.prisma.category.deleteMany({ where: { id: categoryId } });
    await t.close();
  });

  it('needs 2–10 valid photos for a product of the vendor', async () => {
    const p1 = await newProduct(a, `Koltuk ${stamp}`);
    const one = await submit(a, p1, 1).expect(400);
    expect(one.body.code).toBe('PHOTOS_COUNT');
    const bad = await t
      .http()
      .post('/api/v1/vendor/model-requests')
      .set(bearer(a))
      .field('productId', p1)
      .attach('photos', Buffer.from('not an image'), 'a.jpg')
      .attach('photos', Buffer.from('nor this'), 'b.jpg')
      .expect(400);
    expect(bad.body.code).toBe('IMAGE_INVALID');

    const other = await newProduct(b, `Masa ${stamp}`);
    await submit(a, other, 2).expect(404); // not A's product
  });

  it('opens a request, blocks a second open one and enforces the plan quota', async () => {
    const p1 = products[0]!;
    const created = await submit(a, p1, 3, 'Kumaş bouclé, ayaklar meşe').expect(201);
    requestId = created.body.id;
    expect(created.body).toMatchObject({ status: 'SUBMITTED', note: 'Kumaş bouclé, ayaklar meşe' });
    expect(created.body.photos).toHaveLength(3);
    expect(created.body.photos[0].url).toMatch(/^http/);

    const dup = await submit(a, p1, 2).expect(409);
    expect(dup.body.code).toBe('REQUEST_OPEN');

    // The free plan allows one request per month.
    const second = await newProduct(a, `Sehpa ${stamp}`);
    const over = await submit(a, second, 2).expect(403);
    expect(over.body.code).toBe('QUOTA_EXCEEDED');

    const list = await t.http().get('/api/v1/vendor/model-requests').set(bearer(a)).expect(200);
    expect(list.body.quota).toMatchObject({ used: 1, limit: 1, remaining: 0 });
    expect(list.body.items.map((r: { id: string }) => r.id)).toEqual([requestId]);
  });

  it('keeps requests private to their vendor', async () => {
    await t.http().get(`/api/v1/vendor/model-requests/${requestId}`).set(bearer(b)).expect(404);
    const mine = await t.http().get(`/api/v1/vendor/model-requests/${requestId}`).set(bearer(a)).expect(200);
    expect(mine.body.product.name).toContain('Koltuk');
    const listB = await t.http().get('/api/v1/vendor/model-requests').set(bearer(b)).expect(200);
    expect(listB.body.items).toEqual([]);
  });

  it('the admin queue moves a request through its states; a rejection frees the quota', async () => {
    const queue = await t.http().get('/api/v1/admin/model-requests').query({ vendorId: vendorIds[0] }).set(bearer(admin)).expect(200);
    expect(queue.body.items.map((r: { id: string }) => r.id)).toContain(requestId);

    const skip = await t.http().post(`/api/v1/admin/model-requests/${requestId}/status`).set(bearer(admin)).send({ status: 'DELIVERED' }).expect(409);
    expect(skip.body.code).toBe('REQUEST_TRANSITION');
    await t.http().post(`/api/v1/admin/model-requests/${requestId}/status`).set(bearer(admin)).send({ status: 'IN_PROGRESS' }).expect(201);
    const noNote = await t.http().post(`/api/v1/admin/model-requests/${requestId}/status`).set(bearer(admin)).send({ status: 'REJECTED' }).expect(400);
    expect(noNote.body.code).toBe('NOTE_REQUIRED');
    const rejected = await t
      .http()
      .post(`/api/v1/admin/model-requests/${requestId}/status`)
      .set(bearer(admin))
      .send({ status: 'REJECTED', adminNote: 'Fotoğraflar modelleme için yetersiz.' })
      .expect(201);
    expect(rejected.body).toMatchObject({ status: 'REJECTED', adminNote: 'Fotoğraflar modelleme için yetersiz.' });
    expect(rejected.body.resolvedAt).toBeTruthy();

    const seen = await t.http().get(`/api/v1/vendor/model-requests/${requestId}`).set(bearer(a)).expect(200);
    expect(seen.body.adminNote).toBe('Fotoğraflar modelleme için yetersiz.');
    const list = await t.http().get('/api/v1/vendor/model-requests').set(bearer(a)).expect(200);
    expect(list.body.quota).toMatchObject({ used: 0, remaining: 1 });
    await submit(a, products[2]!, 2).expect(201); // products: [A koltuk, B masa, A sehpa]

    // Vendors cannot work the admin queue.
    await t.http().get('/api/v1/admin/model-requests').set(bearer(a)).expect(403);
    await t.http().post(`/api/v1/admin/model-requests/${requestId}/status`).set(bearer(a)).send({ status: 'DELIVERED' }).expect(403);
  });
});
