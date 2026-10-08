import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminToken, bearer, createTestApp, loginAs, registerUser, registerVendor, unique, type TestApp } from './helpers/app';

/** V08–V13/V24: the vendor's inquiry workspace — overview and metrics, context, close/route/note, isolation. */
describe('vendor inquiry workspace', () => {
  let t: TestApp;
  let admin: string;
  const stamp = unique('vi');
  let a: string;
  let b: string;
  let vendorA = '';
  let vendorB = '';
  const vendorEmails: string[] = [];
  const userEmails: string[] = [];
  let productId = '';
  let categoryId = '';
  const threads: string[] = [];
  const customers: { token: string; name: string }[] = [];

  async function approvedVendor(label: string): Promise<{ token: string; id: string }> {
    const v = await registerVendor(t, `Test Vendor ${stamp} ${label}`);
    vendorEmails.push(v.email);
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
    await t.http().post(`/api/v1/admin/vendors/${me.body.id}/approve`).set(bearer(admin)).send({}).expect(201);
    return { token: await loginAs(t, v.email, v.password), id: me.body.id as string };
  }

  async function customer(name: string) {
    const u = await registerUser(t, { name });
    userEmails.push(u.email);
    customers.push({ token: u.accessToken, name });
    return u.accessToken;
  }

  const ask = (token: string, body: Record<string, unknown>) => t.http().post('/api/v1/inquiries').set(bearer(token)).send(body);

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    const va = await approvedVendor('A');
    const vb = await approvedVendor('B');
    a = va.token;
    b = vb.token;
    vendorA = va.id;
    vendorB = vb.id;
    const leaf = await t.prisma.category.create({ data: { name: `Yaprak ${stamp}`, slug: `yaprak-${stamp}`, depth: 2 } });
    categoryId = leaf.id;
    const product = await t.http().post('/api/v1/vendor/products').set(bearer(a)).send({
      name: `Luna ${stamp}`, categoryId, price: 4890, width: 1, depth: 1, height: 1, anchorType: 'FLOOR', sku: 'LUN-1',
      variants: [{ name: 'Krem', type: 'COLOUR', value: '#eee', stock: 8, leadTimeDays: 10 }],
    }).expect(201);
    productId = product.body.id;
    await t.prisma.product.update({ where: { id: productId }, data: { status: 'ACTIVE' } }); // skip the photo step
  });

  afterAll(async () => {
    await t.prisma.product.deleteMany({ where: { vendorId: { in: [vendorA, vendorB] } } });
    await t.prisma.user.deleteMany({ where: { email: { in: [...vendorEmails, ...userEmails] } } });
    await t.prisma.category.deleteMany({ where: { id: categoryId } });
    await t.close();
  });

  it('lists threads with flags and metrics, filters and searches them', async () => {
    const ayse = await customer('Ayşe Demir');
    const mert = await customer('Mert Kaya');
    const first = await ask(ayse, { productId, body: 'Siyah renk tekrar gelecek mi?' }).expect(201);
    const second = await ask(mert, { vendorId: vendorA, body: 'Teslimat tarihi nedir?' }).expect(201);
    threads.push(first.body.id ?? first.body.thread?.id, second.body.id ?? second.body.thread?.id);

    const res = await t.http().get('/api/v1/vendor/inquiries/overview').set(bearer(a)).expect(200);
    expect(res.body.items).toHaveLength(2);
    expect(res.body.metrics).toMatchObject({ total: 2, today: 2, unread: 2, awaiting: 2, priority: 0, routed: 0, closed: 0 });
    const byName = Object.fromEntries(res.body.items.map((i: { customer: { name: string } }) => [i.customer.name, i]));
    expect(byName['Ayşe Demir']).toMatchObject({ source: 'PRODUCT', awaitingReply: true, unreadCount: 1, status: 'OPEN' });
    expect(byName['Mert Kaya']).toMatchObject({ source: 'STORE', product: null });
    expect(byName['Ayşe Demir'].number).toBeGreaterThan(0);

    const search = await t.http().get('/api/v1/vendor/inquiries/overview?q=mert').set(bearer(a)).expect(200);
    expect(search.body.items.map((i: { customer: { name: string } }) => i.customer.name)).toEqual(['Mert Kaya']);
    expect(search.body.metrics.total).toBe(2); // metrics ignore the search
    const byNumber = await t.http().get(`/api/v1/vendor/inquiries/overview?q=${byName['Ayşe Demir'].number}`).set(bearer(a)).expect(200);
    expect(byNumber.body.items.length).toBeGreaterThan(0);
    const invalid = await t.http().get('/api/v1/vendor/inquiries/overview?filter=bogus').set(bearer(a)).expect(400);
    expect(invalid.body.code).toBe('VALIDATION_FAILED');
  });

  it('marks a request with no reply for 24 hours as priority, and a reply clears "awaiting"', async () => {
    await t.prisma.inquiryThread.update({ where: { id: threads[0]! }, data: { lastMessageAt: new Date(Date.now() - 26 * 3600_000) } });
    const res = await t.http().get('/api/v1/vendor/inquiries/overview?filter=priority').set(bearer(a)).expect(200);
    expect(res.body.items.map((i: { id: string }) => i.id)).toEqual([threads[0]]);
    expect(res.body.metrics.priority).toBe(1);

    await t.http().post(`/api/v1/inquiries/${threads[0]}/messages`).set(bearer(a)).send({ body: 'Yakında stokta olacak.' }).expect(201);
    const after = await t.http().get('/api/v1/vendor/inquiries/overview?filter=awaiting').set(bearer(a)).expect(200);
    expect(after.body.items.map((i: { id: string }) => i.id)).toEqual([threads[1]]);
    expect(after.body.metrics).toMatchObject({ awaiting: 1, priority: 0 });
  });

  it('gives the context: customer history, product facts and the private note', async () => {
    const ctx = await t.http().get(`/api/v1/vendor/inquiries/${threads[0]}/context`).set(bearer(a)).expect(200);
    expect(ctx.body.customer).toMatchObject({ name: 'Ayşe Demir', inquiryCount: 1 });
    expect(ctx.body.customer.email).toBeUndefined(); // the customer's e-mail is not shared with the vendor
    expect(ctx.body.product).toMatchObject({ name: `Luna ${stamp}`, sku: 'LUN-1', price: 4890, status: 'ACTIVE' });
    expect(ctx.body.product.variants[0]).toMatchObject({ name: 'Krem', stock: 8, leadTimeDays: 10 });
    expect(ctx.body.design).toBeNull();

    const note = await t.http().patch(`/api/v1/vendor/inquiries/${threads[0]}/note`).set(bearer(a)).send({ note: '  Telefonla aranacak  ' }).expect(200);
    expect(note.body.vendorNote).toBe('Telefonla aranacak');
    const again = await t.http().get(`/api/v1/vendor/inquiries/${threads[0]}/context`).set(bearer(a)).expect(200);
    expect(again.body.thread.vendorNote).toBe('Telefonla aranacak');
    // The customer never sees it.
    const seen = await t.http().get(`/api/v1/inquiries/${threads[0]}`).set(bearer(customers[0]!.token)).expect(200);
    expect(JSON.stringify(seen.body)).not.toContain('Telefonla');
  });

  it('routes, closes and reopens a conversation; closing stops replies', async () => {
    const routed = await t.http().post(`/api/v1/vendor/inquiries/${threads[0]}/route`).set(bearer(a)).send({ routed: true }).expect(200);
    expect(routed.body.routedAt).toBeTruthy();
    const filter = await t.http().get('/api/v1/vendor/inquiries/overview?filter=routed').set(bearer(a)).expect(200);
    expect(filter.body.items.map((i: { id: string }) => i.id)).toEqual([threads[0]]);

    await t.http().post(`/api/v1/vendor/inquiries/${threads[1]}/close`).set(bearer(a)).expect(200);
    const closed = await t.http().get('/api/v1/vendor/inquiries/overview?filter=closed').set(bearer(a)).expect(200);
    expect(closed.body.items.map((i: { id: string }) => i.id)).toEqual([threads[1]]);
    expect(closed.body.items[0].awaitingReply).toBe(false);
    const blocked = await t.http().post(`/api/v1/inquiries/${threads[1]}/messages`).set(bearer(a)).send({ body: 'x' }).expect(403);
    expect(blocked.body.code).toBe('THREAD_CLOSED');

    await t.http().post(`/api/v1/vendor/inquiries/${threads[1]}/reopen`).set(bearer(a)).expect(200);
    await t.http().post(`/api/v1/inquiries/${threads[1]}/messages`).set(bearer(a)).send({ body: 'Geç kaldım, teslimat 5 gün.' }).expect(201);
    const undone = await t.http().post(`/api/v1/vendor/inquiries/${threads[0]}/route`).set(bearer(a)).send({ routed: false }).expect(200);
    expect(undone.body.routedAt).toBeNull();
  });

  it('pages the list but filters, searches and counts cover every thread, not just the newest page', async () => {
    const all = await t.http().get('/api/v1/vendor/inquiries/overview').set(bearer(a)).expect(200);
    expect(all.body.total).toBe(all.body.metrics.total);
    expect(all.body.total).toBeGreaterThanOrEqual(2);
    // One thread per page: the rest is reported, not silently dropped.
    const page = await t.http().get('/api/v1/vendor/inquiries/overview?limit=1').set(bearer(a)).expect(200);
    expect(page.body.items).toHaveLength(1);
    expect(page.body.hasMore).toBe(true);
    expect(page.body.total).toBe(all.body.total);
    expect(page.body.metrics.total).toBe(all.body.metrics.total);
    // Make the oldest thread the only closed one: it must still be found through the filter and the search although it
    // is far from the first page.
    const oldest = all.body.items[all.body.items.length - 1];
    await t.prisma.inquiryThread.update({ where: { id: oldest.id }, data: { status: 'CLOSED', lastMessageAt: new Date(Date.now() - 400 * 86_400_000) } });
    const closed = await t.http().get('/api/v1/vendor/inquiries/overview?filter=closed&limit=1').set(bearer(a)).expect(200);
    expect(closed.body.items.map((i: { id: string }) => i.id)).toContain(oldest.id);
    const bySearch = await t.http().get(`/api/v1/vendor/inquiries/overview?limit=1&q=${oldest.number}`).set(bearer(a)).expect(200);
    expect(bySearch.body.items[0].id).toBe(oldest.id);
    await t.http().get('/api/v1/vendor/inquiries/overview?limit=0').set(bearer(a)).expect(400);
    await t.http().get('/api/v1/vendor/inquiries/overview?limit=500').set(bearer(a)).expect(400);
  });

  it('marks everything read in one call', async () => {
    const before = await t.http().get('/api/v1/vendor/inquiries/overview').set(bearer(a)).expect(200);
    expect(before.body.metrics.unread).toBeGreaterThan(0);
    const res = await t.http().post('/api/v1/vendor/inquiries/read-all').set(bearer(a)).expect(200);
    expect(res.body.marked).toBeGreaterThan(0);
    const after = await t.http().get('/api/v1/vendor/inquiries/overview').set(bearer(a)).expect(200);
    expect(after.body.metrics.unread).toBe(0);
  });

  it('keeps threads private to their vendor and locks changes for suspended accounts', async () => {
    await t.http().get(`/api/v1/vendor/inquiries/${threads[0]}/context`).set(bearer(b)).expect(404);
    await t.http().post(`/api/v1/vendor/inquiries/${threads[0]}/close`).set(bearer(b)).expect(404);
    await t.http().patch(`/api/v1/vendor/inquiries/${threads[0]}/note`).set(bearer(b)).send({ note: 'x' }).expect(404);
    const other = await t.http().get('/api/v1/vendor/inquiries/overview').set(bearer(b)).expect(200);
    expect(other.body.items).toEqual([]);

    await t.http().post(`/api/v1/admin/vendors/${vendorA}/suspend`).set(bearer(admin)).send({ reason: 'Politika' }).expect(201);
    await t.http().get('/api/v1/vendor/inquiries/overview').set(bearer(a)).expect(200); // read-only access remains
    const locked = await t.http().post(`/api/v1/vendor/inquiries/${threads[0]}/close`).set(bearer(a)).expect(403);
    expect(locked.body.code).toBe('VENDOR_NOT_APPROVED');
    await t.http().post('/api/v1/vendor/inquiries/read-all').set(bearer(a)).expect(403);
  });
});
