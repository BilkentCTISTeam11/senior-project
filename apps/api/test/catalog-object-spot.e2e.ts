import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adminToken,
  bearer,
  createTestApp,
  registerVendor,
  type TestApp,
  unique,
} from './helpers/app';

/**
 * CV2-16c1 §6.4: an imported Renoda Stüdyo spot (OBJECT, CEILING, SPOT) of an importer-bound vendor with the provenance rows `--kind object`
 * writes (BULK_OBJECT batch, `renoda-blender` source product, one model row, two source image rows): list/detail/batch (`priceIndicative`,
 * `fixtureType`, both asset URLs) and `/credits` (Renoda's own CC0 output is never credited: groups, items and `total` unchanged). Fixtures
 * are this run's own rows (stamped), removed in afterAll. No object storage is written.
 */
describe('catalog object spot (CV2-16c1)', () => {
  let t: TestApp;
  const stamp = unique('spot');
  const sha = (c: string) => c.repeat(64);
  const batchId = randomUUID();
  const importId = randomUUID();
  const emails: string[] = [];
  const productId = randomUUID();
  const assetId = randomUUID();
  const sourceProductId = randomUUID();
  const modelId = randomUUID();
  const imageIds = [randomUUID(), randomUUID()];
  const slug = `siva-ustu-ince-led-spot-${stamp}`;
  const key = `renoda-blender:spot-${stamp}`.toLowerCase().replace(/[^a-z0-9:-]/g, '-');
  const base = 'http://localhost:9000/keyif-catalog/catalog/objects/renoda-blender';
  const glbUrl = `${base}/spot/${sha('1')}.glb`;
  const mobileGlbUrl = `${base}/spot/${sha('2')}.glb`;

  const credits = async () => (await t.http().get('/api/v1/credits').expect(200)).body;
  /** Public model rows: all of them (the pre-16c1 `/credits` count) and those of a non-credited source. */
  const modelRowCounts = async () => {
    const [row] = await t.prisma.$queryRaw<{ all_rows: bigint; other_rows: bigint }[]>`
      SELECT count(*)::bigint AS all_rows,
             count(*) FILTER (WHERE sp.source NOT IN ('abo','renoda-fixture','renoda-sam3d'))::bigint AS other_rows
      FROM catalog_source_models sm JOIN catalog_source_products sp ON sp.id = sm.source_product_id
      JOIN products p ON p.id = sm.product_id JOIN vendor_profiles v ON v.id = p.vendor_id
      WHERE p.status = 'ACTIVE' AND p.deleted_at IS NULL AND p.taken_down_at IS NULL AND v.status = 'APPROVED'`;
    return { all: Number(row!.all_rows), other: Number(row!.other_rows) };
  };
  let beforeCounts: { all: number; other: number };
  let before: { groups: unknown; total: number; items: unknown };

  beforeAll(async () => {
    t = await createTestApp();
    // `/credits` before the spot exists: groups, items and total must not move.
    before = await credits();
    // The old, unfiltered count (every public model row, any source) on a database whose model rows are all credited sources: the
    // credited-only default filter must give exactly the same total (finding 8).
    beforeCounts = await modelRowCounts();
    expect(beforeCounts.other).toBe(0);
    expect(before.total).toBe(beforeCounts.all);
    const v = await registerVendor(t, `Spot Importer ${stamp}`);
    emails.push(v.email);
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
    await t
      .http()
      .post(`/api/v1/admin/vendors/${me.body.id}/approve`)
      .set(bearer(await adminToken(t)))
      .send({})
      .expect(201);
    const vendor = await t.prisma.vendorProfile.findUniqueOrThrow({ where: { id: me.body.id } });
    await t.prisma
      .$executeRaw`INSERT INTO catalog_import_batches (id, kind, status, profile, tool_commit, plan_sha256, upload_plan_sha256,
        manifests_sha256, registry_sha256, report_sha256, selection_sha256, counts)
      VALUES (${batchId}, 'BULK_OBJECT', 'APPLIED', 'e2e-object-spot', 'e2e', ${sha('a')}, ${sha('a')}, ${sha('a')}, ${sha('a')},
        ${sha('a')}, ${sha('a')}, '{}'::jsonb)`;
    await t.prisma
      .$executeRaw`INSERT INTO catalog_import_vendors (id, batch_id, slug, user_id, vendor_profile_id)
      VALUES (${importId}, ${batchId}, ${`e2e-${stamp}`}, ${vendor.userId}, ${vendor.id})`;
    const spot = await t.prisma.category.findUniqueOrThrow({ where: { slug: 'spot' } });
    await t.prisma.product.create({
      data: {
        id: productId,
        vendorId: vendor.id,
        categoryId: spot.id,
        name: `Sıva Üstü İnce LED Spot Ø100 ${stamp}`,
        slug,
        description: 'Sıva üstü LED spot, Ø 100 × 35 mm, beyaz. Fiyat tahminidir.',
        price: 450,
        width: 0.1,
        depth: 0.1,
        height: 0.035,
        anchorType: 'CEILING',
        fixtureType: 'SPOT',
        materials: ['alüminyum'],
        colours: ['beyaz'],
        status: 'ACTIVE',
      },
    });
    await t.prisma
      .$executeRaw`INSERT INTO assets_3d (id, product_id, tier, source_format, raw_object_key, glb_object_key, glb_url,
        mobile_glb_url, triangle_count, file_size, bounds_width, bounds_height, bounds_depth, version, status, is_current, updated_at)
      VALUES (${assetId}, ${productId}, 'TIER1_TEAM', 'GLB', 'k', 'k', ${glbUrl}, ${mobileGlbUrl}, 900, 13120, 0.1, 0.035, 0.1, 1,
        'VALIDATED', true, now())`;
    await t.prisma
      .$executeRaw`INSERT INTO catalog_source_products (id, batch_id, source, product_key, product_id, record_sha256)
      VALUES (${sourceProductId}, ${batchId}, 'renoda-blender', ${key}, ${productId}, ${sha('b')})`;
    await t.prisma
      .$executeRaw`INSERT INTO catalog_source_models (id, batch_id, source_product_id, product_id, model_key, asset_id,
        category_slug, mount, record_sha256, licence, attribution, licence_id, licence_url, author, changes, scale_evidence, derivation)
      VALUES (${modelId}, ${batchId}, ${sourceProductId}, ${productId}, ${key}, ${assetId}, 'spot', 'ceiling', ${sha('b')},
        '{"model":{"id":"CC0-1.0"}}'::jsonb, 'Renoda — CC0-1.0', 'CC0-1.0', 'https://creativecommons.org/publicdomain/zero/1.0/',
        'Renoda', 'generated with gen_light.py', ${`generator_params:${sha('c')}`}, '{"originRule":"bottom-centre"}'::jsonb)`;
    for (const [i, id] of imageIds.entries()) {
      await t.prisma
        .$executeRaw`INSERT INTO product_images (id, product_id, object_key, url, width, height, sort_order)
        VALUES (${id}, ${productId}, ${`k${i}`}, ${`${base}/spot/${sha(String(i + 3))}.webp`}, 1024, 1024, ${i})`;
      await t.prisma
        .$executeRaw`INSERT INTO catalog_source_images (id, source_model_id, sha256, role, product_image_id, licence,
          author, source_url, changes)
        VALUES (${randomUUID()}, ${modelId}, ${sha(String(i + 3))}, ${i ? 'room_render' : 'studio_render'}, ${id},
          '{"id":"CC0-1.0"}'::jsonb, 'Renoda', 'https://renoda.app/credits', 'rendered with gen_light.py')`;
    }
    await t.prisma
      .$executeRaw`UPDATE products SET moderated_version = content_version, moderated_at = now() WHERE id = ${productId}`;
  });

  afterAll(async () => {
    try {
      await t.prisma
        .$executeRaw`DELETE FROM catalog_source_images WHERE source_model_id = ${modelId}`;
      await t.prisma.$executeRaw`DELETE FROM catalog_source_models WHERE id = ${modelId}`;
      await t.prisma.$executeRaw`DELETE FROM catalog_source_products WHERE id = ${sourceProductId}`;
      await t.prisma.$executeRaw`DELETE FROM catalog_import_vendors WHERE id = ${importId}`;
      await t.prisma.$executeRaw`DELETE FROM product_images WHERE product_id = ${productId}`;
      await t.prisma.$executeRaw`DELETE FROM assets_3d WHERE product_id = ${productId}`;
      await t.prisma.product.deleteMany({ where: { id: productId } });
      await t.prisma.$executeRaw`DELETE FROM catalog_import_batches WHERE id = ${batchId}`;
      await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    } finally {
      await t.close();
    }
  });

  it('lists and details the spot as an indicative OBJECT on the ceiling', async () => {
    const list = await t
      .http()
      .get('/api/v1/products')
      .query({ category: 'spot', pageSize: 50 })
      .expect(200);
    const card = list.body.items.find((p: { slug: string }) => p.slug === slug);
    expect(card).toMatchObject({
      kind: 'OBJECT',
      priceIndicative: true,
      priceUnit: null,
      price: 450,
    });
    const detail = await t.http().get(`/api/v1/products/${slug}`).expect(200);
    expect(detail.body).toMatchObject({
      kind: 'OBJECT',
      anchorType: 'CEILING',
      fixtureType: 'SPOT',
      priceIndicative: true,
      surface: null,
    });
    expect(detail.body.currentValidatedAsset).toMatchObject({
      glbUrl,
      mobileGlbUrl,
      heightMap: null,
    });
  });

  it('gives the editor batch lookup both asset URLs and the SPOT fixture', async () => {
    const batch = await t
      .http()
      .get('/api/v1/products/batch')
      .query({ ids: productId })
      .expect(200);
    expect(batch.body[0]).toMatchObject({
      id: productId,
      fixtureType: 'SPOT',
      anchorType: 'CEILING',
      priceIndicative: true,
      currentValidatedAsset: { glbUrl, mobileGlbUrl },
    });
  });

  it('never credits Renoda’s own generated model: groups, items and total are unchanged', async () => {
    const after = await credits();
    expect(after.groups).toEqual(before.groups);
    expect(after.total).toBe(before.total);
    // The unfiltered count now has the spot's model row; the credited total does not.
    const afterCounts = await modelRowCounts();
    expect(afterCounts).toEqual({ all: beforeCounts.all + 1, other: 1 });
    expect(after.total).toBe(afterCounts.all - afterCounts.other);
    expect(after.items).toEqual(before.items);
    expect(JSON.stringify(after)).not.toContain('renoda-blender');
    const own = await t.http().get(`/api/v1/products/${slug}/credits`).expect(200);
    expect(own.body).toMatchObject({ models: [], textures: [] });
  });
});
