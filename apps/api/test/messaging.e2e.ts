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

  it('suspension keeps conversations readable, blocks both senders without mail, then reinstatement resumes them', async () => {
    const admin = await adminToken(t);
    const v = await registerVendor(t, `Suspended store ${stamp}`);
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
    const idVendor = me.body.id as string;
    await t.http().post(`/api/v1/admin/vendors/${idVendor}/approve`).set(bearer(admin)).send({}).expect(201);
    const token = await loginAs(t, v.email, v.password);
    const opened = await t.http().post('/api/v1/inquiries').set(bearer(user.accessToken)).send({ vendorId: idVendor, body: 'Before suspension' }).expect(201);
    const id = opened.body.thread.id as string;
    expect(opened.body.thread.vendorAvailable).toBe(true);
    await t.http().post(`/api/v1/admin/vendors/${idVendor}/suspend`).set(bearer(admin)).send({ reason: 'Review revoked' }).expect(201);
    const suspendedCustomerDetail = await t.http().get(`/api/v1/inquiries/${id}`).set(bearer(user.accessToken)).expect(200);
    expect(suspendedCustomerDetail.body.thread.vendorAvailable).toBe(false);
    const suspendedCustomerList = await t.http().get('/api/v1/inquiries').set(bearer(user.accessToken)).expect(200);
    expect(suspendedCustomerList.body).toContainEqual(expect.objectContaining({ id, vendorAvailable: false }));
    const stranger = await registerUser(t);
    const beforeMail = t.mail.sent.length;
    const detail = await t.http().get(`/api/v1/inquiries/${id}`).set(bearer(token)).expect(200);
    expect(detail.body.thread).toMatchObject({ vendorAvailable: false, unreadCount: 1 });
    const inbox = await t.http().get('/api/v1/vendor/inquiries').set(bearer(token)).expect(200);
    expect(inbox.body).toEqual([expect.objectContaining({ id, vendorAvailable: false, unreadCount: 1 })]);
    expect((await t.http().get('/api/v1/inquiries/unread-count').set(bearer(token)).expect(200)).body.unread).toBe(1);
    for (const flags of [{ status: 'OPEN' as const, restrictedAt: null }, { status: 'CLOSED' as const, restrictedAt: new Date() }, { status: 'OPEN' as const, restrictedAt: new Date() }]) {
      await t.prisma.inquiryThread.update({ where: { id }, data: flags });
      for (const [accessToken, code] of [[token, 'VENDOR_READ_ONLY'], [user.accessToken, 'VENDOR_UNAVAILABLE']]) {
        const blocked = await t.http().post(`/api/v1/inquiries/${id}/messages`).set(bearer(accessToken!)).send({ body: 'Blocked' }).expect(403);
        expect(blocked.body.code).toBe(code);
        if (code === 'VENDOR_UNAVAILABLE') expect(blocked.body.message).toBe('This store is not taking messages right now');
      }
      // Access is checked before status, even when closed/restricted.
      await t.http().post(`/api/v1/inquiries/${id}/messages`).set(bearer(otherVendorToken)).send({ body: 'Wrong store' }).expect(404);
      const strangerReply = await t.http().post(`/api/v1/inquiries/${id}/messages`).set(bearer(stranger.accessToken)).send({ body: 'Wrong customer' }).expect(404);
      expect(strangerReply.body.code).toBe('NOT_FOUND');
    }
    expect(t.mail.sent).toHaveLength(beforeMail);
    expect(await t.prisma.message.count({ where: { threadId: id } })).toBe(1);
    await t.http().post(`/api/v1/inquiries/${id}/read`).set(bearer(token)).expect(204);
    expect((await t.prisma.message.findUniqueOrThrow({ where: { id: opened.body.messages[0].id } })).readAt).not.toBeNull();
    expect((await t.http().get('/api/v1/inquiries/unread-count').set(bearer(token)).expect(200)).body.unread).toBe(0);
    const report = await t.http().post(`/api/v1/inquiries/${id}/report`).set(bearer(token)).send({ reason: 'OTHER', note: 'Test report' }).expect(201);
    expect(report.body).toEqual({ id: expect.any(String), number: expect.any(Number), status: 'OPEN', createdAt: expect.any(String) });
    expect(Number.isFinite(Date.parse(report.body.createdAt))).toBe(true);
    await t.http().get(`/api/v1/inquiries/${id}`).set(bearer(admin)).expect(404);
    await t.http().post(`/api/v1/inquiries/${id}/messages`).set(bearer(admin)).send({ body: 'No access' }).expect(404);
    await t.http().post(`/api/v1/admin/vendors/${idVendor}/reinstate`).set(bearer(admin)).send({ reason: 'Review complete' }).expect(201);
    // After status passes, closed precedes restricted.
    await t.prisma.inquiryThread.update({ where: { id }, data: { status: 'CLOSED' } });
    expect((await t.http().post(`/api/v1/inquiries/${id}/messages`).set(bearer(token)).send({ body: 'Still closed' }).expect(403)).body.code).toBe('THREAD_CLOSED');
    await t.prisma.inquiryThread.update({ where: { id }, data: { status: 'OPEN' } });
    expect((await t.http().post(`/api/v1/inquiries/${id}/messages`).set(bearer(token)).send({ body: 'Still restricted' }).expect(403)).body.code).toBe('THREAD_RESTRICTED');
    await t.prisma.inquiryThread.update({ where: { id }, data: { restrictedAt: null } });
    await t.http().post(`/api/v1/inquiries/${id}/messages`).set(bearer(token)).send({ body: 'Vendor resumes' }).expect(201);
    const mailBeforeCustomerReply = t.mail.sent.length;
    await t.http().post(`/api/v1/inquiries/${id}/messages`).set(bearer(user.accessToken)).send({ body: 'Customer resumes' }).expect(201);
    expect(t.mail.sent).toHaveLength(mailBeforeCustomerReply + 1);
    expect(t.mail.sent.at(-1)).toMatchObject({ to: v.email, text: expect.stringContaining('Customer resumes') });
    expect((await t.http().get(`/api/v1/inquiries/${id}`).set(bearer(token)).expect(200)).body.thread.vendorAvailable).toBe(true);
  });

  it('TF-11: the customer blocks the store; nobody can write until unblocked; only the customer can toggle', async () => {
    const opened = await t.http().post('/api/v1/inquiries').set(bearer(user.accessToken)).send({ vendorId: otherVendorId, body: 'Block test' }).expect(201);
    const id = opened.body.thread.id as string;
    expect(opened.body.thread.blockedByUser).toBe(false);
    // Only the thread's own customer: the store, another customer and an admin get 403 (role) or 404 (not theirs).
    await t.http().post(`/api/v1/inquiries/${id}/block`).set(bearer(otherVendorToken)).expect(403);
    const stranger = await registerUser(t);
    expect((await t.http().post(`/api/v1/inquiries/${id}/block`).set(bearer(stranger.accessToken)).expect(404)).body.code).toBe('NOT_FOUND');
    expect((await t.http().post(`/api/v1/inquiries/${id}/block`).set(bearer(user.accessToken)).expect(200)).body).toEqual({ blocked: true });
    expect((await t.http().post(`/api/v1/inquiries/${id}/block`).set(bearer(user.accessToken)).expect(200)).body).toEqual({ blocked: true });
    const beforeMail = t.mail.sent.length;
    expect((await t.http().post(`/api/v1/inquiries/${id}/messages`).set(bearer(otherVendorToken)).send({ body: 'Store' }).expect(403)).body.code).toBe('THREAD_BLOCKED');
    expect((await t.http().post(`/api/v1/inquiries/${id}/messages`).set(bearer(user.accessToken)).send({ body: 'Customer' }).expect(403)).body.code).toBe('THREAD_BLOCKED');
    expect(t.mail.sent).toHaveLength(beforeMail);
    expect((await t.http().get(`/api/v1/inquiries/${id}`).set(bearer(user.accessToken)).expect(200)).body.thread.blockedByUser).toBe(true);
    expect((await t.http().get('/api/v1/inquiries').set(bearer(user.accessToken)).expect(200)).body).toContainEqual(expect.objectContaining({ id, blockedByUser: true }));
    expect((await t.http().get(`/api/v1/inquiries/${id}`).set(bearer(otherVendorToken)).expect(200)).body.thread.blockedByUser).toBe(true);
    // The report path stays open for both sides while blocked.
    await t.http().post(`/api/v1/inquiries/${id}/report`).set(bearer(user.accessToken)).send({ reason: 'ABUSIVE' }).expect(201);
    expect((await t.http().post(`/api/v1/inquiries/${id}/unblock`).set(bearer(user.accessToken)).expect(200)).body).toEqual({ blocked: false });
    await t.http().post(`/api/v1/inquiries/${id}/messages`).set(bearer(otherVendorToken)).send({ body: 'Store again' }).expect(201);
    await t.http().post(`/api/v1/inquiries/${id}/messages`).set(bearer(user.accessToken)).send({ body: 'Customer again' }).expect(201);
  });

  it('vendor unread and read receipts include only customer messages, never a teammate reply', async () => {
    const staff = await registerUser(t);
    const member = await t.prisma.user.update({ where: { email: staff.email }, data: { role: 'VENDOR_USER' } });
    await t.prisma.vendorMember.create({ data: { vendorId, userId: member.id, role: 'MEMBER' } });
    const memberToken = await loginAs(t, staff.email, staff.password);
    const opened = await t.http().post('/api/v1/inquiries').set(bearer(user.accessToken)).send({ vendorId, body: 'Customer message' }).expect(201);
    const id = opened.body.thread.id as string;
    const before = (await t.http().get('/api/v1/inquiries/unread-count').set(bearer(vendorToken)).expect(200)).body.unread;
    const reply = await t.http().post(`/api/v1/inquiries/${id}/messages`).set(bearer(memberToken)).send({ body: 'Teammate message' }).expect(201);
    expect((await t.http().get('/api/v1/inquiries/unread-count').set(bearer(vendorToken)).expect(200)).body.unread).toBe(before);
    expect((await t.http().get(`/api/v1/inquiries/${id}`).set(bearer(vendorToken)).expect(200)).body.thread.unreadCount).toBe(1);
    await t.http().post(`/api/v1/inquiries/${id}/read`).set(bearer(vendorToken)).expect(204);
    expect((await t.prisma.message.findUniqueOrThrow({ where: { id: reply.body.id } })).readAt).toBeNull();
    expect((await t.http().get(`/api/v1/inquiries/${id}`).set(bearer(vendorToken)).expect(200)).body.thread.unreadCount).toBe(0);
    const memberUnreadBeforeOwner = (await t.http().get('/api/v1/inquiries/unread-count').set(bearer(memberToken)).expect(200)).body.unread;
    const ownerReply = await t.http().post(`/api/v1/inquiries/${id}/messages`).set(bearer(vendorToken)).send({ body: 'Owner message' }).expect(201);
    expect((await t.http().get('/api/v1/inquiries/unread-count').set(bearer(memberToken)).expect(200)).body.unread).toBe(memberUnreadBeforeOwner);
    await t.http().post(`/api/v1/inquiries/${id}/read`).set(bearer(memberToken)).expect(204);
    expect((await t.prisma.message.findUniqueOrThrow({ where: { id: ownerReply.body.id } })).readAt).toBeNull();
    await t.http().post(`/api/v1/inquiries/${id}/read`).set(bearer(user.accessToken)).expect(204);
    expect((await t.prisma.message.findUniqueOrThrow({ where: { id: reply.body.id } })).readAt).not.toBeNull();
    // Isolate a fresh unread customer message and two unread team messages for suspended read-all.
    await t.http().post('/api/v1/vendor/inquiries/read-all').set(bearer(vendorToken)).expect(200);
    const ownerUnread = await t.http().post(`/api/v1/inquiries/${id}/messages`).set(bearer(vendorToken)).send({ body: 'Owner before suspension' }).expect(201);
    const memberUnread = await t.http().post(`/api/v1/inquiries/${id}/messages`).set(bearer(memberToken)).send({ body: 'Member before suspension' }).expect(201);
    const customerUnread = await t.http().post(`/api/v1/inquiries/${id}/messages`).set(bearer(user.accessToken)).send({ body: 'Customer before suspension' }).expect(201);
    const admin = await adminToken(t);
    await t.http().post(`/api/v1/admin/vendors/${vendorId}/suspend`).set(bearer(admin)).send({ reason: 'Read-all check' }).expect(201);
    const marked = await t.http().post('/api/v1/vendor/inquiries/read-all').set(bearer(memberToken)).expect(200);
    expect(marked.body).toEqual({ marked: 1 });
    expect((await t.http().post('/api/v1/vendor/inquiries/read-all').set(bearer(vendorToken)).expect(200)).body).toEqual({ marked: 0 });
    for (const message of [ownerUnread, memberUnread]) expect((await t.prisma.message.findUniqueOrThrow({ where: { id: message.body.id } })).readAt).toBeNull();
    expect((await t.prisma.message.findUniqueOrThrow({ where: { id: customerUnread.body.id } })).readAt).not.toBeNull();
    await t.http().post(`/api/v1/admin/vendors/${vendorId}/reinstate`).set(bearer(admin)).send({ reason: 'Read-all check complete' }).expect(201);
    await t.prisma.vendorMember.delete({ where: { userId: member.id } });
    await t.http().get(`/api/v1/inquiries/${id}`).set(bearer(memberToken)).expect(404);
    await t.http().post(`/api/v1/inquiries/${id}/messages`).set(bearer(memberToken)).send({ body: 'Removed' }).expect(404);
    await t.http().post(`/api/v1/inquiries/${id}/read`).set(bearer(memberToken)).expect(404);
    expect((await t.http().get('/api/v1/inquiries/unread-count').set(bearer(memberToken)).expect(200)).body).toEqual({ unread: 0 });
    const removedInbox = await t.http().get('/api/v1/vendor/inquiries').set(bearer(memberToken)).expect(403);
    expect(removedInbox.body.code).toBe('VENDOR_MEMBERSHIP_ENDED');
    await t.prisma.user.delete({ where: { id: member.id } });
  });
});
