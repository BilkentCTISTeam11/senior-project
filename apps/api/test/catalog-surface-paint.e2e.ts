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
 * CV2-16b1a §9.3: an imported paint (SURFACE, LITRE) of an importer-bound vendor, its texture provenance and the public
 * surfaces that read it: list/detail (`kind`, `priceUnit`, `priceIndicative`), the default object listing, `/credits`
 * (`textureGroups`, per-product `textures`, model `groups` unchanged) and an INACTIVE paint. Fixtures are this run's own
 * rows (stamped), removed in afterAll. No object storage is written.
 */
describe('catalog surface paint (CV2-16b1a)', () => {
  let t: TestApp;
  const stamp = unique('paint');
  const sha = (c: string) => c.repeat(64);
  const RECORD_SHA = 'abcdef01'.repeat(8);
  const NORMAL_SHA = '425108d744e827dfcce7b642a9d50c66f69dbab54acd9a53a3c4526b033a39d6';
  const ROUGHNESS_SHA = '3254b37e0ce91f1b1b27882e5d8fc194a2ccf99247281d89c310cb941ddb9fe3';
  const THUMB_SHA = 'fedcba98'.repeat(8);
  const batchId = randomUUID();
  const importId = randomUUID();
  const emails: string[] = [];
  const productIds: string[] = [];
  const sourceProductIds: string[] = [];
  let importerVendorId = '';
  let importerVendorSlug = '';
  let plainVendorId = '';
  let plainVendorSlug = '';
  let leafId = '';
  let leafSlug = '';
  const slugs = {
    paint: `boya-${stamp}`,
    inactive: `boya-pasif-${stamp}`,
    object: `obje-${stamp}`,
    plain: `plain-${stamp}`,
  };

  async function approvedVendor(name: string) {
    const v = await registerVendor(t, name);
    emails.push(v.email);
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
    await t
      .http()
      .post(`/api/v1/admin/vendors/${me.body.id}/approve`)
      .set(bearer(await adminToken(t)))
      .send({})
      .expect(201);
    const profile = await t.prisma.vendorProfile.findUniqueOrThrow({
      where: { id: me.body.id as string },
    });
    return profile;
  }

  async function paintProduct(slug: string, status: 'ACTIVE' | 'INACTIVE', hex: string) {
    const product = await t.prisma.product.create({
      data: {
        vendorId: importerVendorId,
        categoryId: leafId,
        name: `İç Cephe Boyası ${slug}`,
        slug,
        price: 300,
        kind: 'SURFACE',
        width: 1,
        depth: 1,
        height: 0.01,
        anchorType: 'WALL',
        status,
        surface: {
          create: {
            targets: ['WALL', 'CEILING'],
            priceUnit: 'LITRE',
            repeatWidth: 1,
            repeatHeight: 1,
            paintHex: hex,
            paintCode: 'RS-001',
            coverageM2PerLitre: 10,
            coats: 2,
          },
        },
      },
    });
    productIds.push(product.id);
    const spId = randomUUID();
    sourceProductIds.push(spId);
    const assetId = slug.replace(/[^a-z0-9-]/g, '-').slice(0, 60);
    await t.prisma
      .$executeRaw`INSERT INTO catalog_source_products (id, batch_id, source, product_key, product_id, record_sha256)
      VALUES (${spId}, ${batchId}, 'renoda-paint', ${`renoda-paint:${assetId}`}, ${product.id}, ${RECORD_SHA})`;
    const imageId = randomUUID();
    const objectKey = `catalog/surfaces/renoda-paint/${assetId}/${THUMB_SHA}.webp`;
    await t.prisma
      .$executeRaw`INSERT INTO product_images (id, product_id, object_key, url, sort_order)
      VALUES (${imageId}, ${product.id}, ${objectKey}, ${`http://localhost/e2e/${objectKey}`}, 0)`;
    const shared = (slot: 'normal' | 'roughness', textureSha: string) =>
      t.prisma
        .$executeRaw`INSERT INTO catalog_source_textures (id, batch_id, source_product_id, slot, shared, sha256, object_key,
          product_image_id, source, asset_id, licence_id, licence_url, author, source_url, changes)
        VALUES (${randomUUID()}, ${batchId}, ${spId}, ${slot}, true, ${textureSha}, NULL, NULL, 'ambientcg', 'PaintedPlaster017',
          'CC0-1.0', 'https://docs.ambientcg.com/license/', 'ambientCG', 'https://ambientcg.com/view?id=PaintedPlaster017',
          'resized to 1024 px')`;
    await shared('normal', NORMAL_SHA);
    await shared('roughness', ROUGHNESS_SHA);
    await t.prisma
      .$executeRaw`INSERT INTO catalog_source_textures (id, batch_id, source_product_id, slot, shared, sha256, object_key,
        product_image_id, source, asset_id, licence_id, licence_url, author, source_url, changes)
      VALUES (${randomUUID()}, ${batchId}, ${spId}, 'thumbnail', false, ${THUMB_SHA}, ${objectKey}, ${imageId}, 'renoda-paint',
        ${assetId}, 'LicenseRef-Renoda', 'https://renoda.app/credits', 'Renoda', 'https://renoda.app/credits',
        'rendered from the hex and the shared map')`;
    return product;
  }

  beforeAll(async () => {
    t = await createTestApp();
    const importer = await approvedVendor(`Paint Importer ${stamp}`);
    importerVendorId = importer.id;
    importerVendorSlug = importer.slug;
    const plain = await approvedVendor(`Paint Plain ${stamp}`);
    plainVendorId = plain.id;
    plainVendorSlug = plain.slug;

    await t.prisma
      .$executeRaw`INSERT INTO catalog_import_batches (id, kind, status, profile, tool_commit, plan_sha256, upload_plan_sha256,
        manifests_sha256, registry_sha256, report_sha256, selection_sha256, counts)
      VALUES (${batchId}, 'BULK_SURFACE', 'APPLIED', 'e2e-surface-paint', 'e2e', ${sha('a')}, ${sha('a')}, ${sha('a')}, ${sha('a')},
        ${sha('a')}, ${sha('a')}, '{}'::jsonb)`;
    await t.prisma
      .$executeRaw`INSERT INTO catalog_import_vendors (id, batch_id, slug, user_id, vendor_profile_id)
      VALUES (${importId}, ${batchId}, ${`e2e-${stamp}`}, ${importer.userId}, ${importer.id})`;

    // A surface is published under an ACTIVE leaf of Yüzey Malzemeleri (CV2-03r).
    const root = await t.prisma.category.findUniqueOrThrow({
      where: { slug: 'yuzey-malzemeleri' },
    });
    leafSlug = `boya-${stamp}`;
    leafId = (
      await t.prisma.category.create({
        data: { slug: leafSlug, name: leafSlug, depth: root.depth + 1, parentId: root.id },
      })
    ).id;

    await paintProduct(slugs.paint, 'ACTIVE', '#e8e2d6');
    await paintProduct(slugs.inactive, 'INACTIVE', '#3a4a5c');
    const objectCategory = await t.prisma.category.findFirstOrThrow({
      where: { slug: { not: 'yuzey-malzemeleri' }, parentId: null },
    });
    for (const [slug, vendorId] of [
      [slugs.object, importerVendorId],
      [slugs.plain, plainVendorId],
    ] as const) {
      const product = await t.prisma.product.create({
        data: {
          vendorId,
          categoryId: objectCategory.id,
          name: `Obje ${slug}`,
          slug,
          price: 1000,
          width: 1,
          depth: 1,
          height: 1,
          anchorType: 'FLOOR',
          status: 'ACTIVE',
        },
      });
      productIds.push(product.id);
    }
  });

  afterAll(async () => {
    try {
      await t.prisma.$executeRaw`DELETE FROM catalog_source_textures WHERE batch_id = ${batchId}`;
      await t.prisma.$executeRaw`DELETE FROM catalog_source_products WHERE batch_id = ${batchId}`;
      await t.prisma.$executeRaw`DELETE FROM catalog_import_vendors WHERE id = ${importId}`;
      await t.prisma.$executeRaw`DELETE FROM catalog_import_batches WHERE id = ${batchId}`;
      await t.prisma.product.deleteMany({ where: { id: { in: productIds } } });
      await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
      await t.prisma.category.deleteMany({ where: { slug: leafSlug } });
    } finally {
      await t.close();
    }
  });

  const list = async (query: Record<string, string>) =>
    (
      await t
        .http()
        .get('/api/v1/products')
        .query({ pageSize: 50, ...query })
        .expect(200)
    ).body as {
      items: {
        slug: string;
        kind: string;
        priceUnit: string | null;
        priceIndicative: boolean;
        vendor: Record<string, unknown>;
      }[];
    };

  it('lists and details the paint as an indicative SURFACE priced per litre', async () => {
    const detail = await t.http().get(`/api/v1/products/${slugs.paint}`).expect(200);
    expect(detail.body).toMatchObject({ kind: 'SURFACE', price: 300, priceIndicative: true });
    expect(detail.body.surface).toMatchObject({
      priceUnit: 'LITRE',
      paintHex: '#e8e2d6',
      paintCode: 'RS-001',
      coverageM2PerLitre: 10,
      coats: 2,
    });
    expect(detail.body.vendor).not.toHaveProperty('catalogImportVendor');

    const surfaces = await list({ kind: 'SURFACE', vendor: importerVendorSlug });
    const card = surfaces.items.find((i) => i.slug === slugs.paint);
    expect(card).toMatchObject({ kind: 'SURFACE', priceUnit: 'LITRE', priceIndicative: true });
    expect(Object.keys(card!.vendor).sort()).toEqual(['companyName', 'id', 'slug']);

    const batch = await t
      .http()
      .get('/api/v1/products/batch')
      .query({ ids: detail.body.id })
      .expect(200);
    expect(batch.body[0]).toMatchObject({ kind: 'SURFACE', priceIndicative: true });
  });

  it('marks every product of an importer-bound vendor indicative and no other vendor', async () => {
    expect(
      (await t.http().get(`/api/v1/products/${slugs.object}`).expect(200)).body.priceIndicative,
    ).toBe(true);
    const plain = await t.http().get(`/api/v1/products/${slugs.plain}`).expect(200);
    expect(plain.body.priceIndicative).toBe(false);
    const plainCard = (await list({ vendor: plainVendorSlug })).items.find(
      (i) => i.slug === slugs.plain,
    );
    expect(plainCard).toMatchObject({ kind: 'OBJECT', priceUnit: null, priceIndicative: false });
  });

  it("keeps paint out of the web client's default listing and reachable by kind, category and the API default", async () => {
    // The web/mobile clients send kind=OBJECT without a category and search text (catalog.api.ts withDefaultKind).
    const defaultGrid = await list({ kind: 'OBJECT', vendor: importerVendorSlug });
    expect(defaultGrid.items.map((i) => i.slug)).toContain(slugs.object);
    expect(defaultGrid.items.some((i) => i.kind === 'SURFACE')).toBe(false);
    expect(defaultGrid.items.map((i) => i.slug)).not.toContain(slugs.paint);
    // The public API is unchanged: an absent kind lists both.
    const both = (await list({ vendor: importerVendorSlug })).items.map((i) => i.slug);
    expect(both).toEqual(expect.arrayContaining([slugs.paint, slugs.object]));
    expect((await list({ category: leafSlug })).items.map((i) => i.slug)).toEqual([slugs.paint]);
    const picker = await list({
      kind: 'SURFACE',
      surfaceTarget: 'WALL',
      vendor: importerVendorSlug,
    });
    expect(picker.items.map((i) => i.slug)).toEqual([slugs.paint]);
  });

  it('keeps an INACTIVE paint out of every public view', async () => {
    await t.http().get(`/api/v1/products/${slugs.inactive}`).expect(404);
    await t.http().get(`/api/v1/products/${slugs.inactive}/credits`).expect(404);
    for (const query of [
      { kind: 'SURFACE', vendor: importerVendorSlug },
      { vendor: importerVendorSlug },
      { category: leafSlug },
    ] as Record<string, string>[])
      expect((await list(query)).items.map((i) => i.slug)).not.toContain(slugs.inactive);
  });

  it('credits the ambientCG maps of the paint, never the Renoda thumbnail or any hash or key', async () => {
    const res = await t.http().get(`/api/v1/products/${slugs.paint}/credits`).expect(200);
    expect(res.body.models).toEqual([]);
    expect(res.body.textures).toHaveLength(2);
    for (const texture of res.body.textures)
      expect(texture).toEqual({
        source: 'ambientcg',
        slot: expect.stringMatching(/^(normal|roughness)$/),
        licenceId: 'CC0-1.0',
        licenceName: 'CC0 1.0',
        licenceUrl: 'https://docs.ambientcg.com/license/',
        author: 'ambientCG',
        attribution: 'ambientCG (ambientcg.com) — CC0-1.0',
        sourceUrl: 'https://ambientcg.com/view?id=PaintedPlaster017',
        changes: 'resized to 1024 px',
      });
    const body = JSON.stringify(res.body);
    for (const secret of [
      NORMAL_SHA,
      ROUGHNESS_SHA,
      THUMB_SHA,
      RECORD_SHA,
      'catalog/surfaces',
      'renoda-paint',
      'LicenseRef-Renoda',
      'object_key',
      'sha256',
    ])
      expect(body, secret).not.toContain(secret);
    // A product without texture rows keeps the old shape with an empty list.
    expect(
      (await t.http().get(`/api/v1/products/${slugs.plain}/credits`).expect(200)).body,
    ).toMatchObject({ models: [], textures: [] });
  });

  it('adds texture groups to /credits and leaves the model groups and items unchanged', async () => {
    const all = await t.http().get('/api/v1/credits').expect(200);
    const group = all.body.textureGroups.find((g: { source: string }) => g.source === 'ambientcg');
    const visible = await t.prisma.$queryRaw<{ count: bigint }[]>`
      SELECT count(DISTINCT p.id)::bigint AS count FROM catalog_source_textures st
      JOIN catalog_source_products sp ON sp.id = st.source_product_id
      JOIN products p ON p.id = sp.product_id JOIN vendor_profiles v ON v.id = p.vendor_id
      WHERE st.source = 'ambientcg' AND p.status = 'ACTIVE' AND p.deleted_at IS NULL AND p.taken_down_at IS NULL AND v.status = 'APPROVED'`;
    expect(Number(visible[0]!.count)).toBeGreaterThanOrEqual(1);
    expect(group).toEqual({
      source: 'ambientcg',
      licenceId: 'CC0-1.0',
      licenceName: 'CC0 1.0',
      licenceUrl: 'https://docs.ambientcg.com/license/',
      attribution: 'ambientCG (ambientcg.com) — CC0-1.0',
      productCount: Number(visible[0]!.count),
    });
    expect(
      all.body.textureGroups.some((g: { source: string }) => g.source.startsWith('renoda')),
    ).toBe(false);
    // Models only, as before: the paint has no model provenance, so it is neither a model group nor an item.
    for (const g of all.body.groups)
      expect(['abo', 'renoda-fixture', 'renoda-sam3d']).toContain(g.source);
    expect(
      all.body.items.some((i: { productSlug: string }) =>
        [slugs.paint, slugs.inactive].includes(i.productSlug),
      ),
    ).toBe(false);
    // The source filter keeps its enum: a texture source is not a model source.
    await t.http().get('/api/v1/credits').query({ source: 'ambientcg' }).expect(400);
    await t.http().get('/api/v1/credits').query({ source: 'renoda-paint' }).expect(400);
    const body = JSON.stringify(all.body);
    for (const secret of [NORMAL_SHA, ROUGHNESS_SHA, THUMB_SHA, 'catalog/surfaces'])
      expect(body).not.toContain(secret);
  });
});
