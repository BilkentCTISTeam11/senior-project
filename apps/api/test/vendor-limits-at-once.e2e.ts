import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MailService } from '../src/mail/mail.service';
import { StorageService } from '../src/storage/storage.service';
import { adminToken, bearer, createTestApp, loginAs, registerVendor, type TestApp, unique } from './helpers/app';

/**
 * GENEL-13 (docs/tasks/GENEL-13-vendor-limits-at-once.md): the vendor limits that were checked first and written later hold for
 * requests sent at the same moment, and no lock is held while a photo is stored or an e-mail is sent.
 */
describe('vendor limits under simultaneous requests', () => {
  let t: TestApp;
  let admin: string;
  let a: { id: string; token: string };
  let b: { id: string; token: string };
  let categoryId: string;
  let photo: Buffer;
  const api = '/api/v1/vendor';
  const stamp = unique('atonce');
  const emails: string[] = [];
  const planCode = `vendor_two_models_${stamp}`;

  const newVendor = async (label: string) => {
    const v = await registerVendor(t, `Aynı Anda ${label} ${stamp}`);
    emails.push(v.email);
    const { id } = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: v.email } }, select: { id: true } });
    await t.http().post(`/api/v1/admin/vendors/${id}/approve`).set(bearer(admin)).send({}).expect(201);
    return { id, token: await loginAs(t, v.email, v.password) };
  };
  const statuses = (all: { status: number }[]) => all.map((r) => r.status).sort();

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    a = await newVendor('A');
    b = await newVendor('B');
    categoryId = (await t.prisma.category.create({ data: { name: `Aynı Anda ${stamp}`, slug: stamp, depth: 0 } })).id;
    photo = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#b8afa4' } }).jpeg().toBuffer();
  });

  afterAll(async () => {
    if (!t) return;
    try {
      await t.prisma.product.deleteMany({ where: { vendorId: { in: [a?.id, b?.id].filter(Boolean) } } });
      await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
      await t.prisma.category.deleteMany({ where: { slug: stamp } });
      await t.prisma.planDefinition.deleteMany({ where: { code: planCode } });
    } finally {
      await t.close();
    }
  });

  /** True when another transaction holds the store's row lock at this moment. */
  const vendorLocked = (vendorId: string) =>
    t.prisma.$transaction((tx) => tx.$queryRaw`SELECT id FROM vendor_profiles WHERE id = ${vendorId} FOR NO KEY UPDATE NOWAIT`).then(
      () => false,
      () => true,
    );

  describe('monthly model requests', () => {
    let seq = 0;
    const products = async (count: number): Promise<string[]> => {
      const ids: string[] = [];
      for (let i = 0; i < count; i++) {
        const n = ++seq;
        const row = await t.prisma.product.create({
          data: { vendorId: a.id, categoryId, name: `Model ${n} ${stamp}`, slug: `${stamp}-m${n}`, price: 10, width: 1, height: 1, depth: 1 },
        });
        ids.push(row.id);
      }
      return ids;
    };
    const request = async (productId: string) =>
      t.http().post(`${api}/model-requests`).set(bearer(a.token)).field('productId', productId).attach('photos', photo, '1.jpg').attach('photos', photo, '2.jpg');
    const storedFor = async (ids: string[]) =>
      (await Promise.all(ids.map((id) => t.app.get(StorageService).listKeys(`products/${id}/model-requests/`)))).flat().sort();
    const keysOf = (rows: { photos: unknown }[]) => rows.flatMap((r) => (r.photos as { key: string }[]).map((p) => p.key)).sort();

    it('one left in the month: two products at once open one request, and the refused one leaves no photo behind', async () => {
      for (let round = 0; round < 3; round++) {
        await t.prisma.modelRequest.deleteMany({ where: { vendorId: a.id } });
        const ids = await products(2);
        const both = await Promise.all(ids.map(request));
        expect(statuses(both), `round ${round}`).toEqual([201, 403]);
        expect(both.find((r) => r.status === 403)!.body).toEqual({
          statusCode: 403,
          code: 'QUOTA_EXCEEDED',
          message: 'Your plan has no model requests left this month.',
          details: { action: 'model.request', used: 1, limit: 1 },
        });
        const rows = await t.prisma.modelRequest.findMany({ where: { vendorId: a.id } });
        expect(rows).toHaveLength(1);
        expect(await storedFor(ids)).toEqual(keysOf(rows));
      }
    });

    it('the same product sent several times at once opens one request', async () => {
      await t.prisma.modelRequest.deleteMany({ where: { vendorId: a.id } });
      const plan = await t.prisma.planDefinition.create({ data: { code: planCode, audience: 'VENDOR', name: 'two', isPublic: false, modelQuota: 5 } });
      const { planId } = await t.prisma.vendorProfile.findUniqueOrThrow({ where: { id: a.id }, select: { planId: true } });
      await t.prisma.vendorProfile.update({ where: { id: a.id }, data: { planId: plan.id } });
      const [id] = await products(1);
      const all = await Promise.all([request(id!), request(id!), request(id!)]);
      await t.prisma.vendorProfile.update({ where: { id: a.id }, data: { planId } });
      expect(statuses(all)).toEqual([201, 409, 409]);
      expect(all.filter((r) => r.status === 409).map((r) => r.body.code)).toEqual(['REQUEST_OPEN', 'REQUEST_OPEN']);
      expect(await t.prisma.modelRequest.count({ where: { productId: id! } })).toBe(1);
    });

    it('stores the photos without holding the lock of the store', async () => {
      await t.prisma.modelRequest.deleteMany({ where: { vendorId: a.id } });
      const [id] = await products(1);
      const storage = t.app.get(StorageService);
      const put = storage.put.bind(storage);
      const locked: boolean[] = [];
      const spy = vi.spyOn(storage, 'put').mockImplementation(async (...args) => {
        locked.push(await vendorLocked(a.id));
        return put(...args);
      });
      try {
        expect((await request(id!)).status).toBe(201);
      } finally {
        spy.mockRestore();
      }
      expect(locked).toEqual([false, false]);
    });
  });

  describe('the last store location', () => {
    const add = async (name: string) =>
      (await t.prisma.storeLocation.create({ data: { vendorId: a.id, name, address: 'Moda Cad. 2', city: 'İstanbul', latitude: 40.98, longitude: 29.03 } })).id;
    const remove = async (id: string) => t.http().delete(`${api}/locations/${id}`).set(bearer(a.token));
    const left = () => t.prisma.storeLocation.findMany({ where: { vendorId: a.id }, select: { id: true } });
    const exactly = async (count: number) => {
      await t.prisma.storeLocation.deleteMany({ where: { vendorId: a.id } });
      const ids: string[] = [];
      for (let i = 0; i < count; i++) ids.push(await add(`Şube ${i}`));
      return ids;
    };

    it('removing every location at once leaves one', async () => {
      for (const count of [2, 2, 2, 2, 2, 4]) {
        const ids = await exactly(count);
        const all = await Promise.all(ids.map(remove));
        expect(statuses(all)).toEqual([...Array(count - 1).fill(204), 400]);
        expect(all.find((r) => r.status === 400)!.body).toEqual({
          statusCode: 400,
          code: 'LAST_LOCATION',
          message: 'A vendor must keep at least one store location.',
        });
        expect(await left()).toHaveLength(1);
      }
    });

    it('the same location removed twice at once is gone and the other one stays, without a server error', async () => {
      for (let round = 0; round < 5; round++) {
        const [first, second] = await exactly(2);
        const both = await Promise.all([remove(first!), remove(first!)]);
        expect(both.filter((r) => r.status !== 204 && r.status !== 404)).toEqual([]);
        expect(await left()).toEqual([{ id: second }]);
      }
    });
  });

  describe('invitations to one e-mail address', () => {
    const invite = async (token: string, email: string) => t.http().post(`${api}/team/invites`).set(bearer(token)).send({ name: 'Emre Aydın', email });
    const open = (email: string) => t.prisma.vendorInvite.count({ where: { email, status: 'PENDING' } });

    it.each([
      ['one store', () => [a, a, a]],
      ['two stores', () => [a, b]],
    ])('%s at once: one invitation and one e-mail', async (_label, senders) => {
      for (let round = 0; round < 5; round++) {
        const email = `${unique('davet')}@test.local`;
        // Written differently, still one address.
        const all = await Promise.all(senders().map((v, i) => invite(v.token, i ? email.toUpperCase() : email)));
        expect(statuses(all), `round ${round}`).toEqual([201, ...Array(all.length - 1).fill(409)]);
        for (const refused of all.filter((r) => r.status === 409))
          expect(refused.body).toEqual({ statusCode: 409, code: 'INVITE_PENDING', message: 'This e-mail already has a pending invitation.' });
        expect(await open(email)).toBe(1);
        expect(t.mail.sent.filter((m) => m.to === email)).toHaveLength(1);
      }
    });

    it('invitations to different addresses at once all go out', async () => {
      const addresses = [1, 2, 3].map((n) => `${unique(`davet${n}`)}@test.local`);
      expect(statuses(await Promise.all(addresses.map((e) => invite(a.token, e))))).toEqual([201, 201, 201]);
    });

    it('sends the e-mail after the invitation is committed', async () => {
      const mail = t.app.get(MailService);
      const send = mail.sendVendorInvite.bind(mail);
      const email = `${unique('davet')}@test.local`;
      const committed: number[] = [];
      const spy = vi.spyOn(mail, 'sendVendorInvite').mockImplementation(async (...args) => {
        committed.push(await open(email)); // read on another connection
        return send(...args);
      });
      try {
        expect((await invite(a.token, email)).status).toBe(201);
      } finally {
        spy.mockRestore();
      }
      expect(committed).toEqual([1]);
    });
  });

  it('one appeal draft for one decision, however many first saves arrive at once', async () => {
    const c = await newVendor('C');
    for (let round = 0; round < 5; round++) {
      await t.prisma.vendorAppeal.deleteMany({ where: { vendorId: c.id } });
      await t.prisma.vendorProfile.update({ where: { id: c.id }, data: { status: 'REJECTED', decidedAt: new Date(Date.now() - 60_000) } });
      const save = async (message: string) => t.http().put(`${api}/appeal`).set(bearer(c.token)).send({ message });
      const all = await Promise.all([save('Birinci metin'), save('İkinci metin'), save('Üçüncü metin')]);
      expect(statuses(all), `round ${round}`).toEqual([200, 200, 200]);
      expect(new Set(all.map((r) => r.body.id)).size).toBe(1);
      expect(await t.prisma.vendorAppeal.count({ where: { vendorId: c.id } })).toBe(1);
    }
  });
});
