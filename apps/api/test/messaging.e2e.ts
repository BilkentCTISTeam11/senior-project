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
  let vendorId: string;
  let otherVendorId: string;
  let otherProductId: string;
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
    vendorId = vendorRow.id;
    otherVendorId = (
      await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: o.email } } })
    ).id;
    otherProductId = (
      await t.prisma.product.create({
        data: {
          vendorId: otherVendorId,
          categoryId: leaf.id,
          name: `Other chair ${stamp}`,
          slug: `other-chair-${stamp}`,
          price: 2500,
          width: 1,
          depth: 1,
          height: 1,
          status: 'ACTIVE',
        },
      })
    ).id;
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
    expect(res.body.thread.designName).toBeNull();
    expect(res.body.thread.product.slug).toBe(productSlug);
    expect(res.body.messages).toHaveLength(1);
    expect(res.body.messages[0].mine).toBe(true);

    const inbox = await t.http().get('/api/v1/vendor/inquiries').set(bearer(vendorToken)).expect(200);
    expect(inbox.body).toHaveLength(1);
    expect(inbox.body[0].designName).toBeNull();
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

  it('stores only the recipient vendor snapshot for opens and replies, and lists the first snapshot design name', async () => {
    const snapshotUser = await registerUser(t);
    const room = await t
      .http()
      .post('/api/v1/rooms/rect')
      .set(bearer(snapshotUser.accessToken))
      .send({ name: 'Two-vendor room', ceilingHeight: 2.6, width: 4, depth: 4 })
      .expect(201);
    const design = await t
      .http()
      .post('/api/v1/designs')
      .set(bearer(snapshotUser.accessToken))
      .send({ roomId: room.body.id, name: 'Two-vendor design' })
      .expect(201);
    await t
      .http()
      .put(`/api/v1/designs/${design.body.id}`)
      .set(bearer(snapshotUser.accessToken))
      .send({
        baseVersion: 1,
        scene: {
          ...design.body.scene,
          items: [productId, otherProductId].map((id, index) => ({
            id: `multi-${index}`,
            productId: id,
            variantId: null,
            assetVersion: 1,
            position: { x: index + 1, y: 0, z: 2 },
            rotationY: 0,
            anchor: 'FLOOR',
            origin: 'MANUAL',
          })),
        },
      })
      .expect(200);

    const cases = [
      {
        vendor: vendorId,
        token: vendorToken,
        product: productId,
        otherProduct: otherProductId,
        subtotal: 5000,
        otherVendor: otherVendorId,
      },
      {
        vendor: otherVendorId,
        token: otherVendorToken,
        product: otherProductId,
        otherProduct: productId,
        subtotal: 2500,
        otherVendor: vendorId,
      },
    ];
    const threads: { id: string; token: string }[] = [];
    for (const c of cases) {
      const opened = await t
        .http()
        .post('/api/v1/inquiries')
        .set(bearer(snapshotUser.accessToken))
        .send({ vendorId: c.vendor, body: 'Quote my design', designId: design.body.id })
        .expect(201);
      const id = opened.body.thread.id as string;
      threads.push({ id, token: c.token });
      const reply = await t
        .http()
        .post(`/api/v1/inquiries/${id}/messages`)
        .set(bearer(snapshotUser.accessToken))
        .send({ body: 'Design again', designId: design.body.id })
        .expect(201);
      const detail = await t.http().get(`/api/v1/inquiries/${id}`).set(bearer(c.token)).expect(200);
      for (const message of [...detail.body.messages, reply.body]) {
        expect(message.attachedDesign.summary).toMatchObject({
          designName: 'Two-vendor design',
          roomName: 'Two-vendor room',
          version: 2,
          currency: 'TRY',
          total: c.subtotal,
          otherVendorCount: 1,
        });
        expect(message.attachedDesign.summary.vendors).toEqual([
          expect.objectContaining({ vendorId: c.vendor, subtotal: c.subtotal, itemCount: 1 }),
        ]);
        expect(message.attachedDesign.summary.lines).toEqual([
          expect.objectContaining({
            productId: c.product,
            vendorId: c.vendor,
            unitPrice: c.subtotal,
          }),
        ]);
        const stored = await t.prisma.message.findUniqueOrThrow({ where: { id: message.id } });
        expect(stored.attachedSummary).toEqual(message.attachedDesign.summary);
        expect(JSON.stringify(stored.attachedSummary)).not.toContain(c.otherProduct);
        expect(JSON.stringify(stored.attachedSummary)).not.toContain(c.otherVendor);
      }
    }
    // Later renames/replies never replace the name from the opening snapshot.
    await t.prisma.design.update({
      where: { id: design.body.id },
      data: { name: 'Renamed design' },
    });
    for (const thread of threads) {
      await t
        .http()
        .post(`/api/v1/inquiries/${thread.id}/messages`)
        .set(bearer(snapshotUser.accessToken))
        .send({ body: 'Renamed attachment', designId: design.body.id })
        .expect(201);
      const inbox = await t
        .http()
        .get('/api/v1/vendor/inquiries')
        .set(bearer(thread.token))
        .expect(200);
      expect(inbox.body.find((row: { id: string }) => row.id === thread.id)).toMatchObject({
        designName: 'Two-vendor design',
        lastMessage: { body: 'Renamed attachment' },
      });
    }
    await t.http().post('/api/v1/inquiries').set(bearer(snapshotUser.accessToken)).send({ productId, body: 'Product with design', designId: design.body.id }).expect(201);
    const mine = await t.http().get('/api/v1/inquiries').set(bearer(snapshotUser.accessToken)).expect(200);
    for (const thread of threads)
      expect(mine.body.find((row: { id: string }) => row.id === thread.id).designName).toBe(
        'Two-vendor design',
      );
    expect(mine.body.find((row: { product: unknown }) => row.product).designName).toBeNull();
    // The first attachment supplies the subject even when the opening message has no design.
    const general = await t
      .http()
      .post('/api/v1/inquiries')
      .set(bearer(snapshotUser.accessToken))
      .send({ vendorId, body: 'General question' })
      .expect(201);
    await t
      .http()
      .post(`/api/v1/inquiries/${general.body.thread.id}/messages`)
      .set(bearer(snapshotUser.accessToken))
      .send({ body: 'Later design', designId: design.body.id })
      .expect(201);
    const generalDetail = await t
      .http()
      .get(`/api/v1/inquiries/${general.body.thread.id}`)
      .set(bearer(snapshotUser.accessToken))
      .expect(200);
    expect(generalDetail.body.thread.designName).toBe('Renamed design');
    const laterAttachmentList = await t.http().get('/api/v1/inquiries').set(bearer(snapshotUser.accessToken)).expect(200);
    expect(laterAttachmentList.body.find((row: { id: string }) => row.id === general.body.thread.id).designName).toBe('Renamed design');
    // Recipient with no products gets an empty snapshot, with all design vendors counted anonymously.
    await t
      .http()
      .put(`/api/v1/designs/${design.body.id}`)
      .set(bearer(snapshotUser.accessToken))
      .send({
        baseVersion: 2,
        scene: {
          ...design.body.scene,
          items: [
            {
              id: 'only-other',
              productId: otherProductId,
              variantId: null,
              assetVersion: 1,
              position: { x: 2, y: 0, z: 2 },
              rotationY: 0,
              anchor: 'FLOOR',
              origin: 'MANUAL',
            },
          ],
        },
      })
      .expect(200);
    const empty = await t
      .http()
      .post('/api/v1/inquiries')
      .set(bearer(snapshotUser.accessToken))
      .send({ vendorId, body: 'No products for this store', designId: design.body.id })
      .expect(201);
    expect(empty.body.messages[0].attachedDesign.summary).toMatchObject({
      total: 0,
      vendors: [],
      lines: [],
      otherVendorCount: 1,
    });
  });

  it('rounds decimal recipient subtotals and uses each recipient product currency', async () => {
    const decimalUser = await registerUser(t);
    const categoryId = (await t.prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { categoryId: true } })).categoryId;
    const products = await Promise.all([
      { price: '0.10', vendorId, currency: 'USD' },
      { price: '0.20', vendorId, currency: 'USD' },
      { price: '2.05', vendorId: otherVendorId, currency: 'EUR' },
    ].map((p, index) => t.prisma.product.create({ data: { ...p, categoryId, name: `Decimal chair ${index} ${stamp}`, slug: `decimal-chair-${index}-${stamp}`, width: 1, depth: 1, height: 1, status: 'ACTIVE' } })));
    const room = await t.http().post('/api/v1/rooms/rect').set(bearer(decimalUser.accessToken)).send({ name: 'Decimal room', ceilingHeight: 2.6, width: 4, depth: 4 }).expect(201);
    const design = await t.http().post('/api/v1/designs').set(bearer(decimalUser.accessToken)).send({ roomId: room.body.id, name: 'Decimal design' }).expect(201);
    await t.http().put(`/api/v1/designs/${design.body.id}`).set(bearer(decimalUser.accessToken)).send({ baseVersion: 1, scene: { ...design.body.scene, items: products.map((p, index) => ({ id: `decimal-${index}`, productId: p.id, variantId: null, assetVersion: 1, position: { x: index + 1, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' })) } }).expect(200);
    for (const recipient of [
      { id: vendorId, total: 0.30, currency: 'USD', itemCount: 2 },
      { id: otherVendorId, total: 2.05, currency: 'EUR', itemCount: 1 },
    ]) {
      const opened = await t.http().post('/api/v1/inquiries').set(bearer(decimalUser.accessToken)).send({ vendorId: recipient.id, body: 'Decimal quote', designId: design.body.id }).expect(201);
      const reply = await t.http().post(`/api/v1/inquiries/${opened.body.thread.id}/messages`).set(bearer(decimalUser.accessToken)).send({ body: 'Decimal attachment again', designId: design.body.id }).expect(201);
      for (const message of [opened.body.messages[0], reply.body]) {
        expect(message.attachedDesign.summary).toMatchObject({ total: recipient.total, currency: recipient.currency, otherVendorCount: 1 });
        expect(message.attachedDesign.summary.vendors).toEqual([expect.objectContaining({ vendorId: recipient.id, subtotal: recipient.total, itemCount: recipient.itemCount })]);
        expect(message.attachedDesign.summary.lines).toHaveLength(recipient.itemCount);
        expect((await t.prisma.message.findUniqueOrThrow({ where: { id: message.id } })).attachedSummary).toEqual(message.attachedDesign.summary);
      }
    }
    // No recipient lines: retain the cost summary's currency and a zero subtotal.
    await t.http().put(`/api/v1/designs/${design.body.id}`).set(bearer(decimalUser.accessToken)).send({ baseVersion: 2, scene: { ...design.body.scene, items: [{ id: 'foreign-only', productId: products[2]!.id, variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' }] } }).expect(200);
    const empty = await t.http().post('/api/v1/inquiries').set(bearer(decimalUser.accessToken)).send({ vendorId, body: 'Empty decimal snapshot', designId: design.body.id }).expect(201);
    expect(empty.body.messages[0].attachedDesign.summary).toMatchObject({ total: 0, currency: 'EUR', vendors: [], lines: [], otherVendorCount: 1 });
  });

  it('revokes conversation access immediately after admin suspend, even with the approved token', async () => {
    const admin = await adminToken(t);
    const rejectedVendor = await registerVendor(t, `Revoked suspend store ${stamp}`);
    const rejectedVendorId = (await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: rejectedVendor.email } } })).id;
    await t.http().post(`/api/v1/admin/vendors/${rejectedVendorId}/approve`).set(bearer(admin)).send({}).expect(201);
    const approvedToken = await loginAs(t, rejectedVendor.email, rejectedVendor.password);
    const opened = await t
      .http()
      .post('/api/v1/inquiries')
      .set(bearer(user.accessToken))
      .send({ vendorId: rejectedVendorId, body: 'Unread before rejection' })
      .expect(201);
    const id = opened.body.thread.id as string;
    const before = await t
      .http()
      .get('/api/v1/inquiries/unread-count')
      .set(bearer(approvedToken))
      .expect(200);
    expect(before.body.unread).toBeGreaterThan(0);
    const original = await t.prisma.message.findUniqueOrThrow({
      where: { id: opened.body.messages[0].id },
    });
    await t
      .http()
      .post(`/api/v1/admin/vendors/${rejectedVendorId}/suspend`)
      .set(bearer(admin))
      .send({ reason: 'Review revoked' })
      .expect(201);
    for (const res of [
      await t.http().get(`/api/v1/inquiries/${id}`).set(bearer(approvedToken)).expect(404),
      await t
        .http()
        .post(`/api/v1/inquiries/${id}/messages`)
        .set(bearer(approvedToken))
        .send({ body: 'Rejected reply' })
        .expect(404),
      await t.http().post(`/api/v1/inquiries/${id}/read`).set(bearer(approvedToken)).expect(404),
    ])
      expect(res.body.code).toBe('NOT_FOUND');
    const unread = await t
      .http()
      .get('/api/v1/inquiries/unread-count')
      .set(bearer(approvedToken))
      .expect(200);
    expect(unread.body.unread).toBe(0);
    const inbox = await t.http().get('/api/v1/vendor/inquiries').set(bearer(approvedToken)).expect(200);
    expect(inbox.body).toEqual([]);
    expect((await t.prisma.vendorProfile.findUniqueOrThrow({ where: { id: vendorId } })).status).toBe('APPROVED');
    const stored = await t.prisma.message.findUniqueOrThrow({ where: { id: original.id } });
    expect(stored.readAt).toBeNull();
    expect(await t.prisma.message.count({ where: { threadId: id } })).toBe(1);
    await t.http().get(`/api/v1/inquiries/${id}`).set(bearer(user.accessToken)).expect(200);
    // Admins have no direct access to conversations: they read them only through a report (A28).
    await t.http().get(`/api/v1/inquiries/${id}`).set(bearer(admin)).expect(404);
    await t
      .http()
      .post(`/api/v1/inquiries/${id}/messages`)
      .set(bearer(admin))
      .send({ body: 'Admin has no access' })
      .expect(404);
    await t.http().post(`/api/v1/inquiries/${id}/read`).set(bearer(admin)).expect(404);
  });
});
