import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emptyScene, type SceneDocument, SceneDocumentSchema } from '@keyif/scene-schema';
import type { Prisma } from '../src/generated/prisma/client';
import { adminToken, bearer, createTestApp, loginAs, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

/** GENEL-25: no variant price below zero, nothing unpublished to a stranger, only contract fields in public answers. */
describe('GENEL-25 catalogue data', () => {
  const api = '/api/v1';
  const stamp = unique('g25');
  const categoryId = randomUUID();
  const vendorIds: string[] = [];
  const emails: string[] = [];
  let t: TestApp;
  let vendor: string;
  let slug: string;

  type Row = { id: string; available: boolean; bundleMembers?: { product: { id: string } }[] };
  const variant = (priceDelta: number, name = `V ${priceDelta}`) => ({ name, type: 'COLOUR', value: '#ffffff', priceDelta });
  const listing = (over: object = {}) => ({ name: `Listing ${unique('p')}`, categoryId, price: 100, width: 0.5, depth: 0.5, height: 0.5, anchorType: 'FLOOR', ...over });
  const post = (over: object = {}) => t.http().post(`${api}/vendor/products`).set(bearer(vendor)).send(listing(over));
  const patch = (id: string, body: object) => t.http().patch(`${api}/vendor/products/${id}`).set(bearer(vendor)).send(body);
  const make = async (over: object = {}, data: Prisma.ProductUncheckedUpdateInput = { status: 'ACTIVE' }) => {
    const res = await post(over).expect(201);
    const id = res.body.id as string;
    await t.prisma.product.update({ where: { id }, data });
    return { id, name: res.body.name as string, slug: res.body.slug as string, variants: res.body.variants as { id: string }[] };
  };
  const stored = async (id: string) => {
    const p = await t.prisma.product.findUniqueOrThrow({ where: { id }, include: { variants: { orderBy: { sortOrder: 'asc' } } } });
    return { price: Number(p.price), deltas: p.variants.map((v) => Number(v.priceDelta)) };
  };

  beforeAll(async () => {
    t = await createTestApp();
    const v = await registerVendor(t, `Catalogue data ${stamp}`);
    emails.push(v.email);
    const profile = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: v.email } } });
    vendorIds.push(profile.id);
    slug = profile.slug;
    await t.http().post(`${api}/admin/vendors/${profile.id}/approve`).set(bearer(await adminToken(t))).send({}).expect(201);
    vendor = await loginAs(t, v.email, v.password);
    await t.prisma.category.create({ data: { id: categoryId, name: `Leaf ${stamp}`, slug: `leaf-${stamp}`, depth: 0 } });
  });

  afterAll(async () => {
    if (!t) return;
    try {
      const own = { vendorId: { in: vendorIds } };
      await t.prisma.user.deleteMany({ where: { email: { in: emails.slice(1) } } }); // the buyers and their designs first
      await t.prisma.bundleMember.deleteMany({ where: { bundleProduct: own } });
      await t.prisma.product.deleteMany({ where: own });
      await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
      await t.prisma.category.deleteMany({ where: { id: categoryId } });
    } finally {
      await t.close();
    }
  });

  describe('the price of a variant is never below zero', () => {
    const refused = { statusCode: 400, code: 'VARIANT_PRICE_NEGATIVE' };

    it('create: refused below zero, accepted at exactly zero', async () => {
      const name = `Refused ${stamp}`;
      const res = await post({ name, variants: [variant(-10), variant(-100.01)] }).expect(400);
      expect(res.body).toMatchObject(refused);
      expect(await t.prisma.product.count({ where: { name } })).toBe(0);
      expect(await stored((await post({ variants: [variant(-100), variant(25)] }).expect(201)).body.id)).toEqual({ price: 100, deltas: [-100, 25] });
    });

    it('update: judged by what would be stored, for the variants, the base price alone and both', async () => {
      const { id, variants } = await make({ variants: [variant(-60)] });
      const before = await stored(id);
      expect((await patch(id, { variants: [{ ...variant(-150), id: variants[0]!.id }] }).expect(400)).body).toMatchObject(refused);
      expect((await patch(id, { variants: [variant(-150)] }).expect(400)).body).toMatchObject(refused);
      expect((await patch(id, { price: 59.99, name: 'Not stored either' }).expect(400)).body).toMatchObject(refused);
      expect(await stored(id)).toEqual(before);
      await patch(id, { price: 60 }).expect(200);
      expect(await stored(id)).toEqual({ price: 60, deltas: [-60] });
      await patch(id, { price: 10, variants: [variant(-10)] }).expect(200);
      expect(await stored(id)).toEqual({ price: 10, deltas: [-10] });
    });

    it('two saves at the same moment: one lowers the price, one the variant; never both', async () => {
      const { id, variants } = await make({ variants: [variant(0)] });
      for (let round = 0; round < 8; round++) {
        await t.prisma.product.update({ where: { id }, data: { price: 100 } });
        await t.prisma.productVariant.update({ where: { id: variants[0]!.id }, data: { priceDelta: 0 } });
        const answers = await Promise.all([patch(id, { price: 20 }), patch(id, { variants: [{ ...variant(-80), id: variants[0]!.id }] })]);
        expect(answers.map((a) => a.status).sort()).toEqual([200, 400]);
      }
    });

    it('an old row below zero is still readable and can be renamed; a price save must repair it', async () => {
      const { id, slug: page } = await make({ variants: [variant(0)] });
      await t.prisma.productVariant.updateMany({ where: { productId: id }, data: { priceDelta: -300 } });
      await t.http().get(`${api}/products/${page}`).expect(200);
      await patch(id, { name: `Renamed ${stamp}` }).expect(200);
      expect((await patch(id, { price: 200 }).expect(400)).body).toMatchObject(refused);
      await patch(id, { price: 300 }).expect(200);
    });

    it('import: the row that would push a variant below zero is an error, the others are applied', async () => {
      const [low, fine] = [unique('LOW'), unique('FINE')];
      const a = await make({ sku: low, variants: [variant(-60)] });
      const b = await make({ sku: fine, variants: [variant(-60)] });
      const csv = ['Ürün kodu (SKU);Fiyat;Ürün adı;Stok;Kategori', `${low};59,99;;;`, `${fine};60;;;`].join('\r\n');
      const up = await t.http().post(`${api}/vendor/imports`).set(bearer(vendor)).attach('file', Buffer.from(csv, 'utf8'), 'fiyat.csv').expect(201);
      const checked = await t.http().post(`${api}/vendor/imports/${up.body.id}/validate`).set(bearer(vendor)).send({ mapping: up.body.suggestedMapping }).expect(201);
      expect(checked.body.counts).toMatchObject({ total: 2, error: 1 });
      expect(checked.body.problems[0]).toMatchObject({ sku: low, issues: [{ code: 'E_PRICE_BELOW_VARIANT', field: 'price' }] });
      await t.http().post(`${api}/vendor/imports/${up.body.id}/commit`).set(bearer(vendor)).expect(201);
      expect([(await stored(a.id)).price, (await stored(b.id)).price]).toEqual([100, 60]);
    });

    it('import: a variant made cheaper while the file is applied stops it; the file can be validated again', async () => {
      const sku = unique('RACE');
      const { id, variants } = await make({ sku, variants: [variant(0)] });
      const csv = ['Ürün kodu (SKU);Fiyat;Ürün adı;Stok;Kategori', `${sku};20;;;`].join('\r\n');
      const up = await t.http().post(`${api}/vendor/imports`).set(bearer(vendor)).attach('file', Buffer.from(csv, 'utf8'), 'fiyat.csv').expect(201);
      const validate = () => t.http().post(`${api}/vendor/imports/${up.body.id}/validate`).set(bearer(vendor)).send({ mapping: up.body.suggestedMapping }).expect(201);
      expect((await validate()).body.counts.error).toBe(0);
      const commit = await t.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM products WHERE id = ${id} FOR UPDATE`;
        await tx.productVariant.update({ where: { id: variants[0]!.id }, data: { priceDelta: -80 } });
        const running = t.http().post(`${api}/vendor/imports/${up.body.id}/commit`).set(bearer(vendor)).then((r) => r);
        await new Promise((resolve) => setTimeout(resolve, 1000)); // its plan is built from the old variant, its write waits for this row
        return { running };
      });
      const res = await commit.running;
      expect([res.status, res.body.code]).toEqual([409, 'IMPORT_STALE']);
      expect(await stored(id)).toEqual({ price: 100, deltas: [-80] });
      expect((await validate()).body.problems[0].issues[0].code).toBe('E_PRICE_BELOW_VARIANT');
    });
  });

  describe('products that are not public', () => {
    /** One product per way of not being public. */
    const hidden = new Map<string, { id: string; name: string }>();
    let open: { id: string };

    const batch = async (ids: string[], as?: string, placement?: 'saved') =>
      (await t.http().get(`${api}/products/batch`).query({ ids: ids.join(','), ...(placement ? { placement } : {}) }).set(as ? bearer(as) : {}).expect(200)).body as Row[];
    const buyer = async () => {
      const user = await registerUser(t);
      emails.push(user.email);
      const as = user.accessToken;
      const room = await t.http().post(`${api}/rooms/rect`).set(bearer(as)).send({ name: 'Room', width: 8, depth: 8, ceilingHeight: 3, openings: [{ wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, offset: 0 }] }).expect(201);
      const design = await t.http().post(`${api}/designs`).set(bearer(as)).send({ roomId: room.body.id, name: 'Design' }).expect(201);
      const scene = (ids: string[], over: object = {}): SceneDocument =>
        SceneDocumentSchema.parse({
          ...emptyScene(room.body.id as string),
          items: ids.map((productId, i) => ({ id: `item-${i}`, productId, assetVersion: 1, anchor: 'FLOOR', position: { x: 1 + (i % 6), y: 0, z: 2 + Math.floor(i / 6) }, rotationY: 0 })),
          ...over,
        });
      const id = design.body.id as string;
      const put = async (s: SceneDocument) =>
        t.http().put(`${api}/designs/${id}`).set(bearer(as)).send({ scene: s, baseVersion: (await t.prisma.design.findUniqueOrThrow({ where: { id } })).version });
      const store = (s: SceneDocument) => t.prisma.design.update({ where: { id }, data: { scene: s as unknown as Prisma.InputJsonValue, itemCount: s.items.length } });
      return { as, id, scene, put, store, openingId: room.body.document.openings[0].id as string };
    };

    beforeAll(async () => {
      open = await make();
      const now = new Date();
      hidden.set('draft', await make({}, { status: 'DRAFT' }));
      hidden.set('withdrawn', await make({}, { status: 'INACTIVE' }));
      hidden.set('deleted', await make({}, { status: 'DELETED', deletedAt: now }));
      hidden.set('taken down', await make({}, { takenDownAt: now, status: 'ACTIVE' }));
      hidden.set('test listing', await make({}, { isTestListing: true, status: 'ACTIVE' }));
      // A product of a store that lost its approval.
      const other = await registerVendor(t, `Suspended ${stamp}`);
      emails.push(other.email);
      const profile = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: other.email } } });
      vendorIds.push(profile.id);
      const { name, ...fields } = listing();
      hidden.set('store not approved', await t.prisma.product.create({
        data: { ...fields, name, slug: unique('p'), description: '', status: 'ACTIVE', anchorType: 'FLOOR', vendorId: profile.id }, select: { id: true, name: true },
      }));
      await t.prisma.vendorProfile.update({ where: { id: profile.id }, data: { status: 'SUSPENDED' } });
      // A product of an approved test store.
      const testStore = await registerVendor(t, `Test store ${stamp}`);
      emails.push(testStore.email);
      const testProfile = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: testStore.email } } });
      vendorIds.push(testProfile.id);
      await t.prisma.vendorProfile.update({ where: { id: testProfile.id }, data: { status: 'APPROVED', isTest: true } });
      hidden.set('test store', await t.prisma.product.create({
        data: { ...listing(), slug: unique('p'), description: '', status: 'ACTIVE', anchorType: 'FLOOR', vendorId: testProfile.id }, select: { id: true, name: true },
      }));
    });

    it('batch: a visitor and an account without them get only the public product', async () => {
      const ids = [open.id, ...[...hidden.values()].map((p) => p.id)];
      const stranger = (await buyer()).as;
      for (const placement of [undefined, 'saved'] as const) {
        for (const as of [undefined, stranger]) expect((await batch(ids, as, placement)).map((p) => p.id)).toEqual([open.id]);
      }
    });

    it('batch: the owner of a design that holds them gets them, marked unavailable; nobody else does', async () => {
      const owner = await buyer();
      const ids = [...hidden.values()].map((p) => p.id);
      await owner.store(owner.scene([open.id, ...ids]));
      const rows = await batch([open.id, ...ids], owner.as, 'saved');
      expect(rows.map((p) => p.id).sort()).toEqual([open.id, ...ids].sort());
      expect(rows.filter((p) => !p.available).map((p) => p.id).sort()).toEqual([...ids].sort());
      expect(await batch(ids, (await buyer()).as, 'saved')).toEqual([]);
      // Finishes and doors count as well; a deleted design gives nothing.
      const [finish, door] = ids;
      const base = owner.scene([]);
      await owner.store({ ...base, floor: { ...base.floor, productId: finish! }, openings: [{ openingId: owner.openingId, style: 'PANEL', color: 'oak', productId: door! }] } as SceneDocument);
      expect((await batch(ids, owner.as, 'saved')).map((p) => p.id).sort()).toEqual([finish, door].sort());
      await t.prisma.design.update({ where: { id: owner.id }, data: { deletedAt: new Date() } });
      expect(await batch(ids, owner.as, 'saved')).toEqual([]);
    });

    it('batch: an id that is only written into a text of the design gives no right', async () => {
      const user = await buyer();
      const draft = hidden.get('draft')!.id;
      const scene = user.scene([open.id]);
      await user.store({ ...scene, items: [{ ...scene.items[0]!, id: draft }] });
      expect(await batch([draft], user.as, 'saved')).toEqual([]);
    });

    it('batch: a session that ended is told so for saved ids, and is a visitor otherwise', async () => {
      const get = (query: object) => t.http().get(`${api}/products/batch`).query({ ids: open.id, ...query }).set({ authorization: 'Bearer expired' });
      expect((await get({ placement: 'saved' }).expect(401)).body.code).toBe('TOKEN_INVALID');
      await get({}).expect(200);
    });

    it('batch: a set tells nothing about a piece that is not public', async () => {
      const piece = { offsetX: 0, offsetY: 0, offsetZ: 0, rotationDelta: 0 };
      const [one, two] = [await make(), await make()];
      const set = await make({ isBundle: true, bundleMembers: [{ ...piece, productId: one.id }, { ...piece, productId: two.id, offsetX: 1 }] });
      expect((await batch([set.id]))[0]!.bundleMembers!.map((m) => m.product.id)).toEqual([one.id, two.id]);
      await t.prisma.product.update({ where: { id: two.id }, data: { status: 'DRAFT' } });
      const [row] = await batch([set.id]);
      expect(row).toMatchObject({ id: set.id, available: true, bundleMembers: [] });
      expect(JSON.stringify(row)).not.toContain(two.name);
    });

    it('save and check: a product that is not public is unknown to a design that does not hold it', async () => {
      const user = await buyer();
      for (const [why, product] of hidden) {
        const scene = user.scene([open.id, product.id]);
        const saved = await user.put(scene);
        expect([why, saved.status, saved.body.code]).toEqual([why, 400, 'PLACEMENT_BLOCKED']);
        expect(JSON.stringify(saved.body)).not.toContain(product.name);
        const checked = await t.http().post(`${api}/designs/${user.id}/check`).set(bearer(user.as)).send({ scene }).expect(201);
        expect(checked.body.validation.issues).toContainEqual(expect.objectContaining({ code: 'UNKNOWN_PRODUCT', itemIds: ['item-1'] }));
        expect(JSON.stringify(checked.body)).not.toContain(product.name);
      }
      expect((await user.put(user.scene([open.id]))).status).toBe(200);
    });

    it('save: a finish or a door the room does not have cannot carry one in either; an unknown id is answered alike', async () => {
      const user = await buyer();
      const base = user.scene([]);
      const finish = (id: string) => ({ ...base.defaultWall, productId: id });
      const places: [string, (id: string) => object][] = [
        ['SURFACE_PRODUCT_INVALID', (id) => ({ walls: [{ wallIndex: 40, material: finish(id) }] })],
        ['SURFACE_PRODUCT_INVALID', (id) => ({ structureFinishes: [{ structureId: 'gone', material: finish(id) }] })],
        ['OPENING_PRODUCT_INVALID', (id) => ({ openings: [{ openingId: 'gone', style: 'PANEL', color: 'oak', productId: id }] })],
      ];
      for (const [why, id] of [...[...hidden].map(([k, p]) => [k, p.id]), ['no such product', randomUUID()]] as [string, string][]) {
        for (const [code, over] of places) {
          const res = await user.put({ ...base, ...over(id) } as SceneDocument);
          expect([why, res.status, res.body.code]).toEqual([why, 422, code]);
        }
        expect(await batch([id], user.as, 'saved')).toEqual([]);
      }
    });

    it('the opening product route: a door that is not public is refused, a public one is taken', async () => {
      const user = await buyer();
      const pick = async (productId: string) =>
        t.http().post(`${api}/designs/${user.id}/opening-product`).set(bearer(user.as))
          .send({ openingId: user.openingId, productId, baseVersion: (await t.prisma.design.findUniqueOrThrow({ where: { id: user.id } })).version });
      const asDoor = (productId: string) => t.prisma.productOpeningSpec.create({ data: { productId, openingType: 'DOOR', operation: 'SINGLE_LEAF' } });
      for (const [why, product] of hidden) {
        await asDoor(product.id);
        const res = await pick(product.id);
        expect([why, res.status, res.body.code]).toEqual([why, 422, 'OPENING_PRODUCT_INVALID']);
        expect(JSON.stringify(res.body)).not.toContain(product.name);
        expect(await batch([product.id], user.as, 'saved')).toEqual([]);
      }
      const door = await make();
      await asDoor(door.id);
      expect((await pick(door.id)).status).toBeLessThan(300);
    });

    it('a stored design with unknown ids at a missing wall, a missing opening and the floor still saves with a new item', async () => {
      const user = await buyer();
      const base = user.scene([]);
      const old = {
        floor: { ...base.floor, productId: randomUUID() },
        walls: [{ wallIndex: 40, material: { ...base.defaultWall, productId: randomUUID() } }],
        openings: [{ openingId: 'gone', style: 'PANEL', color: 'oak', productId: randomUUID() }],
      };
      await user.store({ ...base, ...old } as SceneDocument);
      const saved = await user.put(user.scene([open.id], old));
      expect([saved.status, saved.body.scene?.items.length]).toEqual([200, 1]);
      expect(saved.body.scene.floor.productId).toBe(old.floor.productId);
    });

    it('home design apply and restore: a finish cannot carry one in either', async () => {
      const user = await registerUser(t);
      emails.push(user.email);
      const as = bearer(user.accessToken);
      const room = await t.http().post(`${api}/homes/capture/rooms`).set(as).send({
        captureKey: randomUUID(), name: 'Room', ceilingHeight: 2.6, floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], openings: [], capturedObjects: [],
        consent: true, consentVersion: 3, levelElevation: 0, levelName: 'Ground', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0,
      }).expect(201);
      const roomId = room.body.room.id as string;
      const set = await t.http().post(`${api}/homes/${room.body.homeId}/designs`).set(as).send({ name: 'Set' }).expect(201);
      const member = await t.http().put(`${api}/home-designs/${set.body.id}/members/${roomId}`).set(as).expect(200);
      const apply = (body: object) =>
        t.http().post(`${api}/home-designs/${set.body.id}/apply`).set(as).send({ target: { roomIds: [roomId] }, baseVersions: { [member.body.designId]: member.body.version }, ...body });
      const wall = { key: 'wall/white', productId: hidden.get('deleted')!.id };
      const value = await apply({ op: 'SET_FLOOR', value: wall }).expect(400);
      expect(JSON.stringify(value.body)).toContain('SURFACE_PRODUCT_INVALID');
      const restore = await apply({ op: 'SET_DEFAULT_WALL', restore: { [roomId]: wall } }).expect(400);
      expect(JSON.stringify(restore.body)).toContain('SURFACE_PRODUCT_INVALID');
      expect(await batch([wall.productId], user.accessToken, 'saved')).toEqual([]);
    });

    it('an item removed and brought back: a product withdrawn in between is still this design\'s', async () => {
      const [user, other] = [await buyer(), await buyer()];
      const [gone, extra] = [await make(), await make()];
      expect((await user.put(user.scene([gone.id]))).status).toBe(200);
      await t.prisma.product.update({ where: { id: gone.id }, data: { status: 'INACTIVE' } });
      expect((await user.put(user.scene([]))).status).toBe(200);
      // The design no longer names it; the person who placed it still sees it, so the undone item has its model.
      expect(await batch([gone.id], user.as, 'saved')).toMatchObject([{ id: gone.id, available: false }]);
      const undone = user.scene([gone.id, extra.id]);
      expect((await t.http().post(`${api}/designs/${user.id}/check`).set(bearer(user.as)).send({ scene: undone }).expect(201)).body.validation.ok).toBe(true);
      expect((await user.put(undone)).status).toBe(200);
      // Not for another account, and not for another design of the same person.
      expect((await other.put(other.scene([gone.id]))).body.code).toBe('PLACEMENT_BLOCKED');
      expect(await batch([gone.id], other.as, 'saved')).toEqual([]);
      const room = await t.http().post(`${api}/rooms/rect`).set(bearer(user.as)).send({ name: 'Second', width: 8, depth: 8, ceilingHeight: 3 }).expect(201);
      const second = await t.http().post(`${api}/designs`).set(bearer(user.as)).send({ roomId: room.body.id, name: 'Second' }).expect(201);
      const res = await t.http().put(`${api}/designs/${second.body.id}`).set(bearer(user.as)).send({ baseVersion: 1, scene: { ...user.scene([gone.id]), roomId: room.body.id } });
      expect(res.body.code).toBe('PLACEMENT_BLOCKED');
      // A deleted design gives nothing any more.
      await t.prisma.design.update({ where: { id: user.id }, data: { deletedAt: new Date() } });
      expect(await batch([gone.id], user.as, 'saved')).toEqual([]);
    });

    it('a design that already holds a withdrawn product opens, names it and saves again', async () => {
      const user = await buyer();
      const product = await make();
      expect((await user.put(user.scene([product.id]))).status).toBe(200);
      await t.prisma.product.update({ where: { id: product.id }, data: { status: 'INACTIVE' } });
      const opened = await t.http().get(`${api}/designs/${user.id}`).set(bearer(user.as)).expect(200);
      expect(JSON.stringify(opened.body.cost)).toContain(product.name);
      const moved = user.scene([product.id, product.id]);
      expect((await user.put(moved)).status).toBe(200);
      expect(await batch([product.id], user.as, 'saved')).toMatchObject([{ id: product.id, available: false }]);
      // Deleted by its vendor: still drawn, but the item must go before the next save (as before GENEL-25).
      await t.prisma.product.update({ where: { id: product.id }, data: { status: 'DELETED', deletedAt: new Date() } });
      expect(await batch([product.id], user.as, 'saved')).toMatchObject([{ id: product.id, available: false }]);
      const refused = await user.put(moved);
      expect([refused.status, refused.body.details?.issues?.[0]?.code]).toEqual([400, 'UNKNOWN_PRODUCT']);
      expect((await user.put(user.scene([]))).status).toBe(200);
    });

    it('reviews: none for a product that is not public', async () => {
      const user = await buyer();
      const product = await make();
      const author = await t.prisma.user.findUniqueOrThrow({ where: { email: emails.at(-1)! } });
      await t.prisma.productReview.create({ data: { productId: product.id, userId: author.id, rating: 5, body: 'Good', status: 'PUBLISHED' } });
      const read = async () => (await t.http().get(`${api}/products/${product.id}/reviews`).set(bearer(user.as)).expect(200)).body as unknown[];
      expect(await read()).toHaveLength(1);
      await t.prisma.product.update({ where: { id: product.id }, data: { status: 'INACTIVE' } });
      expect(await read()).toEqual([]);
    });
  });

  describe('public answers carry the contract\'s fields only', () => {
    it('product detail: variants', async () => {
      const { slug: page } = await make({ variants: [{ ...variant(5), sku: unique('SKU'), stock: 7, minStock: 3, leadTimeDays: 9 }] });
      const res = await t.http().get(`${api}/products/${page}`).expect(200);
      expect(Object.keys(res.body.variants[0]).sort()).toEqual(['available', 'id', 'name', 'priceDelta', 'productId', 'sortOrder', 'type', 'value']);
      expect(res.body.variants[0]).toMatchObject({ priceDelta: 5, available: true, sortOrder: 0 });
    });

    it('store page: locations', async () => {
      const res = await t.http().get(`${api}/vendors/${slug}`).expect(200);
      expect(Object.keys(res.body.locations[0]).sort()).toEqual(['address', 'city', 'createdAt', 'district', 'id', 'latitude', 'longitude', 'name', 'updatedAt']);
    });
  });
});
