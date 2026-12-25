import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { type AddressInfo } from 'node:net';
import { Logger } from '@nestjs/common';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppConfigService } from '../src/config/app-config.service';
import { photoQueue } from '../src/projects/image-step';
import { MAX_BOARD_ITEMS, MAX_BOARD_PHOTOS, MoodboardService } from '../src/projects/moodboard.service';
import { PendingFileDeletionsService } from '../src/projects/pending-file-deletions.service';
import { presentationPrefix } from '../src/projects/presentation.views';
import { StorageService } from '../src/storage/storage.service';
import { assignPlan, bearer, createTestApp, type TestApp } from './helpers/app';
import { API, type Designer, SampleWorld, type SampleVendor } from './helpers/samples';

// Registers several accounts; the registration throttle is not what this suite tests.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
  process.env.EXTERNAL_PRODUCTS_ENABLED = 'true';
});

/** PRO-V1-24 PR 1 (docs/tasks/pro/PRO-V1-24-moodboard.md sections 4 to 6 and 11): the board of a project, on the real database and storage. */
describe('moodboard of a project (PRO-V1-24)', () => {
  let t: TestApp;
  let w: SampleWorld;
  let vendor: SampleVendor;
  let storage: StorageService;
  let files: PendingFileDeletionsService;
  let png: Buffer;
  let sofa = '';
  let cream = '';
  let soldOut = '';
  let floor = '';
  let flag = true;

  interface Tile {
    id: string; kind: string; clientVisible: boolean; text: string | null; productId: string | null; productName: string | null; variantId: string | null; variantName: string | null;
    externalProduct: { id: string; name: string; photoUrl: string | null } | null; colorHex: string | null; photo: { url: string; width: number; height: number } | null;
  }
  interface Place { u: Designer; projectId: string }
  const as = (u: Designer) => bearer(u.token);
  const base = (projectId: string) => `${API}/projects/${projectId}/moodboard`;
  const setup = async (u?: Designer): Promise<Place> => {
    const owner = u ?? (await w.designer());
    return { u: owner, projectId: await w.project(owner) };
  };
  const add = (s: Place, body: Record<string, unknown>) => t.http().post(`${base(s.projectId)}/items`).set(as(s.u)).send(body);
  const added = async (s: Place, body: Record<string, unknown>) => (await add(s, body).expect(201)).body as Tile;
  const edit = (s: Place, id: string, body: Record<string, unknown>) => t.http().patch(`${base(s.projectId)}/items/${id}`).set(as(s.u)).send(body);
  const remove = (s: Place, id: string) => t.http().delete(`${base(s.projectId)}/items/${id}`).set(as(s.u));
  const order = (s: Place, ids: unknown) => t.http().put(`${base(s.projectId)}/order`).set(as(s.u)).send({ ids });
  const board = async (s: Place) => ((await t.http().get(base(s.projectId)).set(as(s.u)).expect(200)).body as { items: Tile[] }).items;
  const upload = (s: Place, text?: string, file: Buffer | null = png) => {
    let req = t.http().post(`${base(s.projectId)}/photos`).set(as(s.u));
    if (text !== undefined) req = req.field('text', text);
    return file ? req.attach('photo', file, { filename: 'müşteri.png', contentType: 'image/png' }) : req;
  };
  const uploaded = async (s: Place, text?: string) => (await upload(s, text).expect(201)).body as Tile;
  const external = async (s: Place, name = 'Pirinç sehpa') =>
    ((await t.http().post(`${API}/projects/${s.projectId}/external-products`).set(as(s.u)).send({ name, width: 1, depth: 1, height: 0.4, supplierName: 'Gizli Kaynak', link: 'https://gizli.example/x', price: 4321 }).expect(201)).body as { id: string }).id;
  const inStorage = async (u: Designer) => (await storage.listKeys(presentationPrefix(u.id))).sort();
  const records = async (u: Designer) => t.prisma.pendingFileDeletion.count({ where: { target: { startsWith: presentationPrefix(u.id) } } });
  const job = () => files.finish(new Date(Date.now() + 2 * 3_600_000));
  const keyOf = (url: string) => url.slice(storage.publicUrlFor('').length);
  const code = (res: { status: number; body: unknown }) => [res.status, (res.body as { code?: string }).code];
  const colour = { kind: 'COLOR', colorHex: '#A08060' };

  beforeAll(async () => {
    t = await createTestApp();
    storage = t.app.get(StorageService);
    files = t.app.get(PendingFileDeletionsService);
    w = new SampleWorld(t);
    await w.start(1);
    vendor = w.vendors[0]!;
    sofa = await w.product(vendor, 'Keten koltuk');
    cream = await w.variant(sofa, 'Krem');
    soldOut = await w.variant(sofa, 'Eski renk', false);
    floor = await w.surface(vendor, 'Meşe parke');
    png = await sharp({ create: { width: 3200, height: 1600, channels: 3, background: '#a08060' } }).withExif({ IFD0: { Artist: 'Ayse Yilmaz' } }).png().toBuffer();
  });
  beforeEach(() => {
    flag = true;
    const config = t.app.get(AppConfigService);
    const real = config.get.bind(config);
    vi.spyOn(config, 'get').mockImplementation(((key: Parameters<typeof real>[0]) => (key === 'MOODBOARD_ENABLED' ? flag : real(key))) as typeof config.get);
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    if (!t) return;
    await w.stop();
    await t.close();
  });

  it('holds every kind of tile in the order they were added; a note starts hidden, the others visible', async () => {
    const s = await setup();
    expect(await board(s)).toEqual([]);
    const e = await external(s);
    const none = { text: null, productId: null, productName: null, variantId: null, variantName: null, externalProduct: null, colorHex: null, photo: null };
    const tiles = [
      await added(s, { kind: 'PRODUCT', productId: sofa, variantId: cream }),
      await added(s, { kind: 'PRODUCT', productId: floor }),
      await added(s, { kind: 'EXTERNAL', externalProductId: e }),
      await uploaded(s, '  Doku   örneği '),
      await added(s, { ...colour, text: 'Kum' }),
      await added(s, { kind: 'NOTE', text: 'Sıcak ışık\r\nahşap ' }),
    ];
    expect(tiles).toEqual([
      { ...none, id: expect.any(String), kind: 'PRODUCT', clientVisible: true, productId: sofa, productName: `Keten koltuk ${w.stamp}`, variantId: cream, variantName: 'Krem' },
      { ...none, id: expect.any(String), kind: 'PRODUCT', clientVisible: true, productId: floor, productName: `Meşe parke ${w.stamp}` },
      { ...none, id: expect.any(String), kind: 'EXTERNAL', clientVisible: true, externalProduct: { id: e, name: 'Pirinç sehpa', photoUrl: null } },
      { ...none, id: expect.any(String), kind: 'PHOTO', clientVisible: true, text: 'Doku örneği', photo: { url: expect.any(String), width: 1600, height: 800 } },
      { ...none, id: expect.any(String), kind: 'COLOR', clientVisible: true, text: 'Kum', colorHex: '#a08060' },
      { ...none, id: expect.any(String), kind: 'NOTE', clientVisible: false, text: 'Sıcak ışık\nahşap' },
    ]);
    expect(await board(s)).toEqual(tiles);
    expect((await t.http().get(`${API}/projects/${s.projectId}`).set(as(s.u)).expect(200)).body.features).toMatchObject({ moodboard: true });
  });

  it('edits what a kind has, and refuses the rest', async () => {
    const s = await setup();
    const [product, note, tint] = [await added(s, { kind: 'PRODUCT', productId: sofa }), await added(s, { kind: 'NOTE', text: 'a' }), await added(s, { ...colour, text: 'Kum' })];
    expect((await edit(s, product.id, { variantId: cream, clientVisible: false }).expect(200)).body).toMatchObject({ variantId: cream, variantName: 'Krem', clientVisible: false });
    expect((await edit(s, product.id, { variantId: null }).expect(200)).body).toMatchObject({ variantId: null, variantName: null, clientVisible: false });
    expect((await edit(s, note.id, { text: 'b\nc', clientVisible: true }).expect(200)).body).toMatchObject({ text: 'b\nc', clientVisible: true });
    expect((await edit(s, tint.id, { colorHex: '#FFFFFF', text: null }).expect(200)).body).toMatchObject({ colorHex: '#ffffff', text: null });
    const before = await board(s);
    const bad: [string, Record<string, unknown>][] = [
      [note.id, {}], [note.id, { text: null }], [note.id, { text: '  ' }], [note.id, { text: 'x'.repeat(501) }], [note.id, { colorHex: '#ffffff' }], [note.id, { variantId: null }],
      [note.id, { clientVisible: 'false' }], [note.id, { clientVisible: null }], [note.id, { sortOrder: 1 }], [note.id, { kind: 'COLOR' }],
      [tint.id, { colorHex: 'red' }], [tint.id, { colorHex: '#fff' }], [tint.id, { colorHex: null }], [tint.id, { text: 'x'.repeat(61) }],
      [product.id, { text: 'x' }], [product.id, { variantId: 'x' }], [product.id, { productId: floor }],
    ];
    for (const [id, body] of bad) expect(code(await edit(s, id, body)), JSON.stringify(body)).toEqual([400, 'VALIDATION_FAILED']);
    for (const variantId of [soldOut, randomUUID()]) expect(code(await edit(s, product.id, { variantId }))).toEqual([422, 'MOODBOARD_PRODUCT_INVALID']);
    expect(await board(s)).toEqual(before);
  });

  it('refuses a tile that is not of its kind, and one body for every product that cannot be added', async () => {
    const [s, stranger] = [await setup(), await setup()];
    const own = await setup(s.u);
    const bad: Record<string, unknown>[] = [
      {}, { kind: 'PHOTO' }, { kind: 'PHOTO', text: 'x' }, { kind: 'SOFA' }, { kind: 'PRODUCT' }, { kind: 'PRODUCT', productId: sofa, text: 'x' }, { kind: 'PRODUCT', productId: 'x' }, { kind: 'EXTERNAL' },
      { kind: 'EXTERNAL', productId: sofa }, { kind: 'COLOR' }, { kind: 'COLOR', colorHex: 'a08060' }, { kind: 'NOTE' }, { kind: 'NOTE', text: 'x', colorHex: '#ffffff' }, { kind: 'NOTE', text: 'a\u0000' },
      { kind: 'NOTE', text: 5 }, { ...colour, variantId: cream }, { ...colour, photoKey: 'x' },
    ];
    for (const body of bad) expect(code(await add(s, body)), JSON.stringify(body)).toEqual([400, 'VALIDATION_FAILED']);
    const down = await w.product(vendor, 'Kaldırılan', { takenDownAt: new Date() });
    const draft = await w.product(vendor, 'Taslak', { status: 'DRAFT' });
    const deleted = await w.product(vendor, 'Silinen', { deletedAt: new Date() });
    const refused: Record<string, unknown>[] = [
      ...[randomUUID(), down, draft, deleted].map((productId) => ({ kind: 'PRODUCT', productId })),
      ...[soldOut, randomUUID()].map((variantId) => ({ kind: 'PRODUCT', productId: sofa, variantId })),
      { kind: 'PRODUCT', productId: floor, variantId: cream },
      ...[randomUUID(), await external(own), await external(stranger)].map((externalProductId) => ({ kind: 'EXTERNAL', externalProductId })),
    ];
    const bodies = new Set<string>();
    for (const body of refused) {
      const res = await add(s, body);
      expect(code(res), JSON.stringify(body)).toEqual([422, 'MOODBOARD_PRODUCT_INVALID']);
      bodies.add(JSON.stringify(res.body));
    }
    expect(bodies.size).toBe(1);
    expect(await board(s)).toEqual([]);
  });

  it('another designer, a vendor, a guest and the client link get nothing; foreign ids answer as unknown ones', async () => {
    const [s, stranger] = [await setup(), await setup()];
    const own = await setup(s.u); // the owner's other project
    const secret = `Gizli not ${randomUUID()}`;
    const [note, photo] = [await added(s, { kind: 'NOTE', text: secret }), await uploaded(s, secret)];
    await edit(s, note.id, { clientVisible: true }).expect(200); // even a tile that a concept may show later
    const before = await board(s);
    const calls = (u: { token: string } | null, projectId: string, id: string) => {
      const me = (req: ReturnType<ReturnType<TestApp['http']>['get']>) => (u ? req.set(bearer(u.token)) : req);
      return [
        me(t.http().get(base(projectId))),
        me(t.http().post(`${base(projectId)}/items`)).send(colour),
        me(t.http().post(`${base(projectId)}/photos`)).attach('photo', png, 'a.png'),
        me(t.http().patch(`${base(projectId)}/items/${id}`)).send({ text: 'x' }),
        me(t.http().put(`${base(projectId)}/order`)).send({ ids: [id] }),
        me(t.http().delete(`${base(projectId)}/items/${id}`)),
      ];
    };
    const answers = async (...args: Parameters<typeof calls>) => {
      const all: { status: number; body: unknown }[] = [];
      for (const req of calls(...args)) all.push(await req);
      expect(JSON.stringify(all.map((r) => r.body))).not.toContain('Gizli not');
      return all.map((r) => [r.status, r.body]);
    };
    const run = vi.spyOn(photoQueue, 'run');
    const foreign = await answers(stranger.u, s.projectId, note.id);
    expect(foreign.map(([status]) => status)).toEqual(Array(6).fill(404));
    expect(await answers(stranger.u, randomUUID(), randomUUID())).toEqual(foreign);
    expect(run).not.toHaveBeenCalled(); // refused before the picture is read
    // A foreign tile, and the owner's own one, through another project: the same answers as for an unknown tile.
    for (const place of [stranger, own])
      for (const id of [note.id, randomUUID()]) {
        expect(code(await edit(place, id, { text: 'x' }))).toEqual([404, 'NOT_FOUND']);
        expect(code(await remove(place, id))).toEqual([404, 'NOT_FOUND']);
        expect(code(await order(place, [id]))).toEqual([409, 'MOODBOARD_CHANGED']);
      }
    expect((await answers(vendor, s.projectId, note.id)).map(([status]) => status)).toEqual(Array(6).fill(403));
    expect((await answers(null, s.projectId, note.id)).map(([status]) => status)).toEqual(Array(6).fill(401));
    const share = (await t.http().post(`${API}/projects/${s.projectId}/shares`).set(as(s.u)).send({}).expect(201)).body as { token: string };
    const seen = JSON.stringify((await t.http().get(`${API}/public/project-shares/${share.token}`).expect(200)).body);
    for (const own of [secret, note.id, photo.photo!.url, 'moodboard']) expect(seen).not.toContain(own);
    expect(await board(s)).toEqual(before);
    expect([await board(own), await board(stranger), await inStorage(stranger.u)]).toEqual([[], [], []]);
    for (const id of ['x', '../x']) expect((await t.http().get(`${API}/projects/${encodeURIComponent(id)}/moodboard`).set(as(s.u))).status).toBe(400);
  });

  it('a new order names every tile once; anything else changes nothing', async () => {
    const s = await setup();
    const [a, b, c] = [await added(s, colour), await added(s, colour), await uploaded(s)];
    const moved = (await order(s, [c.id, a.id, b.id]).expect(200)).body as { items: Tile[] };
    expect(moved.items.map((x) => x.id)).toEqual([c.id, a.id, b.id]);
    // The same body as a read: the page puts it into its cache.
    expect((await t.http().get(base(s.projectId)).set(as(s.u)).expect(200)).body).toEqual(moved);
    for (const ids of [[], [a.id, b.id], [a.id, b.id, c.id, randomUUID()], [a.id, b.id, b.id], [a.id, a.id, b.id, c.id]]) expect(code(await order(s, ids))).toEqual([409, 'MOODBOARD_CHANGED']);
    for (const ids of [undefined, 'x', ['x'], Array.from({ length: MAX_BOARD_ITEMS + 1 }, () => randomUUID())]) expect(code(await order(s, ids))).toEqual([400, 'VALIDATION_FAILED']);
    await remove(s, a.id).expect(204);
    const d = await added(s, colour); // still the last one
    expect((await board(s)).map((x) => x.id)).toEqual([c.id, b.id, d.id]);
  });

  it('Pro gate on adding only; the flag stops everything but reading and deleting', async () => {
    const s = await setup();
    const [note, tint] = [await added(s, { kind: 'NOTE', text: 'a' }), await added(s, colour)];
    await assignPlan(t, s.u.token, 'user_free');
    const run = vi.spyOn(photoQueue, 'run');
    for (const res of [await add(s, colour), await upload(s)]) expect(code(res)).toEqual([403, 'FEATURE_NOT_IN_PLAN']);
    await edit(s, note.id, { text: 'b' }).expect(200);
    await order(s, [tint.id, note.id]).expect(200);
    await assignPlan(t, s.u.token, 'user_pro_monthly');
    flag = false;
    for (const res of [await add(s, colour), await upload(s), await edit(s, note.id, { text: 'c' }), await order(s, [note.id, tint.id])]) {
      expect(code(res)).toEqual([422, 'FEATURE_DISABLED']);
      expect((res.body as { details: unknown }).details).toEqual({ feature: 'MOODBOARD_ENABLED' });
    }
    expect(run).not.toHaveBeenCalled();
    expect((await t.http().get(`${API}/projects/${s.projectId}`).set(as(s.u)).expect(200)).body.features).toMatchObject({ moodboard: false });
    expect((await board(s)).map((x) => [x.id, x.text])).toEqual([[tint.id, null], [note.id, 'b']]);
    await remove(s, note.id).expect(204);
    expect(await board(s)).toHaveLength(1);
  });

  it('limits: 60 tiles, 30 of them pictures, also with several requests at once and before the body of a picture is read', async () => {
    const s = await setup();
    const row = { projectId: s.projectId, clientVisible: true };
    await t.prisma.moodboardItem.createMany({ data: Array.from({ length: MAX_BOARD_PHOTOS - 1 }, (_, i) => ({ ...row, kind: 'PHOTO' as const, sortOrder: i, photoKey: `x/${i}`, photoWidth: 1, photoHeight: 1 })) });
    const pictures = await Promise.all([upload(s), upload(s)]);
    expect(pictures.map(code).sort()).toEqual([[201, undefined], [409, 'MOODBOARD_PHOTO_LIMIT']]);
    expect(await inStorage(s.u)).toHaveLength(1);
    const run = vi.spyOn(photoQueue, 'run');
    expect(code(await upload(s, undefined, Buffer.alloc(11 * 1024 * 1024)))).toEqual([409, 'MOODBOARD_PHOTO_LIMIT']); // not 413
    await t.prisma.moodboardItem.createMany({ data: Array.from({ length: MAX_BOARD_ITEMS - MAX_BOARD_PHOTOS - 1 }, (_, i) => ({ ...row, kind: 'COLOR' as const, sortOrder: 100 + i, colorHex: '#ffffff' })) });
    const tiles = await Promise.all([1, 2, 3].map(() => add(s, colour)));
    expect(tiles.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(code(await add(s, colour))).toEqual([409, 'MOODBOARD_LIMIT']);
    expect(code(await upload(s))).toEqual([409, 'MOODBOARD_LIMIT']);
    expect(run).not.toHaveBeenCalled();
    expect(await board(s)).toHaveLength(MAX_BOARD_ITEMS);
  });

  it('a product that is gone leaves its name; an off-platform product takes its tile along and shows its present name', async () => {
    const s = await setup();
    const short = await w.product(vendor, 'Geçici sandalye');
    const variant = await w.variant(short, 'Mavi');
    const tile = await added(s, { kind: 'PRODUCT', productId: short, variantId: variant });
    await t.prisma.product.delete({ where: { id: short } });
    expect(await board(s)).toEqual([{ ...tile, productId: null }]);
    expect(code(await edit(s, tile.id, { variantId: null }))).toEqual([422, 'MOODBOARD_PRODUCT_INVALID']);
    await edit(s, tile.id, { clientVisible: false }).expect(200);
    const e = await external(s);
    await added(s, { kind: 'EXTERNAL', externalProductId: e });
    const products = `${API}/projects/${s.projectId}/external-products/${e}`;
    await t.http().patch(products).set(as(s.u)).send({ name: 'Yeni ad' }).expect(200);
    const photo = (await t.http().put(`${products}/photo`).set(as(s.u)).attach('photo', png, 'a.png').expect(200)).body as { photoUrl: string };
    const [, shown] = await board(s);
    expect(shown!.externalProduct).toEqual({ id: e, name: 'Yeni ad', photoUrl: photo.photoUrl });
    expect(JSON.stringify(shown)).not.toMatch(/Gizli Kaynak|gizli\.example|4321/);
    await t.http().delete(products).set(as(s.u)).expect(204);
    expect(await board(s)).toHaveLength(1);
  });

  it('the database holds the rules of each kind', async () => {
    const s = await setup();
    const row = { projectId: s.projectId, sortOrder: 0, clientVisible: true };
    const bad = [
      { kind: 'PRODUCT' }, { kind: 'PRODUCT', productName: 'x', variantId: 'v' }, { kind: 'PRODUCT', productName: 'x', text: 'x' }, { kind: 'PRODUCT', productName: 'x', colorHex: '#ffffff' },
      { kind: 'EXTERNAL' }, { kind: 'EXTERNAL', productName: 'x' }, { kind: 'PHOTO' }, { kind: 'PHOTO', photoKey: 'x' }, { kind: 'PHOTO', photoKey: 'x', photoWidth: 1, photoHeight: 0 },
      { kind: 'PHOTO', photoKey: 'x', photoWidth: 1, photoHeight: 1, text: 'x'.repeat(121) }, { kind: 'COLOR' }, { kind: 'COLOR', colorHex: '#FFFFFF' }, { kind: 'COLOR', colorHex: '#ffffff', text: '' },
      { kind: 'COLOR', colorHex: '#ffffff', photoKey: 'x', photoWidth: 1, photoHeight: 1 }, { kind: 'NOTE' }, { kind: 'NOTE', text: '' }, { kind: 'NOTE', text: 'x'.repeat(501) }, { kind: 'NOTE', text: 'x', productId: sofa },
    ] as const;
    for (const data of bad) await expect(t.prisma.moodboardItem.create({ data: { ...row, ...data } }), JSON.stringify(data)).rejects.toThrow(/moodboard_items_\w+_check/);
    await t.prisma.moodboardItem.create({ data: { ...row, kind: 'PRODUCT', productName: 'x', variantId: 'v', variantName: 'y' } });
  });

  it('a presentation may have no design set, and is read as before', async () => {
    const s = await setup();
    const snapshot = { v: 1, currency: 'TRY', total: 0, homeName: '', setName: '', renders: [], plans: [], rooms: [] };
    await t.prisma.projectPresentation.create({ data: { projectId: s.projectId, version: 1, homeDesignId: null, title: 'Konsept', snapshot, createdById: s.u.id } });
    const share = (await t.http().post(`${API}/projects/${s.projectId}/shares`).set(as(s.u)).send({}).expect(201)).body as { token: string };
    for (const path of [`/projects/${s.projectId}`, `/projects/${s.projectId}/presentations`, `/projects/${s.projectId}/presentations/1`, '/projects']) await t.http().get(`${API}${path}`).set(as(s.u)).expect(200);
    expect((await t.http().get(`${API}/public/project-shares/${share.token}`).expect(200)).body.presentation).toMatchObject({ version: 1, title: 'Konsept', rooms: [] });
  });

  describe('pictures', () => {
    it('are stored as one WebP without metadata, under an address without an id, and go with their tile', async () => {
      const s = await setup();
      const tile = await uploaded(s);
      const key = keyOf(tile.photo!.url);
      expect(key).toMatch(/\/moodboard\/[0-9a-f-]{36}\.webp$/);
      expect(key.startsWith(presentationPrefix(s.u.id, s.projectId))).toBe(true);
      for (const id of [tile.id, s.projectId, s.u.id]) expect(key).not.toContain(id);
      const answer = await fetch(tile.photo!.url);
      expect([answer.headers.get('content-type'), answer.headers.get('cache-control')]).toEqual(['image/webp', 'public, max-age=86400']);
      const stored = Buffer.from(await answer.arrayBuffer());
      const meta = await sharp(stored).metadata();
      expect([meta.format, meta.width, meta.height, meta.exif]).toEqual(['webp', 1600, 800, undefined]);
      expect(stored.includes('Yilmaz')).toBe(false);
      await remove(s, tile.id).expect(204);
      await remove(s, tile.id).expect(404);
      expect([await board(s), await inStorage(s.u), await records(s.u)]).toEqual([[], [], 0]);
    });

    it('a file that is no JPEG, PNG or WebP by content, too large, missing or with a wrong form is refused and nothing is stored', async () => {
      const s = await setup();
      const plain = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#fff' } });
      const refused: [Buffer | null, number, string][] = [
        [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>'), 400, 'INVALID_IMAGE'], [await plain(20, 20).gif().toBuffer(), 400, 'INVALID_IMAGE'], [null, 400, 'INVALID_IMAGE'],
        [await plain(4000, 2600).png({ progressive: true }).toBuffer(), 400, 'PHOTO_TOO_COMPLEX'], [Buffer.alloc(10 * 1024 * 1024 + 1), 413, 'PAYLOAD_TOO_LARGE'],
      ];
      for (const [file, status, name] of refused) expect(code(await upload(s, 'x', file))).toEqual([status, name]);
      expect(code(await upload(s, 'x'.repeat(121)))).toEqual([400, 'VALIDATION_FAILED']);
      expect((await upload(s).field('kind', 'NOTE')).status).toBe(400);
      expect((await upload(s).attach('photo', png, 'b.png')).status).toBe(400);
      expect([await board(s), await inStorage(s.u)]).toEqual([[], []]);
      for (const file of [await plain(30, 20).jpeg().toBuffer(), await plain(30, 20).webp().toBuffer()]) expect((await upload(s, ' ', file).expect(201)).body).toMatchObject({ text: null, photo: { width: 30, height: 20 } });
    });

    it('two uploads of a user may be in progress; dropped ones free their places and are no error in the log', async () => {
      const s = await setup();
      const checked = vi.spyOn(t.app.get(MoodboardService), 'assertMayAddPhoto');
      const logged = vi.spyOn(Logger.prototype, 'error');
      const open = [1, 2].map(() => {
        const req = http.request({
          host: '127.0.0.1', port: ((t.app.getHttpServer() as http.Server).address() as AddressInfo).port, path: `${base(s.projectId)}/photos`, method: 'POST', agent: false,
          headers: { ...as(s.u), 'content-type': 'multipart/form-data; boundary=b' },
        });
        req.on('error', () => undefined);
        req.write('--b\r\nContent-Disposition: form-data; name="photo"; filename="a.png"\r\n\r\nabc');
        return req;
      });
      await vi.waitFor(() => expect(checked).toHaveBeenCalledTimes(2), 10_000);
      await Promise.all(checked.mock.results.map((r) => r.value as Promise<void>));
      expect(code(await upload(s))).toEqual([429, 'PHOTO_BUSY']);
      for (const req of open) req.destroy();
      await vi.waitFor(async () => { await upload(s).expect(201); }, 10_000);
      expect(code(await upload(s, undefined, Buffer.from('x')))).toEqual([400, 'INVALID_IMAGE']);
      expect(await board(s)).toHaveLength(1);
      expect(logged).not.toHaveBeenCalled();
    });

    it('PHOTO_BUSY while the image line has no place for this user', async () => {
      const s = await setup();
      let open!: () => void;
      const wait = new Promise<void>((r) => { open = r; });
      const busy = [1, 2].map(() => photoQueue.run(s.u.id, () => wait));
      expect(code(await upload(s))).toEqual([429, 'PHOTO_BUSY']);
      open();
      await Promise.all(busy);
      await uploaded(s);
    });

    it('a write or a delete that fails, and a project deleted meanwhile, leave no file after the job', async () => {
      const s = await setup();
      const put = storage.put.bind(storage);
      vi.spyOn(storage, 'put').mockImplementationOnce(async (...args) => { await put(...args); throw new Error('timed out'); });
      await upload(s).expect(500);
      expect([await board(s), await inStorage(s.u)]).toEqual([[], []]);
      const tile = await uploaded(s);
      vi.spyOn(storage, 'deleteStrict').mockRejectedValueOnce(new Error('asset bucket down'));
      await remove(s, tile.id).expect(204);
      expect(await inStorage(s.u)).toEqual([keyOf(tile.photo!.url)]);
      await job();
      expect([await inStorage(s.u), await records(s.u)]).toEqual([[], 0]);
      vi.spyOn(storage, 'put').mockImplementationOnce(async (...args) => {
        await t.http().delete(`${API}/projects/${s.projectId}`).set(as(s.u)).expect(204);
        return put(...args);
      });
      await upload(s).expect(404);
      await job();
      expect([await inStorage(s.u), await records(s.u)]).toEqual([[], 0]);
    });

    it('the answer of the insert is lost after the commit: the tile keeps its file, also after the job', async () => {
      const s = await setup();
      const real = t.prisma.$transaction.bind(t.prisma) as (...args: unknown[]) => Promise<unknown>;
      let lost = false;
      vi.spyOn(t.prisma, '$transaction').mockImplementation((async (...args: unknown[]) => {
        const answer = await real(...args);
        if (!lost && answer && typeof answer === 'object' && 'photoKey' in answer) {
          lost = true;
          throw new Error('connection lost');
        }
        return answer;
      }) as never);
      await upload(s).expect(500);
      expect([lost, await records(s.u)]).toEqual([true, 1]);
      await job();
      const [tile] = await board(s);
      expect([await inStorage(s.u), await records(s.u)]).toEqual([[keyOf(tile!.photo!.url)], 0]);
    });

    it('go with the project and with the account', async () => {
      const s = await setup();
      const gone = await setup(s.u);
      await uploaded(s);
      await uploaded(gone);
      await t.http().delete(`${API}/projects/${gone.projectId}`).set(as(s.u)).expect(204);
      expect(await inStorage(s.u)).toHaveLength(1);
      await t.http().post(`${API}/users/me/delete`).set(as(s.u)).send({ password: s.u.password }).expect(202);
      expect(await inStorage(s.u)).toEqual([]);
      expect(await t.prisma.moodboardItem.count({ where: { projectId: { in: [s.projectId, gone.projectId] } } })).toBe(0);
    });
  });
});
