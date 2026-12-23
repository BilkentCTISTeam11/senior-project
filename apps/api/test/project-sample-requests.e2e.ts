import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppConfigService } from '../src/config/app-config.service';
import { EntitlementsService } from '../src/entitlements/entitlements.service';
import { VendorInboxService } from '../src/messaging/vendor-inbox.service';
import { bearer, createTestApp, type TestApp } from './helpers/app';
import {
  API,
  type Designer,
  type Line,
  markedAddress,
  newMark,
  type RequestView,
  SampleWorld,
  type SampleVendor,
  tablesHolding,
} from './helpers/samples';

vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
  process.env.SAMPLE_REQUESTS_ENABLED = 'true';
});

/**
 * PRO-V1-25 (docs/tasks/pro/PRO-V1-25-sample-requests.md): asking for samples. Acceptance (ClickUp v1-25): 4 samples from 3 vendors
 * in one flow; each vendor sees only its own requests. How a request ends: project-sample-requests-closing.e2e.ts. What reaches the
 * process output and the mail server: project-sample-requests-logs.e2e.ts.
 */
describe('sample requests (PRO-V1-25)', () => {
  let t: TestApp;
  let w: SampleWorld;
  let a: SampleVendor;
  let b: SampleVendor;
  let c: SampleVendor;
  let sofa = '';
  let sofaCream = '';
  let sofaOff = '';
  let lamp = '';
  let floor = '';
  let rug = '';

  const setFlag = (on: boolean) => {
    const config = t.app.get(AppConfigService);
    if (vi.isMockFunction(config.get)) vi.mocked(config.get).mockRestore();
    const real = config.get.bind(config);
    vi.spyOn(config, 'get').mockImplementation(((key: string) =>
      key === 'SAMPLE_REQUESTS_ENABLED' ? on : real(key as never)) as never);
  };
  const preview = (d: Designer, projectId: string, items: Line[]) =>
    t
      .http()
      .post(`${API}/projects/${projectId}/sample-requests/preview`)
      .set(bearer(d.token))
      .send({ items });
  const partOf = (r: RequestView, v: SampleVendor) => r.parts.find((p) => p.vendorName === v.name)!;
  const counts = async (d: Designer) => ({
    requests: await t.prisma.sampleRequest.count({ where: { createdById: d.id } }),
    threads: await t.prisma.inquiryThread.count({ where: { userId: d.id } }),
    addresses: await t.prisma.sampleRequestAddress.count({
      where: { part: { request: { createdById: d.id } } },
    }),
  });
  const mailsTo = (v: { email: string }, since: number) =>
    t.mail.sent.slice(since).filter((m) => m.to === v.email);
  /** Mail goes out after the answer. */
  const settle = () => new Promise((r) => setTimeout(r, 150));

  beforeAll(async () => {
    t = await createTestApp();
    w = new SampleWorld(t);
    await w.start(3);
    [a, b, c] = w.vendors as [SampleVendor, SampleVendor, SampleVendor];
    sofa = await w.product(a, 'Kumaş koltuk', { sku: 'KK-1' });
    sofaCream = await w.variant(sofa, 'Krem');
    sofaOff = await w.variant(sofa, 'Eski renk', false);
    lamp = await w.product(a, 'Keten abajur');
    floor = await w.surface(b, 'Meşe parke');
    rug = await w.product(c, 'Yün halı');
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    if (!t) return;
    await w.stop();
    await t.close();
  });

  const four = (): Line[] => [
    { productId: sofa, variantId: sofaCream },
    { productId: lamp },
    { productId: floor },
    { productId: rug, variantId: null },
  ];

  it('acceptance: 4 samples from 3 vendors in one flow; every vendor sees only its own part, everywhere', async () => {
    const d = await w.designer();
    await t.prisma.professionalProfile.create({
      data: {
        userId: d.id,
        title: 'INTERIOR_ARCHITECT',
        status: 'APPROVED',
        decidedAt: new Date(),
      },
    });
    const projectId = await w.project(d);
    const before = await Promise.all([a, b, c].map((v) => w.overview(v)));

    const seen = (await preview(d, projectId, four()).expect(201)).body;
    expect(seen.professional).toBe(true);
    expect(seen.refused).toEqual([]);
    expect(
      seen.vendors.map((v: { vendorName: string; items: unknown[] }) => [
        v.vendorName,
        v.items.length,
      ]),
    ).toEqual([
      [a.name, 2],
      [b.name, 1],
      [c.name, 1],
    ]);
    expect(await counts(d)).toEqual({ requests: 0, threads: 0, addresses: 0 });

    const mark = newMark();
    const mailStart = t.mail.sent.length;
    const sent = await w.send(d, projectId, four(), { address: markedAddress(mark) });
    expect(sent.replayed).toBe(false);
    expect(sent.parts).toHaveLength(3);
    expect(sent.parts.flatMap((p) => p.items)).toHaveLength(4);
    expect(
      sent.parts.every((p) => p.outcome === null && p.closedAt === null && p.vendorAvailable),
    ).toBe(true);
    expect(partOf(sent, a).items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ productId: sofa, variantId: sofaCream, variantName: 'Krem' }),
        expect.objectContaining({ productId: lamp, variantId: null, variantName: null }),
      ]),
    );
    const ninetyDays = 90 * 24 * 60 * 60 * 1000;
    expect(
      Math.abs(new Date(sent.parts[0]!.expiresAt).getTime() - Date.now() - ninetyDays),
    ).toBeLessThan(60_000);
    await settle();

    const own: Record<string, string[]> = { [a.id]: [sofa, lamp], [b.id]: [floor], [c.id]: [rug] };
    for (const [i, v] of [a, b, c].entries()) {
      const { threadId } = partOf(sent, v);
      const detail = await w.thread(v.token, threadId);
      const list = (await t.http().get(`${API}/vendor/inquiries`).set(bearer(v.token)).expect(200))
        .body;
      const inbox = await w.overview(v);
      const context = (
        await t
          .http()
          .get(`${API}/vendor/inquiries/${threadId}/context`)
          .set(bearer(v.token))
          .expect(200)
      ).body;
      const address = (await w.address(v.token, threadId).expect(200)).body;
      expect(detail.thread).toMatchObject({
        sampleRequest: true,
        quoteRequest: false,
        professionalRequest: true,
        designName: null,
      });
      expect(detail.messages).toHaveLength(1);
      expect(detail.messages[0].body).toMatch(
        /^Merhaba, aşağıdaki ürünlerden numune rica ediyorum:/,
      );
      expect(detail.messages[0].quote).toBeNull();
      expect(detail.sample).toMatchObject({ outcome: null, closedAt: null, hasAddress: true });
      expect(detail.sample.items.map((x: { productId: string }) => x.productId).sort()).toEqual(
        [...own[v.id]!].sort(),
      );
      expect(inbox.items.find((x) => x.id === threadId)).toMatchObject({
        sampleRequest: true,
        source: 'STORE',
        professionalRequest: true,
        awaitingReply: true,
      });
      expect(list.find((x: { id: string }) => x.id === threadId)).toMatchObject({
        sampleRequest: true,
      });
      if (v === a)
        expect(detail.sample.items.map((x: { sku: string | null }) => x.sku)).toContain('KK-1');
      expect(context.thread).toMatchObject({ source: 'STORE', sampleRequest: true });
      expect(address).toMatchObject(markedAddress(mark));
      // Counted per sample; the meter of ordinary inquiries does not move.
      expect(inbox.metrics.samplesThisMonth).toBe(
        (before[i]!.metrics.samplesThisMonth ?? 0) + own[v.id]!.length,
      );
      expect(inbox.metrics.requestsTotal).toBe(before[i]!.metrics.requestsTotal);

      // Nothing of another vendor, of the project or of the request as a whole, in any answer.
      const everything = JSON.stringify({ detail, list, inbox, context, address });
      const foreign = [a, b, c].filter((o) => o !== v);
      for (const secret of [
        ...foreign.flatMap((o) => [
          o.id,
          o.name,
          partOf(sent, o).id,
          partOf(sent, o).threadId,
          ...own[o.id]!,
        ]),
        sent.id,
        sent.requestKey,
        projectId,
        `Gizli Proje ${w.stamp}`,
        d.email,
      ])
        expect(everything, `${v.name} sees ${secret}`).not.toContain(secret);
      // A foreign conversation answers like an unknown one, on every route.
      for (const o of foreign) {
        const other = partOf(sent, o).threadId;
        await t.http().get(`${API}/inquiries/${other}`).set(bearer(v.token)).expect(404);
        await t
          .http()
          .get(`${API}/vendor/inquiries/${other}/context`)
          .set(bearer(v.token))
          .expect(404);
        expect((await w.address(v.token, other).expect(404)).body.code).toBe('NOT_FOUND');
        expect((await w.close(v.token, other, 'SENT').expect(404)).body.code).toBe('NOT_FOUND');
      }

      const mails = mailsTo(v, mailStart);
      expect(mails).toHaveLength(1);
      const text = JSON.stringify(mails);
      expect(text).not.toContain(mark);
      for (const o of foreign) expect(text).not.toContain(o.name);
    }

    // The designer reads the requests back, without the address.
    const list = await w.list(d, projectId);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: sent.id, requestKey: sent.requestKey });
    expect(JSON.stringify([list, sent])).not.toContain(mark);
    // The vendor's stock code is the vendor's: the designer gets it nowhere.
    const own1 = await w.thread(d.token, partOf(sent, a).threadId);
    expect(own1.sample.items.map((x: { sku: string | null }) => x.sku)).toEqual([null, null]);
    expect(JSON.stringify([own1, list, sent, seen])).not.toContain('KK-1');

    // One place in the whole database holds the address.
    expect(await tablesHolding(t, mark)).toEqual(['sample_request_addresses']);
    const events = await t.prisma.interactionEvent.findMany({
      where: { userId: d.id, type: 'INQUIRY' },
    });
    expect(events.map((e) => e.productId).sort()).toEqual([sofa, lamp, floor, rug].sort());
    expect(JSON.stringify(events)).not.toContain(sent.id);
    expect(
      await t.prisma.vendorRequestEvent.count({
        where: { threadId: { in: sent.parts.map((p) => p.threadId) } },
      }),
    ).toBe(0);
  });

  it('the address: every team member of the receiving vendor reads it, nobody else, and no other view carries it', async () => {
    const d = await w.designer();
    const projectId = await w.project(d);
    const mark = newMark();
    const sent = await w.send(d, projectId, [{ productId: rug }], { address: markedAddress(mark) });
    const { threadId } = sent.parts[0]!;
    const mate = await w.teammate(c);
    const read = await w.address(mate.token, threadId).expect(200);
    expect(read.headers['cache-control']).toBe('no-store');
    expect(read.body).toMatchObject(markedAddress(mark));

    await t.prisma.vendorMember.delete({ where: { userId: mate.id } });
    await w.address(mate.token, threadId).expect(403);
    await w.address(d.token, threadId).expect(403);
    await w.address(w.admin, threadId).expect(403);
    await t.http().get(`${API}/vendor/inquiries/${threadId}/sample/address`).expect(401);
    await w.address(c.token, randomUUID()).expect(404);

    // The admin reads the conversation through a report, and still finds no address.
    const report = (
      await t
        .http()
        .post(`${API}/inquiries/${threadId}/report`)
        .set(bearer(c.token))
        .send({ reason: 'OTHER' })
        .expect(201)
    ).body;
    const adminView = (
      await t
        .http()
        .get(`${API}/admin/message-reports/${report.id}`)
        .set(bearer(w.admin))
        .expect(200)
    ).body;
    expect(adminView.messages).toHaveLength(1);
    expect(JSON.stringify(adminView)).not.toContain(mark);
    for (const path of ['admin/message-reports', `admin/users/${d.id}`, `admin/vendors/${c.id}`]) {
      const res = await t.http().get(`${API}/${path}`).set(bearer(w.admin)).expect(200);
      expect(JSON.stringify(res.body)).not.toContain(mark);
    }

    // A suspended vendor reads nothing until the suspension ends; the request stays open and says so to the designer.
    await t
      .http()
      .post(`${API}/admin/vendors/${c.id}/suspend`)
      .set(bearer(w.admin))
      .send({ reason: 'Deneme' })
      .expect(201);
    try {
      for (const token of [c.token, d.token])
        expect((await w.thread(token, threadId)).sample).toMatchObject({
          outcome: null,
          hasAddress: false,
        });
      expect((await w.address(c.token, threadId).expect(403)).body.code).toBe(
        'VENDOR_NOT_APPROVED',
      );
      expect((await w.close(c.token, threadId, 'SENT').expect(403)).body.code).toBe(
        'VENDOR_NOT_APPROVED',
      );
      expect((await w.list(d, projectId))[0]!.parts[0]).toMatchObject({
        outcome: null,
        vendorAvailable: false,
      });
    } finally {
      await t
        .http()
        .post(`${API}/admin/vendors/${c.id}/reinstate`)
        .set(bearer(w.admin))
        .send({ reason: 'Bitti' })
        .expect(201);
    }
    await w.address(c.token, threadId).expect(200);
  });

  it('the address rests while the designer is suspended, and comes back when that ends', async () => {
    const d = await w.designer();
    const { threadId } = (await w.send(d, await w.project(d), [{ productId: rug }])).parts[0]!;
    const readable = async () => {
      const res = await w.address(c.token, threadId);
      const { sample } = await w.thread(c.token, threadId);
      expect(sample).toMatchObject({ outcome: null, hasAddress: res.status === 200 });
      return res.status === 200 ? true : res.body.code;
    };
    const set = (data: { status: 'ACTIVE' | 'SUSPENDED'; suspendedUntil: Date | null }) =>
      t.prisma.user.update({ where: { id: d.id }, data });
    expect(await readable()).toBe(true);
    await set({ status: 'SUSPENDED', suspendedUntil: null });
    expect(await readable()).toBe('SAMPLE_ADDRESS_GONE');
    await set({ status: 'SUSPENDED', suspendedUntil: new Date(Date.now() + 60_000) });
    expect(await readable()).toBe('SAMPLE_ADDRESS_GONE');
    // A suspension whose end has passed is over by itself.
    await set({ status: 'SUSPENDED', suspendedUntil: new Date(Date.now() - 60_000) });
    expect(await readable()).toBe(true);
    await set({ status: 'ACTIVE', suspendedUntil: null });
    expect(await readable()).toBe(true);
  });

  it('the list keeps every request with an open part, however many are newer', async () => {
    const d = await w.designer();
    const projectId = await w.project(d);
    const open = await w.send(d, projectId, [{ productId: rug }]);
    const closed = await w.send(d, projectId, [{ productId: floor }]);
    await w.cancel(d, projectId, closed.parts[0]!.id).expect(200);
    await w.age(d, 5);
    // Fifty newer, finished ones.
    await t.prisma.sampleRequest.createMany({
      data: Array.from({ length: 50 }, () => ({
        projectId,
        createdById: d.id,
        requestKey: randomUUID(),
        noticeVersion: 1,
      })),
    });
    const list = await w.list(d, projectId);
    expect(list).toHaveLength(51);
    expect(list.at(-1)!.id).toBe(open.id);
    expect(list.map((r) => r.id)).not.toContain(closed.id);
  });

  describe('the check: one bad line sends nothing', () => {
    const cases: [string, string, () => Promise<Line>][] = [
      ['an unknown product', 'PRODUCT_UNAVAILABLE', async () => ({ productId: randomUUID() })],
      [
        'a product that is not published',
        'PRODUCT_UNAVAILABLE',
        async () => ({ productId: await w.product(b, 'Taslak', { status: 'DRAFT' }) }),
      ],
      [
        'a product that was taken down',
        'PRODUCT_UNAVAILABLE',
        async () => ({ productId: await w.product(b, 'Kaldırılan', { takenDownAt: new Date() }) }),
      ],
      [
        'a product without the marker',
        'NO_SAMPLES',
        async () => ({ productId: await w.product(b, 'Numunesiz', { offersSamples: false }) }),
      ],
      [
        'a set of products',
        'NO_SAMPLES',
        async () => ({ productId: await w.product(b, 'Takım', { isBundle: true }) }),
      ],
      [
        'a variant that is switched off',
        'VARIANT_UNAVAILABLE',
        async () => ({ productId: sofa, variantId: sofaOff }),
      ],
      [
        'a variant of another product',
        'VARIANT_UNAVAILABLE',
        async () => ({ productId: lamp, variantId: sofaCream }),
      ],
    ];
    it.each(cases)('%s: %s', async (_name, reason, line) => {
      const d = await w.designer();
      const projectId = await w.project(d);
      const bad = await line();
      const items = [{ productId: rug }, bad];
      const mails = t.mail.sent.length;
      const res = await w.post(d, projectId, w.body(items)).expect(409);
      expect(res.body.code).toBe('SAMPLES_CHANGED');
      expect(res.body.details.refused).toEqual([
        expect.objectContaining({
          productId: bad.productId,
          variantId: bad.variantId ?? null,
          reason,
        }),
      ]);
      expect(await counts(d)).toEqual({ requests: 0, threads: 0, addresses: 0 });
      await settle();
      expect(t.mail.sent).toHaveLength(mails);
      const p = (await preview(d, projectId, items).expect(201)).body;
      expect(p.refused).toEqual(res.body.details.refused);
      expect(p.vendors.map((v: { vendorName: string }) => v.vendorName)).toEqual([c.name]);
    });

    it('a vendor that takes no inquiries: INQUIRY_DISABLED', async () => {
      const d = await w.designer();
      const projectId = await w.project(d);
      await t.prisma.vendorProfile.update({
        where: { id: b.id },
        data: { contactPrefs: { inquiry: false } },
      });
      try {
        const res = await w.post(d, projectId, w.body(four())).expect(409);
        expect(res.body.details.refused).toEqual([
          expect.objectContaining({ productId: floor, reason: 'INQUIRY_DISABLED' }),
        ]);
        expect((await counts(d)).requests).toBe(0);
      } finally {
        await t.prisma.vendorProfile.update({ where: { id: b.id }, data: { contactPrefs: {} } });
      }
    });

    it('the fourth request to one vendor in a day: VENDOR_LIMIT, cancelled ones and other projects included', async () => {
      const d = await w.designer();
      const projects = [await w.project(d), await w.project(d, 'İkinci')];
      for (let i = 0; i < 3; i++) {
        const p = projects[i % 2]!;
        const r = await w.send(d, p, [{ productId: rug }]);
        await w.cancel(d, p, r.parts[0]!.id).expect(200);
      }
      const res = await w
        .post(d, projects[0]!, w.body([{ productId: rug }, { productId: floor }]))
        .expect(409);
      expect(res.body.details.refused).toEqual([
        expect.objectContaining({ productId: rug, reason: 'VENDOR_LIMIT' }),
      ]);
      // Deleting a project does not reset the limit; another vendor and the next day are free.
      await t.http().delete(`${API}/projects/${projects[1]}`).set(bearer(d.token)).expect(204);
      await w.post(d, projects[0]!, w.body([{ productId: rug }])).expect(409);
      await w.send(d, projects[0]!, [{ productId: floor }]);
      await w.age(d, 2);
      await w.send(d, projects[0]!, [{ productId: rug }]);
    });

    it('more than 40 samples in a day: SAMPLE_DAILY_LIMIT, over projects, cancelled ones included', async () => {
      const d = await w.designer();
      const projectId = await w.project(d);
      const many = await Promise.all(
        Array.from({ length: 20 }, (_, i) => w.product(a, `Çok ${i}`)),
      );
      const many2 = await Promise.all(
        Array.from({ length: 19 }, (_, i) => w.product(b, `Çok ${i}`)),
      );
      const first = await w.send(
        d,
        projectId,
        many.map((productId) => ({ productId })),
      );
      await w.cancel(d, projectId, first.parts[0]!.id).expect(200);
      await w.send(
        d,
        await w.project(d, 'Başka'),
        many2.map((productId) => ({ productId })),
      );
      const res = await w
        .post(d, projectId, w.body([{ productId: rug }, { productId: floor }]))
        .expect(409);
      expect(res.body.code).toBe('SAMPLE_DAILY_LIMIT');
      await w.send(d, projectId, [{ productId: rug }]); // the 40th
      expect(
        (await w.post(d, projectId, w.body([{ productId: floor }])).expect(409)).body.code,
      ).toBe('SAMPLE_DAILY_LIMIT');
    });

    it('an open request for the same product and variant, in any project: ALREADY_REQUESTED', async () => {
      const d = await w.designer();
      const [one, two] = [await w.project(d), await w.project(d, 'İkinci')];
      await w.send(d, one, [{ productId: sofa, variantId: sofaCream }]);
      const res = await w
        .post(d, two, w.body([{ productId: sofa, variantId: sofaCream }]))
        .expect(409);
      expect(res.body.details.refused[0].reason).toBe('ALREADY_REQUESTED');
      await w.send(d, two, [{ productId: sofa }]); // without the variant it is another sample
    });
  });

  describe('the request body', () => {
    it.each<[string, (b: Record<string, unknown>) => void]>([
      ['no item', (b) => (b.items = [])],
      [
        '21 items',
        (b) => (b.items = Array.from({ length: 21 }, () => ({ productId: randomUUID() }))),
      ],
      [
        'the same sample twice',
        (b) => (b.items = [{ productId: rug }, { productId: rug, variantId: null }]),
      ],
      ['an unknown key', (b) => (b.note = 'Kapıya bırakın')],
      [
        'an unknown address key',
        (b) => (b.address = { ...markedAddress('1'), email: 'x@example.test' }),
      ],
      ['no address', (b) => delete b.address],
      ['an empty name', (b) => (b.address = { ...markedAddress('1'), recipientName: '  ' })],
      [
        'a name over 120',
        (b) => (b.address = { ...markedAddress('1'), recipientName: 'x'.repeat(121) }),
      ],
      [
        'an address line over 300',
        (b) => (b.address = { ...markedAddress('1'), addressLine: 'x'.repeat(301) }),
      ],
      [
        'a district over 80',
        (b) => (b.address = { ...markedAddress('1'), district: 'x'.repeat(81) }),
      ],
      ['a city over 80', (b) => (b.address = { ...markedAddress('1'), city: 'x'.repeat(81) })],
      ['a phone over 20', (b) => (b.address = { ...markedAddress('1'), phone: '5'.repeat(21) })],
      [
        'a line break in the address',
        (b) => (b.address = { ...markedAddress('1'), addressLine: 'Sokak\n5' }),
      ],
      [
        'a name of invisible characters',
        (b) => (b.address = { ...markedAddress('1'), recipientName: '\u200b\u2060\u00ad' }),
      ],
      [
        'an address line of marks',
        (b) => (b.address = { ...markedAddress('1'), addressLine: '- . -' }),
      ],
      ['an invisible district', (b) => (b.address = { ...markedAddress('1'), district: '\u200e' })],
      ['an invisible city', (b) => (b.address = { ...markedAddress('1'), city: '\u2800' })],
      ['a phone without a digit', (b) => (b.address = { ...markedAddress('1'), phone: '\u200b+' })],
      ['a NUL in the address', (b) => (b.address = { ...markedAddress('1'), city: 'İz\u0000mir' })],
      ['a key that is no UUID', (b) => (b.requestKey = 'abc')],
      ['no notice version', (b) => delete b.noticeVersion],
    ])('refuses %s with 400', async (_name, change) => {
      const d = shared;
      const body: Record<string, unknown> = w.body([{ productId: rug }]);
      change(body);
      await w.post(d, sharedProject, body).expect(400);
      expect((await counts(d)).requests).toBe(0);
    });
    let shared: Designer;
    let sharedProject = '';
    beforeAll(async () => {
      shared = await w.designer();
      sharedProject = await w.project(shared);
    });

    it('takes the longest address and none of the optional phone', async () => {
      const long = {
        recipientName: 'ş'.repeat(120),
        addressLine: 'ğ'.repeat(300),
        district: 'ç'.repeat(80),
        city: 'ü'.repeat(80),
      };
      const r = await w.send(shared, sharedProject, [{ productId: rug }], { address: long });
      expect((await w.address(c.token, r.parts[0]!.threadId).expect(200)).body).toMatchObject({
        ...long,
        phone: null,
      });
    });

    it('accepts only the current text about the address: NOTICE_OUTDATED', async () => {
      for (const noticeVersion of [0, 2]) {
        const res = await w
          .post(shared, sharedProject, w.body([{ productId: floor }], { noticeVersion }))
          .expect(409);
        expect(res.body.code).toBe('NOTICE_OUTDATED');
      }
    });
  });

  describe('the same key again', () => {
    it('answers with the stored request: no second conversation, mail or count', async () => {
      const d = await w.designer();
      const projectId = await w.project(d);
      const body = w.body([{ productId: rug }, { productId: floor }]);
      const mails = t.mail.sent.length;
      const first = (await w.post(d, projectId, body).expect(201)).body as RequestView;
      // Another order, another address and an old text: still the same request. The stored address does not change.
      const again = (
        await w
          .post(d, projectId, {
            ...body,
            items: [...body.items].reverse(),
            address: markedAddress('777777777'),
            noticeVersion: 0,
          })
          .expect(201)
      ).body as RequestView;
      expect(again).toEqual({ ...first, replayed: true });
      expect((await counts(d)).threads).toBe(2);
      expect((await w.stored(partOf(first, c).threadId)).address?.recipientName).toBe(
        'Alıcı 000000000',
      );
      await settle();
      expect(mailsTo(c, mails)).toHaveLength(1);
      expect(mailsTo(b, mails)).toHaveLength(1);

      // After a cancel the replay shows the cancelled request.
      await w.cancel(d, projectId, partOf(first, c).id).expect(200);
      const cancelled = (await w.post(d, projectId, body).expect(201)).body as RequestView;
      expect(cancelled.replayed).toBe(true);
      expect(partOf(cancelled, c).outcome).toBe('CANCELLED');
      expect(partOf(cancelled, b).outcome).toBeNull();
    });

    it('refuses other items or another project: REQUEST_KEY_REUSED', async () => {
      const d = await w.designer();
      const projectId = await w.project(d);
      const body = w.body([{ productId: rug }]);
      await w.post(d, projectId, body).expect(201);
      for (const [project, items] of [
        [projectId, [{ productId: floor }]],
        [projectId, [{ productId: rug }, { productId: floor }]],
        [await w.project(d, 'Diğer'), [{ productId: rug }]],
      ] as const)
        expect(
          (await w.post(d, project, { ...body, items: [...items] }).expect(409)).body.code,
        ).toBe('REQUEST_KEY_REUSED');
      expect((await counts(d)).requests).toBe(1);
      // The key belongs to the person: someone else may use the same one.
      const other = await w.designer('Başka');
      await w.post(other, await w.project(other), body).expect(201);
    });

    it('sent several times at once: one request, one set of mails', async () => {
      const d = await w.designer();
      const projectId = await w.project(d);
      const body = w.body([{ productId: rug }, { productId: floor }]);
      const mails = t.mail.sent.length;
      const all = await Promise.all(Array.from({ length: 5 }, () => w.post(d, projectId, body)));
      expect(all.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
      expect(new Set(all.map((r) => r.body.id)).size).toBe(1);
      expect(all.filter((r) => r.body.replayed === false)).toHaveLength(1);
      expect(await counts(d)).toEqual({ requests: 1, threads: 2, addresses: 2 });
      await settle();
      expect(mailsTo(c, mails)).toHaveLength(1);
    });

    it('two different sends of the same sample at once: one goes through', async () => {
      const d = await w.designer();
      const [one, two] = [await w.project(d), await w.project(d, 'İkinci')];
      const res = await Promise.all(
        [one, two, one, two].map((p) => w.post(d, p, w.body([{ productId: rug }]))),
      );
      expect(res.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
      expect(await counts(d)).toEqual({ requests: 1, threads: 1, addresses: 1 });
    });
  });

  it('a project in any status may send; a foreign or unknown project answers 404 on every route', async () => {
    const d = await w.designer();
    const stranger = await w.designer('Yabancı');
    const projectId = await w.project(d);
    await t
      .http()
      .patch(`${API}/projects/${projectId}`)
      .set(bearer(d.token))
      .send({ status: 'ARCHIVED' })
      .expect(200);
    const sent = await w.send(d, projectId, [{ productId: rug }]);
    for (const p of [projectId, randomUUID()]) {
      await w.post(stranger, p, w.body([{ productId: floor }])).expect(404);
      await preview(stranger, p, [{ productId: floor }]).expect(404);
      await t
        .http()
        .get(`${API}/projects/${p}/sample-requests`)
        .set(bearer(stranger.token))
        .expect(404);
      await w.cancel(stranger, p, sent.parts[0]!.id).expect(404);
    }
    await w.cancel(d, projectId, randomUUID()).expect(404);
    await w.cancel(d, await w.project(d, 'Diğer'), sent.parts[0]!.id).expect(404);
    expect((await w.stored(sent.parts[0]!.threadId)).outcome).toBeNull();
    // A vendor account has no way in on the designer's side.
    await t
      .http()
      .get(`${API}/projects/${projectId}/sample-requests`)
      .set(bearer(c.token))
      .expect(403);
  });

  it('later changes of the product or variant change nothing in a sent request', async () => {
    const d = await w.designer();
    const projectId = await w.project(d);
    const cloth = await w.product(a, 'Kadife', { sku: 'KD-9' });
    const green = await w.variant(cloth, 'Yeşil');
    const sent = await w.send(d, projectId, [{ productId: cloth, variantId: green }]);
    await t.prisma.productVariant.delete({ where: { id: green } });
    await t.prisma.product.update({
      where: { id: cloth },
      data: {
        name: 'Başka ad',
        sku: 'X',
        offersSamples: false,
        status: 'DELETED',
        deletedAt: new Date(),
      },
    });
    const detail = await w.thread(a.token, sent.parts[0]!.threadId);
    expect(detail.sample.items).toEqual([
      expect.objectContaining({
        productName: `Kadife ${w.stamp}`,
        variantName: 'Yeşil',
        sku: 'KD-9',
        kind: 'OBJECT',
      }),
    ]);
    await w.address(a.token, sent.parts[0]!.threadId).expect(200);
  });

  it('a question to the store never continues a sample conversation, open or finished', async () => {
    const d = await w.designer();
    const projectId = await w.project(d);
    const { threadId } = partOf(await w.send(d, projectId, [{ productId: rug }]), c);
    const ask = async (body: string): Promise<string> =>
      (
        await t
          .http()
          .post(`${API}/inquiries`)
          .set(bearer(d.token))
          .send({ vendorId: c.id, body })
          .expect(201)
      ).body.thread.id;
    const leads = () => t.prisma.vendorRequestEvent.count({ where: { vendorId: c.id } });
    const before = await leads();
    const question = await ask('Mağazanız pazar günü açık mı?');
    expect(question).not.toBe(threadId);
    expect(await leads()).toBe(before + 1);

    // The sample conversation is now the most recently active one, and finished.
    await w.close(c.token, threadId, 'SENT').expect(200);
    expect(await ask('Teşekkürler')).toBe(question);
    expect((await w.thread(d.token, threadId)).messages).toHaveLength(2);
  });

  describe('plan and flag', () => {
    it('without Pro tools nothing can be asked for: FEATURE_NOT_IN_PLAN', async () => {
      const d = await w.designer();
      const projectId = await w.project(d);
      const sent = await w.send(d, projectId, [{ productId: rug }]);
      await t.app.get(EntitlementsService).switchUserPlan(d.id, 'user_free');
      expect(
        (await w.post(d, projectId, w.body([{ productId: floor }])).expect(403)).body.code,
      ).toBe('FEATURE_NOT_IN_PLAN');
      expect((await preview(d, projectId, [{ productId: floor }]).expect(403)).body.code).toBe(
        'FEATURE_NOT_IN_PLAN',
      );
      // After the downgrade the sent request still reads, cancels and closes.
      expect(await w.list(d, projectId)).toHaveLength(1);
      await w.address(c.token, sent.parts[0]!.threadId).expect(200);
      await w.cancel(d, projectId, sent.parts[0]!.id).expect(200);
    });

    it('with the flag off nothing new is sent, and stored requests still read, cancel and close', async () => {
      const d = await w.designer();
      const projectId = await w.project(d);
      const one = await w.send(d, projectId, [{ productId: rug }, { productId: floor }]);
      const project = async () =>
        (await t.http().get(`${API}/projects/${projectId}`).set(bearer(d.token)).expect(200)).body;
      expect((await project()).features).toMatchObject({ sampleRequests: true });

      setFlag(false);
      const off = await w.post(d, projectId, w.body([{ productId: lamp }])).expect(422);
      expect(off.body).toMatchObject({
        code: 'FEATURE_DISABLED',
        details: { flag: 'SAMPLE_REQUESTS_ENABLED' },
      });
      await preview(d, projectId, [{ productId: lamp }]).expect(422);
      expect((await project()).features).toMatchObject({ sampleRequests: false });
      expect(await w.list(d, projectId)).toHaveLength(1);
      await w.address(c.token, partOf(one, c).threadId).expect(200);
      expect((await w.thread(c.token, partOf(one, c).threadId)).sample).toMatchObject({
        outcome: null,
      });
      await w.close(c.token, partOf(one, c).threadId, 'SENT').expect(200);
      await w.cancel(d, projectId, partOf(one, b).id).expect(200);
      // Rows exist, so the counter stays visible; a vendor without any sees no sample metrics.
      expect((await w.overview(c)).metrics.samplesTotal).toBeGreaterThan(0);
      const empty = await w.vendor(`Numunesiz ${w.stamp}`);
      expect(
        Object.keys((await w.overview(empty)).metrics).filter((k) => k.startsWith('samples')),
      ).toEqual([]);
      setFlag(true);
      expect((await w.overview(empty)).metrics).toMatchObject({
        samplesThisMonth: 0,
        samplesThisMonthCancelled: 0,
        samplesLastMonth: 0,
        samplesTotal: 0,
      });
    });
  });

  describe('the marker on a product', () => {
    const page = async (id: string) => {
      const { slug } = await t.prisma.product.findUniqueOrThrow({
        where: { id },
        select: { slug: true },
      });
      return (await t.http().get(`${API}/products/${slug}`).expect(200)).body;
    };
    it('shows on the product page only when a request would be accepted', async () => {
      expect((await page(sofa)).offersSamples).toBe(true);
      expect((await page(floor)).offersSamples).toBe(true);
      expect(
        (await page(await w.product(a, 'İşaretsiz', { offersSamples: false }))).offersSamples,
      ).toBe(false);
      expect((await page(await w.product(a, 'Set', { isBundle: true }))).offersSamples).toBe(false);
      await t.prisma.vendorProfile.update({
        where: { id: b.id },
        data: { contactPrefs: { inquiry: false } },
      });
      expect((await page(floor)).offersSamples).toBe(false);
      await t.prisma.vendorProfile.update({ where: { id: b.id }, data: { contactPrefs: {} } });
      setFlag(false);
      expect((await page(sofa)).offersSamples).toBe(false);
    });

    it('is set by the vendor, needs the flag to be turned on, and asks for no new review', async () => {
      const { categoryId } = await t.prisma.product.findUniqueOrThrow({
        where: { id: lamp },
        select: { categoryId: true },
      });
      const input = {
        name: `Form ürünü ${w.stamp}`,
        categoryId,
        price: 10,
        width: 1,
        depth: 1,
        height: 1,
        anchorType: 'FLOOR',
      };
      const products = () =>
        t.http().get(`${API}/vendor/products`).set(bearer(a.token)).expect(200);
      const patch = (id: string, body: Record<string, unknown>) =>
        t.http().patch(`${API}/vendor/products/${id}`).set(bearer(a.token)).send(body);
      const create = (body: Record<string, unknown>) =>
        t.http().post(`${API}/vendor/products`).set(bearer(a.token)).send(body);

      expect((await products()).body.features).toEqual({ sampleRequests: true });
      const plain = (await create(input).expect(201)).body;
      expect(plain.offersSamples).toBe(false);
      const marked = (
        await create({ ...input, name: `${input.name} 2`, offersSamples: true }).expect(201)
      ).body;
      expect(marked.offersSamples).toBe(true);
      const version = async () =>
        (await t.prisma.product.findUniqueOrThrow({ where: { id: plain.id } })).contentVersion;
      const before = await version();
      expect((await patch(plain.id, { offersSamples: true }).expect(200)).body.offersSamples).toBe(
        true,
      );
      expect(await version()).toBe(before);

      setFlag(false);
      expect((await products()).body.features).toEqual({ sampleRequests: false });
      const other = (await create({ ...input, name: `${input.name} 3` }).expect(201)).body;
      expect((await patch(other.id, { offersSamples: true }).expect(422)).body.code).toBe(
        'FEATURE_DISABLED',
      );
      await create({ ...input, name: `${input.name} 4`, offersSamples: true }).expect(422);
      await patch(marked.id, { offersSamples: true, price: 12 }).expect(200); // already on: not a change
      expect(
        (await patch(marked.id, { offersSamples: false }).expect(200)).body.offersSamples,
      ).toBe(false);
    });
  });

  describe('the counter: calendar months in Istanbul', () => {
    const meter = async (v: SampleVendor, now: string) => {
      const { metrics } = await t.app
        .get(VendorInboxService)
        .overview(v.id, 'all', undefined, undefined, new Date(now));
      return [
        metrics.samplesThisMonth,
        metrics.samplesThisMonthCancelled,
        metrics.samplesLastMonth,
        metrics.samplesTotal,
      ];
    };
    const event = (v: SampleVendor, at: string, outcome: string | null = null) =>
      t.prisma.vendorSampleEvent.create({
        data: {
          vendorId: v.id,
          itemId: randomUUID(),
          professional: false,
          createdAt: new Date(at),
          outcome: outcome as never,
        },
      });

    // Istanbul is UTC+3 all year: a month starts at 21:00 UTC of the day before.
    it('on both sides of midnight on 1 December', async () => {
      const v = await w.vendor(`Aralık ${w.stamp}`);
      await event(v, '2026-10-31T20:59:59.999Z'); // October, the last instant
      await event(v, '2026-10-31T21:00:00.000Z'); // November, the first instant
      await event(v, '2026-11-30T20:59:59.999Z', 'CANCELLED'); // November, the last instant
      await event(v, '2026-11-30T21:00:00.000Z', 'CANCELLED'); // December, the first instant
      await event(v, '2026-12-05T10:00:00.000Z', 'SENT');
      expect(await meter(v, '2026-11-30T20:59:59.999Z')).toEqual([2, 1, 1, 5]);
      expect(await meter(v, '2026-11-30T21:00:00.000Z')).toEqual([2, 1, 2, 5]);
      expect(await meter(v, '2026-12-31T20:59:59.999Z')).toEqual([2, 1, 2, 5]);
      expect(await meter(v, '2026-12-31T21:00:00.000Z')).toEqual([0, 0, 2, 5]);
    });

    it('on both sides of midnight on 1 March, after a short February', async () => {
      const v = await w.vendor(`Mart ${w.stamp}`);
      await event(v, '2027-01-28T21:00:00.000Z'); // 29 January
      await event(v, '2027-01-31T20:59:59.999Z'); // January, the last instant
      await event(v, '2027-01-31T21:00:00.000Z'); // February, the first instant
      await event(v, '2027-02-28T20:59:59.999Z'); // February, the last instant
      await event(v, '2027-02-28T21:00:00.000Z', 'CANCELLED'); // March, the first instant
      expect(await meter(v, '2027-02-28T21:00:00.000Z')).toEqual([1, 1, 2, 5]);
      expect(await meter(v, '2027-03-31T20:59:59.999Z')).toEqual([1, 1, 2, 5]);
      expect(await meter(v, '2027-02-28T20:59:59.999Z')).toEqual([2, 0, 2, 5]);
    });
  });

  it('the database itself keeps a closed part and its outcome together', async () => {
    const d = await w.designer();
    const sent = await w.send(d, await w.project(d), [{ productId: rug }]);
    const id = sent.parts[0]!.id;
    await expect(
      t.prisma.sampleRequestPart.update({ where: { id }, data: { closedAt: new Date() } }),
    ).rejects.toThrow();
    await expect(
      t.prisma.sampleRequestPart.update({ where: { id }, data: { outcome: 'SENT' } }),
    ).rejects.toThrow();
  });
});
