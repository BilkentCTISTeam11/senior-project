import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { type AddressInfo } from 'node:net';
import sharp from 'sharp';
import { Logger } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppConfigService } from '../src/config/app-config.service';
import * as rules from '../src/projects/external-product.rules';
import { ExternalProductsService, MAX_EXTERNAL_PRODUCTS } from '../src/projects/external-products.service';
import { presentationPrefix } from '../src/projects/presentation.views';
import { StorageService } from '../src/storage/storage.service';
import { AccountDeletionService } from '../src/users/account-deletion.service';
import { adminToken, assignPlan, bearer, createTestApp, loginAs, registerUser, registerVendor, type TestApp } from './helpers/app';

// Registers several accounts; the registration throttle is not what this suite tests.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

/**
 * PRO-V1-8 part 1 (docs/tasks/pro/PRO-V1-8-external-products.md): the off-platform products of a project and the admin report of
 * their suppliers. Acceptance 2 (ClickUp z8tj1j61x2, v1-8): the report counts suppliers.
 */
describe('external products of a project (PRO-V1-8)', () => {
  let t: TestApp;
  let storage: StorageService;
  let admin: string;
  let flag = true;
  const api = '/api/v1';
  const users: string[] = [];
  // Letters only: a run of digits in a supplier name reads as a phone number. The first letter keeps the report's order fixed.
  const stamp = 'a' + [...randomUUID().replace(/-/g, '')].slice(0, 10).map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');

  type User = Awaited<ReturnType<typeof registerUser>> & { id: string };
  type Product = {
    id: string; name: string; kind: string; anchor: string; width: number; depth: number; height: number; price: number | null;
    supplierName: string | null; link: string | null; linkHost: string | null; photoUrl: string | null; createdAt: string; updatedAt: string;
  };
  async function user(planCode = 'user_pro_monthly'): Promise<User> {
    const u = await registerUser(t, { name: 'Tasarımcı Test' });
    if (planCode) await assignPlan(t, u.accessToken, planCode);
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    users.push(row.id);
    return { ...u, id: row.id };
  }
  const as = (u: User) => bearer(u.accessToken);
  const project = async (u: User, name = 'Çankaya daire') =>
    (await t.http().post(`${api}/projects`).set(as(u)).send({ name }).expect(201)).body as { id: string; features?: { externalProducts: boolean } };
  const base = (projectId: string) => `${api}/projects/${projectId}/external-products`;
  const sofa = { name: 'Kadife koltuk', kind: 'GENERAL', anchor: 'FLOOR', width: 2.1, depth: 0.95, height: 0.8 };
  const create = (u: User, projectId: string, body: Record<string, unknown> = {}) => t.http().post(base(projectId)).set(as(u)).send({ ...sofa, ...body });
  const list = async (u: User, projectId: string) => (await t.http().get(base(projectId)).set(as(u)).expect(200)).body as Product[];
  const upload = (u: User, projectId: string, id: string, body: Buffer, contentType = 'image/png') =>
    t.http().put(`${base(projectId)}/${id}/photo`).set(as(u)).attach('photo', body, { filename: 'p.png', contentType });
  /** An upload whose file has begun and does not go on; `answer` is what the client reads meanwhile. */
  const begin = (u: User, projectId: string, id: string) => {
    const req = http.request({
      host: '127.0.0.1', port: ((t.app.getHttpServer() as http.Server).address() as AddressInfo).port, path: `${base(projectId)}/${id}/photo`, method: 'PUT', agent: false,
      headers: { ...as(u), 'content-type': 'multipart/form-data; boundary=b' },
    });
    const answer = new Promise<[number | undefined, string]>((resolve) => {
      req.on('error', () => undefined).on('response', (res) => {
        let text = '';
        res.on('data', (c: Buffer) => { text += c.toString(); }).on('end', () => resolve([res.statusCode, (JSON.parse(text) as { code: string }).code]));
      });
    });
    req.write('--b\r\nContent-Disposition: form-data; name="photo"; filename="a.png"\r\n\r\nabc');
    return { req, answer };
  };
  const keyOf = (url: string) => url.slice(storage.publicUrlFor('').length);
  const image = (width = 1600, height = 800) => sharp({ create: { width, height, channels: 3, background: '#a08060' } });

  beforeAll(async () => {
    t = await createTestApp();
    storage = t.app.get(StorageService);
    admin = await adminToken(t);
    const config = t.app.get(AppConfigService);
    const real = config.get.bind(config);
    vi.spyOn(config, 'get').mockImplementation(((key: Parameters<typeof real>[0]) => (key === 'EXTERNAL_PRODUCTS_ENABLED' ? flag : real(key))) as typeof config.get);
  });
  beforeEach(() => {
    flag = true;
  });
  afterAll(async () => {
    if (!t) return;
    await t.prisma.user.deleteMany({ where: { id: { in: users } } });
    await t.close();
  });

  it('adds, lists, edits and deletes a product; the link and the supplier can be cleared', async () => {
    const u = await user();
    const p = await project(u);
    expect(p.features).toMatchObject({ externalProducts: true });
    expect(await list(u, p.id)).toEqual([]);
    const made = (
      await create(u, p.id, { name: '  Kadife   koltuk ', width: 2.10049, price: 45_999.9, supplierName: 'İKEA', link: 'https://www.ikea.example/koltuk?r=1' }).expect(201)
    ).body as Product;
    expect(made).toEqual({
      id: expect.any(String), name: 'Kadife koltuk', kind: 'GENERAL', anchor: 'FLOOR', width: 2.1, depth: 0.95, height: 0.8, price: 45_999.9,
      supplierName: 'İKEA', link: 'https://www.ikea.example/koltuk?r=1', linkHost: 'ikea.example', photoUrl: null,
      createdAt: expect.any(String), updatedAt: expect.any(String),
    });
    const second = (await create(u, p.id, { name: 'Halı', kind: 'RUG', height: 0.01 }).expect(201)).body as Product;
    expect(second).toMatchObject({ price: null, supplierName: null, link: null, linkHost: null });
    expect((await list(u, p.id)).map((x) => x.id)).toEqual([second.id, made.id]); // newest first

    const edited = (await t.http().patch(`${base(p.id)}/${made.id}`).set(as(u)).send({ width: 1.9, price: null, supplierName: '', link: '' }).expect(200)).body as Product;
    expect(edited).toMatchObject({ name: 'Kadife koltuk', width: 1.9, price: null, supplierName: null, link: null, linkHost: null });
    expect(await t.prisma.externalProduct.findUniqueOrThrow({ where: { id: made.id } })).toMatchObject({ supplierKey: null, linkHost: null });

    await t.http().delete(`${base(p.id)}/${made.id}`).set(as(u)).expect(204);
    await t.http().delete(`${base(p.id)}/${made.id}`).set(as(u)).expect(404);
    expect((await list(u, p.id)).map((x) => x.id)).toEqual([second.id]);
  });

  it('refuses bad input with 400 and stores nothing', async () => {
    const u = await user();
    const p = await project(u);
    const bad: Record<string, unknown>[] = [
      { name: '' }, { name: 'x'.repeat(161) }, { name: 'a\u0000b' }, { kind: 'LAMP' }, { anchor: 'SURFACE' }, { kind: 'RUG', anchor: 'WALL' },
      { width: 0.009 }, { width: 10.01 }, { depth: 'geniş' }, { height: 6.01 }, { width: null }, { price: -1 }, { price: 1.005 }, { price: 100_000_001 }, { price: 1e-7 }, { price: 1e300 },
      { supplierName: 'x' }, { supplierName: 'x'.repeat(121) }, { supplierName: 'ab\u0007cd' }, { name: '❤️'.repeat(160) }, { supplierName: '❤️'.repeat(120) }, { projectId: randomUUID() }, { photoUrl: 'https://x.example/a.png' },
    ];
    for (const body of bad) expect((await create(u, p.id, body)).status, JSON.stringify(body)).toBe(400);
    for (const link of ['javascript:alert(1)', 'ikea.example/x', 'https://a:b@ikea.example/', 'http://localhost/', 'https://www./', `https://${'a.'.repeat(140)}example/`])
      expect((await create(u, p.id, { link }).expect(400)).body).toMatchObject({ code: 'LINK_INVALID', details: { field: 'link' } });
    for (const supplierName of ['ayse@example.test', '0555 000 00 01'])
      expect((await create(u, p.id, { supplierName }).expect(400)).body).toMatchObject({ code: 'SUPPLIER_NAME_PERSONAL', details: { field: 'supplierName' } });
    expect((await create(u, p.id, { supplierName: '!!!' }).expect(400)).body).toMatchObject({ code: 'SUPPLIER_NAME_INVALID' });
    expect(await list(u, p.id)).toEqual([]);

    // A name pasted from a web shop: the invisible characters go, the rest is kept; the length limit counts characters.
    const pasted = (await create(u, p.id, { name: 'Kadi\u00ADfe\u200B koltuk', supplierName: 'Ör\u00ADnek Mobilya' }).expect(201)).body as Product;
    expect(pasted).toMatchObject({ name: 'Kadife koltuk', supplierName: 'Örnek Mobilya' });
    await create(u, p.id, { name: '😀'.repeat(160) }).expect(201);

    // An edit is judged by the row it would leave behind.
    const lamp = (await create(u, p.id, { anchor: 'WALL' }).expect(201)).body as Product;
    await t.http().patch(`${base(p.id)}/${lamp.id}`).set(as(u)).send({ kind: 'RUG' }).expect(400);
    await t.http().patch(`${base(p.id)}/${lamp.id}`).set(as(u)).send({}).expect(400);
    await t.http().patch(`${base(p.id)}/${lamp.id}`).set(as(u)).send({ name: null }).expect(400);
    await t.http().patch(`${base(p.id)}/${lamp.id}`).set(as(u)).send({ kind: 'RUG', anchor: 'FLOOR' }).expect(200);
  });

  it('another user, a vendor and a visitor reach nothing; foreign and unknown ids answer the same 404', async () => {
    const [owner, stranger] = [await user(), await user()];
    const mine = await project(owner);
    const theirs = await project(stranger);
    const item = (await create(owner, mine.id, { supplierName: 'Gizli Kaynak' }).expect(201)).body as Product;
    const photo = await image(20, 20).png().toBuffer();
    // The owner's own product, asked for through the owner's other project.
    const other = await project(owner, 'Diğer proje');
    await t.http().patch(`${base(other.id)}/${item.id}`).set(as(owner)).send({ name: 'X' }).expect(404);
    await t.http().delete(`${base(other.id)}/${item.id}`).set(as(owner)).expect(404);
    await upload(owner, other.id, item.id, photo).expect(404);
    await t.http().delete(`${base(other.id)}/${item.id}/photo`).set(as(owner)).expect(404);
    // A foreign project; my own project with a foreign product; an unknown project.
    for (const [projectId, id] of [[mine.id, item.id], [theirs.id, item.id], [randomUUID(), item.id]] as const) {
      const answers = [
        await t.http().patch(`${base(projectId)}/${id}`).set(as(stranger)).send({ name: 'X' }),
        await t.http().delete(`${base(projectId)}/${id}`).set(as(stranger)),
        await upload(stranger, projectId, id, photo),
        await t.http().delete(`${base(projectId)}/${id}/photo`).set(as(stranger)),
      ];
      for (const res of answers) {
        expect([res.status, res.body.code]).toEqual([404, 'NOT_FOUND']);
        expect(JSON.stringify(res.body)).not.toContain('Gizli');
      }
    }
    for (const id of [mine.id, randomUUID()]) {
      expect((await t.http().get(base(id)).set(as(stranger)).expect(404)).body).toMatchObject({ code: 'NOT_FOUND', message: 'Project not found.' });
      expect((await create(stranger, id).expect(404)).body).toMatchObject({ code: 'NOT_FOUND', message: 'Project not found.' });
    }
    expect(await storage.listKeys(presentationPrefix(stranger.id))).toEqual([]);
    expect(await list(owner, mine.id)).toMatchObject([{ id: item.id, name: 'Kadife koltuk', photoUrl: null }]);
    await t.http().get(base(mine.id)).expect(401);
    const vendor = await registerVendor(t);
    users.push((await t.prisma.user.findUniqueOrThrow({ where: { email: vendor.email } })).id);
    await t.http().get(base(mine.id)).set(bearer(vendor.accessToken)).expect(403);
  });

  it('Pro gate on create only; the limit per project', async () => {
    const u = await user();
    const p = await project(u);
    const kept = (await create(u, p.id).expect(201)).body as Product;
    await assignPlan(t, u.accessToken, 'user_free');
    expect((await create(u, p.id).expect(403)).body).toMatchObject({ code: 'FEATURE_NOT_IN_PLAN' });
    expect(await list(u, p.id)).toHaveLength(1);
    await t.http().patch(`${base(p.id)}/${kept.id}`).set(as(u)).send({ name: 'Yeni ad' }).expect(200);
    // The photo is a part of the product: it can be set, changed and removed too.
    const photo = await image(50, 50).png().toBuffer();
    const first = (await upload(u, p.id, kept.id, photo).expect(200)).body as Product;
    const second = (await upload(u, p.id, kept.id, photo).expect(200)).body as Product;
    expect(second.photoUrl).not.toBe(first.photoUrl);
    await t.http().delete(`${base(p.id)}/${kept.id}/photo`).set(as(u)).expect(204);
    await assignPlan(t, u.accessToken, 'user_pro_monthly');
    await t.prisma.externalProduct.createMany({ data: Array.from({ length: MAX_EXTERNAL_PRODUCTS - 1 }, (_, i) => ({ projectId: p.id, name: `n${i}`, width: 1, depth: 1, height: 1 })) });
    expect((await create(u, p.id).expect(409)).body).toMatchObject({ code: 'EXTERNAL_PRODUCT_LIMIT' });
    await t.http().delete(`${base(p.id)}/${kept.id}`).set(as(u)).expect(204);
    // One place left: of several creates at once exactly one gets it.
    const answers = await Promise.all([1, 2, 3, 4, 5].map(() => create(u, p.id)));
    expect(answers.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
    expect(await t.prisma.externalProduct.count({ where: { projectId: p.id } })).toBe(MAX_EXTERNAL_PRODUCTS);
  });

  it('flag off: create, edit and photo upload are refused; reading and deleting still work', async () => {
    const u = await user();
    const p = await project(u);
    const photo = await image(40, 40).png().toBuffer();
    const a = (await create(u, p.id).expect(201)).body as Product;
    const withPhoto = (await upload(u, p.id, a.id, photo).expect(200)).body as Product;
    flag = false;
    const refused = [await create(u, p.id), await t.http().patch(`${base(p.id)}/${a.id}`).set(as(u)).send({ name: 'X' }), await upload(u, p.id, a.id, photo)];
    for (const res of refused) expect([res.status, res.body.code, res.body.details]).toEqual([422, 'FEATURE_DISABLED', { feature: 'EXTERNAL_PRODUCTS_ENABLED' }]);
    expect((await t.http().get(`${api}/projects/${p.id}`).set(as(u)).expect(200)).body.features).toMatchObject({ externalProducts: false });
    expect(await list(u, p.id)).toEqual([withPhoto]);
    await t.http().delete(`${base(p.id)}/${a.id}/photo`).set(as(u)).expect(204);
    expect(await storage.exists(keyOf(withPhoto.photoUrl!))).toBe(false);
    await t.http().delete(`${base(p.id)}/${a.id}`).set(as(u)).expect(204);
    expect(await list(u, p.id)).toEqual([]);
  });

  describe('photo', () => {
    it('is stored as a small WebP without metadata; a new one replaces the old object; removing it is idempotent', async () => {
      const u = await user();
      const p = await project(u);
      const item = (await create(u, p.id).expect(201)).body as Product;
      const source = await image().withExif({ IFD0: { Artist: 'Ayse Yilmaz' } }).jpeg().toBuffer();
      const first = (await upload(u, p.id, item.id, source, 'application/octet-stream').expect(200)).body as Product; // the content decides
      const key = keyOf(first.photoUrl!);
      expect(key.startsWith(presentationPrefix(u.id, p.id))).toBe(true);
      expect(first.photoUrl).not.toContain(item.id);
      expect(first.photoUrl).not.toContain(p.id);
      const stored = Buffer.from(await (await fetch(first.photoUrl!)).arrayBuffer()); // public, as the project page loads it
      const meta = await sharp(stored).metadata();
      expect([meta.format, meta.width, meta.height, meta.exif]).toEqual(['webp', 1200, 600, undefined]);
      expect(stored.includes('Yilmaz')).toBe(false);

      const second = (await upload(u, p.id, item.id, await image(300, 300).webp().toBuffer()).expect(200)).body as Product;
      expect(second.photoUrl).not.toBe(first.photoUrl);
      expect(await storage.exists(key)).toBe(false);
      await t.http().delete(`${base(p.id)}/${item.id}/photo`).set(as(u)).expect(204);
      await t.http().delete(`${base(p.id)}/${item.id}/photo`).set(as(u)).expect(204);
      expect(await storage.listKeys(presentationPrefix(u.id, p.id))).toEqual([]);
      expect(await list(u, p.id)).toMatchObject([{ photoUrl: null }]);
    });

    it('an SVG or GIF sent as image/png, a pixel bomb, a large or a missing file are refused; the old photo stays', async () => {
      const u = await user();
      const p = await project(u);
      const item = (await create(u, p.id).expect(201)).body as Product;
      const kept = (await upload(u, p.id, item.id, await image(50, 50).png().toBuffer()).expect(200)).body as Product;
      const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>');
      const bomb = await sharp({ create: { width: 7000, height: 6000, channels: 3, background: '#fff' }, limitInputPixels: false }).png({ compressionLevel: 9 }).toBuffer();
      for (const file of [svg, await image(20, 20).gif().toBuffer(), bomb, Buffer.from('not an image')])
        expect((await upload(u, p.id, item.id, file).expect(400)).body).toMatchObject({ code: 'INVALID_IMAGE' });
      expect((await t.http().put(`${base(p.id)}/${item.id}/photo`).set(as(u)).expect(400)).body).toMatchObject({ code: 'INVALID_IMAGE' });
      const interlaced = await image(4000, 2600).png({ progressive: true }).toBuffer();
      expect((await upload(u, p.id, item.id, interlaced).expect(400)).body).toMatchObject({ code: 'PHOTO_TOO_COMPLEX' });
      const withField = t.http().put(`${base(p.id)}/${item.id}/photo`).set(as(u)).field('name', 'x').attach('photo', await image(20, 20).png().toBuffer(), { filename: 'p.png', contentType: 'image/png' });
      await withField.expect(400);
      await upload(u, p.id, item.id, Buffer.alloc(10 * 1024 * 1024 + 1)).expect(413);
      expect(await list(u, p.id)).toMatchObject([{ photoUrl: kept.photoUrl }]);
      expect(await storage.listKeys(presentationPrefix(u.id, p.id))).toEqual([keyOf(kept.photoUrl!)]);
    });

    it('is refused before the file is read when the user may not set it', async () => {
      const [u, stranger] = [await user(), await user()];
      const [p, other] = [await project(u), await project(u, 'Diğer')];
      const item = (await create(u, p.id).expect(201)).body as Product;
      const refused = async (who: User, projectId: string, id: string) => {
        const { req, answer } = begin(who, projectId, id);
        const read = await answer;
        req.destroy();
        return read;
      };
      expect((await refused({ ...u, accessToken: 'x' }, p.id, item.id))[0]).toBe(401);
      expect(await refused(stranger, p.id, item.id)).toEqual([404, 'NOT_FOUND']);
      expect(await refused(u, other.id, item.id)).toEqual([404, 'NOT_FOUND']);
      expect(await refused(u, p.id, randomUUID())).toEqual([404, 'NOT_FOUND']);
      for (const [projectId, id] of [[p.id, 'x'], ['x', item.id]] as const) expect((await refused(u, projectId, id))[0]).toBe(400);
      flag = false;
      expect(await refused(u, p.id, item.id)).toEqual([422, 'FEATURE_DISABLED']);
    });

    it('two uploads of a user may be in progress; dropped and refused ones free their places and are no error in the log', async () => {
      const u = await user();
      const p = await project(u);
      const item = (await create(u, p.id).expect(201)).body as Product;
      const photo = await image(50, 50).png().toBuffer();
      const checked = vi.spyOn(t.app.get(ExternalProductsService), 'assertMaySetPhoto');
      const logged = vi.spyOn(Logger.prototype, 'error');
      const open = [1, 2].map(() => begin(u, p.id, item.id));
      await vi.waitFor(() => expect(checked).toHaveBeenCalledTimes(2), 10_000);
      await Promise.all(checked.mock.results.map((r) => r.value as Promise<void>));
      const third = begin(u, p.id, item.id);
      expect(await third.answer).toEqual([429, 'PHOTO_BUSY']);
      for (const { req } of [...open, third]) req.destroy();
      await vi.waitFor(async () => { await upload(u, p.id, item.id, photo).expect(200); }, 10_000);
      for (let i = 0; i < 3; i++) await upload(u, p.id, item.id, Buffer.from('x')).expect(400);
      await upload(u, p.id, item.id, photo).expect(200);
      expect(await storage.listKeys(presentationPrefix(u.id, p.id))).toHaveLength(1);
      expect(logged).not.toHaveBeenCalled();
      checked.mockRestore();
      logged.mockRestore();
    });

    it('a delete that races an upload leaves no object behind', async () => {
      const u = await user();
      const p = await project(u);
      const item = (await create(u, p.id).expect(201)).body as Product;
      const put = storage.put.bind(storage);
      let stored = '';
      const spy = vi.spyOn(storage, 'put').mockImplementationOnce(async (key, ...rest) => {
        const url = await put(key, ...rest);
        stored = key;
        await t.http().delete(`${base(p.id)}/${item.id}`).set(as(u)).expect(204);
        return url;
      });
      await upload(u, p.id, item.id, await image(50, 50).png().toBuffer()).expect(404);
      spy.mockRestore();
      expect(stored).not.toBe('');
      expect(await storage.exists(stored)).toBe(false);
      expect(await list(u, p.id)).toEqual([]);
    });

    it('a project deleted before or after the object is stored leaves no object behind', async () => {
      const u = await user();
      const photo = await image(50, 50).png().toBuffer();
      const put = storage.put.bind(storage);
      for (const deleteFirst of [true, false]) {
        const p = await project(u);
        const item = (await create(u, p.id).expect(201)).body as Product;
        const removeProject = () => t.http().delete(`${api}/projects/${p.id}`).set(as(u)).expect(204);
        const spy = vi.spyOn(storage, 'put').mockImplementationOnce(async (...args) => {
          if (deleteFirst) await removeProject();
          const url = await put(...args);
          if (!deleteFirst) await removeProject();
          return url;
        });
        await upload(u, p.id, item.id, photo).expect(404);
        expect(spy).toHaveBeenCalledTimes(1);
        spy.mockRestore();
        expect(await storage.listKeys(presentationPrefix(u.id, p.id))).toEqual([]);
      }
    });

    it('answers 429 PHOTO_BUSY when too many photos wait, without an error in the log, and the product stays as it was', async () => {
      const u = await user();
      const p = await project(u);
      const item = (await create(u, p.id).expect(201)).body as Product;
      const logged = vi.spyOn(Logger.prototype, 'error');
      const spy = vi.spyOn(rules.photoQueue, 'run').mockRejectedValueOnce(new rules.PhotoQueueFullError());
      const res = await upload(u, p.id, item.id, await image(50, 50).png().toBuffer()).expect(429);
      spy.mockRestore();
      expect(logged).not.toHaveBeenCalled();
      logged.mockRestore();
      expect(res.body).toMatchObject({ code: 'PHOTO_BUSY' });
      expect(await list(u, p.id)).toMatchObject([{ photoUrl: null }]);
      await upload(u, p.id, item.id, await image(50, 50).png().toBuffer()).expect(200);
    });

    it('a photo that lands between the last two steps of an account deletion is removed too', async () => {
      const u = await user();
      const deletion = t.app.get(AccountDeletionService) as unknown as { mail: { sendAccountDeleted: (...a: unknown[]) => Promise<void> } };
      const send = deletion.mail.sendAccountDeleted.bind(deletion.mail);
      let key = '';
      // The farewell mail is sent after the content step and before the account is closed: a request still in flight can commit here.
      const spy = vi.spyOn(deletion.mail, 'sendAccountDeleted').mockImplementationOnce(async (...args) => {
        const p = await project(u, 'Geç kalan');
        const item = (await create(u, p.id).expect(201)).body as Product;
        key = keyOf(((await upload(u, p.id, item.id, await image(50, 50).png().toBuffer()).expect(200)).body as Product).photoUrl!);
        await send(...args);
      });
      await t.http().post(`${api}/users/me/delete`).set(as(u)).send({ password: u.password }).expect(202);
      spy.mockRestore();
      expect(key).not.toBe('');
      expect(await storage.exists(key)).toBe(false);
      expect(await t.prisma.project.count({ where: { userId: u.id } })).toBe(0);
      expect((await t.prisma.accountDeletion.findUniqueOrThrow({ where: { userId: u.id } })).dataPurgedAt).not.toBeNull();
    });

    it('parallel uploads: at most two of one user are in line, and exactly the object the row points to is kept', async () => {
      const u = await user();
      const p = await project(u);
      const item = (await create(u, p.id).expect(201)).body as Product;
      const photo = await image(50, 50).png().toBuffer();
      const answers = await Promise.all([1, 2, 3, 4].map(() => upload(u, p.id, item.id, photo)));
      expect(answers.filter((r) => r.status === 200).length).toBeGreaterThanOrEqual(2);
      for (const r of answers.filter((x) => x.status !== 200)) expect([r.status, (r.body as { code: string }).code]).toEqual([429, 'PHOTO_BUSY']);
      const [row] = await list(u, p.id);
      expect(await storage.listKeys(presentationPrefix(u.id, p.id))).toEqual([keyOf(row!.photoUrl!)]);
    });

    it('deleting the product, the project and the account removes the files', async () => {
      const u = await user();
      const photo = await image(50, 50).png().toBuffer();
      const [a, b, c] = [await project(u, 'A'), await project(u, 'B'), await project(u, 'C')];
      const add = async (projectId: string) => {
        const item = (await create(u, projectId).expect(201)).body as Product;
        await upload(u, projectId, item.id, photo).expect(200);
        return item.id;
      };
      const inA = await add(a.id);
      await add(b.id);
      await add(c.id);
      expect(await storage.listKeys(presentationPrefix(u.id))).toHaveLength(3);
      await t.http().delete(`${base(a.id)}/${inA}`).set(as(u)).expect(204);
      expect(await storage.listKeys(presentationPrefix(u.id, a.id))).toEqual([]);
      await t.http().delete(`${api}/projects/${b.id}`).set(as(u)).expect(204);
      expect(await storage.listKeys(presentationPrefix(u.id, b.id))).toEqual([]);
      expect(await t.prisma.externalProduct.count({ where: { projectId: b.id } })).toBe(0);
      await t.http().post(`${api}/users/me/delete`).set(as(u)).send({ password: u.password }).expect(202);
      expect(await storage.listKeys(presentationPrefix(u.id))).toEqual([]);
      expect(await t.prisma.externalProduct.count({ where: { projectId: c.id } })).toBe(0);
    });
  });

  it('the client’s link shows nothing of the off-platform products', async () => {
    const u = await user();
    const p = await project(u);
    await create(u, p.id, { name: 'Gizli koltuk', supplierName: 'Gizli Kaynak', link: 'https://gizli.example/x' }).expect(201);
    const share = (await t.http().post(`${api}/projects/${p.id}/shares`).set(as(u)).send({}).expect(201)).body as { token: string };
    const view = (await t.http().get(`${api}/public/project-shares/${share.token}`).expect(200)).body as Record<string, unknown>;
    expect(JSON.stringify(view).toLowerCase()).not.toContain('gizli');
    expect(Object.keys(view).sort()).toEqual(['designerName', 'homes', 'name', 'presentation', 'status', 'updatedAt']);
  });

  describe('admin report', () => {
    type Report = { items: { supplierName: string; host: string | null; projectCount: number }[]; total: number; minProjects: number; hiddenSuppliers: number };
    const report = async () => {
      const res = await t.http().get(`${api}/admin/external-suppliers?limit=200`).set(bearer(admin)).expect(200);
      return res.body as Report;
    };
    const mine = (r: Report) => r.items.filter((i) => i.supplierName.toLowerCase().includes(stamp));

    it('acceptance: counts projects per supplier, hides single-project suppliers, breaks ties the same way every time', async () => {
      const before = await report();
      const [u, v] = [await user(), await user()];
      const [p1, p2, p3] = [await project(u, 'P1'), await project(u, 'P2'), await project(v, 'P3')];
      const add = (owner: User, projectId: string, supplierName: string, link?: string) => create(owner, projectId, { supplierName, ...(link ? { link } : {}) }).expect(201);
      // One supplier, three spellings, three projects; two products in one project count once.
      await add(u, p1.id, `${stamp} Mobilya`, 'https://www.magaza.example/1');
      await add(u, p1.id, `${stamp} Mobilya`, 'https://pazar.example/1');
      await add(u, p2.id, `${stamp.toUpperCase()} MOBİLYA A.Ş.`, 'https://magaza.example/2');
      await add(v, p3.id, `${stamp} Mobilya`);
      // A tie of two spellings: the first in code-point order wins. Two sites of one project each: neither is named.
      await add(u, p1.id, `${stamp} hali`, 'https://ikinci.example/');
      await add(v, p3.id, `${stamp} Hali`, 'https://ilk.example/');
      // Two sites that two projects used: the first in code-point order wins.
      for (const [owner, id] of [[u, p1.id], [v, p3.id]] as const)
        for (const host of ['d', 'c']) await add(owner, id, `${stamp} Lamba`, `https://${host}.example/`);
      // A site that reads as a phone number is never shown.
      await add(u, p1.id, `${stamp} Saksi`, 'https://0555-000-00-01.example/');
      await add(v, p3.id, `${stamp} Saksi`, 'https://0555-000-00-01.example/');
      // No link at all, and two suppliers of one project only.
      await add(u, p1.id, `${stamp} Perde`);
      await add(u, p2.id, `${stamp} Perde`);
      await add(u, p1.id, `=HYPERLINK("https://kotu.example","${stamp}")`);
      await add(v, p3.id, `=HYPERLINK("https://kotu.example","${stamp}")`);
      await add(u, p1.id, `${stamp} Tekil`);
      await add(u, p1.id, `${stamp} Tekil`);
      await add(v, p3.id, `${stamp} Yalnız`);

      const after = await report();
      expect(after.minProjects).toBe(2);
      expect(after.hiddenSuppliers - before.hiddenSuppliers).toBe(2);
      expect(after.total - before.total).toBe(6);
      expect(mine(after)).toEqual([
        { supplierName: `${stamp} Mobilya`, host: 'magaza.example', projectCount: 3 },
        { supplierName: `${stamp} Hali`, host: null, projectCount: 2 },
        { supplierName: `${stamp} Lamba`, host: 'c.example', projectCount: 2 },
        { supplierName: `${stamp} Perde`, host: null, projectCount: 2 },
        { supplierName: `${stamp} Saksi`, host: null, projectCount: 2 },
        { supplierName: `=HYPERLINK("https://kotu.example","${stamp}")`, host: null, projectCount: 2 },
      ]);
      const raw = JSON.stringify(after);
      for (const secret of [u.id, v.id, u.email, p1.id, 'P1', 'Tasarımcı Test', 'Kadife', 'magaza.example/1', 'Tekil', 'Yalnız', 'ilk.example', 'ikinci.example', 'pazar.example', '0555']) expect(raw).not.toContain(secret);

      const csv = await t.http().get(`${api}/admin/external-suppliers/export.csv`).set(bearer(admin)).expect(200);
      expect(csv.headers['content-type']).toContain('text/csv');
      const lines = csv.text.split('\r\n');
      expect(lines[0]).toBe('\uFEFFTedarikçi,Site,Proje sayısı');
      expect(lines).toContain(`${stamp} Mobilya,magaza.example,3`);
      expect(lines).toContain(`"'=HYPERLINK(""https://kotu.example"",""${stamp}"")",,2`);
      expect(csv.text).not.toContain('Tekil');

      // Deleting a project lowers the counts; one supplier drops below the threshold. The two spellings left now tie (one project each).
      await t.http().delete(`${api}/projects/${p3.id}`).set(as(v)).expect(204);
      expect(mine(await report()).map((i) => [i.supplierName, i.projectCount])).toEqual([[`${stamp.toUpperCase()} MOBİLYA A.Ş.`, 2], [`${stamp} Perde`, 2]]);
    });

    it('is for admins only; pages; the console learns whether the feature is on', async () => {
      const u = await user();
      for (const path of ['external-suppliers', 'external-suppliers/export.csv']) {
        await t.http().get(`${api}/admin/${path}`).expect(401);
        await t.http().get(`${api}/admin/${path}`).set(as(u)).expect(403);
      }
      // An admin role without the vendors area; the CSV in the phone app.
      const moderator = await user();
      await t.prisma.user.update({ where: { id: moderator.id }, data: { role: 'ADMIN' } });
      await t.prisma.adminMember.create({ data: { userId: moderator.id, role: 'MODERATOR', status: 'ACTIVE' } });
      const moderatorToken = await loginAs(t, moderator.email, moderator.password);
      await t.http().get(`${api}/admin/me`).set(bearer(moderatorToken)).expect(200);
      for (const path of ['external-suppliers', 'external-suppliers/export.csv']) await t.http().get(`${api}/admin/${path}`).set(bearer(moderatorToken)).expect(403);
      await t.http().get(`${api}/admin/external-suppliers`).set({ ...bearer(admin), 'x-renoda-surface': 'admin' }).expect(200);
      await t.http().get(`${api}/admin/external-suppliers/export.csv`).set({ ...bearer(admin), 'x-renoda-surface': 'app' }).expect(403);
      const page = (await t.http().get(`${api}/admin/external-suppliers?limit=1`).set(bearer(admin)).expect(200)).body as Report & { limit: number; hasMore: boolean };
      expect(page.items.length).toBeLessThanOrEqual(1);
      expect(page.hasMore).toBe(page.total > 1);
      expect((await t.http().get(`${api}/admin/me`).set(bearer(admin)).expect(200)).body).toMatchObject({ externalProductsEnabled: true });
      flag = false;
      expect((await t.http().get(`${api}/admin/me`).set(bearer(admin)).expect(200)).body).not.toHaveProperty('externalProductsEnabled');
      await t.http().get(`${api}/admin/external-suppliers`).set(bearer(admin)).expect(200);
    });
  });
});
