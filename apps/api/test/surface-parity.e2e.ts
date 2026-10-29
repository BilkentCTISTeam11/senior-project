import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adminToken,
  bearer,
  createTestApp,
  loginAs,
  registerUser,
  registerVendor,
  type TestApp,
  unique,
} from './helpers/app';

/**
 * CV2-03r: publication readiness, kind immutability, the reopened public reads, takedown versus design references and the
 * guard-parity table (every database guard a user can reach answers 400, never 500). Real AppModule over HTTP.
 */
describe('surface products on main model: readiness, immutability and guard parity', () => {
  let t: TestApp;
  let vendor: string;
  let admin: string;
  let user: string;
  let leaf: { id: string; slug: string };
  let outside: { id: string };
  let roomId: string;
  let photo: Buffer;
  const stamp = unique('sp');
  const spec = { targets: ['FLOOR'], priceUnit: 'M2', repeatWidth: 1, repeatHeight: 1 };
  const api = '/api/v1';
  const http = () => t.http();

  const body = (over: Record<string, unknown> = {}) => ({
    name: `Finish ${unique('f')}`,
    kind: 'SURFACE',
    categoryId: leaf.id,
    price: 250,
    width: 1,
    depth: 1,
    height: 0.01,
    anchorType: 'FLOOR',
    surface: spec,
    ...over,
  });
  async function draft(over: Record<string, unknown> = {}): Promise<{ id: string; slug: string }> {
    const res = await http().post(`${api}/vendor/products`).set(bearer(vendor)).send(body(over)).expect(201);
    return res.body;
  }
  async function dress(id: string) {
    await http().post(`${api}/vendor/products/${id}/images`).set(bearer(vendor)).attach('file', photo, 'p.png').expect(201);
    await http().post(`${api}/vendor/products/${id}/surface-textures/color`).set(bearer(vendor)).attach('file', photo, 'c.png').expect(201);
  }
  const activate = (id: string) => http().post(`${api}/vendor/products/${id}/activate`).set(bearer(vendor)).send({});

  beforeAll(async () => {
    t = await createTestApp();
    const a = await registerVendor(t, `Parity ${stamp}`);
    admin = await adminToken(t);
    const me = await http().get(`${api}/vendor/me`).set(bearer(a.accessToken)).expect(200);
    await http().post(`${api}/admin/vendors/${me.body.id}/approve`).set(bearer(admin)).send({}).expect(201);
    vendor = await loginAs(t, a.email, a.password);
    user = (await registerUser(t)).accessToken;
    const root = await t.prisma.category.findUniqueOrThrow({ where: { slug: 'yuzey-malzemeleri' } });
    leaf = await t.prisma.category.create({
      data: { slug: `${stamp}-leaf`, name: `${stamp}-leaf`, depth: root.depth + 1, parentId: root.id },
      select: { id: true, slug: true },
    });
    outside = await t.prisma.category.create({ data: { slug: `${stamp}-out`, name: `${stamp}-out`, depth: 0 }, select: { id: true } });
    photo = await sharp({ create: { width: 32, height: 16, channels: 3, background: '#b39977' } }).png().toBuffer();
    const room = await http().post(`${api}/rooms/rect`).set(bearer(user)).send({ name: 'Room', width: 4, depth: 3, ceilingHeight: 2.5 }).expect(201);
    roomId = room.body.id;
  });
  afterAll(async () => {
    await t?.close();
  });

  it('keeps the kind fixed: another kind is 400 PRODUCT_KIND_IMMUTABLE, the same kind edits normally', async () => {
    const p = await draft();
    const other = await http().patch(`${api}/vendor/products/${p.id}`).set(bearer(vendor)).send({ kind: 'OBJECT', name: 'Changed' }).expect(400);
    expect(other.body.code).toBe('PRODUCT_KIND_IMMUTABLE');
    const unchanged = await t.prisma.product.findUniqueOrThrow({ where: { id: p.id } });
    expect(unchanged.kind).toBe('SURFACE');
    expect(unchanged.name).not.toBe('Changed');
    await http().patch(`${api}/vendor/products/${p.id}`).set(bearer(vendor)).send({ kind: 'SURFACE', name: 'Renamed' }).expect(200);
  });

  it('publishes only a complete finish: spec, price and category are checked at activate', async () => {
    const free = await draft({ price: 0 });
    await dress(free.id);
    const price = await activate(free.id).expect(400);
    expect(price.body.code).toBe('SURFACE_PRICE_INVALID');
    const elsewhere = await draft({ categoryId: outside.id });
    await dress(elsewhere.id);
    const category = await activate(elsewhere.id).expect(400);
    expect(category.body.code).toBe('SURFACE_CATEGORY_INVALID');
    // Drafts are free to sit anywhere (#25 behaviour); fixing the category makes it publishable.
    await http().patch(`${api}/vendor/products/${elsewhere.id}`).set(bearer(vendor)).send({ categoryId: leaf.id }).expect(200);
    await activate(elsewhere.id).expect(201);
  });

  it('cannot edit an ACTIVE finish into an unpublishable state', async () => {
    const p = await draft();
    await dress(p.id);
    await activate(p.id).expect(201);
    const price = await http().patch(`${api}/vendor/products/${p.id}`).set(bearer(vendor)).send({ price: 0 }).expect(400);
    expect(price.body.code).toBe('SURFACE_PRICE_INVALID');
    const category = await http().patch(`${api}/vendor/products/${p.id}`).set(bearer(vendor)).send({ categoryId: outside.id }).expect(400);
    expect(category.body.code).toBe('SURFACE_CATEGORY_INVALID');
    const map = await http().delete(`${api}/vendor/products/${p.id}/surface-textures/color`).set(bearer(vendor)).expect(400);
    expect(map.body.code).toBe('SURFACE_SPEC_INVALID');
    const row = await t.prisma.product.findUniqueOrThrow({ where: { id: p.id }, include: { surface: true } });
    expect(Number(row.price)).toBe(250);
    expect(row.categoryId).toBe(leaf.id);
    expect(row.surface?.colorMapUrl).toBeTruthy();
  });

  it('lists both kinds by default and honours the kind filter; a surface payload carries no 3D', async () => {
    const p = await draft();
    await dress(p.id);
    await activate(p.id).expect(201);
    const both = await http().get(`${api}/products`).query({ category: leaf.slug }).expect(200);
    const card = both.body.items.find((i: { id: string }) => i.id === p.id);
    expect(card).toMatchObject({ kind: 'SURFACE', has3d: false });
    const objects = await http().get(`${api}/products`).query({ category: leaf.slug, kind: 'OBJECT' }).expect(200);
    expect(objects.body.items.map((i: { id: string }) => i.id)).not.toContain(p.id);
    const batch = await http().get(`${api}/products/batch?ids=${p.id}`).expect(200);
    expect(batch.body[0]).toMatchObject({ kind: 'SURFACE', asset: null, assetVersions: [] });
    const detail = await http().get(`${api}/products/${p.slug}`).expect(200);
    expect(detail.body).toMatchObject({ kind: 'SURFACE', asset: null });
  });

  it('admin takedown of a finish stops new design references (422) while an unchanged old reference still saves', async () => {
    const p = await draft();
    await dress(p.id);
    await activate(p.id).expect(201);
    const design = await http().post(`${api}/designs`).set(bearer(user)).send({ roomId, name: 'Takedown' }).expect(201);
    const first = await http()
      .put(`${api}/designs/${design.body.id}`)
      .set(bearer(user))
      .send({ baseVersion: 1, scene: { ...design.body.scene, floor: { key: 'floor/oak-light', productId: p.id } } })
      .expect(200);
    // The admin products list handles surfaces too: detail answers with the finish and its readiness checks.
    const detail = await http().get(`${api}/admin/products/${p.id}`).set(bearer(admin)).expect(200);
    expect(detail.body).toMatchObject({ id: p.id, kind: 'SURFACE', model: null });
    expect(detail.body.checks.failed).not.toContain('category');
    await http().post(`${api}/admin/products/${p.id}/take-down`).set(bearer(admin)).send({ reasonCode: 'COPYRIGHT', note: 'Not allowed.' }).expect(201);
    await http().get(`${api}/products/${p.slug}`).expect(404);
    const stale = await http()
      .put(`${api}/designs/${design.body.id}`)
      .set(bearer(user))
      .send({ baseVersion: first.body.version, scene: first.body.scene, name: 'Unchanged ref' })
      .expect(200);
    expect(stale.body.cost.surfaceLines).toEqual([]);
    const changed = await http()
      .put(`${api}/designs/${design.body.id}`)
      .set(bearer(user))
      .send({ baseVersion: stale.body.version, scene: { ...stale.body.scene, floor: { ...stale.body.scene.floor, key: 'floor/changed' } } })
      .expect(422);
    expect(changed.body.code).toBe('SURFACE_PRODUCT_INVALID');
    await http().post(`${api}/admin/products/${p.id}/restore`).set(bearer(admin)).send({ note: 'Fine again.' }).expect(201);
    await http().get(`${api}/products/${p.slug}`).expect(200);
  });

  it('a surface id among the placed items stays a blocked unknown product', async () => {
    const p = await draft();
    await dress(p.id);
    await activate(p.id).expect(201);
    // The free plan allows one design: reuse the one the takedown test made.
    const list = await http().get(`${api}/designs`).query({ roomId }).set(bearer(user)).expect(200);
    const design = await http().get(`${api}/designs/${list.body[0].id}`).set(bearer(user)).expect(200);
    const item = { id: randomUUID(), productId: p.id, variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' };
    const res = await http()
      .put(`${api}/designs/${design.body.id}`)
      .set(bearer(user))
      .send({ baseVersion: design.body.version, scene: { ...design.body.scene, items: [item] } })
      .expect(400);
    expect(res.body.code).toBe('PLACEMENT_BLOCKED');
  });

  it('judges the category by the whole chain: a hidden ancestor blocks publishing, a non-leaf cannot be picked', async () => {
    const root = await t.prisma.category.findUniqueOrThrow({ where: { slug: 'yuzey-malzemeleri' } });
    const mid = await t.prisma.category.create({ data: { slug: `${stamp}-mid`, name: 'mid', depth: root.depth + 1, parentId: root.id, status: 'HIDDEN' } });
    const deep = await t.prisma.category.create({ data: { slug: `${stamp}-deep`, name: 'deep', depth: mid.depth + 1, parentId: mid.id } });
    const p = await draft({ categoryId: deep.id });
    await dress(p.id);
    expect((await activate(p.id).expect(400)).body.code).toBe('SURFACE_CATEGORY_INVALID');
    await t.prisma.category.update({ where: { id: mid.id }, data: { status: 'ACTIVE' } });
    await activate(p.id).expect(201);
    // A parent category is refused as a pick (CATEGORY_NOT_LEAF), so an ACTIVE finish never ends up on the root itself.
    const parent = await http().patch(`${api}/vendor/products/${p.id}`).set(bearer(vendor)).send({ categoryId: mid.id }).expect(400);
    expect(parent.body.code).toBe('CATEGORY_NOT_LEAF');
    await t.prisma.category.update({ where: { id: mid.id }, data: { status: 'HIDDEN' } });
    const hidden = await http().patch(`${api}/vendor/products/${p.id}`).set(bearer(vendor)).send({ name: 'Edit under a hidden chain' }).expect(400);
    expect(hidden.body.code).toBe('SURFACE_CATEGORY_INVALID');
  });

  it('the admin checks use the surface meaning: category by the chain, price and tile size, one image', async () => {
    const odd = await draft({ categoryId: outside.id, price: 0 });
    const detail = await http().get(`${api}/admin/products/${odd.id}`).set(bearer(admin)).expect(200);
    expect(detail.body.checks.productKind).toBe('SURFACE');
    expect(detail.body.checks.failed).toEqual(expect.arrayContaining(['category', 'dimensions', 'images']));
    expect(detail.body.checks.failed).not.toContain('materials');
    expect(detail.body.checks.failed).not.toContain('placement');
    await dress(odd.id);
    await http().patch(`${api}/vendor/products/${odd.id}`).set(bearer(vendor)).send({ categoryId: leaf.id, price: 120, description: 'x'.repeat(130) }).expect(200);
    await activate(odd.id).expect(201);
    const ok = await http().get(`${api}/admin/products/${odd.id}`).set(bearer(admin)).expect(200);
    expect(ok.body.checks.failed).toEqual([]);
    const queue = await http().get(`${api}/admin/products/moderation`).query({ q: ok.body.name }).set(bearer(admin)).expect(200);
    expect(queue.body.items.find((i: { id: string }) => i.id === odd.id)).toMatchObject({ productKind: 'SURFACE', failedChecks: [] });
  });

  describe('guard parity: database guards answer 400, never 500', () => {
    it('duplicate targets', async () => {
      const res = await http().post(`${api}/vendor/products`).set(bearer(vendor)).send(body({ surface: { ...spec, targets: ['FLOOR', 'FLOOR'] } })).expect(400);
      expect(res.body.code).toBe('SURFACE_SPEC_INVALID');
      expect(res.body.details.field).toBe('targets');
    });

    it('a surface as bundle member', async () => {
      const surface = await draft();
      const res = await http()
        .post(`${api}/vendor/products`)
        .set(bearer(vendor))
        .send({
          name: `Bundle ${unique('b')}`,
          categoryId: outside.id,
          price: 10,
          width: 1,
          depth: 1,
          height: 1,
          anchorType: 'FLOOR',
          isBundle: true,
          bundleMembers: [{ productId: surface.id }],
        })
        .expect(400);
      expect(res.body.code).toBe('BUNDLE_MEMBER_UNKNOWN');
    });

    it('a model request, a 3D upload and a parametric model on a surface', async () => {
      const surface = await draft();
      const request = await http().post(`${api}/vendor/model-requests`).set(bearer(vendor)).field('productId', surface.id).expect(400);
      expect(request.body.code).toBe('PRODUCT_KIND_UNSUPPORTED');
      const upload = await http()
        .post(`${api}/vendor/products/${surface.id}/assets/upload`)
        .set(bearer(vendor))
        .attach('file', Buffer.from('glTF'), 'm.glb')
        .expect(400);
      expect(upload.body.code).toBe('SURFACE_SPEC_INVALID');
      await http().post(`${api}/vendor/products/${surface.id}/assets/parametric`).set(bearer(vendor)).send({}).expect(400);
    });

    it('a stock update naming a surface', async () => {
      const surface = await draft();
      const res = await http().patch(`${api}/vendor/stock`).set(bearer(vendor)).send({ items: [{ productId: surface.id, stock: 3 }] }).expect(400);
      expect(res.body.code).toBe('PRODUCT_KIND_UNSUPPORTED');
      const row = await t.prisma.product.findUniqueOrThrow({ where: { id: surface.id } });
      expect(row.stock).toBeNull();
    });

    it('a CSV import row whose SKU is a surface is reported as an error and changes nothing', async () => {
      const surface = await draft({ sku: `SRF-${stamp}` });
      const csv = ['Ürün adı;Ürün kodu (SKU);Fiyat;Stok;Kategori', `Finish;SRF-${stamp};100;9;${stamp}-leaf`].join('\r\n');
      const up = await http().post(`${api}/vendor/imports`).set(bearer(vendor)).attach('file', Buffer.from(csv, 'utf8'), 'u.csv').expect(201);
      const v = await http().post(`${api}/vendor/imports/${up.body.id}/validate`).set(bearer(vendor)).send({ mapping: up.body.suggestedMapping }).expect(201);
      expect(v.body.counts).toMatchObject({ total: 1, error: 1 });
      expect(v.body.problems[0].issues[0].code).toBe('E_PRODUCT_KIND_UNSUPPORTED');
      const done = await http().post(`${api}/vendor/imports/${up.body.id}/commit`).set(bearer(vendor));
      expect(done.status).toBeLessThan(500);
      const row = await t.prisma.product.findUniqueOrThrow({ where: { id: surface.id } });
      expect(row.stock).toBeNull();
    });

    it('the bundle flag or an opening spec on a surface, at create and at update', async () => {
      const bundle = await http().post(`${api}/vendor/products`).set(bearer(vendor)).send(body({ isBundle: true })).expect(400);
      expect(bundle.body.code).toBe('SURFACE_SPEC_INVALID');
      const opening = { openingType: 'DOOR', operation: 'SINGLE_LEAF' };
      const createOpening = await http().post(`${api}/vendor/products`).set(bearer(vendor)).send(body({ opening })).expect(400);
      expect(createOpening.body.code).toBe('OPENING_SPEC_INVALID');
      const surface = await draft();
      const patchBundle = await http().patch(`${api}/vendor/products/${surface.id}`).set(bearer(vendor)).send({ isBundle: true }).expect(400);
      expect(patchBundle.body.code).toBe('SURFACE_SPEC_INVALID');
      const patchOpening = await http().patch(`${api}/vendor/products/${surface.id}`).set(bearer(vendor)).send({ opening }).expect(400);
      expect(patchOpening.body.code).toBe('OPENING_SPEC_INVALID');
      const row = await t.prisma.product.findUniqueOrThrow({ where: { id: surface.id }, include: { opening: true } });
      expect(row.isBundle).toBe(false);
      expect(row.opening).toBeNull();
    });

    it('the database itself still refuses what the API would have caught', async () => {
      const surface = await draft();
      await expect(t.prisma.product.update({ where: { id: surface.id }, data: { stock: 4 } })).rejects.toThrow();
      await expect(t.prisma.productSurfaceSpec.update({ where: { productId: surface.id }, data: { targets: ['WALL', 'WALL'] } })).rejects.toThrow();
    });
  });
});
