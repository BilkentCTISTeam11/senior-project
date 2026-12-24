import { randomUUID } from 'node:crypto';
import { designOf, effectiveCapturedObjects, effectiveRoom } from '@keyif/scene-engine';
import { RoomDocumentSchema, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '../src/generated/prisma/client';
import { adminToken, assignPlan, bearer, createTestApp, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
  process.env.EXTERNAL_PRODUCTS_ENABLED = 'true';
});

/** PRO-V2-11 PR 2 (docs/tasks/pro/PRO-V2-11-ceiling-plan.md §2): the rooms of a home as a ceiling plan needs them, without and with a set's designs. */
describe('plan rooms (PRO-V2-11)', () => {
  let t: TestApp;
  const api = '/api/v1';
  const users: string[] = [];
  const stamp = unique('plan');
  const VENDOR = `Satici ${stamp}`;
  const SECRETS = [`Avize ${stamp}`, VENDOR, 'Gizli Atolye', 'gizli-kaynak', '98765', 'Gizli oda', 'Salon Adi', 'gizli-resim'];
  let vendor = { id: '', email: '', token: '' };
  let categoryId = '';
  let lamp = '';
  let strip = '';

  type User = Awaited<ReturnType<typeof registerUser>> & { id: string };
  type Item = Record<string, unknown> & { id: string; productId: string };
  type Plan = {
    format: string;
    rooms: {
      spaceId: string; roomId: string; designId: string | null; invalid: string | null; document: RoomDocument | null;
      scene: (Pick<SceneDocument, 'designZones' | 'capturedEdits'> & { items: (PlacedItem & { w: number; d: number; h: number })[]; itemIds: string[] }) | null; skipped: { unknownProduct: number; child: number };
    }[];
    products: { productId: string; fixtureType: string; categorySlug: string | null }[];
  };
  type Saved = { homeId: string; spaceId: string; levelId: string; room: { id: string; document: RoomDocument } };

  async function user(): Promise<User> {
    const u = await registerUser(t, { name: 'Test Kullanici' });
    await assignPlan(t, u.accessToken, 'user_pro_monthly');
    const row = await t.prisma.user.update({ where: { email: u.email }, data: { emailVerified: true } });
    users.push(row.id);
    return { ...u, id: row.id };
  }
  const as = (u: User) => bearer(u.accessToken);
  const square = [[0, 0], [6, 0], [6, 4], [0, 4]];
  const scanned = (category: string, over: Record<string, unknown> = {}) => ({
    category, rawCategory: 'x', width: 0.4, depth: 0.4, height: 0.3, position: { x: 2, y: 2.2, z: 2 }, rotationY: 0, visible: true, userCorrected: false, ...over,
  });
  const room = async (u: User, over: Record<string, unknown> = {}) =>
    (await t.http().post(`${api}/homes/capture/rooms`).set(as(u)).send({
      captureKey: randomUUID(), name: 'Salon Adi', ceilingHeight: 2.6, floorPolygon: square, openings: [], capturedObjects: [],
      consent: true, consentVersion: 3, levelElevation: 0, levelName: 'Zemin kat', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, ...over,
    }).expect(201)).body as Saved;
  const newSet = async (u: User, homeId: string) => (await t.http().post(`${api}/homes/${homeId}/designs`).set(as(u)).send({ name: 'Konsept' }).expect(201)).body.id as string;
  const member = async (u: User, setId: string, roomId: string) => (await t.http().put(`${api}/home-designs/${setId}/members/${roomId}`).set(as(u)).expect(200)).body.designId as string;
  const json = (v: unknown) => v as Prisma.InputJsonValue;
  async function seedScene(designId: string, patch: Record<string, unknown>) {
    const { scene } = await t.prisma.design.findUniqueOrThrow({ where: { id: designId } });
    await t.prisma.design.update({ where: { id: designId }, data: { scene: json({ ...(scene as object), ...patch }) } });
  }
  async function seedDocument(roomId: string, patch: Record<string, unknown>) {
    const { document } = await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } });
    await t.prisma.room.update({ where: { id: roomId }, data: { document: json({ ...(document as object), ...patch }) } });
  }
  const item = (id: string, productId: string, over: Record<string, unknown> = {}): Item => ({
    id, productId, variantId: null, assetVersion: 1, position: { x: 1, y: 2.3, z: 1 }, rotationY: 0, anchor: 'CEILING', origin: 'MANUAL', ...over,
  });
  const homeUrl = (id: string, levelId?: string) => `${api}/homes/${id}/plan-rooms${levelId ? `?levelId=${levelId}` : ''}`;
  const setUrl = (id: string, levelId?: string) => `${api}/home-designs/${id}/plan-rooms${levelId ? `?levelId=${levelId}` : ''}`;
  const read = async (u: User, url: string) => (await t.http().get(url).set(as(u)).expect(200)).body as Plan;
  const size = (p: Plan) => Object.fromEntries(p.rooms.flatMap((r) => r.scene?.items ?? []).map((i) => [i.id, [i.w, i.d, i.h]]));
  const roomIds = (p: Plan) => p.rooms.map((r) => r.roomId);

  beforeAll(async () => {
    t = await createTestApp();
    const v = await registerVendor(t, VENDOR);
    const id = (await t.http().get(`${api}/vendor/me`).set(bearer(v.accessToken)).expect(200)).body.id as string;
    await t.http().post(`${api}/admin/vendors/${id}/approve`).set(bearer(await adminToken(t))).send({}).expect(201);
    vendor = { id, email: v.email, token: v.accessToken };
    categoryId = (await t.prisma.category.create({ data: { name: `Sarkit ${stamp}`, slug: `sarkit-${stamp}`, depth: 2 } })).id;
    const product = async (slug: string, over: Record<string, unknown>) =>
      (await t.prisma.product.create({
        data: { vendorId: id, categoryId, name: `Avize ${stamp}`, slug: `${slug}-${stamp}`, status: 'ACTIVE', price: 98765, width: 0.5, depth: 0.4, height: 0.3, anchorType: 'CEILING', ...over },
      })).id;
    lamp = await product('avize', { fixtureType: 'PENDANT' });
    strip = await product('serit', {
      fixtureType: 'LED_STRIP', width: 1,
      paramSpec: { create: { axes: [{ axis: 'width', mode: 'SCALE', min: 1, max: 4, step: 0.5, default: 1 }], priceUnit: 'METRE', basePrice: 98765, hostKinds: [] } },
    });
  });
  afterAll(async () => {
    if (!t) return;
    await t.prisma.user.deleteMany({ where: { id: { in: users } } });
    await t.prisma.product.deleteMany({ where: { vendorId: vendor.id } });
    await t.prisma.category.deleteMany({ where: { id: categoryId } });
    await t.prisma.user.deleteMany({ where: { email: vendor.email } });
    await t.close();
  });

  /** A home with a designed room (lights, a new wall, an off-platform light) and one without a design in the set. */
  async function designed() {
    const u = await user();
    const a = await room(u, { capturedObjects: [scanned('lighting.pendant'), scanned('lighting.chandelier', { position: { x: 4, y: 2.2, z: 2 } }), scanned('seating.sofa', { position: { x: 1, y: 0, z: 1 } })] });
    const b = await room(u, { homeId: a.homeId, x: 8 });
    await seedDocument(a.room.id, { ceilingAreas: [{ id: 'drop', x: 1, z: 1, width: 2, depth: 1, elevation: 0.2 }] });
    const project = (await t.http().post(`${api}/projects`).set(as(u)).send({ name: `Proje ${stamp}` }).expect(201)).body.id as string;
    await t.http().put(`${api}/projects/${project}/homes/${a.homeId}`).set(as(u)).expect(200);
    const own = (await t.http().post(`${api}/projects/${project}/external-products`).set(as(u))
      .send({ name: `Avize ${stamp}`, kind: 'GENERAL', anchor: 'CEILING', width: 1.1, depth: 1, height: 0.2, price: 98765, supplierName: 'Gizli Atolye', link: 'https://gizli-kaynak.example/a' }).expect(201)).body.id as string;
    const setId = await newSet(u, a.homeId);
    const designId = await member(u, setId, a.room.id);
    const [pendant, chandelier, sofa] = a.room.document.capturedObjects.map((o) => o.id);
    const block = { kind: 'GENERAL', width: 1.1, depth: 1, height: 0.2 };
    await seedScene(designId, {
      designZones: [{ id: 'w1', kind: 'NEW_WALL', name: 'Gizli oda', x: 3, z: 1, width: 2, depth: 0.1, rotationY: Math.PI / 2 }],
      capturedEdits: [{ capturedId: pendant, replacedByItemId: 'floor' }, { capturedId: sofa, hidden: true }],
      items: [
        item('lamp', lamp), item('lamp2', lamp, { position: { x: 3, y: 2.3, z: 3 } }), item('strip', strip), item('long', strip, { params: { width: 2.5 } }), item('own', `external:${own}`, { external: block }),
        item('ghost', randomUUID()), item('floor', lamp, { anchor: 'FLOOR', position: { x: 2, y: 0, z: 2 } }), item('bulb', lamp, { parentItemId: 'lamp' }),
      ],
    });
    return { u, a, b, setId, designId, own, chandelier: chandelier!, sofa: sofa!, homeId: a.homeId };
  }

  it('publishes the capability', async () => {
    const { body } = await t.http().get(`${api}/health`).expect(200);
    expect(JSON.stringify(body)).toContain('home-plan-rooms@1');
  });

  it('the home: every placed room as it is, no design, no product, and of the scanned objects only the lights', async () => {
    const s = await designed();
    const plan = await read(s.u, homeUrl(s.homeId));
    expect(Object.keys(plan).sort()).toEqual(['format', 'products', 'rooms']);
    expect(plan.format).toBe('home-plan-rooms@1');
    expect(plan.products).toEqual([]);
    expect(plan.rooms.map((r) => [r.spaceId, r.roomId, r.designId, r.scene, r.invalid])).toEqual([[s.a.spaceId, s.a.room.id, null, null, null], [s.b.spaceId, s.b.room.id, null, null, null]]);
    const doc = plan.rooms[0]!.document!;
    expect(RoomDocumentSchema.parse(doc)).toEqual(doc);
    expect(doc).toMatchObject({ floorPolygon: square, ceilingHeight: 2.6, ceilingAreas: [{ id: 'drop', elevation: 0.2 }] });
    expect(doc.walls).toHaveLength(4);
    expect(doc.capturedObjects.map((o) => o.category)).toEqual(['lighting.pendant', 'lighting.chandelier']);
    expect(plan.rooms[1]!.document!.capturedObjects).toEqual([]);
  });

  it('the set: the ceiling part of its designs and the product sizes; a room without a design comes as it is', async () => {
    const s = await designed();
    const plan = await read(s.u, setUrl(s.setId));
    const [first, second] = plan.rooms;
    expect(second).toMatchObject({ roomId: s.b.room.id, designId: null, scene: null, invalid: null });
    expect(first).toMatchObject({ designId: s.designId, invalid: null, skipped: { unknownProduct: 1, child: 1 } });
    const scene = first!.scene!;
    expect(scene.items.map((i) => i.id)).toEqual(['lamp', 'lamp2', 'strip', 'long', 'own']);
    expect(scene.itemIds).toEqual(['lamp', 'lamp2', 'strip', 'long', 'own', 'ghost', 'floor', 'bulb']);
    expect(plan.products.map((p) => p.productId)).toEqual([lamp, strip, `external:${s.own}`]);
    expect(plan.products[0]).toEqual({ productId: lamp, fixtureType: 'PENDANT', categorySlug: `sarkit-${stamp}` });
    expect(plan.products[2]).toEqual({ productId: `external:${s.own}`, fixtureType: 'NONE', categorySlug: null });
    expect(size(plan)).toEqual({ lamp: [0.5, 0.4, 0.3], lamp2: [0.5, 0.4, 0.3], strip: [1, 0.4, 0.3], long: [2.5, 0.4, 0.3], own: [1.1, 1, 0.2] });

    // The answer is the engine's input: the designed wall, and the light the floor lamp replaced is gone.
    const built = effectiveRoom(first!.document!, scene);
    expect(built.structures!.map((w) => w.id)).toEqual(['dz:w1']);
    expect(designOf(built).conflicts).toEqual([]);
    const items = scene.itemIds.map((id) => ({ id })) as PlacedItem[];
    expect(effectiveCapturedObjects(first!.document!, { capturedEdits: scene.capturedEdits, items }).map((o) => o.id)).toEqual([s.chandelier]);
  });

  it('no price, name, vendor, supplier, link or picture in either answer, and of the scan nothing but the lights', async () => {
    const s = await designed();
    const origin = { source: 'SCAN', confidence: 'LOW', scanElevation: 0.21, analysis: 'lv2-1' };
    const area = { id: 'drop', x: 1, z: 1, width: 2, depth: 1, elevation: 0.2, origin };
    await seedDocument(s.a.room.id, {
      raisedAreas: [{ ...area, elevation: 0.1 }], ceilingAreas: [area], ceilingFrame: { width: 0.4, elevation: 0.2, origin },
      openings: [{ id: 'o1', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2, offset: 0.5, captureConfidence: 'low' }],
      structures: [{ id: 's1', kind: 'WALL', x: 3, z: 2, width: 2, depth: 0.1 }], structureOpenings: [{ id: 'o2', structureId: 's1', type: 'DOOR', width: 0.9, height: 2, offset: 0.5, captureConfidence: 'low' }],
    });
    await seedScene(s.designId, { designZones: [{ id: 'p1', kind: 'CEILING_PRESET', name: 'Gizli oda', preset: { kind: 'tray', params: {} }, areas: [area], frame: { width: 0.4, elevation: 0.2, origin } }] });
    await t.prisma.externalProduct.update({ where: { id: s.own }, data: { photoKey: 'gizli-resim', photoUrl: 'https://x.example/gizli-resim.webp' } });
    for (const url of [homeUrl(s.homeId), setUrl(s.setId)]) {
      const plan = await read(s.u, url);
      expect(plan.rooms.map((r) => r.invalid)).toEqual([null, null]);
      const text = JSON.stringify(plan);
      expect(text).not.toContain(s.sofa);
      expect(text).not.toMatch(/"(source":"SCAN"|scanElevation|analysis|captureConfidence|confidence)/);
      for (const secret of SECRETS) expect(text).not.toContain(secret);
      expect(text).not.toMatch(/"(name|price|basePrice|priceUnit|vendor\w*|supplier\w*|link|photo\w*|\w*[uU]rl)":/);
    }
  });

  it('an off-platform light keeps its saved size when its product is deleted, and is never sized from another user’s product', async () => {
    const s = await designed();
    const other = await designed();
    await t.prisma.externalProduct.update({ where: { id: other.own }, data: { width: 3 } });
    await t.prisma.externalProduct.delete({ where: { id: s.own } });
    await seedScene(s.designId, {
      items: [item('gone', `external:${s.own}`, { external: { kind: 'GENERAL', width: 0.9, depth: 0.8, height: 0.7 } }), item('gone2', `external:${s.own}`, { external: { kind: 'GENERAL', width: 0.7, depth: 0.7, height: 0.7 } }), item('foreign', `external:${other.own}`, { external: { kind: 'GENERAL', width: 0.6, depth: 0.6, height: 0.6 } })],
    });
    const plan = await read(s.u, setUrl(s.setId));
    expect(size(plan)).toEqual({ gone: [0.9, 0.8, 0.7], gone2: [0.7, 0.7, 0.7], foreign: [0.6, 0.6, 0.6] });
    expect(plan.rooms[0]!.skipped).toEqual({ unknownProduct: 0, child: 0 });
  });

  it('several levels: all without levelId, one with it; an unknown level and one of another home are the same 404', async () => {
    const s = await designed();
    const other = await designed();
    const up = await t.prisma.homeLevel.create({ data: { homeId: s.homeId, name: 'Ust kat', sortOrder: 5, elevation: 3 } });
    await t.prisma.homeSpace.update({ where: { id: s.b.spaceId }, data: { levelId: up.id } });
    for (const url of [(l?: string) => homeUrl(s.homeId, l), (l?: string) => setUrl(s.setId, l)]) {
      expect(roomIds(await read(s.u, url()))).toEqual([s.a.room.id, s.b.room.id]);
      expect(roomIds(await read(s.u, url(s.a.levelId)))).toEqual([s.a.room.id]);
      expect(roomIds(await read(s.u, url(up.id)))).toEqual([s.b.room.id]);
      const unknown = await t.http().get(url(randomUUID())).set(as(s.u)).expect(404);
      const foreign = await t.http().get(url(other.a.levelId)).set(as(s.u)).expect(404);
      expect([foreign.body.code, foreign.body.message]).toEqual([unknown.body.code, unknown.body.message]);
      await t.http().get(url('not-a-uuid')).set(as(s.u)).expect(400);
    }
  });

  it('a foreign owner and an unknown id get the same 404; no token is 401', async () => {
    const s = await designed();
    const stranger = await user();
    for (const [url, unknownUrl] of [[homeUrl(s.homeId), homeUrl(randomUUID())], [setUrl(s.setId), setUrl(randomUUID())], [homeUrl(s.homeId, s.a.levelId), homeUrl(randomUUID(), s.a.levelId)]] as const) {
      const foreign = await t.http().get(url).set(as(stranger)).expect(404);
      const unknown = await t.http().get(unknownUrl).set(as(stranger)).expect(404);
      expect([foreign.body.code, foreign.body.message]).toEqual([unknown.body.code, unknown.body.message]);
      await t.http().get(url).expect(401);
    }
  });

  it('a vendor and an admin get 403', async () => {
    const s = await designed();
    for (const token of [vendor.token, await adminToken(t)]) for (const url of [homeUrl(s.homeId), setUrl(s.setId)]) await t.http().get(url).set(bearer(token)).expect(403);
  });

  it('another user’s room in a space of my home is not in it, and another user’s design in my set is not read', async () => {
    const s = await designed();
    const other = await designed();
    await t.prisma.homeSpace.delete({ where: { id: other.b.spaceId } });
    await t.prisma.homeSpace.update({ where: { id: s.b.spaceId }, data: { roomId: other.b.room.id } });
    for (const url of [homeUrl(s.homeId), setUrl(s.setId)]) expect(roomIds(await read(s.u, url))).toEqual([s.a.room.id]);
    await t.prisma.design.update({ where: { id: s.designId }, data: { userId: other.u.id } });
    const plan = await read(s.u, setUrl(s.setId));
    expect(plan.rooms[0]).toMatchObject({ roomId: s.a.room.id, designId: null, scene: null, invalid: null });
    expect(plan.products).toEqual([]);
  });

  it('deleted, unplaced and template rooms, another set’s design and a deleted design are not in it', async () => {
    const s = await designed();
    const gone = await room(s.u, { homeId: s.homeId, x: 16 });
    const unplaced = await room(s.u, { homeId: s.homeId, x: 24 });
    const template = await room(s.u, { homeId: s.homeId, x: 32 });
    await t.http().delete(`${api}/rooms/${gone.room.id}`).set(as(s.u)).expect((r) => expect(r.status).toBeLessThan(300));
    await t.prisma.homeSpace.update({ where: { id: unplaced.spaceId }, data: { placed: false } });
    await t.prisma.room.update({ where: { id: template.room.id }, data: { isTemplate: true } });
    for (const url of [homeUrl(s.homeId), setUrl(s.setId)]) expect(roomIds(await read(s.u, url))).toEqual([s.a.room.id, s.b.room.id]);
    const empty = await read(s.u, setUrl(await newSet(s.u, s.homeId)));
    expect(empty.rooms.map((r) => [r.designId, r.scene])).toEqual([[null, null], [null, null]]);
    expect(empty.products).toEqual([]);
    await t.prisma.design.update({ where: { id: s.designId }, data: { deletedAt: new Date() } });
    expect((await read(s.u, setUrl(s.setId))).rooms.map((r) => r.designId)).toEqual([null, null]);
    await t.prisma.home.update({ where: { id: s.homeId }, data: { deletedAt: new Date() } });
    for (const url of [homeUrl(s.homeId), setUrl(s.setId)]) await t.http().get(url).set(as(s.u)).expect(404);
  });

  it('a scene or document that does not parse costs that part of that room only', async () => {
    const s = await designed();
    const inB = await member(s.u, s.setId, s.b.room.id);
    await seedScene(inB, { items: [item('lamp', lamp)] });
    for (const broken of [{ items: 'x' }, { items: null }, { items: ['x', 5, null] }, { items: [{ id: 'a' }] }, { designZones: [{ id: 'z', kind: 'FLOOR_ZONE' }] }, { capturedEdits: {} }]) {
      const { scene } = await t.prisma.design.findUniqueOrThrow({ where: { id: s.designId } });
      await seedScene(s.designId, broken);
      const plan = await read(s.u, setUrl(s.setId));
      expect(plan.rooms[0], JSON.stringify(broken)).toMatchObject({ designId: s.designId, invalid: 'SCENE', scene: null });
      expect(plan.rooms[0]!.document!.floorPolygon).toEqual(square);
      expect(plan.rooms[1]).toMatchObject({ designId: inB, invalid: null, scene: { itemIds: ['lamp'] } });
      expect(plan.products.map((p) => p.productId)).toEqual([lamp]);
      await t.prisma.design.update({ where: { id: s.designId }, data: { scene: json(scene) } });
    }
    await seedDocument(s.a.room.id, { ceilingAreas: [{ id: 'x' }] });
    const plan = await read(s.u, setUrl(s.setId));
    expect(plan.rooms[0]).toMatchObject({ invalid: 'DOCUMENT', document: null, scene: { itemIds: expect.arrayContaining(['lamp']) } });
    expect(plan.rooms[1]!.invalid).toBeNull();
    expect((await read(s.u, homeUrl(s.homeId))).rooms.map((r) => r.invalid)).toEqual(['DOCUMENT', null]);
    await t.prisma.room.update({ where: { id: s.a.room.id }, data: { document: json('broken') } });
    expect((await read(s.u, homeUrl(s.homeId))).rooms.map((r) => r.invalid)).toEqual(['DOCUMENT', null]);
  });

  it('reads one snapshot, with the same number of queries for two rooms and for twelve', async () => {
    const s = await designed();
    const calls: string[] = [];
    const levels: unknown[] = [];
    const real = t.prisma.$transaction.bind(t.prisma) as (run: (tx: Prisma.TransactionClient) => Promise<unknown>, o?: { isolationLevel?: string }) => Promise<unknown>;
    const counted = <T extends object>(target: T, path: string): T =>
      new Proxy(target, {
        get(o, key) {
          const v = Reflect.get(o, key) as unknown;
          if (typeof v === 'function') return (...args: unknown[]) => { calls.push(`${path}${String(key)}`); return (v as (...a: unknown[]) => unknown).apply(o, args); };
          return v !== null && typeof v === 'object' ? counted(v, `${path}${String(key)}.`) : v;
        },
      });
    const spy = vi.spyOn(t.prisma, '$transaction').mockImplementation(((run: (tx: Prisma.TransactionClient) => Promise<unknown>, o?: { isolationLevel?: string }) => {
      levels.push(o?.isolationLevel);
      return real((tx) => run(counted(tx, '')), o);
    }) as never);
    try {
      await read(s.u, setUrl(s.setId, s.a.levelId));
      const few = calls.splice(0);
      for (let i = 2; i < 12; i++) {
        const more = await room(s.u, { homeId: s.homeId, x: i * 8 });
        await seedScene(await member(s.u, s.setId, more.room.id), { items: [item('lamp', lamp), item('strip', strip)] });
      }
      calls.splice(0);
      levels.splice(0);
      expect((await read(s.u, setUrl(s.setId, s.a.levelId))).rooms).toHaveLength(12);
      expect(calls).toEqual(few);
      expect(calls).toEqual(['homeDesign.findFirst', 'homeLevel.findFirst', '$queryRaw', 'product.findMany', 'externalProduct.findMany']);
      expect(levels).toEqual(['RepeatableRead']);
    } finally {
      spy.mockRestore();
    }
  });
});
