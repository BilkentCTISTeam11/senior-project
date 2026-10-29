import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TestApp } from './helpers/app';

/**
 * CV2-09a1 with the activation gate ON. The env is parsed when AppModule is first imported, so this
 * file sets RECESS_ENABLED before importing the app helper (the gate-off file is recess-placement.e2e.ts).
 */
describe('CV2-09a1 gate on', () => {
  let t: TestApp;
  let categoryId: string;
  let rootId: string;
  let productId: string;
  let slug: string;
  let assetId: string;

  beforeAll(async () => {
    process.env.RECESS_ENABLED = 'true';
    const { createTestApp, unique } = await import('./helpers/app');
    const stamp = unique('recess-on');
    t = await createTestApp();
    const vendor = await t.prisma.vendorProfile.findFirstOrThrow({ where: { status: 'APPROVED' } }); // read-only FK reference
    const root = await t.prisma.category.create({ data: { name: stamp, slug: stamp, depth: 0 } });
    rootId = root.id;
    const leaf = await t.prisma.category.create({ data: { name: `${stamp} leaf`, slug: `${stamp}-leaf`, depth: 1, parentId: rootId } });
    categoryId = leaf.id;
    await t.prisma.categoryPlacementRule.create({
      data: { categoryId, defaultAnchor: 'SURFACE', defaultFixture: 'NONE', allowedAnchors: ['SURFACE'], acceptsRecessed: true },
    });
    const product = await t.prisma.product.create({
      data: { vendorId: vendor.id, categoryId, name: `Evye ${stamp}`, slug: `${stamp}-evye`, status: 'ACTIVE', price: 100, width: 0.6, depth: 0.5, height: 0.3, anchorType: 'SURFACE' },
    });
    productId = product.id;
    slug = product.slug;
    const asset = await t.prisma.asset3D.create({
      data: {
        productId, tier: 'TIER3_VENDOR_SCAN', sourceFormat: 'GLB', status: 'VALIDATED', isCurrent: true, version: 1,
        glbUrl: 'http://localhost:9000/x.glb', boundsWidth: 0.6, boundsDepth: 0.5, boundsHeight: 0.3,
        recessDepth: 0.2, recessShape: 'RECTANGLE',
      },
    });
    assetId = asset.id;
  });

  afterAll(async () => {
    delete process.env.RECESS_ENABLED;
    if (!t) return;
    try {
      if (productId) {
        await t.prisma.asset3D.deleteMany({ where: { productId } });
        await t.prisma.product.deleteMany({ where: { id: productId } });
      }
      if (categoryId) {
        await t.prisma.categoryPlacementRule.deleteMany({ where: { categoryId } });
        await t.prisma.category.deleteMany({ where: { id: categoryId } });
      }
      if (rootId) await t.prisma.category.deleteMany({ where: { id: rootId } });
    } finally {
      await t.close();
    }
  });

  const read = async () => {
    const batch = await t.http().get(`/api/v1/products/batch?ids=${productId}`).expect(200);
    const detail = await t.http().get(`/api/v1/products/${slug}`).expect(200);
    return { batch: batch.body[0], detail: detail.body };
  };

  it('resolves the raw depth of the current RECTANGLE asset on batch and detail with identical results', async () => {
    const { batch, detail } = await read();
    for (const body of [batch, detail]) {
      expect(body).toMatchObject({ acceptsRecessed: true, resolvedRecessDepth: 0.2, recessEligible: true, recessPlacementReason: null });
      expect(body.currentValidatedAsset).toMatchObject({ id: assetId, recessDepth: 0.2, recessShape: 'RECTANGLE', boundsHeight: 0.3 });
    }
  });

  it('applies the category fallback only to an authored RECTANGLE and keeps the rule value out of payloads', async () => {
    await t.prisma.asset3D.update({ where: { id: assetId }, data: { recessDepth: null } });
    await t.prisma.categoryPlacementRule.update({ where: { categoryId }, data: { defaultRecessDepth: 0.12 } });
    let { batch, detail } = await read();
    for (const body of [batch, detail]) expect(body).toMatchObject({ resolvedRecessDepth: 0.12, recessEligible: true, recessPlacementReason: null });
    await t.prisma.asset3D.update({ where: { id: assetId }, data: { recessShape: null } });
    ({ batch, detail } = await read());
    for (const body of [batch, detail]) {
      expect(body).toMatchObject({ resolvedRecessDepth: 0, recessEligible: false, recessPlacementReason: null });
      expect(JSON.stringify(body)).not.toContain('defaultRecessDepth');
    }
  });

  it('raw 0 stays ordinary, an unusable request is reported, and a non-current version is never a source', async () => {
    await t.prisma.asset3D.update({ where: { id: assetId }, data: { recessDepth: 0, recessShape: 'RECTANGLE' } });
    expect((await read()).batch).toMatchObject({ resolvedRecessDepth: 0, recessEligible: false, recessPlacementReason: null });
    await t.prisma.asset3D.update({ where: { id: assetId }, data: { recessDepth: 0.3 } }); // equals the measured height
    const unusable = await read();
    for (const body of [unusable.batch, unusable.detail]) expect(body).toMatchObject({ resolvedRecessDepth: 0, recessEligible: false, recessPlacementReason: 'recess-depth' });
    await t.prisma.asset3D.update({ where: { id: assetId }, data: { isCurrent: false } });
    const none = await read();
    expect(none.batch.currentValidatedAsset).toBeNull();
    // No current asset while the category default is positive: a request that needs no asset.
    for (const body of [none.batch, none.detail]) expect(body).toMatchObject({ resolvedRecessDepth: 0, recessEligible: false, recessPlacementReason: 'recess-depth' });
    expect(none.batch.asset).toMatchObject({ id: assetId, recessDepth: null, recessShape: null }); // legacy fallback leaks no raw metadata
  });
});
