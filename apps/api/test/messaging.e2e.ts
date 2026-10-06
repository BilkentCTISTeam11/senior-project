import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminToken, bearer, createTestApp, loginAs, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

/** FR-MSG-01/02/04/05, FR-VND-12, FR-REC-06 (inquiry event), tenant access on threads. */
describe('inquiry messaging', () => {
  let t: TestApp;
  let user: Awaited<ReturnType<typeof registerUser>>;
  let vendorToken: string;
  let otherVendorToken: string;
  let vendorEmail: string;
  let productId: string;
  let productSlug: string;
  const stamp = unique('msg');

  beforeAll(async () => {
    t = await createTestApp();
    const admin = await adminToken(t);
    const v = await registerVendor(t, `Mesaj Mobilya ${stamp}`);
    const o = await registerVendor(t, `Diğer Mobilya ${stamp}`);
    vendorEmail = v.email;
    for (const email of [v.email, o.email]) {
      const pending = await t.http().get('/api/v1/admin/vendors').query({ status: 'PENDING', q: email }).set(bearer(admin));
      const row = pending.body.items.find((x: { user: { email: string } }) => x.user.email === email);
      await t.http().post(`/api/v1/admin/vendors/${row.id}/approve`).set(bearer(admin)).send({}).expect(201);
    }
    vendorToken = await loginAs(t, v.email, v.password);
    otherVendorToken = await loginAs(t, o.email, o.password);
    const leaf = await t.prisma.category.create({ data: { name: `Leaf ${stamp}`, slug: `leaf-${stamp}`, depth: 2 } });
    const vendorRow = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: v.email } } });
    const p = await t.prisma.product.create({
      data: { vendorId: vendorRow.id, categoryId: leaf.id, name: `Soru Koltuğu ${stamp}`, slug: `soru-koltugu-${stamp}`, price: 5000, width: 1, depth: 1, height: 1, status: 'ACTIVE' },
    });
    productId = p.id;
    productSlug = p.slug;
    user = await registerUser(t);
  });

  afterAll(async () => {
    await t.close();
  });

  it('end user opens a thread about a product; vendor sees it in the inbox with an unread count; e-mail sent', async () => {
    const before = t.mail.sent.length;
    const res = await t.http().post('/api/v1/inquiries').set(bearer(user.accessToken)).send({ productId, body: 'Bu koltuk stokta mı?' }).expect(201);
    expect(res.body.thread.product.slug).toBe(productSlug);
    expect(res.body.messages).toHaveLength(1);
    expect(res.body.messages[0].mine).toBe(true);

    const inbox = await t.http().get('/api/v1/vendor/inquiries').set(bearer(vendorToken)).expect(200);
    expect(inbox.body).toHaveLength(1);
    expect(inbox.body[0].unreadCount).toBe(1);
    expect(inbox.body[0].user.name).toBe('Test User');

    const mail = t.mail.sent.slice(before).find((m) => m.to === vendorEmail);
    expect(mail?.subject).toBe('Renoda — Test User sana yazdı');
    expect(mail?.text).toContain(`/vendor/inbox/${res.body.thread.id}`);

    const events = await t.prisma.interactionEvent.count({ where: { userId: user.email ? undefined : undefined, productId, type: 'INQUIRY' } });
    expect(events).toBe(1);
  });

  it('vendor replies from the inbox; user sees the unread badge and it clears on read (FR-VND-12, FR-MSG-05)', async () => {
    const inbox = await t.http().get('/api/v1/vendor/inquiries').set(bearer(vendorToken)).expect(200);
    const threadId = inbox.body[0].id as string;
    await t.http().post(`/api/v1/inquiries/${threadId}/read`).set(bearer(vendorToken)).expect(204);
    await t.http().post(`/api/v1/inquiries/${threadId}/messages`).set(bearer(vendorToken)).send({ body: 'Evet, stokta. Kadıköy mağazamızda görebilirsiniz.' }).expect(201);

    const unread = await t.http().get('/api/v1/inquiries/unread-count').set(bearer(user.accessToken)).expect(200);
    expect(unread.body.unread).toBe(1);
    const mine = await t.http().get('/api/v1/inquiries').set(bearer(user.accessToken)).expect(200);
    expect(mine.body[0].lastMessage.mine).toBe(false);
    expect(mine.body[0].unreadCount).toBe(1);

    const detail = await t.http().get(`/api/v1/inquiries/${threadId}`).set(bearer(user.accessToken)).expect(200);
    expect(detail.body.messages).toHaveLength(2);
    await t.http().post(`/api/v1/inquiries/${threadId}/read`).set(bearer(user.accessToken)).expect(204);
    const after = await t.http().get('/api/v1/inquiries/unread-count').set(bearer(user.accessToken)).expect(200);
    expect(after.body.unread).toBe(0);
  });

  it('attaches a design snapshot with the product list and total (FR-MSG-04 — the cart replacement)', async () => {
    const room = await t.http().post('/api/v1/rooms/rect').set(bearer(user.accessToken)).send({ name: 'Oda', ceilingHeight: 2.6, width: 4, depth: 4 }).expect(201);
    const design = await t.http().post('/api/v1/designs').set(bearer(user.accessToken)).send({ roomId: room.body.id, name: 'Sorulacak' }).expect(201);
    await t
      .http()
      .put(`/api/v1/designs/${design.body.id}`)
      .set(bearer(user.accessToken))
      .send({ baseVersion: 1, scene: { ...design.body.scene, items: [{ id: 'a', productId, variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' }] } })
      .expect(200);

    const inbox = await t.http().get('/api/v1/vendor/inquiries').set(bearer(vendorToken)).expect(200);
    const threadId = inbox.body[0].id as string;
    const msg = await t.http().post(`/api/v1/inquiries/${threadId}/messages`).set(bearer(user.accessToken)).send({ body: 'Tasarımım ekte.', designId: design.body.id }).expect(201);
    expect(msg.body.attachedDesign.name).toBe('Sorulacak');
    expect(msg.body.attachedDesign.summary.total).toBe(5000);
    expect(msg.body.attachedDesign.summary.lines[0].productId).toBe(productId);

    // The vendor sees the snapshot too.
    const detail = await t.http().get(`/api/v1/inquiries/${threadId}`).set(bearer(vendorToken)).expect(200);
    expect(detail.body.messages.at(-1).attachedDesign.summary.vendors[0].subtotal).toBe(5000);

    // Someone else's design cannot be attached.
    const other = await registerUser(t);
    await t.http().post('/api/v1/inquiries').set(bearer(other.accessToken)).send({ productId, body: 'x', designId: design.body.id }).expect(404);
  });

  it('another vendor and another user cannot read or reply to the thread', async () => {
    const inbox = await t.http().get('/api/v1/vendor/inquiries').set(bearer(vendorToken)).expect(200);
    const threadId = inbox.body[0].id as string;
    await t.http().get(`/api/v1/inquiries/${threadId}`).set(bearer(otherVendorToken)).expect(404);
    await t.http().post(`/api/v1/inquiries/${threadId}/messages`).set(bearer(otherVendorToken)).send({ body: 'hi' }).expect(404);
    const stranger = await registerUser(t);
    await t.http().get(`/api/v1/inquiries/${threadId}`).set(bearer(stranger.accessToken)).expect(404);
    const otherInbox = await t.http().get('/api/v1/vendor/inquiries').set(bearer(otherVendorToken)).expect(200);
    expect(otherInbox.body).toHaveLength(0);
  });
});
