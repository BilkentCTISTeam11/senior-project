import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminToken, bearer, createTestApp, loginAs, registerUser, registerVendor, unique, type TestApp } from './helpers/app';

/** V15–V23, V29: reviews, replies with moderation, reports, store rating, questions and analytics. */
describe('vendor reviews workspace', () => {
  let t: TestApp;
  let admin: string;
  const stamp = unique('rv');
  let a = '';
  let b = '';
  let vendorA = '';
  let vendorB = '';
  let slugA = '';
  let productA = '';
  let productA2 = '';
  let categoryId = '';
  const vendorEmails: string[] = [];
  const userEmails: string[] = [];
  const customers: { token: string; id: string; name: string }[] = [];
  const reviewIds: string[] = [];

  async function approvedVendor(label: string) {
    const v = await registerVendor(t, `Test Vendor ${stamp} ${label}`);
    vendorEmails.push(v.email);
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
    await t.http().post(`/api/v1/admin/vendors/${me.body.id}/approve`).set(bearer(admin)).send({}).expect(201);
    return { token: await loginAs(t, v.email, v.password), id: me.body.id as string, slug: me.body.slug as string };
  }

  async function customer(name: string) {
    const u = await registerUser(t, { name });
    userEmails.push(u.email);
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    const c = { token: u.accessToken, id: row.id, name };
    customers.push(c);
    return c;
  }

  async function product(token: string, name: string, sku: string): Promise<string> {
    const res = await t.http().post('/api/v1/vendor/products').set(bearer(token)).send({
      name, categoryId, price: 100, width: 1, depth: 1, height: 1, anchorType: 'FLOOR', sku,
    }).expect(201);
    await t.prisma.product.update({ where: { id: res.body.id }, data: { status: 'ACTIVE' } }); // skip the photo step
    return res.body.id as string;
  }

  const engage = (userId: string, productId: string, type: 'PLACE' | 'INQUIRY' = 'PLACE') =>
    t.prisma.interactionEvent.create({ data: { userId, productId, type } });
  const review = (token: string, id: string, rating: number, body: string) =>
    t.http().post(`/api/v1/products/${id}/reviews`).set(bearer(token)).send({ rating, body });

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    const va = await approvedVendor('A');
    const vb = await approvedVendor('B');
    a = va.token; b = vb.token; vendorA = va.id; vendorB = vb.id; slugA = va.slug;
    const leaf = await t.prisma.category.create({ data: { name: `Yaprak ${stamp}`, slug: `yaprak-${stamp}`, depth: 2 } });
    categoryId = leaf.id;
    productA = await product(a, `Luna Lamba ${stamp}`, 'LUN-1');
    productA2 = await product(a, `Terra Sehpa ${stamp}`, 'TER-1');
    await product(b, `Masa ${stamp}`, 'MAS-1');
  });

  afterAll(async () => {
    await t.prisma.product.deleteMany({ where: { vendorId: { in: [vendorA, vendorB] } } });
    await t.prisma.user.deleteMany({ where: { email: { in: [...vendorEmails, ...userEmails] } } });
    await t.prisma.category.deleteMany({ where: { id: categoryId } });
    await t.close();
  });

  it('lets only engaged customers review, once, and keeps the product counters in step', async () => {
    const ayse = await customer('Ayşe Demir');
    const cem = await customer('Cem Oral');
    const ece = await customer('Ece Yılmaz');
    const denied = await review(ayse.token, productA, 5, 'Harika ürün').expect(403);
    expect(denied.body.code).toBe('REVIEW_NOT_ELIGIBLE');

    await engage(ayse.id, productA);
    await engage(cem.id, productA2, 'INQUIRY');
    await engage(ece.id, productA);
    const r1 = await review(ayse.token, productA, 5, 'Işık rengi çok sıcak ve kurulum kolay oldu, tasarımda çok iyi görünüyor.').expect(201);
    const r2 = await review(cem.token, productA2, 4, 'Renk görseldekinden koyu ama işçilik başarılı.').expect(201);
    const r3 = await review(ece.token, productA, 2, 'Montaj aparatı kutudan çıkmadı, teslimat da gecikti.').expect(201);
    reviewIds.push(r1.body.id, r2.body.id, r3.body.id);

    const dup = await review(ayse.token, productA, 4, 'Tekrar yorum').expect(409);
    expect(dup.body.code).toBe('REVIEW_EXISTS');
    await review(ayse.token, productA, 6, 'Geçersiz puan').expect(400);

    const p = await t.prisma.product.findUniqueOrThrow({ where: { id: productA } });
    expect(Number(p.averageScore)).toBe(3.5);
    expect(p.reviewCount).toBe(2);
    const pub = await t.http().get(`/api/v1/products/${productA}/reviews`).expect(200);
    expect(pub.body).toHaveLength(2);
    expect(pub.body[0].author).toBeTruthy();
    expect(pub.body[0].reply).toBeNull();
  });

  it('gives the overview: metrics, distribution, filters and search — scoped to the tenant', async () => {
    const res = await t.http().get('/api/v1/vendor/reviews/overview').set(bearer(a)).expect(200);
    expect(res.body.items).toHaveLength(3);
    expect(res.body.metrics).toMatchObject({ average: 3.7, total: 3, new30: 3, awaiting: 3, reported: 0, responseRate: 0 });
    expect(res.body.metrics.priority).toBeGreaterThanOrEqual(1); // the 2-star review nobody answered
    expect(res.body.distribution.find((d: { stars: number }) => d.stars === 5)).toMatchObject({ count: 1, percent: 33 });
    const first = res.body.items.find((i: { rating: number }) => i.rating === 5);
    expect(first).toMatchObject({ awaitingReply: true, placedInDesign: true, customer: { name: 'Ayşe Demir' } });

    const low = await t.http().get('/api/v1/vendor/reviews/overview?filter=low').set(bearer(a)).expect(200);
    expect(low.body.items.map((i: { rating: number }) => i.rating)).toEqual([2]);
    const five = await t.http().get('/api/v1/vendor/reviews/overview?filter=five').set(bearer(a)).expect(200);
    expect(five.body.items).toHaveLength(1);
    const search = await t.http().get('/api/v1/vendor/reviews/overview?q=montaj').set(bearer(a)).expect(200);
    expect(search.body.items).toHaveLength(1);
    const byProduct = await t.http().get(`/api/v1/vendor/reviews/overview?productId=${productA2}`).set(bearer(a)).expect(200);
    expect(byProduct.body.items).toHaveLength(1);

    const other = await t.http().get('/api/v1/vendor/reviews/overview').set(bearer(b)).expect(200);
    expect(other.body.items).toEqual([]);
    expect(other.body.metrics.total).toBe(0);
    await t.http().get('/api/v1/vendor/reviews/overview?filter=bogus').set(bearer(a)).expect(400);
  });

  it('shows the detail with context and neighbours, and answers 404 for another vendor', async () => {
    const res = await t.http().get(`/api/v1/vendor/reviews/${reviewIds[1]}`).set(bearer(a)).expect(200);
    expect(res.body.review).toMatchObject({ rating: 4, awaitingReply: true });
    expect(res.body.product).toMatchObject({ sku: 'TER-1', status: 'ACTIVE' });
    expect(res.body.customer).toMatchObject({ name: 'Cem Oral', reviewCount: 1 });
    expect(res.body.previousId).toBe(reviewIds[2]); // newer
    expect(res.body.nextId).toBe(reviewIds[0]); // older
    await t.http().get(`/api/v1/vendor/reviews/${reviewIds[0]}`).set(bearer(b)).expect(404);
    await t.http().post(`/api/v1/vendor/reviews/${reviewIds[0]}/reply`).set(bearer(b)).send({ body: 'Bu benim yorumum değil ama yazıyorum.' }).expect(404);
  });

  it('keeps a reply PENDING until an admin approves it; a rejected reply can be rewritten; one reply per review', async () => {
    const id = reviewIds[0];
    await t.http().post(`/api/v1/vendor/reviews/${id}/reply`).set(bearer(a)).send({ body: 'kısa' }).expect(400);
    const reply = await t.http().post(`/api/v1/vendor/reviews/${id}/reply`).set(bearer(a)).send({ body: 'Teşekkür ederiz Ayşe Hanım, güzel yorumunuz için çok mutlu olduk.' }).expect(201);
    expect(reply.body.status).toBe('PENDING');
    const dup = await t.http().post(`/api/v1/vendor/reviews/${id}/reply`).set(bearer(a)).send({ body: 'İkinci bir cevap yazmak istiyorum.' }).expect(409);
    expect(dup.body.code).toBe('REPLY_EXISTS');
    const hidden = await t.http().get(`/api/v1/products/${productA}/reviews`).expect(200);
    expect(hidden.body.every((r: { reply: unknown }) => r.reply === null)).toBe(true); // not public yet

    const queue = await t.http().get('/api/v1/admin/reviews/replies').query({ vendorId: vendorA }).set(bearer(admin)).expect(200);
    expect(queue.body.items.map((r: { id: string }) => r.id)).toContain(reply.body.id);
    const noNote = await t.http().post(`/api/v1/admin/reviews/replies/${reply.body.id}/reject`).set(bearer(admin)).send({ note: '  ' }).expect(400);
    expect(noNote.body.code).toBe('NOTE_REQUIRED');
    await t.http().post(`/api/v1/admin/reviews/replies/${reply.body.id}/reject`).set(bearer(admin)).send({ note: 'Kişisel bilgi içeriyor.' }).expect(201);

    const seen = await t.http().get(`/api/v1/vendor/reviews/${id}`).set(bearer(a)).expect(200);
    expect(seen.body.review.reply).toMatchObject({ status: 'REJECTED', moderationNote: 'Kişisel bilgi içeriyor.' });
    expect(seen.body.review.awaitingReply).toBe(true);
    const rewrite = await t.http().post(`/api/v1/vendor/reviews/${id}/reply`).set(bearer(a)).send({ body: 'Merhaba Ayşe Hanım, geri bildiriminiz için teşekkür ederiz.' }).expect(201);
    expect(rewrite.body).toMatchObject({ status: 'PENDING', moderationNote: null });

    await t.http().post(`/api/v1/admin/reviews/replies/${rewrite.body.id}/approve`).set(bearer(admin)).send({}).expect(201);
    await t.http().post(`/api/v1/admin/reviews/replies/${rewrite.body.id}/approve`).set(bearer(admin)).send({}).expect(409);
    const pub = await t.http().get(`/api/v1/products/${productA}/reviews`).expect(200);
    const replied = pub.body.find((r: { id: string }) => r.id === id);
    expect(replied.reply.body).toContain('geri bildiriminiz');
    const overview = await t.http().get('/api/v1/vendor/reviews/overview').set(bearer(a)).expect(200);
    expect(overview.body.metrics.responseRate).toBe(33);
    expect(overview.body.metrics.awaiting).toBe(2);
    await t.http().post(`/api/v1/vendor/reviews/${id}/reply`).set(bearer(admin)).send({ body: 'Yönetici vendor rotasını kullanamaz.' }).expect(403);
  });

  it('lets the vendor report a review; an upheld report hides it and recomputes the counters', async () => {
    const id = reviewIds[2]; // Ece's 2-star review of productA
    const report = await t.http().post(`/api/v1/vendor/reviews/${id}/report`).set(bearer(a)).send({ reason: 'Ürünle ilgisiz ve haksız bir yorum.' }).expect(201);
    const dup = await t.http().post(`/api/v1/vendor/reviews/${id}/report`).set(bearer(a)).send({ reason: 'Tekrar raporluyorum.' }).expect(409);
    expect(dup.body.code).toBe('REPORT_EXISTS');
    const reported = await t.http().get('/api/v1/vendor/reviews/overview?filter=reported').set(bearer(a)).expect(200);
    expect(reported.body.items.map((i: { id: string }) => i.id)).toEqual([id]);
    expect(reported.body.metrics.reported).toBe(1);

    await t.http().post(`/api/v1/admin/reviews/reports/${report.body.id}/uphold`).set(bearer(admin)).expect(201);
    await t.http().post(`/api/v1/admin/reviews/reports/${report.body.id}/dismiss`).set(bearer(admin)).expect(409);
    const after = await t.http().get('/api/v1/vendor/reviews/overview').set(bearer(a)).expect(200);
    expect(after.body.items).toHaveLength(2);
    expect(after.body.metrics.total).toBe(2);
    const p = await t.prisma.product.findUniqueOrThrow({ where: { id: productA } });
    expect(Number(p.averageScore)).toBe(5);
    expect(p.reviewCount).toBe(1);
    const pub = await t.http().get(`/api/v1/products/${productA}/reviews`).expect(200);
    expect(pub.body).toHaveLength(1);
  });

  it('rates the store, lets the vendor reply, and tracks sub-scores and the vendor counter', async () => {
    const ayse = customers[0]!;
    // A customer who never talked to the store or placed its products cannot rate it; placing one of its products is
    // enough, without ever talking to it (inquiries may be switched off, CV2-05g).
    const deniz = await customer('Deniz Kaya');
    const denied = await t.http().post(`/api/v1/vendors/${slugA}/reviews`).set(bearer(deniz.token)).send({ rating: 4, body: 'Ürünü yerleştirdim' }).expect(403);
    expect(denied.body.code).toBe('REVIEW_NOT_ELIGIBLE');
    await t.prisma.interactionEvent.create({ data: { userId: deniz.id, productId: productA, type: 'PLACE' } });
    await t.http().post(`/api/v1/vendors/${slugA}/reviews`).set(bearer(deniz.token)).send({ rating: 4, body: 'Ürünü yerleştirdim' }).expect(201);
    await t.prisma.storeReview.deleteMany({ where: { vendorId: vendorA, userId: deniz.id } });
    await t.prisma.inquiryThread.create({ data: { userId: ayse.id, vendorId: vendorA } });
    const created = await t.http().post(`/api/v1/vendors/${slugA}/reviews`).set(bearer(ayse.token)).send({ rating: 5, communication: 5, accuracy: 4, responseSpeed: 5, body: 'Yanıt çok açıklayıcıydı.' }).expect(201);
    await t.http().post(`/api/v1/vendors/${slugA}/reviews`).set(bearer(ayse.token)).send({ rating: 4, body: 'İkinci' }).expect(409);

    const store = await t.http().get('/api/v1/vendor/store-reviews/overview').set(bearer(a)).expect(200);
    expect(store.body).toMatchObject({ average: 5, total: 1, awaiting: 1, subScores: { communication: 5, accuracy: 4, responseSpeed: 5 } });
    const v = await t.prisma.vendorProfile.findUniqueOrThrow({ where: { id: vendorA } });
    expect(Number(v.averageRating)).toBe(5);
    expect(v.ratingCount).toBe(1);

    const reply = await t.http().post(`/api/v1/vendor/store-reviews/${created.body.id}/reply`).set(bearer(a)).send({ body: 'Teşekkür ederiz Ayşe Hanım, yine bekleriz.' }).expect(201);
    expect(reply.body.status).toBe('PENDING');
    await t.http().post(`/api/v1/admin/reviews/replies/${reply.body.id}/approve`).set(bearer(admin)).send({}).expect(201);
    const pub = await t.http().get(`/api/v1/vendors/${slugA}/reviews`).expect(200);
    expect(pub.body[0].reply.body).toContain('yine bekleriz');
    await t.http().post(`/api/v1/vendor/store-reviews/${created.body.id}/reply`).set(bearer(b)).send({ body: 'Başka mağazanın yorumu.' }).expect(404);
  });

  it('handles public questions: list, counts, one answer, tenant isolation', async () => {
    const cem = customers[1]!;
    const q = await t.http().post(`/api/v1/products/${productA}/questions`).set(bearer(cem.token)).send({ body: 'Tavan yüksekliği 260 cm için uygun mu?' }).expect(201);
    await t.http().post(`/api/v1/products/${productA}/questions`).set(bearer(cem.token)).send({ body: 'x' }).expect(400);
    const list = await t.http().get('/api/v1/vendor/questions').set(bearer(a)).expect(200);
    expect(list.body.items.map((i: { id: string }) => i.id)).toEqual([q.body.id]);
    expect(list.body.counts).toMatchObject({ total: 1, unanswered: 1, urgent: 0 });
    const overview = await t.http().get('/api/v1/vendor/reviews/overview').set(bearer(a)).expect(200);
    expect(overview.body.metrics.questions.unanswered).toBe(1);

    await t.http().post(`/api/v1/vendor/questions/${q.body.id}/answer`).set(bearer(b)).send({ body: 'Başka satıcı cevaplayamaz.' }).expect(404);
    await t.http().post(`/api/v1/vendor/questions/${q.body.id}/answer`).set(bearer(a)).send({ body: 'Evet, 240–280 cm arası tavanlara uygundur.' }).expect(201);
    const dup = await t.http().post(`/api/v1/vendor/questions/${q.body.id}/answer`).set(bearer(a)).send({ body: 'İkinci cevap.' }).expect(409);
    expect(dup.body.code).toBe('ANSWER_EXISTS');
    const after = await t.http().get('/api/v1/vendor/questions').set(bearer(a)).expect(200);
    expect(after.body.items).toEqual([]);
    const all = await t.http().get('/api/v1/vendor/questions?filter=all').set(bearer(a)).expect(200);
    expect(all.body.items[0].answer.body).toContain('240');
  });

  it('computes the analytics: trend, response figures, topics and per-product ratings', async () => {
    const res = await t.http().get('/api/v1/vendor/reviews/analytics?days=30').set(bearer(a)).expect(200);
    expect(res.body.metrics).toMatchObject({ average: 4.5, total: 2, responseRate: 50 });
    expect(res.body.trend.length).toBeGreaterThanOrEqual(4);
    expect(res.body.trend.reduce((n: number, w: { count: number }) => n + w.count, 0)).toBe(2);
    const themes = Object.fromEntries(res.body.themes.map((x: { key: string }) => [x.key, x]));
    expect(themes.installation.positive).toBe(1);
    expect(themes.colour.positive).toBe(2);
    expect(res.body.productRatings[0]).toMatchObject({ average: 5 });
    await t.http().get('/api/v1/vendor/reviews/analytics?days=3').set(bearer(a)).expect(400);
  });

  it('keeps reading open but blocks replies, reports and answers for a suspended vendor', async () => {
    await t.http().post(`/api/v1/admin/vendors/${vendorA}/suspend`).set(bearer(admin)).send({ reason: 'Politika' }).expect(201);
    await t.http().get('/api/v1/vendor/reviews/overview').set(bearer(a)).expect(200);
    await t.http().get('/api/v1/vendor/store-reviews/overview').set(bearer(a)).expect(200);
    const blocked = await t.http().post(`/api/v1/vendor/reviews/${reviewIds[1]}/reply`).set(bearer(a)).send({ body: 'Askıdayken cevap yazmaya çalışıyorum.' }).expect(403);
    expect(blocked.body.code).toBe('VENDOR_NOT_APPROVED');
    await t.http().post(`/api/v1/vendor/reviews/${reviewIds[1]}/report`).set(bearer(a)).send({ reason: 'Askıdayken rapor.' }).expect(403);
  });
});
