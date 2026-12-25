import sharp from 'sharp';
import { pricedSurface, summarizeCost } from '@keyif/scene-engine';
import { StorageService } from '../src/storage/storage.service';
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

describe('surface catalog and design costs', () => {
  let t: TestApp;
  let vendor: string;
  let user: string;
  let categoryId: string;
  let productId: string;
  let roomId: string;
  let photo: Buffer;
  const stamp = unique('surface');
  const surface = { targets: ['FLOOR'], priceUnit: 'M2', repeatWidth: 1, repeatHeight: 1 };
  const input = () => ({
    name: `Parquet ${stamp}`,
    kind: 'SURFACE',
    categoryId,
    price: 250,
    width: 1,
    depth: 1,
    height: 0.01,
    anchorType: 'FLOOR',
    surface,
  });
  beforeAll(async () => {
    t = await createTestApp();
    const a = await registerVendor(t, `Surface ${stamp}`);
    const admin = await adminToken(t);
    // The admin vendor list is paged since main's admin panel; read the vendor's own id instead.
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(a.accessToken)).expect(200);
    await t
      .http()
      .post(`/api/v1/admin/vendors/${me.body.id}/approve`)
      .set(bearer(admin))
      .send({})
      .expect(201);
    vendor = await loginAs(t, a.email, a.password);
    user = (await registerUser(t)).accessToken;
    // CV2-03r: a surface is published under a leaf of Yüzey Malzemeleri (drafts may sit anywhere).
    const surfaceRoot = await t.prisma.category.findUniqueOrThrow({ where: { slug: 'yuzey-malzemeleri' } });
    categoryId = (
      await t.prisma.category.create({
        data: { slug: stamp, name: stamp, depth: surfaceRoot.depth + 1, parentId: surfaceRoot.id },
      })
    ).id;
    photo = await sharp({ create: { width: 32, height: 16, channels: 3, background: '#b39977' } })
      .png()
      .toBuffer();
    const r = await t
      .http()
      .post('/api/v1/rooms/rect')
      .set(bearer(user))
      .send({ name: 'Surface room', width: 4, depth: 3, ceilingHeight: 2.5 })
      .expect(201);
    roomId = r.body.id;
  });
  afterAll(async () => {
    await t?.close();
  });
  it('rejects missing specs and incomplete paint through the service', async () => {
    const bad = await t
      .http()
      .post('/api/v1/vendor/products')
      .set(bearer(vendor))
      .send({ ...input(), surface: undefined })
      .expect(400);
    expect(bad.body.code).toBe('SURFACE_SPEC_INVALID');
    const paint = await t
      .http()
      .post('/api/v1/vendor/products')
      .set(bearer(vendor))
      .send({ ...input(), surface: { ...surface, priceUnit: 'LITRE', coverageM2PerLitre: 10 } })
      .expect(400);
    expect(paint.body.code).toBe('SURFACE_SPEC_INVALID');
    expect(paint.body.details.field).toBe('paintHex');
  });
  it('creates a draft, requires its colour map, uploads and activates it', async () => {
    const created = await t
      .http()
      .post('/api/v1/vendor/products')
      .set(bearer(vendor))
      .send(input())
      .expect(201);
    productId = created.body.id;
    const blocked = await t
      .http()
      .post(`/api/v1/vendor/products/${productId}/activate`)
      .set(bearer(vendor))
      .send({})
      .expect(400);
    expect(blocked.body.code).toBe('SURFACE_SPEC_INVALID');
    await t
      .http()
      .post(`/api/v1/vendor/products/${productId}/images`)
      .set(bearer(vendor))
      .attach('file', photo, 'photo.png')
      .expect(201);
    const texture = await t
      .http()
      .post(`/api/v1/vendor/products/${productId}/surface-textures/color`)
      .set(bearer(vendor))
      .attach('file', photo, 'color.png')
      .expect(201);
    expect(texture.body.colorMapUrl).toMatch(/\.jpg$/);
    await t
      .http()
      .post(`/api/v1/vendor/products/${productId}/activate`)
      .set(bearer(vendor))
      .send({})
      .expect(201);
  });
  it('returns specs in batch, detail and filtered search', async () => {
    const batch = await t.http().get(`/api/v1/products/batch?ids=${productId}`).expect(200);
    expect(batch.body[0]).toMatchObject({
      kind: 'SURFACE',
      surface: { priceUnit: 'M2', targets: ['FLOOR'] },
      opening: null,
      asset: null,
    });
    const detail = await t.http().get(`/api/v1/products/${batch.body[0].slug}`).expect(200);
    // CV2-18: every source of a SURFACE product for the editor carries the category slug (batch also serves the share view).
    expect(batch.body[0].categorySlug).toBe(stamp);
    expect(detail.body.categorySlug).toBe(stamp);
    expect(detail.body.surface.colorMapUrl).toBeTruthy();
    const found = await t
      .http()
      .get(`/api/v1/products?kind=SURFACE&surfaceTarget=FLOOR&category=${stamp}`)
      .expect(200);
    expect(found.body.items.map((p: { id: string }) => p.id)).toContain(productId);
    const absent = await t
      .http()
      .get(`/api/v1/products?kind=SURFACE&surfaceTarget=CEILING&category=${stamp}`)
      .expect(200);
    expect(absent.body.total).toBe(0);
  });
  it('saves and reads floor costs, CV2-18 §6.3 parity (editor batch -> pricedSurface -> summarizeCost equals the API cost), and rejects the wrong target', async () => {
    const design = await t
      .http()
      .post('/api/v1/designs')
      .set(bearer(user))
      .send({ roomId, name: 'Surface cost' })
      .expect(201);
    const saved = await t
      .http()
      .put(`/api/v1/designs/${design.body.id}`)
      .set(bearer(user))
      .send({
        baseVersion: 1,
        scene: { ...design.body.scene, floor: { key: 'floor/oak-light', productId } },
      })
      .expect(200);
    expect(saved.body.cost.surfaceLines[0]).toMatchObject({ area: 12, quantity: 12, total: 3000 });
    const read = await t
      .http()
      .get(`/api/v1/designs/${design.body.id}`)
      .set(bearer(user))
      .expect(200);
    expect(read.body.cost.surfaceLines).toEqual(saved.body.cost.surfaceLines);
    // CV2-18: an unknown category and no override bill the net area (wastePct 0); the vendor override and pack size apply on read.
    expect(saved.body.cost.surfaceLines[0].wastePct).toBe(0);
    await t.prisma.productSurfaceSpec.update({ where: { productId }, data: { wastePct: 10 } });
    const withWaste = await t.http().get(`/api/v1/designs/${design.body.id}`).set(bearer(user)).expect(200);
    expect(withWaste.body.cost.surfaceLines[0]).toMatchObject({ area: 12, wastePct: 10, quantity: 13.2, total: 3300 });
    await t.prisma.productSurfaceSpec.update({ where: { productId }, data: { packM2: 2.4 } });
    const withPacks = await t.http().get(`/api/v1/designs/${design.body.id}`).set(bearer(user)).expect(200);
    expect(withPacks.body.cost.surfaceLines[0]).toMatchObject({ packs: 6, packM2: 2.4, quantity: 14.4, total: 3600 });
    // === CV2-18 §6.3 PARITY TEST ===
    // CV2-18 §6.3 parity: the editor path (batch payload -> pricedSurface -> summarizeCost) equals the API cost.
    const batch = (await t.http().get(`/api/v1/products/batch?ids=${productId}`).expect(200)).body[0];
    expect(batch.categorySlug).toBe(stamp);
    const webCost = summarizeCost(
      withPacks.body.scene,
      new Map([
        [
          productId,
          {
            surface: pricedSurface(batch.surface, batch.categorySlug),
            productId,
            name: batch.name,
            price: batch.price,
            currency: batch.currency,
            vendor: batch.vendor,
            variants: [],
          },
        ],
      ]),
      (await t.http().get(`/api/v1/rooms/${roomId}`).set(bearer(user)).expect(200)).body.document,
    );
    const pick = (lines: Record<string, unknown>[]) =>
      lines.map(({ wastePct, wasteSource, packs, packM2, quantity, total, area }) => ({ wastePct, wasteSource, packs, packM2, quantity, total, area }));
    expect(pick(webCost.surfaceLines as never)).toEqual(pick(withPacks.body.cost.surfaceLines));
    // NOT asserted here: the share view. `SharingService.publicView` collects `publishedIds` from scene ITEMS only, so a shared design
    // never prices its surface products (surfaceLines is [] there, before and after CV2-18). Reported to the orchestrator.
    await t.prisma.productSurfaceSpec.update({ where: { productId }, data: { wastePct: null, packM2: null } });
    await t.prisma.productSurfaceSpec.update({ where: { productId }, data: { targets: ['WALL'] } });
    const wrong = await t
      .http()
      .put(`/api/v1/designs/${design.body.id}`)
      .set(bearer(user))
      .send({
        baseVersion: 2,
        scene: { ...saved.body.scene, floor: { ...saved.body.scene.floor, key: 'floor/changed' } },
      })
      .expect(422);
    expect(wrong.body.code).toBe('SURFACE_PRODUCT_INVALID');
  });
  it('accepts unchanged inactive and deleted refs but rejects changed stale refs', async () => {
    await t.prisma.productSurfaceSpec.update({
      where: { productId },
      data: { targets: ['FLOOR'] },
    });
    const list = await t
      .http()
      .get(`/api/v1/designs?roomId=${roomId}`)
      .set(bearer(user))
      .expect(200);
    let design = await t
      .http()
      .get(`/api/v1/designs/${list.body[0].id}`)
      .set(bearer(user))
      .expect(200);
    await t.prisma.product.update({ where: { id: productId }, data: { status: 'INACTIVE' } });
    for (const deleted of [false, true]) {
      if (deleted)
        await t.prisma.product.update({
          where: { id: productId },
          data: { status: 'DELETED', deletedAt: new Date() },
        });
      const saved = await t
        .http()
        .put(`/api/v1/designs/${design.body.id}`)
        .set(bearer(user))
        .send({
          baseVersion: design.body.version,
          scene: design.body.scene,
          name: 'Edited with stale surface',
        })
        .expect(200);
      expect(saved.body.cost.surfaceLines).toEqual([]);
      expect(saved.body.cost.unpriced).toContain('surface:FLOOR');
      const read = await t
        .http()
        .get(`/api/v1/designs/${design.body.id}`)
        .set(bearer(user))
        .expect(200);
      expect(read.body.cost.unpriced).toContain('surface:FLOOR');
      await t
        .http()
        .put(`/api/v1/designs/${design.body.id}`)
        .set(bearer(user))
        .send({
          baseVersion: saved.body.version,
          scene: {
            ...saved.body.scene,
            floor: { ...saved.body.scene.floor, key: 'floor/changed' },
          },
        })
        .expect(422);
      design = saved;
    }
    await t.prisma.product.update({
      where: { id: productId },
      data: { status: 'ACTIVE', deletedAt: null },
    });
  });
  it('ignores invalid wall indexes for validation and cost', async () => {
    const list = await t
      .http()
      .get(`/api/v1/designs?roomId=${roomId}`)
      .set(bearer(user))
      .expect(200);
    const design = await t
      .http()
      .get(`/api/v1/designs/${list.body[0].id}`)
      .set(bearer(user))
      .expect(200);
    const put = (walls: object[]) =>
      t
        .http()
        .put(`/api/v1/designs/${design.body.id}`)
        .set(bearer(user))
        .send({ baseVersion: design.body.version, scene: { ...design.body.scene, walls } });
    // GENEL-25: a new reference must name a product that is offered, also on a wall the room does not have.
    const unknown = { key: 'wall/white', productId: '00000000-0000-4000-8000-000000000099' };
    expect((await put([{ wallIndex: 100, material: unknown }]).expect(422)).body.code).toBe('SURFACE_PRODUCT_INVALID');
    const saved = await put([{ wallIndex: 99, material: { key: 'wall/white', productId } }]).expect(200);
    expect(saved.body.cost.surfaceLines).toHaveLength(1);
    expect(saved.body.cost.surfaceLines[0].target).toBe('FLOOR');
    expect(saved.body.cost.unpriced).toEqual([]);
  });
  it('keeps costs for a legacy design unchanged', async () => {
    // Reuse the existing design to stay within the free-user quota.
    const list = await t
      .http()
      .get(`/api/v1/designs?roomId=${roomId}`)
      .set(bearer(user))
      .expect(200);
    // GET /designs is slim (no scene); fetch the full design for PUT.
    const detail = await t
      .http()
      .get(`/api/v1/designs/${list.body[0].id}`)
      .set(bearer(user))
      .expect(200);
    const design = detail.body;
    const saved = await t
      .http()
      .put(`/api/v1/designs/${design.id}`)
      .set(bearer(user))
      .send({
        baseVersion: design.version,
        scene: { ...design.scene, floor: { key: 'floor/oak-light' } },
      })
      .expect(200);
    expect(saved.body.cost).toMatchObject({
      lines: [],
      surfaceLines: [],
      vendors: [],
      total: 0,
      itemCount: 0,
      unpriced: [],
    });
  });
  it('removes replaced and deleted map objects without deleting photographs', async () => {
    const storage = t.app.get(StorageService);
    const keyOf = (url: string) => url.slice(storage.publicUrlFor('').length);
    const upload = () =>
      t
        .http()
        .post(`/api/v1/vendor/products/${productId}/surface-textures/normal`)
        .set(bearer(vendor))
        .attach('file', photo, 'normal.png')
        .expect(201);
    const first = await upload();
    expect(await storage.exists(keyOf(first.body.normalMapUrl))).toBe(true);
    const second = await upload();
    expect(await storage.exists(keyOf(first.body.normalMapUrl))).toBe(false);
    expect(await storage.exists(keyOf(second.body.normalMapUrl))).toBe(true);
    await t
      .http()
      .delete(`/api/v1/vendor/products/${productId}/surface-textures/normal`)
      .set(bearer(vendor))
      .expect(200);
    expect(await storage.exists(keyOf(second.body.normalMapUrl))).toBe(false);
    const image = await t.prisma.productImage.findFirstOrThrow({ where: { productId } });
    // A URL outside the product's surface namespace must never be removed from storage.
    await t.prisma.productSurfaceSpec.update({
      where: { productId },
      data: { normalMapUrl: image.url },
    });
    await t
      .http()
      .delete(`/api/v1/vendor/products/${productId}/surface-textures/normal`)
      .set(bearer(vendor))
      .expect(200);
    expect(await storage.exists(image.objectKey)).toBe(true);
  });
  it('keeps paint texture-free and protects active colour maps', async () => {
    const paint = await t
      .http()
      .post('/api/v1/vendor/products')
      .set(bearer(vendor))
      .send({
        ...input(),
        name: `Paint ${stamp}`,
        surface: {
          ...surface,
          targets: ['WALL', 'CEILING'],
          priceUnit: 'LITRE',
          paintHex: '#ffffff',
          coverageM2PerLitre: 10,
          coats: 2,
        },
      })
      .expect(201);
    await t
      .http()
      .post(`/api/v1/vendor/products/${paint.body.id}/surface-textures/normal`)
      .set(bearer(vendor))
      .attach('file', photo, 'normal.png')
      .expect(400);
    await t
      .http()
      .delete(`/api/v1/vendor/products/${productId}/surface-textures/color`)
      .set(bearer(vendor))
      .expect(400);
  });
});
