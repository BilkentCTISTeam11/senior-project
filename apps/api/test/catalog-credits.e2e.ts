import { ABO_PHOTO_CHANGES } from '@keyif/catalog-manifest/display-only';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adminToken,
  bearer,
  createTestApp,
  registerUser,
  registerVendor,
  type TestApp,
  unique,
} from './helpers/app';

/**
 * CV2-05g: the public, read-only attribution surface (credit lines from import provenance) and the F15 contact-pref
 * flag on the product detail. Fixtures are scoped to this run's stamp: two approved vendors, three products (ABO,
 * SAM, plain vendor product), their provenance rows and one hidden product. No object storage is written.
 */
describe('catalog credits (CV2-05g)', () => {
  let t: TestApp;
  const stamp = unique('cred');
  const emails: string[] = [];
  const hex32 = () => randomBytes(16).toString('hex');
  const sha = (c: string) => c.repeat(64);
  // Distinct sentinels for hashes that must never be public (record and image sha256).
  const RECORD_SHA = 'deadbeef'.repeat(8);
  const imageSha = (n: number) => `c0ffee0${n}`.repeat(8);
  const batchId = randomUUID();
  let leafId: string;
  const ids = {
    vendorOff: '',
    vendorOn: '',
    vendorPending: '',
    productIds: {} as Record<string, string>,
    products: [] as string[],
    models: [] as string[],
  };
  const slugs = {
    abo: `abo-${stamp}`,
    sam: `sam-${stamp}`,
    plain: `plain-${stamp}`,
    hidden: `hidden-${stamp}`,
    takenDown: `taken-${stamp}`,
    unapproved: `unapproved-${stamp}`,
    multi: `multi-${stamp}`,
    sibling: `multi-sibling-${stamp}`,
    hiddenSibling: `multi-hidden-sibling-${stamp}`,
  };
  const PRIVATE = [
    'PRIVATE-NAME-MUST-NOT-LEAK',
    'PRIVATE-APPEARANCE-ATTESTATION',
    'PRIVATE-SCALE-EVIDENCE',
    'PRIVATE-RECEIPT',
    'deadbeef',
    'c0ffee0',
    'photoProvenance',
    'paintedInputRetained',
  ];

  const makeProduct = (
    vendorId: string,
    slug: string,
    status: 'ACTIVE' | 'INACTIVE' = 'ACTIVE',
    takenDownAt: Date | null = null,
  ) =>
    t.prisma.product.create({
      data: {
        vendorId,
        categoryId: leafId,
        name: `Credit product ${slug}`,
        slug,
        price: 100,
        width: 1,
        depth: 1,
        height: 1,
        anchorType: 'FLOOR',
        status,
        takenDownAt,
      },
    });

  /**
   * `productId` is the product the model belongs to (`catalog_source_models.product_id`, unique). A family sibling passes
   * the anchor's source product as `existingSourceProductId`: its model then names the sibling, not the anchor.
   */
  async function addProvenance(
    productId: string,
    source: string,
    model: Record<string, unknown>,
    photo: Record<string, unknown> | null,
    images: Record<string, unknown>[],
    existingSourceProductId?: string,
  ): Promise<string> {
    const spId = existingSourceProductId ?? randomUUID();
    const smId = randomUUID();
    const assetId = randomUUID();
    if (!existingSourceProductId)
      await t.prisma
        .$executeRaw`INSERT INTO catalog_source_products (id, batch_id, source, product_key, product_id)
        VALUES (${spId}, ${batchId}, ${source}, ${`${source}:family:${hex32()}`}, ${productId})`;
    await t.prisma
      .$executeRaw`INSERT INTO assets_3d (id, product_id, tier, source_format, updated_at)
      VALUES (${assetId}, ${productId}, 'TIER1_TEAM', 'GENERATED', now())`;
    const licence = JSON.stringify({
      model,
      generator: model.generator ?? null,
      appearance: 'PRIVATE-APPEARANCE-ATTESTATION',
      photoProvenance: photo,
    });
    await t.prisma
      .$executeRaw`INSERT INTO catalog_source_models (id, batch_id, source_product_id, product_id, model_key, asset_id, category_slug, mount,
        record_sha256, private_name, licence, attribution, licence_id, licence_url, author, changes, photo_provenance, scale_evidence, derivation)
      VALUES (${smId}, ${batchId}, ${spId}, ${productId}, ${`${source}:model:${stamp}-${smId.slice(0, 8)}`}, ${assetId}, 'x', 'floor', ${RECORD_SHA},
        ${'PRIVATE-NAME-MUST-NOT-LEAK'}, ${licence}::jsonb, ${String(model.attribution)}, ${String(model.id)}, ${String(model.termsUrl)},
        ${String(model.author)}, ${String(model.changes)}, ${photo ? JSON.stringify(photo) : null}::jsonb, 'PRIVATE-SCALE-EVIDENCE', '{"receipt":"PRIVATE-RECEIPT"}'::jsonb)`;
    ids.models.push(smId);
    let order = 0;
    for (const image of images) {
      const imageId = randomUUID();
      await t.prisma
        .$executeRaw`INSERT INTO product_images (id, product_id, object_key, url, sort_order)
        VALUES (${imageId}, ${productId}, ${`e2e/${stamp}/${imageId}`}, ${`http://localhost/e2e/${imageId}.jpg`}, ${order++})`;
      await t.prisma
        .$executeRaw`INSERT INTO catalog_source_images (id, source_model_id, sha256, role, product_image_id, licence, author, source_url, changes)
        VALUES (${randomUUID()}, ${smId}, ${imageSha(order)}, 'catalogue_photo', ${imageId}, ${JSON.stringify(image)}::jsonb,
          ${String(image.author)}, ${String(image.sourceUrl)}, ${String(image.changes)})`;
    }
    return spId;
  }

  beforeAll(async () => {
    t = await createTestApp();
    const admin = await adminToken(t);
    const off = await registerVendor(t, `Credits Off ${stamp}`);
    const on = await registerVendor(t, `Credits On ${stamp}`);
    // Registered but never approved: its products must stay out of every public credit view.
    const pending = await registerVendor(t, `Credits Pending ${stamp}`);
    emails.push(off.email, on.email, pending.email);
    for (const email of [off.email, on.email]) {
      const pending = await t
        .http()
        .get('/api/v1/admin/vendors')
        .query({ status: 'PENDING', q: email })
        .set(bearer(admin));
      const row = pending.body.items.find(
        (v: { user: { email: string } }) => v.user.email === email,
      );
      await t
        .http()
        .post(`/api/v1/admin/vendors/${row.id}/approve`)
        .set(bearer(admin))
        .send({})
        .expect(201);
    }
    ids.vendorOff = (
      await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: off.email } } })
    ).id;
    ids.vendorOn = (
      await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: on.email } } })
    ).id;
    // The importer sets exactly this for a vendor nobody serves yet (F15).
    await t.prisma.vendorProfile.update({
      where: { id: ids.vendorOff },
      data: { contactPrefs: { inquiry: false } },
    });

    ids.vendorPending = (
      await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: pending.email } } })
    ).id;

    const root = await t.prisma.category.create({
      data: { name: `Root ${stamp}`, slug: `root-${stamp}`, depth: 0 },
    });
    const leaf = await t.prisma.category.create({
      data: { name: `Leaf ${stamp}`, slug: `leaf-${stamp}`, depth: 1, parentId: root.id },
    });
    leafId = leaf.id;

    await t.prisma
      .$executeRaw`INSERT INTO catalog_import_batches (id, kind, status, profile, tool_commit, plan_sha256, upload_plan_sha256,
        manifests_sha256, registry_sha256, report_sha256, selection_sha256, counts)
      VALUES (${batchId}, 'SEED', 'APPLIED', 'e2e-credits', 'e2e', ${sha('a')}, ${sha('a')}, ${sha('a')}, ${sha('a')}, ${sha('a')}, ${sha('a')}, '{}'::jsonb)`;

    const abo = await makeProduct(ids.vendorOff, slugs.abo);
    const sam = await makeProduct(ids.vendorOff, slugs.sam);
    const plain = await makeProduct(ids.vendorOn, slugs.plain);
    const hidden = await makeProduct(ids.vendorOff, slugs.hidden, 'INACTIVE');
    const takenDown = await makeProduct(ids.vendorOff, slugs.takenDown, 'ACTIVE', new Date());
    const unapproved = await makeProduct(ids.vendorPending, slugs.unapproved);
    const multi = await makeProduct(ids.vendorOn, slugs.multi);
    const sibling = await makeProduct(ids.vendorOn, slugs.sibling);
    const hiddenSibling = await makeProduct(ids.vendorOn, slugs.hiddenSibling, 'INACTIVE');
    ids.productIds = { abo: abo.id, plain: plain.id, multi: multi.id, sibling: sibling.id };
    ids.products.push(
      abo.id,
      sam.id,
      plain.id,
      hidden.id,
      takenDown.id,
      unapproved.id,
      multi.id,
      sibling.id,
      hiddenSibling.id,
    );

    const cc4 = 'https://creativecommons.org/licenses/by/4.0/';
    await addProvenance(
      abo.id,
      'abo',
      {
        id: 'CC-BY-4.0',
        author: 'Amazon.com',
        changes: 'optimisation',
        termsUrl: cc4,
        sourceUrl: 'https://amazon-berkeley-objects.s3.amazonaws.com/index.html',
        attribution: 'Amazon.com — CC-BY-4.0',
      },
      null,
      [
        {
          id: 'CC-BY-4.0',
          author: 'Amazon.com',
          changes: 'unmodified',
          termsUrl: cc4,
          sourceUrl: 'https://amazon-berkeley-objects.s3.amazonaws.com/images/original/aa/aa.jpg',
          attribution: 'Amazon.com — CC-BY-4.0',
        },
        {
          id: 'CC-BY-4.0',
          author: 'Amazon.com',
          changes: 'unmodified',
          termsUrl: 'javascript:alert(1)',
          sourceUrl: 'javascript:alert(2)',
          attribution: 'Amazon.com — CC-BY-4.0',
        },
      ],
    );
    await addProvenance(
      sam.id,
      'renoda-sam3d',
      {
        id: 'LicenseRef-Meta-SAM',
        author: 'Renoda (generated via fal-ai/sam-3/3d-objects)',
        changes: 'generated from a licensed source photo',
        termsUrl: 'https://github.com/facebookresearch/sam-3d-objects/blob/main/LICENSE',
        sourceUrl: 'https://fal.ai/models/fal-ai/sam-3/3d-objects',
        attribution:
          'Model generated with Meta SAM 3D Objects via fal.ai; source photo credited in photoProvenance',
        generator: {
          name: 'fal-ai/sam-3/3d-objects',
          termsUrl: 'https://fal.ai/legal/terms-of-service',
        },
      },
      {
        author: 'Vivilia .com',
        changes: 'brand logos painted out of the model input',
        licenceId: 'CC-BY-2.0',
        sourceUrl: 'https://open-images-dataset.s3.amazonaws.com/test/x.jpg',
        paintedInputRetained: false,
      },
      [],
    );
    const plainModel = {
      id: 'CC0-1.0',
      author: 'Renoda',
      changes: 'generated',
      termsUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      sourceUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      attribution: 'Renoda — CC0-1.0',
    };
    for (const hiddenProduct of [hidden, takenDown, unapproved])
      await addProvenance(hiddenProduct.id, 'renoda-fixture', plainModel, null, []);
    // A family (CV2-05v-6a): the anchor's source product holds the anchor model AND the models of two attached siblings.
    // Every model names its own product, so each member page shows exactly its own credit (and its own image credits).
    const image = (author: string) => ({
      id: 'CC-BY-4.0',
      author,
      changes: 'unmodified',
      termsUrl: cc4,
      sourceUrl: `https://amazon-berkeley-objects.s3.amazonaws.com/images/original/${author.toLowerCase().replace(/\W/g, '')}.jpg`,
      attribution: `${author} — CC-BY-4.0`,
    });
    const family = await addProvenance(multi.id, 'renoda-fixture', plainModel, null, [
      image('Anchor Photo'),
    ]);
    await addProvenance(
      sibling.id,
      'renoda-fixture',
      { ...plainModel, author: 'Renoda Two' },
      null,
      [image('Sibling Photo')],
      family,
    );
    await addProvenance(
      hiddenSibling.id,
      'renoda-fixture',
      { ...plainModel, author: 'Renoda Hidden' },
      null,
      [],
      family,
    );
  });

  afterAll(async () => {
    try {
      // Provenance first (RESTRICT FKs), then products (assets and images cascade), vendors, categories.
      await t.prisma
        .$executeRaw`DELETE FROM catalog_source_images WHERE source_model_id = ANY(${ids.models}::text[])`;
      await t.prisma.$executeRaw`DELETE FROM catalog_source_models WHERE batch_id = ${batchId}`;
      await t.prisma.$executeRaw`DELETE FROM catalog_source_products WHERE batch_id = ${batchId}`;
      await t.prisma.$executeRaw`DELETE FROM catalog_import_batches WHERE id = ${batchId}`;
      await t.prisma.product.deleteMany({ where: { id: { in: ids.products } } });
      await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
      for (const slug of [`leaf-${stamp}`, `root-${stamp}`])
        await t.prisma.category.deleteMany({ where: { slug } });
    } finally {
      await t.close();
    }
  });

  it('returns the ABO model and image credits, with unsafe stored URLs dropped and nothing private', async () => {
    const res = await t.http().get(`/api/v1/products/${slugs.abo}/credits`).expect(200);
    expect(res.body.productSlug).toBe(slugs.abo);
    expect(res.body.models).toHaveLength(1);
    const model = res.body.models[0];
    expect(model).toMatchObject({
      source: 'abo',
      licenceId: 'CC-BY-4.0',
      licenceName: 'CC BY 4.0',
      licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
      author: 'Amazon.com',
      changes: 'optimisation',
      generator: null,
      photo: null,
    });
    expect(model.images).toHaveLength(2);
    expect(model.images[0].sourceUrl).toMatch(/^https:\/\/amazon-berkeley-objects/);
    expect(model.images[1].sourceUrl).toBeNull();
    // GENEL-16: recorded as "unmodified", but not on the list of photos kept as they were; the credit says so.
    expect(model.images.map((i: { changes: string }) => i.changes)).toEqual([
      ABO_PHOTO_CHANGES,
      ABO_PHOTO_CHANGES,
    ]);
    expect(model.images[1].licenceUrl).toBe('https://creativecommons.org/licenses/by/4.0/');
    expect(model.attribution).toBe('Amazon.com — CC BY 4.0');
    const body = JSON.stringify(res.body);
    for (const secret of [...PRIVATE, 'javascript:', `e2e/${stamp}`, 'object_key']) {
      expect(body).not.toContain(secret);
    }
    expect(res.headers['cache-control']).toBe('public, max-age=300');
  });

  it('returns the SAM generator terms and the credited source photo', async () => {
    const res = await t.http().get(`/api/v1/products/${slugs.sam}/credits`).expect(200);
    const model = res.body.models[0];
    expect(model.licenceName).toBe('SAM License (Meta)');
    expect(model.generator).toEqual({
      name: 'fal-ai/sam-3/3d-objects',
      termsUrl: 'https://fal.ai/legal/terms-of-service',
    });
    expect(model.photo).toMatchObject({
      author: 'Vivilia .com',
      licenceId: 'CC-BY-2.0',
      licenceUrl: 'https://creativecommons.org/licenses/by/2.0/',
    });
    expect(model.attribution).toBe(
      'Generated with fal-ai/sam-3/3d-objects from a photo by Vivilia .com (CC BY 2.0)',
    );
    const body = JSON.stringify(res.body);
    for (const secret of PRIVATE) expect(body).not.toContain(secret);
  });

  it("shows each family member exactly its own credit, never a sibling's (F1)", async () => {
    const anchor = await t.http().get(`/api/v1/products/${slugs.multi}/credits`).expect(200);
    expect(anchor.body.models.map((m: { author: string }) => m.author)).toEqual(['Renoda']);
    expect(anchor.body.models[0].images.map((i: { sourceUrl: string }) => i.sourceUrl)).toEqual([
      expect.stringContaining('anchorphoto'),
    ]);
    const sibling = await t.http().get(`/api/v1/products/${slugs.sibling}/credits`).expect(200);
    expect(sibling.body.productSlug).toBe(slugs.sibling);
    expect(sibling.body.models.map((m: { author: string }) => m.author)).toEqual(['Renoda Two']);
    expect(sibling.body.models[0].images.map((i: { sourceUrl: string }) => i.sourceUrl)).toEqual([
      expect.stringContaining('siblingphoto'),
    ]);
    // A withdrawn sibling is hidden like any other hidden product and credits nobody else.
    await t.http().get(`/api/v1/products/${slugs.hiddenSibling}/credits`).expect(404);
    expect(JSON.stringify([anchor.body, sibling.body])).not.toContain('Renoda Hidden');
  });

  it('has no credit lines for a product without provenance and 404s for hidden or unknown products', async () => {
    const plain = await t.http().get(`/api/v1/products/${slugs.plain}/credits`).expect(200);
    expect(plain.body.models).toEqual([]);
    // Inactive, taken down by an admin (A11) and unapproved-vendor products are all hidden.
    for (const slug of [slugs.hidden, slugs.takenDown, slugs.unapproved])
      await t.http().get(`/api/v1/products/${slug}/credits`).expect(404);
    await t.http().get(`/api/v1/products/nope-${stamp}/credits`).expect(404);
  });

  it('lists the public catalogue credits with a licence summary, paging and a source filter', async () => {
    const all = await t.http().get('/api/v1/credits').expect(200);
    expect(all.body.page).toBe(1);
    expect(all.body.pageSize).toBe(50);
    const group = all.body.groups.find(
      (g: { licenceId: string; source: string }) =>
        g.licenceId === 'LicenseRef-Meta-SAM' && g.source === 'renoda-sam3d',
    );
    expect(group).toMatchObject({
      licenceName: 'SAM License (Meta)',
      productCount: expect.any(Number),
    });
    const mine = all.body.items.filter((i: { productSlug: string }) =>
      [slugs.abo, slugs.sam].includes(i.productSlug),
    );
    expect(mine.map((i: { productSlug: string }) => i.productSlug).sort()).toEqual(
      [slugs.abo, slugs.sam].sort(),
    );
    for (const slug of [slugs.hidden, slugs.takenDown, slugs.unapproved])
      expect(all.body.items.some((i: { productSlug: string }) => i.productSlug === slug)).toBe(
        false,
      );
    // One line per visible member product, from its own model; the withdrawn sibling has none.
    const lineOf = (slug: string) =>
      all.body.items.filter((i: { productSlug: string }) => i.productSlug === slug);
    expect(lineOf(slugs.multi).map((i: { author: string }) => i.author)).toEqual(['Renoda']);
    expect(lineOf(slugs.sibling).map((i: { author: string }) => i.author)).toEqual(['Renoda Two']);
    expect(lineOf(slugs.hiddenSibling)).toEqual([]);
    expect(JSON.stringify(all.body.items)).not.toContain('Renoda Hidden');
    expect(group.attribution).toBe(
      'Generated with fal-ai/sam-3/3d-objects; source photos credited per product',
    );
    // productCount counts distinct visible products (an anchor and its sibling are two), not model rows or source products.
    const fixtureGroup = all.body.groups.find(
      (g: { licenceId: string; source: string }) =>
        g.licenceId === 'CC0-1.0' && g.source === 'renoda-fixture',
    );
    const visibleFixtureProducts = await t.prisma.product.count({
      where: {
        status: 'ACTIVE',
        deletedAt: null,
        takenDownAt: null,
        vendor: { status: 'APPROVED' },
        catalogSourceModel: { licenceId: 'CC0-1.0', sourceProduct: { source: 'renoda-fixture' } },
      },
    });
    expect(visibleFixtureProducts).toBeGreaterThanOrEqual(2);
    expect(fixtureGroup.productCount).toBe(visibleFixtureProducts);
    expect(all.body.items.some((i: { productSlug: string }) => i.productSlug === slugs.plain)).toBe(
      false,
    );
    expect('images' in mine[0]).toBe(false);

    const sam = await t
      .http()
      .get('/api/v1/credits')
      .query({ source: 'renoda-sam3d', pageSize: 1 })
      .expect(200);
    expect(sam.body.items).toHaveLength(1);
    expect(sam.body.items[0].source).toBe('renoda-sam3d');
    expect(sam.body.total).toBeGreaterThanOrEqual(1);
    const body = JSON.stringify(all.body);
    for (const secret of PRIVATE) expect(body).not.toContain(secret);
    expect(all.headers['cache-control']).toBe('public, max-age=300');
  });

  it('rejects an invalid source and an oversized page', async () => {
    await t.http().get('/api/v1/credits').query({ source: 'nope' }).expect(400);
    await t.http().get('/api/v1/credits').query({ pageSize: 101 }).expect(400);
    await t.http().get('/api/v1/credits').query({ page: 0 }).expect(400);
    // F1: an unbounded page would become a huge OFFSET.
    await t.http().get('/api/v1/credits').query({ page: 10_001 }).expect(400);
    await t.http().get('/api/v1/credits').query({ page: 1000000 }).expect(400);
    await t.http().get('/api/v1/credits').query({ page: '1e308' }).expect(400);
    await t.http().get('/api/v1/credits').query({ page: 9007199254740991 }).expect(400);
    const edge = await t.http().get('/api/v1/credits').query({ page: 10_000 }).expect(200);
    expect(edge.body.items).toEqual([]);
  });

  it('is public and read-only: no write verbs exist on the credit routes', async () => {
    await t.http().post('/api/v1/credits').send({}).expect(404);
    await t.http().patch(`/api/v1/products/${slugs.abo}/credits`).send({}).expect(404);
    await t.http().delete(`/api/v1/products/${slugs.abo}/credits`).expect(404);
  });

  it('exposes the vendor contact switches on the product detail (F15)', async () => {
    const off = await t.http().get(`/api/v1/products/${slugs.abo}`).expect(200);
    // S5: an ABO-source product is display-only under this (non-ABO) vendor too: no contact route besides directions.
    expect(off.body.displayOnly).toBe(true);
    expect(off.body.externalUrl).toBeNull();
    expect(off.body.vendor.contactPrefs).toEqual({
      inquiry: false,
      directions: true,
      website: false,
    });
    const on = await t.http().get(`/api/v1/products/${slugs.plain}`).expect(200);
    expect(on.body.vendor.contactPrefs).toEqual({ inquiry: true, directions: true, website: true });
  });

  it('refuses a new product inquiry for a vendor with inquiry=false, leaving questions and existing threads alone (F15)', async () => {
    const customer = await registerUser(t);
    emails.push(customer.email);
    const auth = bearer(customer.accessToken);

    const refused = await t
      .http()
      .post('/api/v1/inquiries')
      .set(auth)
      .send({ productId: ids.productIds.abo, body: 'Is it in stock?' })
      .expect(409);
    // S5: an ABO product is display-only; that product rule answers before the vendor's contact switch.
    expect(refused.body.code).toBe('PRODUCT_DISPLAY_ONLY');
    expect(await t.prisma.inquiryThread.count({ where: { productId: ids.productIds.abo } })).toBe(
      0,
    );

    // A vendor that accepts inquiries is unaffected, and its existing thread keeps working after the switch is turned off.
    const opened = await t
      .http()
      .post('/api/v1/inquiries')
      .set(auth)
      .send({ productId: ids.productIds.plain, body: 'First question' })
      .expect(201);
    const threadId = opened.body.thread.id as string;
    await t.prisma.vendorProfile.update({
      where: { id: ids.vendorOn },
      data: { contactPrefs: { inquiry: false } },
    });
    try {
      await t
        .http()
        .post('/api/v1/inquiries')
        .set(auth)
        .send({ productId: ids.productIds.plain, body: 'Second thread' })
        .expect(409);
      await t
        .http()
        .post(`/api/v1/inquiries/${threadId}/messages`)
        .set(auth)
        .send({ body: 'Following up on the existing thread' })
        .expect(201);
      // A vendor-only (design) inquiry is refused the same way.
      const refusedVendorOnly = await t
        .http()
        .post('/api/v1/inquiries')
        .set(auth)
        .send({ vendorId: ids.vendorOn, body: 'Hello vendor' })
        .expect(409);
      expect(refusedVendorOnly.body.code).toBe('INQUIRY_DISABLED');
      // Product questions are a separate surface and stay open while a vendor's inquiry switch is off.
      await t
        .http()
        .post(`/api/v1/products/${ids.productIds.plain}/questions`)
        .set(auth)
        .send({ body: 'Does it come in black?' })
        .expect(201);
      // S5: a display-only (ABO) product takes no question at all.
      const refusedQuestion = await t
        .http()
        .post(`/api/v1/products/${ids.productIds.abo}/questions`)
        .set(auth)
        .send({ body: 'Does it come in black?' })
        .expect(409);
      expect(refusedQuestion.body.code).toBe('PRODUCT_DISPLAY_ONLY');
    } finally {
      await t.prisma.vendorProfile.update({
        where: { id: ids.vendorOn },
        data: { contactPrefs: {} },
      });
    }
  });
});
