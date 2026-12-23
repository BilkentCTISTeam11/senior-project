import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Prisma } from '../src/generated/prisma/client';
import {
  adminToken,
  assignPlan,
  bearer,
  createTestApp,
  registerUser,
  registerVendor,
  type TestApp,
  unique,
} from './helpers/app';

/**
 * PRO-V1-6 (docs/tasks/pro/PRO-V1-6-bulk-quote-request.md): bulk quote request from a project. Acceptance (ClickUp z8tj1j61xa):
 * one click on a 3-vendor, 10-product project sends 3 requests; each vendor sees only its own products.
 */
describe('project quote requests (PRO-V1-6)', () => {
  let t: TestApp;
  const api = '/api/v1';
  const users: string[] = [];
  const stamp = unique('quote');
  let categoryId = '';
  type Vendor = { id: string; email: string; token: string; name: string; products: string[] };
  const vendors: Vendor[] = [];

  type User = Awaited<ReturnType<typeof registerUser>> & { id: string };
  async function user(name = 'Deniz Tasarım'): Promise<User> {
    const u = await registerUser(t, { name });
    await assignPlan(t, u.accessToken, 'user_pro_monthly');
    const row = await t.prisma.user.update({
      where: { email: u.email },
      data: { emailVerified: true },
    });
    users.push(row.id);
    return { ...u, id: row.id };
  }
  const as = (u: { accessToken: string }) => bearer(u.accessToken);

  const square = [
    [0, 0],
    [5, 0],
    [5, 4],
    [0, 4],
  ];
  const item = (id: string, productId: string, x: number) => ({
    id,
    productId,
    variantId: null,
    assetVersion: 1,
    position: { x, y: 0, z: 2 },
    rotationY: 0,
    anchor: 'FLOOR',
    origin: 'MANUAL',
  });

  /** A project with a linked home whose set holds `perVendor[i]` products of vendor i (sofa of vendor 0 twice). */
  async function setup(designer: User, opts: { vendorCount?: number } = {}) {
    const h = (
      await t
        .http()
        .post(`${api}/homes/capture/rooms`)
        .set(as(designer))
        .send({
          captureKey: randomUUID(),
          name: 'Salon',
          ceilingHeight: 2.6,
          floorPolygon: square,
          openings: [],
          capturedObjects: [],
          consent: true,
          consentVersion: 3,
          levelElevation: 0,
          levelName: 'Zemin kat',
          kind: 'ROOM',
          roomType: null,
          x: 0,
          z: 0,
          rotationY: 0,
          elevation: 0,
        })
        .expect(201)
    ).body as { homeId: string; room: { id: string } };
    const project = (
      await t
        .http()
        .post(`${api}/projects`)
        .set(as(designer))
        .send({
          name: `Gizli Müşteri Projesi ${stamp}`,
          client: { name: 'Gizli Müşteri', email: 'gizli@example.test' },
        })
        .expect(201)
    ).body as { id: string };
    await t
      .http()
      .put(`${api}/projects/${project.id}/homes/${h.homeId}`)
      .set(as(designer))
      .expect(200);
    const set = (
      await t
        .http()
        .post(`${api}/homes/${h.homeId}/designs`)
        .set(as(designer))
        .send({ name: 'Konsept A' })
        .expect(201)
    ).body as { id: string };
    const member = (
      await t
        .http()
        .put(`${api}/home-designs/${set.id}/members/${h.room.id}`)
        .set(as(designer))
        .expect(200)
    ).body as { designId: string };
    const used = vendors.slice(0, opts.vendorCount ?? 3);
    // 10 distinct products over 3 vendors (4 + 3 + 3), the first one placed twice.
    const items = used.flatMap((v, vi) =>
      v.products.map((p, pi) => item(`${vi}-${pi}`, p, pi + vi)),
    );
    items.push(item('dup', used[0]!.products[0]!, 4.5));
    const row = await t.prisma.design.findUniqueOrThrow({ where: { id: member.designId } });
    await t.prisma.design.update({
      where: { id: member.designId },
      data: {
        scene: {
          ...(row.scene as Record<string, unknown>),
          items,
        } as unknown as Prisma.InputJsonValue,
      },
    });
    return { project, set, home: h };
  }

  const send = (u: User, projectId: string, body: Record<string, unknown>) =>
    t.http().post(`${api}/projects/${projectId}/quote-requests`).set(as(u)).send(body);
  const vendorThreads = async (v: Vendor) =>
    (
      await t
        .http()
        .get(`${api}/vendor/inquiries/overview?filter=all`)
        .set(bearer(v.token))
        .expect(200)
    ).body as {
      items: { id: string; source: string; professionalRequest: boolean }[];
      metrics: {
        requestsThisMonth: number;
        requestsThisMonthProfessional: number;
        requestsTotal: number;
      };
    };

  beforeAll(async () => {
    t = await createTestApp();
    const admin = await adminToken(t);
    categoryId = (
      await t.prisma.category.create({
        data: { name: `Teklif ${stamp}`, slug: `teklif-${stamp}`, depth: 2 },
      })
    ).id;
    for (const [i, count] of [4, 3, 3, 1].entries()) {
      const name = `Teklif Mobilya ${i} ${stamp}`;
      const v = await registerVendor(t, name);
      const token = v.accessToken;
      const id = (await t.http().get(`${api}/vendor/me`).set(bearer(token)).expect(200)).body
        .id as string;
      await t
        .http()
        .post(`${api}/admin/vendors/${id}/approve`)
        .set(bearer(admin))
        .send({})
        .expect(201);
      const products: string[] = [];
      for (let p = 0; p < count; p++)
        products.push(
          (
            await t.prisma.product.create({
              data: {
                vendorId: id,
                categoryId,
                name: `Ürün ${i}-${p} ${stamp}`,
                slug: `urun-${i}-${p}-${stamp}`,
                status: 'ACTIVE',
                price: 1000 * (p + 1),
                width: 0.5,
                depth: 0.5,
                height: 0.8,
              } as never,
            })
          ).id,
        );
      vendors.push({ id, email: v.email, token, name, products });
    }
  });
  afterAll(async () => {
    if (!t) return;
    await t.prisma.user.deleteMany({ where: { id: { in: users } } });
    await t.prisma.product.deleteMany({ where: { vendorId: { in: vendors.map((v) => v.id) } } });
    await t.prisma.category.deleteMany({ where: { id: categoryId } });
    await t.prisma.user.deleteMany({ where: { email: { in: vendors.map((v) => v.email) } } });
    await t.close();
  });

  it('acceptance: one click on a 3-vendor, 10-product project sends 3 requests; each vendor sees only its own products', async () => {
    const designer = await user();
    // A verified professional: the requests carry the label.
    await t.prisma.professionalProfile.create({
      data: {
        userId: designer.id,
        title: 'INTERIOR_ARCHITECT',
        status: 'APPROVED',
        decidedAt: new Date(),
      },
    });
    const s = await setup(designer);
    const before = await Promise.all(vendors.slice(0, 3).map(vendorThreads));

    const preview = (
      await t
        .http()
        .get(`${api}/projects/${s.project.id}/quote-requests/preview?homeDesignId=${s.set.id}`)
        .set(as(designer))
        .expect(200)
    ).body;
    expect(preview.professional).toBe(true);
    expect(
      preview.vendors.map((v: { vendorName: string; itemCount: number }) => [
        v.vendorName,
        v.itemCount,
      ]),
    ).toEqual([
      [vendors[0]!.name, 5],
      [vendors[1]!.name, 3],
      [vendors[2]!.name, 3],
    ]);
    expect(preview.skipped).toEqual([]);
    expect(
      await t.prisma.inquiryThread.count({ where: { quoteRequest: { projectId: s.project.id } } }),
    ).toBe(0);

    const res = (
      await send(designer, s.project.id, {
        homeDesignId: s.set.id,
        note: 'Teslim nisan başı.',
      }).expect(201)
    ).body;
    expect(res.threads).toHaveLength(3);
    expect(
      res.threads.every(
        (th: { status: string; professional: boolean }) => th.status === 'SENT' && th.professional,
      ),
    ).toBe(true);

    for (const [i, v] of vendors.slice(0, 3).entries()) {
      const th = res.threads.find((x: { vendorName: string }) => x.vendorName === v.name);
      const detail = (
        await t.http().get(`${api}/inquiries/${th.threadId}`).set(bearer(v.token)).expect(200)
      ).body;
      expect(detail.thread).toMatchObject({
        professionalRequest: true,
        quoteRequest: true,
        designName: 'Proje teklif talebi',
      });
      const first = detail.messages[0];
      const own = new Set<string>(
        first.quote.rooms.flatMap((r: { items: { productId: string }[] }) =>
          r.items.map((x) => x.productId),
        ),
      );
      expect([...own].sort()).toEqual([...v.products].sort());
      expect(first.body).toContain('Teslim nisan başı.');
      for (const other of vendors.filter((o) => o !== v))
        for (const p of other.products) expect(JSON.stringify(detail)).not.toContain(p);
      // The vendor never sees the project, the client or the home name.
      for (const secret of [
        `Gizli Müşteri Projesi ${stamp}`,
        'gizli@example.test',
        'Gizli Müşteri',
        s.project.id,
      ])
        expect(JSON.stringify(detail)).not.toContain(secret);
      const inbox = await vendorThreads(v);
      expect(inbox.items.find((x) => x.id === th.threadId)).toMatchObject({
        source: 'QUOTE',
        professionalRequest: true,
      });
      expect(inbox.metrics.requestsThisMonth).toBe(before[i]!.metrics.requestsThisMonth + 1);
      expect(inbox.metrics.requestsThisMonthProfessional).toBe(
        before[i]!.metrics.requestsThisMonthProfessional + 1,
      );
      // A vendor cannot open another vendor's request.
      const foreign = res.threads.find((x: { vendorName: string }) => x.vendorName !== v.name);
      await t.http().get(`${api}/inquiries/${foreign.threadId}`).set(bearer(v.token)).expect(404);
    }
    const sofa = res.threads.find((x: { vendorName: string }) => x.vendorName === vendors[0]!.name);
    const sofaMsg = (
      await t.http().get(`${api}/inquiries/${sofa.threadId}`).set(as(designer)).expect(200)
    ).body.messages[0];
    expect(sofaMsg.quote.rooms[0].items[0]).toMatchObject({ quantity: 2, unit: 'PIECE' });

    // Status: answered once the vendor replies.
    await t
      .http()
      .post(`${api}/inquiries/${sofa.threadId}/messages`)
      .set(bearer(vendors[0]!.token))
      .send({ body: 'Teklifimiz ektedir.' })
      .expect(201);
    const list = (
      await t
        .http()
        .get(`${api}/projects/${s.project.id}/quote-requests`)
        .set(as(designer))
        .expect(200)
    ).body;
    expect(list).toHaveLength(1);
    const statuses = Object.fromEntries(
      list[0].threads.map((x: { vendorName: string; status: string }) => [x.vendorName, x.status]),
    );
    expect(statuses).toEqual({
      [vendors[0]!.name]: 'ANSWERED',
      [vendors[1]!.name]: 'SENT',
      [vendors[2]!.name]: 'SENT',
    });
  });

  it('skips vendors that take no inquiries or were asked in the last 24 hours, and answers 409 when nobody is left', async () => {
    const designer = await user('Ece Tasarım');
    const s = await setup(designer);
    await t.prisma.vendorProfile.update({
      where: { id: vendors[2]!.id },
      data: { contactPrefs: { inquiry: false } },
    });
    try {
      const first = (await send(designer, s.project.id, { homeDesignId: s.set.id }).expect(201))
        .body;
      expect(
        first.threads.map((x: { vendorName: string; professional: boolean }) => [
          x.vendorName,
          x.professional,
        ]),
      ).toEqual([
        [vendors[0]!.name, false],
        [vendors[1]!.name, false],
      ]);
      expect(first.skipped).toEqual([
        { vendorName: vendors[2]!.name, itemCount: 3, reason: 'INQUIRY_DISABLED' },
      ]);
      const again = await send(designer, s.project.id, { homeDesignId: s.set.id }).expect(409);
      expect(again.body.code).toBe('NOTHING_TO_REQUEST');
      const preview = (
        await t
          .http()
          .get(`${api}/projects/${s.project.id}/quote-requests/preview?homeDesignId=${s.set.id}`)
          .set(as(designer))
          .expect(200)
      ).body;
      expect(preview.skipped.map((x: { reason: string }) => x.reason).sort()).toEqual([
        'INQUIRY_DISABLED',
        'RECENTLY_REQUESTED',
        'RECENTLY_REQUESTED',
      ]);
    } finally {
      await t.prisma.vendorProfile.update({
        where: { id: vendors[2]!.id },
        data: { contactPrefs: {} },
      });
    }
  });

  it('is the owner only: a foreign project, a set of an unlinked home and an unknown set answer 404', async () => {
    const owner = await user('Sahip');
    const stranger = await user('Yabancı');
    const s = await setup(owner, { vendorCount: 1 });
    await send(stranger, s.project.id, { homeDesignId: s.set.id }).expect(404);
    await t
      .http()
      .get(`${api}/projects/${s.project.id}/quote-requests`)
      .set(as(stranger))
      .expect(404);
    await send(owner, s.project.id, { homeDesignId: randomUUID() }).expect(404);
    const other = await setup(owner, { vendorCount: 1 });
    await send(owner, s.project.id, { homeDesignId: other.set.id }).expect(404);
    await send(owner, s.project.id, { homeDesignId: s.set.id, note: 'x'.repeat(1001) }).expect(400);
  });

  it('GENEL-03: an ordinary question never lands in a quote request conversation, not even after the project is deleted', async () => {
    const designer = await user('Ayrı Kanal');
    const v = vendors[0]!;
    const s = await setup(designer, { vendorCount: 1 });
    const quote = (await send(designer, s.project.id, { homeDesignId: s.set.id }).expect(201)).body
      .threads[0].threadId as string;
    const ask = async (body: string) =>
      (
        await t
          .http()
          .post(`${api}/inquiries`)
          .set(as(designer))
          .send({ vendorId: v.id, body })
          .expect(201)
      ).body.thread as { id: string; quoteRequest: boolean };
    const first = await ask('Genel soru');
    expect(first.id).not.toBe(quote);
    expect(first.quoteRequest).toBe(false);
    // Deleting the project only clears the link on the conversation; it is still a quote conversation. Closing the general
    // one leaves the quote conversation as the only open one without a product.
    await t.http().delete(`${api}/projects/${s.project.id}`).set(as(designer)).expect(204);
    expect(
      (await t.prisma.inquiryThread.findUniqueOrThrow({ where: { id: quote } })).quoteRequestId,
    ).toBeNull();
    await t.prisma.inquiryThread.update({ where: { id: first.id }, data: { status: 'CLOSED' } });
    expect([quote, first.id]).not.toContain((await ask('Yeni genel soru')).id);
    expect(await t.prisma.message.count({ where: { threadId: quote } })).toBe(1);
  });

  it('an ordinary inquiry also counts in the meter and freezes the label', async () => {
    const shopper = await user('Alıcı');
    const v = vendors[3]!;
    const before = await vendorThreads(v);
    const open = (
      await t
        .http()
        .post(`${api}/inquiries`)
        .set(as(shopper))
        .send({ productId: v.products[0], body: 'Stokta var mı?' })
        .expect(201)
    ).body;
    const after = await vendorThreads(v);
    expect(after.metrics.requestsThisMonth).toBe(before.metrics.requestsThisMonth + 1);
    expect(after.metrics.requestsThisMonthProfessional).toBe(
      before.metrics.requestsThisMonthProfessional,
    );
    expect(after.items.find((x) => x.id === open.thread.id)).toMatchObject({
      source: 'PRODUCT',
      professionalRequest: false,
    });
  });
});
