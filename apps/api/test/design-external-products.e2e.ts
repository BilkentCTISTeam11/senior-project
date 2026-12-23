import { randomUUID } from 'node:crypto';
import { SCENE_CAPABILITIES_HEADER } from '@keyif/scene-schema';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppConfigService } from '../src/config/app-config.service';
import { presentationPrefix } from '../src/projects/presentation.views';
import { StorageService } from '../src/storage/storage.service';
import { adminToken, assignPlan, bearer, createTestApp, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

// Registers several accounts; the registration throttle is not what this suite tests.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

/**
 * PRO-V1-8 part 2 (docs/tasks/pro/PRO-V1-8-external-products.md, M4 to M10): a project's off-platform products inside the
 * design, and what of them reaches the client, another user and a vendor.
 */
describe('off-platform products in a design (PRO-V1-8)', () => {
  let t: TestApp;
  let storage: StorageService;
  let flag = true;
  const api = '/api/v1';
  const users: string[] = [];
  const stamp = unique('ext');
  const NAME = `Mermer sehpa ${stamp}`;
  const SUPPLIER = 'Gizli Atölye';
  const LINK = 'https://gizli-kaynak.example/sehpa';
  let vendor = { id: '', email: '', token: '' };
  let categoryId = '';
  let sofa = '';

  type User = Awaited<ReturnType<typeof registerUser>> & { id: string };
  type Row = { id: string; name: string; width: number; depth: number; height: number; price: number | null; photoUrl: string | null };
  type Item = Record<string, unknown> & { id: string; productId: string };
  type Setup = Awaited<ReturnType<typeof setup>>;
  async function user(): Promise<User> {
    const u = await registerUser(t, { name: 'Tasarımcı Test' });
    await assignPlan(t, u.accessToken, 'user_pro_monthly');
    const row = await t.prisma.user.update({ where: { email: u.email }, data: { emailVerified: true } });
    users.push(row.id);
    return { ...u, id: row.id };
  }
  const as = (u: User) => bearer(u.accessToken);
  const knows = { [SCENE_CAPABILITIES_HEADER]: 'external-products-v1' };
  const square = [[0, 0], [5, 0], [5, 4], [0, 4]];

  const create = async (u: User, projectId: string, body: Record<string, unknown> = {}) =>
    (await t.http().post(`${api}/projects/${projectId}/external-products`).set(as(u))
      .send({ name: NAME, kind: 'TABLE', anchor: 'FLOOR', width: 1.2, depth: 0.6, height: 0.4, price: 12500.5, supplierName: SUPPLIER, link: LINK, ...body }).expect(201)).body as Row;
  /** A Pro designer with a project, a linked home and a set with one member design. */
  async function setup() {
    const u = await user();
    const home = (await t.http().post(`${api}/homes/capture/rooms`).set(as(u)).send({
      captureKey: randomUUID(), name: 'Salon', ceilingHeight: 2.6, floorPolygon: square, openings: [], capturedObjects: [],
      consent: true, consentVersion: 3, levelElevation: 0, levelName: 'Zemin kat', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0,
    }).expect(201)).body as { homeId: string; room: { id: string } };
    const project = (await t.http().post(`${api}/projects`).set(as(u)).send({ name: `Proje ${stamp}` }).expect(201)).body as { id: string };
    await t.http().put(`${api}/projects/${project.id}/homes/${home.homeId}`).set(as(u)).expect(200);
    const set = (await t.http().post(`${api}/homes/${home.homeId}/designs`).set(as(u)).send({ name: 'Konsept' }).expect(201)).body as { id: string };
    const member = (await t.http().put(`${api}/home-designs/${set.id}/members/${home.room.id}`).set(as(u)).expect(200)).body as { designId: string };
    return { u, homeId: home.homeId, roomId: home.room.id, projectId: project.id, setId: set.id, designId: member.designId };
  }
  const box = (id: string, rowId: string, x: number, z = 2): Item => ({
    id, productId: `external:${rowId}`, variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL',
    external: { kind: 'TABLE', width: 1.2, depth: 0.6, height: 0.4 },
  });
  const product = (id: string, x: number): Item => ({
    id, productId: sofa, variantId: null, assetVersion: 1, position: { x, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL',
  });
  const read = async (u: User, designId: string) => (await t.http().get(`${api}/designs/${designId}`).set(as(u)).expect(200)).body as { version: number; scene: { items: Item[] } };
  async function put(u: User, designId: string, items: Item[], headers: Record<string, string> = knows) {
    const now = await read(u, designId);
    return t.http().put(`${api}/designs/${designId}`).set({ ...as(u), ...headers }).send({ baseVersion: now.version, scene: { ...now.scene, items } });
  }
  async function check(u: User, designId: string, items: Item[]) {
    const now = await read(u, designId);
    return t.http().post(`${api}/designs/${designId}/check`).set({ ...as(u), ...knows }).send({ scene: { ...now.scene, items } });
  }
  async function saved(s: Setup, items: Item[]) {
    const res = await put(s.u, s.designId, items);
    expect(res.status, JSON.stringify(res.body).slice(0, 400)).toBe(200);
    return res.body as { version: number; scene: { items: Item[] }; cost: { total: number; external?: { lines: Record<string, unknown>[]; subtotal: number; unpricedCount: number } } };
  }
  const png = () => sharp({ create: { width: 800, height: 450, channels: 3, background: '#a08060' } }).png().toBuffer();
  const photo = async (s: Setup, id: string) =>
    ((await t.http().put(`${api}/projects/${s.projectId}/external-products/${id}/photo`).set(as(s.u)).attach('photo', await png(), { filename: 'p.png', contentType: 'image/png' }).expect(200)).body as Row).photoUrl!;
  const keyOf = (url: string) => url.slice(storage.publicUrlFor('').length);
  const publish = async (s: Setup) =>
    t.http().post(`${api}/projects/${s.projectId}/presentations`).set(as(s.u))
      .field('meta', JSON.stringify({ homeDesignId: s.setId, title: 'Sunum', planLevels: [] }))
      .attach('renders', await png(), { filename: 'r.png', contentType: 'image/png' });

  beforeAll(async () => {
    t = await createTestApp();
    storage = t.app.get(StorageService);
    const config = t.app.get(AppConfigService);
    const real = config.get.bind(config);
    vi.spyOn(config, 'get').mockImplementation(((key: Parameters<typeof real>[0]) => (key === 'EXTERNAL_PRODUCTS_ENABLED' ? flag : real(key))) as typeof config.get);
    const v = await registerVendor(t, `Satıcı ${stamp}`);
    const id = (await t.http().get(`${api}/vendor/me`).set(bearer(v.accessToken)).expect(200)).body.id as string;
    await t.http().post(`${api}/admin/vendors/${id}/approve`).set(bearer(await adminToken(t))).send({}).expect(201);
    vendor = { id, email: v.email, token: v.accessToken };
    categoryId = (await t.prisma.category.create({ data: { name: `Dış ${stamp}`, slug: `dis-${stamp}`, depth: 2 } })).id;
    sofa = (await t.prisma.product.create({
      data: { vendorId: id, categoryId, name: `Koltuk ${stamp}`, slug: `koltuk-${stamp}`, status: 'ACTIVE', price: 20000, width: 1, depth: 0.6, height: 0.8 },
    })).id;
  });
  beforeEach(() => {
    flag = true;
  });
  afterAll(async () => {
    if (!t) return;
    await t.prisma.user.deleteMany({ where: { id: { in: users } } });
    await t.prisma.product.deleteMany({ where: { vendorId: vendor.id } });
    await t.prisma.category.deleteMany({ where: { id: categoryId } });
    await t.prisma.user.deleteMany({ where: { email: vendor.email } });
    await t.close();
  });

  it('places a product of the project: size from the row, no typed text in the scene, its own cost group', async () => {
    const s = await setup();
    const table = await create(s.u, s.projectId);
    const free = await create(s.u, s.projectId, { name: 'Fiyatsız', price: null });
    // The client's size block is not trusted.
    const wrong = { ...box('a', table.id, 1), external: { kind: 'GENERAL', width: 0.1, depth: 0.1, height: 0.1 } };
    const out = await saved(s, [wrong, box('b', table.id, 3), box('c', free.id, 2, 3), product('s', 4)]);
    expect(out.scene.items[0]!.external).toEqual({ kind: 'TABLE', width: 1.2, depth: 0.6, height: 0.4 });
    expect(out.cost.total).toBe(20000);
    expect(out.cost.external).toMatchObject({ subtotal: 25001, unpricedCount: 1 });
    expect(out.cost.external!.lines).toEqual([
      expect.objectContaining({ productId: `external:${table.id}`, name: NAME, quantity: 2, unitPrice: 12500.5, total: 25001 }),
      expect.objectContaining({ productId: `external:${free.id}`, name: 'Fiyatsız', quantity: 1, unitPrice: null, total: null }),
    ]);
    const stored = JSON.stringify((await t.prisma.design.findUniqueOrThrow({ where: { id: s.designId } })).scene);
    for (const typed of [NAME, SUPPLIER, 'gizli-kaynak', '12500']) expect(stored).not.toContain(typed);
    const list = (await t.http().get(`${api}/designs/${s.designId}/external-products`).set(as(s.u)).expect(200)).body as { project: { id: string }; placeable: Row[]; placed: Row[] };
    expect(list.project.id).toBe(s.projectId);
    expect(list.placeable.map((r) => r.id)).toEqual([free.id, table.id]);
    expect(list.placed.map((r) => r.id).sort()).toEqual([free.id, table.id].sort());
  });

  it('a foreign, unknown, deleted, other-project or unlinked product gets one and the same answer, on save and check', async () => {
    const [mine, theirs] = [await setup(), await setup()];
    const foreign = await create(theirs.u, theirs.projectId, { name: `Yabancı ${stamp}` });
    const gone = await create(mine.u, mine.projectId);
    await t.http().delete(`${api}/projects/${mine.projectId}/external-products/${gone.id}`).set(as(mine.u)).expect(204);
    const other = (await t.http().post(`${api}/projects`).set(as(mine.u)).send({ name: 'Diğer' }).expect(201)).body as { id: string };
    const elsewhere = await create(mine.u, other.id);
    const answers: unknown[] = [];
    for (const id of [foreign.id, randomUUID(), gone.id, elsewhere.id])
      for (const res of [await put(mine.u, mine.designId, [box('x', id, 2)]), await check(mine.u, mine.designId, [box('x', id, 2)])]) {
        expect(res.status, id).toBe(422);
        const { code, message, details } = res.body as Record<string, unknown>;
        answers.push({ code, message, details });
      }
    expect(answers[0]).toMatchObject({ code: 'EXTERNAL_PRODUCT_INVALID', details: { itemIds: ['x'] } });
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    const own = await create(mine.u, mine.projectId);
    await t.http().delete(`${api}/projects/${mine.projectId}/homes/${mine.homeId}`).set(as(mine.u)).expect(200);
    expect((await put(mine.u, mine.designId, [box('x', own.id, 2)])).body).toMatchObject({ code: 'EXTERNAL_PRODUCT_INVALID' });

    // The other user and the vendor reach neither the list nor the design.
    for (const headers of [as(theirs.u), bearer(vendor.token)]) {
      const res = await t.http().get(`${api}/designs/${mine.designId}/external-products`).set(headers);
      expect([403, 404]).toContain(res.status);
      expect(JSON.stringify(res.body)).not.toContain(stamp);
    }
    await t.http().get(`${api}/designs/${mine.designId}/external-products`).expect(401);
    // Even a foreign id already in the stored scene (written past the API) resolves to no name and no price.
    const row = await t.prisma.design.findUniqueOrThrow({ where: { id: mine.designId } });
    await t.prisma.design.update({ where: { id: mine.designId }, data: { scene: { ...(row.scene as object), items: [box('x', foreign.id, 2)] } as never } });
    const views = [
      (await t.http().get(`${api}/designs/${mine.designId}`).set(as(mine.u)).expect(200)).body,
      (await t.http().get(`${api}/designs/${mine.designId}/external-products`).set(as(mine.u)).expect(200)).body,
      (await t.http().get(`${api}/home-designs/${mine.setId}/furniture`).set(as(mine.u)).expect(200)).body,
      (await t.http().get(`${api}/home-designs/${mine.setId}/cost`).set(as(mine.u)).expect(200)).body,
    ];
    for (const view of views) for (const secret of ['Yabancı', '12500', SUPPLIER]) expect(JSON.stringify(view)).not.toContain(secret);
  });

  it('a client that does not know such items cannot save the design, with the flag on or off', async () => {
    const s = await setup();
    const table = await create(s.u, s.projectId);
    await saved(s, [box('a', table.id, 2)]);
    for (const on of [true, false]) {
      flag = on;
      const res = await put(s.u, s.designId, [], {});
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'SCENE_CAPABILITY_REQUIRED' });
    }
    expect((await read(s.u, s.designId)).scene.items).toHaveLength(1);
  });

  it('with the flag off a stored product stays: readable, movable, removable; a new one is refused', async () => {
    const s = await setup();
    const table = await create(s.u, s.projectId);
    await saved(s, [box('a', table.id, 2)]);
    flag = false;
    const list = (await t.http().get(`${api}/designs/${s.designId}/external-products`).set(as(s.u)).expect(200)).body as { project: null; placeable: Row[]; placed: Row[] };
    expect([list.project, list.placeable, list.placed.map((r) => r.name)]).toEqual([null, [], [NAME]]);
    const moved = await saved(s, [box('a', table.id, 3)]);
    expect(moved.cost.external!.subtotal).toBe(12500.5);
    const fresh = await setup();
    expect((await put(fresh.u, fresh.designId, [box('z', table.id, 2)])).body).toMatchObject({ code: 'FEATURE_DISABLED' });
    await saved(s, []);
  });

  it('survives the deletion of the product, unlinking and the deletion of the project; it can still be moved and duplicated', async () => {
    const s = await setup();
    const [table, lamp] = [await create(s.u, s.projectId), await create(s.u, s.projectId, { name: `Berjer ${stamp}`, kind: 'CHAIR' })];
    await saved(s, [box('a', table.id, 1), box('b', lamp.id, 3)]);
    await t.http().delete(`${api}/projects/${s.projectId}/external-products/${table.id}`).set(as(s.u)).expect(204);
    let out = await saved(s, [box('a', table.id, 1.5), box('b', lamp.id, 3)]);
    expect(out.scene.items[0]!.external).toEqual({ kind: 'TABLE', width: 1.2, depth: 0.6, height: 0.4 });
    expect(out.cost.external!.lines.find((l) => l.productId === `external:${table.id}`)).toMatchObject({ name: null, unitPrice: null });

    type Furniture = { items: { name: string; vendorName: string | null; external?: boolean; w: number }[]; skipped: { unknownProduct: number } };
    const plan = (await t.http().get(`${api}/home-designs/${s.setId}/furniture`).set(as(s.u)).expect(200)).body as Furniture;
    expect(plan.items.map((i) => [i.name, i.vendorName, i.external]).sort()).toEqual([['', null, true], [`Berjer ${stamp}`, null, true]]);
    expect(plan.skipped.unknownProduct).toBe(0);
    const home = (await t.http().get(`${api}/home-designs/${s.setId}/cost`).set(as(s.u)).expect(200)).body as { total: number; external: { subtotal: number; unpricedCount: number; lines: { roomIds: string[] }[] } };
    expect(home).toMatchObject({ total: 0, external: { subtotal: 12500.5, unpricedCount: 1 } });
    expect(home.external.lines.map((l) => l.roomIds)).toEqual([[s.roomId], [s.roomId]]);
    const level = (await t.http().get(`${api}/homes/${s.homeId}`).set(as(s.u)).expect(200)).body as { levels: { id: string }[] };
    const contents = await t.http().get(`${api}/home-designs/${s.setId}/contents`).query({ levelId: level.levels[0]!.id }).set(as(s.u)).expect(200);
    expect(JSON.stringify(contents.body)).toContain('1.2');

    await t.http().delete(`${api}/projects/${s.projectId}/homes/${s.homeId}`).set(as(s.u)).expect(200);
    await saved(s, [box('a', table.id, 1), box('b', lamp.id, 3)]);
    await t.http().delete(`${api}/projects/${s.projectId}`).set(as(s.u)).expect(204);
    out = await saved(s, [box('a', table.id, 1.2), box('b', lamp.id, 3)]);
    expect(out.scene.items).toHaveLength(2);
    const copy = (await t.http().post(`${api}/designs/${s.designId}/duplicate`).set(as(s.u)).expect(201)).body as { id: string; scene: { items: Item[] } };
    expect(copy.scene.items.map((i) => i.productId)).toEqual(out.scene.items.map((i) => i.productId));
    expect((await put(s.u, copy.id, [copy.scene.items[0]!])).status).toBe(200);
  });

  it('a product that grew blocks the save; moving, deleting or shrinking it helps', async () => {
    const s = await setup();
    const table = await create(s.u, s.projectId);
    const edit = (width: number) => t.http().patch(`${api}/projects/${s.projectId}/external-products/${table.id}`).set(as(s.u)).send({ width }).expect(200);
    await saved(s, [box('a', table.id, 0.7)]);
    await edit(2);
    const blocked = await put(s.u, s.designId, [box('a', table.id, 0.7)]);
    expect(blocked.status).toBe(400);
    expect(blocked.body).toMatchObject({ code: 'PLACEMENT_BLOCKED' });
    expect((await saved(s, [box('a', table.id, 2)])).scene.items[0]!.external).toMatchObject({ width: 2 });
    await saved(s, []);
    await edit(1.2);
    await saved(s, [box('a', table.id, 0.7)]);
  });

  it('a share link and a copy carry the box alone: no name, price, supplier, link or real id', async () => {
    const s = await setup();
    const table = await create(s.u, s.projectId);
    const url = await photo(s, table.id);
    await saved(s, [box('a', table.id, 2), product('s', 4)]);
    const token = ((await t.http().post(`${api}/designs/${s.designId}/shares`).set(as(s.u)).send({}).expect(201)).body as { token: string }).token;
    const view = (await t.http().get(`${api}/public/shares/${token}`).expect(200)).body as { design: { scene: { items: Item[] } }; cost?: { external?: unknown } };
    const shared = view.design.scene.items.find((i) => i.id === 'a')!;
    expect(shared.external).toEqual({ kind: 'TABLE', width: 1.2, depth: 0.6, height: 0.4 });
    const secrets = [NAME, SUPPLIER, 'gizli-kaynak', '12500', table.id, url, s.projectId];
    for (const secret of secrets) expect(JSON.stringify(view)).not.toContain(secret);
    expect(view.cost?.external).toBeUndefined();

    const invite = (await t.http().post(`${api}/designs/${s.designId}/copy-invites`).set(as(s.u)).expect(201)).body as { code: string };
    const friend = await user();
    flag = false; // while the feature is off its content does not spread into other accounts
    await t.http().post(`${api}/copy-invites/${invite.code}/accept`).set(as(friend)).expect(422);
    flag = true;
    const accepted = (await t.http().post(`${api}/copy-invites/${invite.code}/accept`).set(as(friend))).body as { designId: string };
    const copy = await read(friend, accepted.designId);
    const external = (await t.http().get(`${api}/designs/${accepted.designId}/external-products`).set(as(friend)).expect(200)).body;
    expect(external).toEqual({ project: null, placeable: [], placed: [] });
    for (const secret of secrets) expect(JSON.stringify(copy)).not.toContain(secret);
    expect(copy.scene.items).toHaveLength(2);
    expect((await put(friend, accepted.designId, copy.scene.items)).status).toBe(200); // the copy stays a working design
  });

  it('no vendor receives one: neither a bulk quote request nor a design attached to a message', async () => {
    const s = await setup();
    const table = await create(s.u, s.projectId);
    await saved(s, [box('a', table.id, 2)]);
    expect((await t.http().post(`${api}/projects/${s.projectId}/quote-requests`).set(as(s.u)).send({ homeDesignId: s.setId })).body).toMatchObject({ code: 'NOTHING_TO_REQUEST' });

    await saved(s, [box('a', table.id, 2), product('s', 4)]);
    const preview = (await t.http().get(`${api}/projects/${s.projectId}/quote-requests/preview`).query({ homeDesignId: s.setId }).set(as(s.u)).expect(200)).body;
    const sent = await t.http().post(`${api}/projects/${s.projectId}/quote-requests`).set(as(s.u)).send({ homeDesignId: s.setId });
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    await t.http().post(`${api}/inquiries`).set(as(s.u)).send({ productId: sofa, body: 'Tasarımım ekte.', designId: s.designId }).expect(201);
    const threads = (await t.http().get(`${api}/vendor/inquiries`).set(bearer(vendor.token)).expect(200)).body as { id: string }[];
    expect(threads.length).toBeGreaterThan(0);
    const seen: unknown[] = [preview, sent.body, threads];
    for (const thread of threads) {
      seen.push((await t.http().get(`${api}/inquiries/${thread.id}`).set(bearer(vendor.token)).expect(200)).body);
      seen.push((await t.http().get(`${api}/vendor/inquiries/${thread.id}/context`).set(bearer(vendor.token))).body);
    }
    const raw = JSON.stringify(seen);
    expect(raw).toContain(sofa);
    for (const secret of [NAME, SUPPLIER, 'gizli-kaynak', '12500', table.id, 'external:']) expect(raw).not.toContain(secret);
  });

  type Presented = { version: number; unpricedCount?: number; photosLeftOut?: number; total: number; rooms: { items: { name: string; vendorName: string; imageUrl: string | null; external?: boolean; priceMissing?: boolean; total: number }[] }[] };
  it('a presentation shows name, price and an own copy of the photo, never supplier or link, and outlives the product', async () => {
    const s = await setup();
    const table = await create(s.u, s.projectId);
    const free = await create(s.u, s.projectId, { name: `Fiyatsız ${stamp}`, price: null });
    const source = await photo(s, table.id);
    await saved(s, [box('a', table.id, 1), box('b', free.id, 3), product('s', 4)]);
    const res = await publish(s);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const pub = res.body as Presented;
    expect(pub).toMatchObject({ total: 32500.5, unpricedCount: 1 });
    expect(pub.photosLeftOut ?? 0).toBe(0);
    const items = pub.rooms.flatMap((r) => r.items);
    const shown = items.find((i) => i.name === NAME)!;
    expect(shown).toMatchObject({ external: true, vendorName: '', total: 12500.5 });
    expect(items.find((i) => i.name === `Fiyatsız ${stamp}`)).toMatchObject({ external: true, priceMissing: true, imageUrl: null });
    expect(shown.imageUrl).not.toBe(source);
    expect(keyOf(shown.imageUrl!).startsWith(presentationPrefix(s.u.id, s.projectId))).toBe(true);

    const share = (await t.http().post(`${api}/projects/${s.projectId}/shares`).set(as(s.u)).send({}).expect(201)).body as { token: string };
    const client = JSON.stringify((await t.http().get(`${api}/public/project-shares/${share.token}`).expect(200)).body);
    expect(client).toContain(NAME);
    for (const secret of [SUPPLIER, 'gizli-kaynak', source, table.id]) expect(client).not.toContain(secret);

    await t.http().delete(`${api}/projects/${s.projectId}/external-products/${table.id}`).set(as(s.u)).expect(204);
    expect(await storage.exists(keyOf(source))).toBe(false);
    expect(await storage.exists(keyOf(shown.imageUrl!))).toBe(true);
    expect(JSON.stringify((await t.http().get(`${api}/public/project-shares/${share.token}`).expect(200)).body)).toContain(shown.imageUrl!);

    await t.http().delete(`${api}/projects/${s.projectId}`).set(as(s.u)).expect(204);
    await vi.waitFor(async () => expect(await storage.exists(keyOf(shown.imageUrl!))).toBe(false), { timeout: 5000 });
  });

  it('an account deletion clears the published copies too', async () => {
    const s = await setup();
    const table = await create(s.u, s.projectId);
    await photo(s, table.id);
    await saved(s, [box('a', table.id, 2)]);
    const pub = (await publish(s).then((r) => r.body)) as Presented;
    const key = keyOf(pub.rooms[0]!.items[0]!.imageUrl!);
    expect(await storage.exists(key)).toBe(true);
    await t.http().post(`${api}/users/me/delete`).set(as(s.u)).send({ password: s.u.password }).expect(202);
    expect(await storage.exists(key)).toBe(false);
  });
});
