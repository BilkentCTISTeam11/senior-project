import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminToken, bearer, createTestApp, loginAs, registerUser, registerVendor, unique, type TestApp } from './helpers/app';

/** Task 56: the author edits and deletes their review, customers report reviews, admins remove them for good. */
describe('customer reviews and moderation', () => {
  let t: TestApp;
  let admin: string;
  const stamp = unique('rc');
  let vendorToken = '';
  let vendorId = '';
  let slug = '';
  let productId = '';
  let categoryId = '';
  const emails: string[] = [];

  async function customer(name: string) {
    const u = await registerUser(t, { name });
    emails.push(u.email);
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    await t.prisma.interactionEvent.create({ data: { userId: row.id, productId, type: 'PLACE' } });
    await t.prisma.inquiryThread.create({ data: { userId: row.id, vendorId } });
    return { token: u.accessToken, id: row.id };
  }

  const mine = (token: string) => t.http().get(`/api/v1/products/${productId}/reviews/mine`).set(bearer(token));
  const counters = () => t.prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { averageScore: true, reviewCount: true } });
  const decision = { reasonCode: 'SPAM', note: 'Topluluk kurallarına aykırı' };

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    const v = await registerVendor(t, `Test Vendor ${stamp}`);
    emails.push(v.email);
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
    await t.http().post(`/api/v1/admin/vendors/${me.body.id}/approve`).set(bearer(admin)).send({}).expect(201);
    vendorToken = await loginAs(t, v.email, v.password);
    vendorId = me.body.id;
    slug = me.body.slug;
    const leaf = await t.prisma.category.create({ data: { name: `Yaprak ${stamp}`, slug: `yaprak-${stamp}`, depth: 2 } });
    categoryId = leaf.id;
    const res = await t.http().post('/api/v1/vendor/products').set(bearer(vendorToken)).send({
      name: `Nova Koltuk ${stamp}`, categoryId, price: 100, width: 1, depth: 1, height: 1, anchorType: 'FLOOR', sku: 'NOV-1',
    }).expect(201);
    productId = res.body.id;
    await t.prisma.product.update({ where: { id: productId }, data: { status: 'ACTIVE' } });
  });

  afterAll(async () => {
    await t.prisma.product.deleteMany({ where: { vendorId } });
    await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    await t.prisma.category.deleteMany({ where: { id: categoryId } });
    await t.close();
  });

  it('lets the author read, edit and delete only their own review, with the counters in step', async () => {
    const ayse = await customer('Ayşe Kaya');
    const cem = await customer('Cem Aksoy');
    expect((await mine(ayse.token).expect(200)).body).toEqual({ review: null });
    await t.http().patch(`/api/v1/products/${productId}/reviews/mine`).set(bearer(ayse.token)).send({ rating: 3 }).expect(404);

    await t.http().post(`/api/v1/products/${productId}/reviews`).set(bearer(ayse.token)).send({ rating: 2, body: 'Kumaş beklediğimden ince.' }).expect(201);
    await t.http().post(`/api/v1/products/${productId}/reviews`).set(bearer(cem.token)).send({ rating: 4, body: 'Rahat ve sağlam.' }).expect(201);
    expect(Number((await counters()).averageScore)).toBe(3);

    const edited = await t.http().patch(`/api/v1/products/${productId}/reviews/mine`).set(bearer(ayse.token)).send({ rating: 4, body: 'Kumaş ince ama rahat.' }).expect(200);
    expect(edited.body).toMatchObject({ rating: 4, body: 'Kumaş ince ama rahat.', status: 'PUBLISHED' });
    expect(edited.body.editedAt).toBeTruthy();
    expect(Number((await counters()).averageScore)).toBe(4);
    await t.http().patch(`/api/v1/products/${productId}/reviews/mine`).set(bearer(ayse.token)).send({ rating: 9 }).expect(400);

    // Cem's review is untouched by Ayşe's edit; the public list shows the edit.
    const pub = await t.http().get(`/api/v1/products/${productId}/reviews`).expect(200);
    expect(pub.body.map((r: { body: string }) => r.body).sort()).toEqual(['Kumaş ince ama rahat.', 'Rahat ve sağlam.']);
    expect(pub.body.find((r: { rating: number; editedAt: string | null }) => r.editedAt)).toBeTruthy();

    await t.http().delete(`/api/v1/products/${productId}/reviews/mine`).set(bearer(ayse.token)).expect(204);
    expect((await mine(ayse.token).expect(200)).body).toEqual({ review: null });
    expect(await counters()).toMatchObject({ reviewCount: 1 });
    await t.http().delete(`/api/v1/products/${productId}/reviews/mine`).set(bearer(ayse.token)).expect(404);

    // After deleting, the author may write a new one.
    await t.http().post(`/api/v1/products/${productId}/reviews`).set(bearer(ayse.token)).send({ rating: 5, body: 'İkinci bakışta çok iyi.' }).expect(201);
    await t.http().get(`/api/v1/products/${productId}/reviews/mine`).expect(401);
    await t.http().get(`/api/v1/products/${productId}/reviews/mine`).set(bearer(vendorToken)).expect(403);
  });

  it('edits and deletes the store rating the same way', async () => {
    const ece = await customer('Ece Tan');
    await t.http().post(`/api/v1/vendors/${slug}/reviews`).set(bearer(ece.token)).send({ rating: 2, accuracy: 2, body: 'Yanıt geç geldi.' }).expect(201);
    const edited = await t.http().patch(`/api/v1/vendors/${slug}/reviews/mine`).set(bearer(ece.token)).send({ rating: 4, responseSpeed: 4 }).expect(200);
    expect(edited.body).toMatchObject({ rating: 4, accuracy: 2, responseSpeed: 4, body: 'Yanıt geç geldi.' });
    const store = await t.prisma.vendorProfile.findUniqueOrThrow({ where: { id: vendorId } });
    expect(Number(store.averageRating)).toBe(4);
    expect((await t.http().get(`/api/v1/vendors/${slug}/reviews/mine`).set(bearer(ece.token)).expect(200)).body.review.rating).toBe(4);
    await t.http().delete(`/api/v1/vendors/${slug}/reviews/mine`).set(bearer(ece.token)).expect(204);
    expect((await t.prisma.vendorProfile.findUniqueOrThrow({ where: { id: vendorId } })).ratingCount).toBe(0);
  });

  it("lets a customer report someone else's review once, and the store still files its own", async () => {
    const reporter = await customer('Deniz Er');
    const author = await customer('Mert Su');
    const created = await t.http().post(`/api/v1/products/${productId}/reviews`).set(bearer(author.token)).send({ rating: 1, body: 'Reklam: başka siteden alın!' }).expect(201);
    const id = created.body.id as string;

    const own = await t.http().post(`/api/v1/reviews/product/${id}/report`).set(bearer(author.token)).send({ reason: 'Kendi yorumum' }).expect(403);
    expect(own.body.code).toBe('REPORT_OWN_REVIEW');
    await t.http().post(`/api/v1/reviews/product/${id}/report`).set(bearer(reporter.token)).send({ reason: 'x' }).expect(400);
    await t.http().post(`/api/v1/reviews/product/${id}/report`).send({ reason: 'Reklam içeriyor' }).expect(401);
    const filed = await t.http().post(`/api/v1/reviews/product/${id}/report`).set(bearer(reporter.token)).send({ reason: 'Reklam içeriyor' }).expect(201);
    const dup = await t.http().post(`/api/v1/reviews/product/${id}/report`).set(bearer(reporter.token)).send({ reason: 'Yine reklam' }).expect(409);
    expect(dup.body.code).toBe('REPORT_EXISTS');
    await t.http().post(`/api/v1/reviews/store/${id}/report`).set(bearer(reporter.token)).send({ reason: 'Yanlış tür' }).expect(404);

    // The customer's report doesn't block the store's own.
    await t.http().post(`/api/v1/vendor/reviews/${id}/report`).set(bearer(vendorToken)).send({ reason: 'Rakip reklamı' }).expect(201);

    const queue = await t.http().get('/api/v1/admin/reviews/reports?source=USER').set(bearer(admin)).expect(200);
    expect(queue.body.items.map((r: { id: string }) => r.id)).toContain(filed.body.id);
    expect(queue.body.items.every((r: { source: string }) => r.source === 'USER')).toBe(true);
    const detail = await t.http().get(`/api/v1/admin/reviews/reports/${filed.body.id}`).set(bearer(admin)).expect(200);
    expect(detail.body).toMatchObject({ source: 'USER', reporter: { id: reporter.id, name: 'Deniz Er' } });
    expect(detail.body.reports.map((r: { source: string }) => r.source).sort()).toEqual(['USER', 'VENDOR']);
  });

  it('removes a review for good: open reports upheld, logged, gone from every public list, not editable or restorable', async () => {
    const author = await customer('Selin Ak');
    const reporter = await customer('Kaan Ay');
    const created = await t.http().post(`/api/v1/products/${productId}/reviews`).set(bearer(author.token)).send({ rating: 1, body: 'Hakaret içeren yorum.' }).expect(201);
    const id = created.body.id as string;
    const report = await t.http().post(`/api/v1/reviews/product/${id}/report`).set(bearer(reporter.token)).send({ reason: 'Hakaret var' }).expect(201);
    const before = await counters();

    await t.http().post(`/api/v1/admin/reviews/product/${id}/remove`).set(bearer(author.token)).send(decision).expect(403);
    await t.http().post(`/api/v1/admin/reviews/product/${id}/remove`).set(bearer(admin)).send({ reasonCode: 'SPAM' }).expect(400);
    const removed = await t.http().post(`/api/v1/admin/reviews/product/${id}/remove`).set(bearer(admin)).send(decision).expect(201);
    expect(removed.body).toMatchObject({ id, status: 'REMOVED' });

    expect(await counters()).toMatchObject({ reviewCount: before.reviewCount - 1 });
    const pub = await t.http().get(`/api/v1/products/${productId}/reviews`).expect(200);
    expect(pub.body.map((r: { id: string }) => r.id)).not.toContain(id);
    const vendorList = await t.http().get('/api/v1/vendor/reviews/overview').set(bearer(vendorToken)).expect(200);
    expect(vendorList.body.items.map((r: { id: string }) => r.id)).not.toContain(id);
    await t.http().get(`/api/v1/vendor/reviews/${id}`).set(bearer(vendorToken)).expect(404);

    const decided = await t.prisma.reviewReport.findUniqueOrThrow({ where: { id: report.body.id } });
    expect(decided.status).toBe('UPHELD');
    const log = await t.prisma.adminAuditLog.findFirst({ where: { action: 'review.remove', targetId: id } });
    expect(log).toMatchObject({ reasonCode: 'SPAM', targetType: 'product_review' });

    // The author sees it was removed, can't edit or delete it away, and can't post again.
    expect((await mine(author.token).expect(200)).body.review).toMatchObject({ id, status: 'REMOVED' });
    const edit = await t.http().patch(`/api/v1/products/${productId}/reviews/mine`).set(bearer(author.token)).send({ rating: 5 }).expect(403);
    expect(edit.body.code).toBe('REVIEW_MODERATED');
    await t.http().delete(`/api/v1/products/${productId}/reviews/mine`).set(bearer(author.token)).expect(404);
    await t.http().post(`/api/v1/products/${productId}/reviews`).set(bearer(author.token)).send({ rating: 5, body: 'Yeniden' }).expect(409);

    const restore = await t.http().post(`/api/v1/admin/reviews/product/${id}/restore`).set(bearer(admin)).send(decision).expect(409);
    expect(restore.body.code).toBe('REVIEW_TRANSITION');
    await t.http().post(`/api/v1/reviews/product/${id}/report`).set(bearer(reporter.token)).send({ reason: 'Tekrar' }).expect(404);
  });

  it('removes a hidden review too, and a hidden review cannot be edited by its author', async () => {
    const author = await customer('Ozan Bal');
    const created = await t.http().post(`/api/v1/vendors/${slug}/reviews`).set(bearer(author.token)).send({ rating: 1, body: 'Kişisel bilgi içeriyor.' }).expect(201);
    const id = created.body.id as string;
    await t.http().post(`/api/v1/admin/reviews/store/${id}/hide`).set(bearer(admin)).send(decision).expect(201);
    const edit = await t.http().patch(`/api/v1/vendors/${slug}/reviews/mine`).set(bearer(author.token)).send({ body: 'Düzelttim' }).expect(403);
    expect(edit.body.code).toBe('REVIEW_MODERATED');
    await t.http().post(`/api/v1/admin/reviews/store/${id}/remove`).set(bearer(admin)).send(decision).expect(201);
    await t.http().post(`/api/v1/admin/reviews/store/${id}/remove`).set(bearer(admin)).send(decision).expect(409);
    expect((await t.http().get(`/api/v1/vendors/${slug}/reviews`).expect(200)).body.map((r: { id: string }) => r.id)).not.toContain(id);
  });
});
