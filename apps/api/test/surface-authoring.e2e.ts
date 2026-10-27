import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bearer } from './helpers/app';
import { newId, SurfaceWorld } from './helpers/surface-world';

/**
 * CV2-03c: explicit nonpublic SURFACE metadata authoring over HTTP with the real AppModule, real guards, the real global
 * ValidationPipe and real PostgreSQL (keyif_catalog_e2e). Reviewed runner only.
 */
describe('CV2-03c surface authoring contract', () => {
  let w: SurfaceWorld;
  const v = '/api/v1/vendor/surface-products';
  const adminBase = '/api/v1/admin/surface-products';

  beforeAll(async () => {
    w = await SurfaceWorld.create('cv2-03c-auth');
  });
  afterAll(async () => {
    await w?.cleanup();
  });

  it('creates a persisted nonpublic draft with null geometry, a profile and the derived square-metre unit', async () => {
    const res = await w.t.http().post(v).set(bearer(w.a.token)).send(w.surfaceBody({
      description: '  Mat saten  ', brand: ' Marka ', sku: ` SKU-${w.stamp} `,
    })).expect(201);
    w.products.push(res.body.id);
    expect(res.body).toMatchObject({
      kind: 'SURFACE', status: 'DRAFT', currency: 'TRY', priceUnit: 'SQUARE_METRE', price: 389.9, isBundle: false,
      width: null, depth: null, height: null, anchorType: null, fixtureType: null,
      description: 'Mat saten', brand: 'Marka', sku: `SKU-${w.stamp}`, vendorId: w.a.id, revision: 1,
      targets: ['FLOOR', 'WALL'], metadataReviewed: false,
      category: { id: w.leafId, slug: `leaf-${w.stamp}`, name: `leaf ${w.stamp}` },
      readiness: { checks: { category: true, targets: true, price: true }, metadataReady: true, vendorApproved: true, publicationReady: false,
        blockers: ['SURFACE_PUBLICATION_CLOSED', 'SURFACE_APPEARANCE_DEFERRED'] },
    });
    for (const forbidden of ['variants', 'images', 'assets', 'model', 'stock', 'moderatedVersion', 'searchVector', 'contentVersion', 'moderatedById']) {
      expect(res.body).not.toHaveProperty(forbidden);
    }
    const row = await w.row(res.body.id);
    expect(row).toMatchObject({
      kind: 'SURFACE', status: 'DRAFT', deletedAt: null, width: null, depth: null, height: null, anchorType: null, fixtureType: null,
      stock: null, minStock: null, leadTimeDays: null, isBundle: false, currency: 'TRY', contentVersion: 1, moderatedVersion: null,
    });
    expect(Number(row!.price)).toBe(389.9);
    expect(row!.surfaceProfile?.targets).toEqual(['FLOOR', 'WALL']);
    const detail = await w.t.http().get(`${v}/${res.body.id}`).set(bearer(w.a.token)).expect(200);
    expect(detail.body).toEqual(JSON.parse(JSON.stringify(res.body)));
  });

  it('stores empty optional strings as the existing empty description and null brand/SKU', async () => {
    const created = await w.surface(w.a, { description: '   ', brand: '  ', sku: '' });
    expect(created).toMatchObject({ description: '', brand: null, sku: null });
  });

  describe('validation under the real global pipe', () => {
    const rejects: [string, Record<string, unknown>][] = [
      ['unknown kind', { kind: 'SURFACE' }],
      ['status', { status: 'ACTIVE' }],
      ['vendorId', { vendorId: newId() }],
      ['null geometry', { width: null }],
      ['numeric geometry', { height: 2 }],
      ['anchorType', { anchorType: 'FLOOR' }],
      ['variants', { variants: [] }],
      ['bundle flag', { isBundle: false }],
      ['stock', { stock: 3 }],
      ['external url', { externalUrl: 'https://example.com' }],
      ['images', { images: [] }],
      ['appearance', { appearance: { colour: '#fff' } }],
      ['moderation fields', { moderatedVersion: 1 }],
      ['content version', { contentVersion: 9 }],
      ['null price', { price: null }],
      ['false price', { price: false }],
      ['empty-string price', { price: '' }],
      ['string price', { price: '12' }],
      ['negative price', { price: -1 }],
      ['price above the cap', { price: 10_000_000.01 }],
      ['three decimals', { price: 12.345 }],
      ['exponent decimals', { price: 1e-7 }],
      ['unlabeled currency', { currency: 'USD' }],
      ['missing currency', { currency: undefined }],
      ['unit acknowledgement missing', { priceUnit: undefined }],
      ['pack unit', { priceUnit: 'PACK' }],
      ['null name', { name: null }],
      ['short name', { name: ' a ' }],
      ['long name', { name: 'x'.repeat(141) }],
      ['non-uuid category', { categoryId: 'boya' }],
      ['null category', { categoryId: null }],
      ['targets as string', { targets: 'FLOOR' }],
      ['targets null', { targets: null }],
      ['empty targets', { targets: [] }],
      ['duplicate targets', { targets: ['FLOOR', 'FLOOR'] }],
      ['unknown target', { targets: ['ROOF'] }],
      ['null target element', { targets: ['FLOOR', null] }],
      ['four targets', { targets: ['FLOOR', 'WALL', 'CEILING', 'FLOOR'] }],
      ['null description', { description: null }],
      ['long description', { description: 'x'.repeat(4001) }],
      ['null brand', { brand: null }],
      ['long brand', { brand: 'x'.repeat(121) }],
      ['null sku', { sku: null }],
      ['long sku', { sku: 'x'.repeat(65) }],
      ['numeric sku', { sku: 12 }],
      ['NUL character in name (PostgreSQL would answer 500)', { name: 'ab\u0000cd' }],
      ['NUL character in description', { description: 'a\u0000b' }],
    ];
    it.each(rejects)('rejects %s with VALIDATION_FAILED and persists nothing', async (_label, overrides) => {
      const before = await w.t.prisma.product.count({ where: { vendorId: w.a.id } });
      const body = { ...w.surfaceBody(), ...overrides };
      const res = await w.t.http().post(v).set(bearer(w.a.token)).send(body).expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(await w.t.prisma.product.count({ where: { vendorId: w.a.id } })).toBe(before);
    });

    it('accepts the boundary values 0 and 10,000,000 and two-decimal prices', async () => {
      for (const price of [0, 0.01, 10_000_000, 18999.9]) {
        const created = await w.surface(w.a, { name: `Sınır ${price} ${w.stamp}`, price });
        expect(created.price).toBe(price);
      }
    });

    it('a zero price is admitted but leaves the metadata incomplete', async () => {
      const created = await w.surface(w.a, { price: 0 });
      expect(created.readiness).toMatchObject({ checks: { price: false }, metadataReady: false });
      expect(created.readiness.blockers).toContain('SURFACE_METADATA_INCOMPLETE');
    });

    it('persists targets in canonical order whatever the input order', async () => {
      const created = await w.surface(w.a, { targets: ['CEILING', 'FLOOR', 'WALL'] });
      expect(created.targets).toEqual(['FLOOR', 'WALL', 'CEILING']);
      expect((await w.row(created.id))!.surfaceProfile!.targets).toEqual(['FLOOR', 'WALL', 'CEILING']);
    });
  });

  describe('category eligibility', () => {
    const post = (categoryId: string) => w.t.http().post(v).set(bearer(w.a.token)).send(w.surfaceBody({ categoryId }));

    it('rejects missing, root, outside, nonleaf and hidden-ancestry categories with SURFACE_CATEGORY_INVALID', async () => {
      const hiddenMid = await w.category('hidden-mid', w.rootId, 1, 'HIDDEN');
      const underHidden = await w.category('under-hidden', hiddenMid, 2);
      const hiddenLeaf = await w.category('hidden-leaf', w.midId, 2, 'HIDDEN');
      for (const id of [newId(), w.rootId, w.outsideLeafId, w.outsideId, w.midId, hiddenMid, underHidden, hiddenLeaf]) {
        const res = await post(id).expect(400);
        expect(res.body.code).toBe('SURFACE_CATEGORY_INVALID');
      }
    });

    it('allows an admin-added descendant without any slug allow-list', async () => {
      const added = await w.category('added', w.rootId, 1);
      const res = await post(added).expect(201);
      w.products.push(res.body.id);
      expect(res.body.readiness.checks.category).toBe(true);
    });

    it('a category that stops being eligible keeps the draft readable and editable, with false readiness', async () => {
      const mid = await w.category('mid-x', w.rootId, 1);
      const leaf = await w.category('leaf-x', mid, 2);
      const created = await w.surface(w.a, { categoryId: leaf, name: `Kategori ${w.stamp}` });
      expect(created.readiness.checks.category).toBe(true);
      await w.t.prisma.category.update({ where: { id: mid }, data: { status: 'HIDDEN' } });
      const detail = await w.t.http().get(`${v}/${created.id}`).set(bearer(w.a.token)).expect(200);
      expect(detail.body.readiness).toMatchObject({ checks: { category: false }, metadataReady: false });
      expect(detail.body.readiness.blockers).toContain('SURFACE_METADATA_INCOMPLETE');
      expect(detail.body.revision).toBe(created.revision); // a category change is not a product content edit
      // Other fields remain editable while the unchanged category is not revalidated...
      const edited = await w.patch(w.a, created.id, created.revision, { description: 'Hâlâ düzenlenebilir', categoryId: leaf }).expect(200);
      expect(edited.body.description).toBe('Hâlâ düzenlenebilir');
      expect(edited.body.readiness.checks.category).toBe(false);
      // ...but a new category selection must pass.
      await w.patch(w.a, created.id, edited.body.revision, { categoryId: w.outsideLeafId }).expect(400);
      const moved = await w.patch(w.a, created.id, edited.body.revision, { categoryId: w.leafId }).expect(200);
      expect(moved.body.readiness.checks.category).toBe(true);
      expect(moved.body.revision).toBe(edited.body.revision + 1);
    });

    it('a new child under the selected leaf makes it a nonleaf; detached or cyclic ancestry fails closed', async () => {
      const mid = await w.category('mid-y', w.rootId, 1);
      const leaf = await w.category('leaf-y', mid, 2);
      const created = await w.surface(w.a, { categoryId: leaf, name: `Yaprak ${w.stamp}` });
      await w.category('child-y', leaf, 3);
      expect((await w.t.http().get(`${v}/${created.id}`).set(bearer(w.a.token)).expect(200)).body.readiness.checks.category).toBe(false);
      // Moved outside the canonical root.
      await w.t.prisma.category.update({ where: { id: mid }, data: { parentId: w.outsideId } });
      const leaf2 = await w.category('leaf-z', mid, 2);
      expect((await post(leaf2).expect(400)).body.code).toBe('SURFACE_CATEGORY_INVALID');
      // A cycle without the root terminates and is ineligible.
      await w.t.prisma.category.update({ where: { id: mid }, data: { parentId: leaf2 } });
      expect((await post(leaf2).expect(400)).body.code).toBe('SURFACE_CATEGORY_INVALID');
      await w.t.prisma.category.update({ where: { id: mid }, data: { parentId: w.rootId } });
    });
  });

  describe('SKU and slug uniqueness stay all-kind', () => {
    it('refuses a SKU used by a live OBJECT or SURFACE of the same vendor, case-insensitively, but not another vendor', async () => {
      await w.object(w.a, 'sku-object', { sku: `Dup-${w.stamp}` });
      const clash = await w.t.http().post(v).set(bearer(w.a.token)).send(w.surfaceBody({ sku: `dup-${w.stamp}` })).expect(409);
      expect(clash.body.code).toBe('SKU_TAKEN');
      const first = await w.surface(w.a, { name: `Sku iki ${w.stamp}`, sku: `Own-${w.stamp}` });
      expect((await w.t.http().post(v).set(bearer(w.a.token)).send(w.surfaceBody({ sku: `OWN-${w.stamp}` })).expect(409)).body.code).toBe('SKU_TAKEN');
      expect((await w.surface(w.b, { name: `Sku b ${w.stamp}`, sku: `Own-${w.stamp}` })).sku).toBe(`Own-${w.stamp}`);
      // Editing to another live product's SKU conflicts; editing the draft to its own SKU is a no-op.
      const other = await w.surface(w.a, { name: `Sku üç ${w.stamp}` });
      expect((await w.patch(w.a, other.id, other.revision, { sku: `own-${w.stamp}` }).expect(409)).body.code).toBe('SKU_TAKEN');
      expect((await w.patch(w.a, first.id, first.revision, { sku: `Own-${w.stamp}` }).expect(200)).body.revision).toBe(first.revision);
    });

    it('gives same-named drafts distinct slugs', async () => {
      const one = await w.surface(w.a, { name: `Aynı ad ${w.stamp}` });
      const two = await w.surface(w.b, { name: `Aynı ad ${w.stamp}` });
      expect(one.slug).not.toBe(two.slug);
    });
  });

  describe('list and detail', () => {
    it('lists only own undeleted surface drafts with a consistent total and bounded pagination', async () => {
      const vendor = await w.vendor('list', 'APPROVED');
      await w.object(vendor, 'list-object');
      const items = [] as { id: string }[];
      for (let i = 0; i < 3; i++) items.push(await w.surface(vendor, { name: `Liste ${i} ${w.stamp}` }));
      const gone = await w.surface(vendor, { name: `Silinmiş ${w.stamp}` });
      await w.del(vendor, gone.id, gone.revision).expect(204);
      const all = await w.t.http().get(v).set(bearer(vendor.token)).expect(200);
      expect(all.body).toMatchObject({ total: 3, page: 1, pageSize: 30 });
      expect(all.body.items.map((i: { id: string }) => i.id).sort()).toEqual(items.map((i) => i.id).sort());
      const paged = await w.t.http().get(v).query({ page: 2, pageSize: 2 }).set(bearer(vendor.token)).expect(200);
      expect(paged.body).toMatchObject({ total: 3, page: 2, pageSize: 2 });
      expect(paged.body.items).toHaveLength(1);
      for (const query of [{ page: 0 }, { pageSize: 0 }, { pageSize: 101 }, { page: 'x' }, { pageSize: '' }, { page: 1.5 }]) {
        await w.t.http().get(v).query(query).set(bearer(vendor.token)).expect(400);
      }
      expect((await w.t.http().get(v).set(bearer(w.b.token)).expect(200)).body.items.every((i: { vendorId: string }) => i.vendorId === w.b.id)).toBe(true);
    });

    it('detail answers a generic 404 for a deleted draft, an OBJECT and a nonexistent id', async () => {
      const object = await w.object(w.a, 'detail-object');
      for (const id of [object.id, newId()]) {
        const res = await w.t.http().get(`${v}/${id}`).set(bearer(w.a.token)).expect(404);
        expect(res.body.code).toBe('NOT_FOUND');
      }
      await w.t.http().get(`${v}/not-a-uuid`).set(bearer(w.a.token)).expect(400);
    });
  });

  describe('conditional edit and removal', () => {
    it.each([
      ['missing', undefined],
      ['empty', ''],
      ['zero', '0'],
      ['negative', '-1'],
      // A padded value cannot reach the handler: HTTP trims header whitespace; the parser unit test covers ' 1'.
      ['quoted', '"1"'],
      ['wildcard', '*'],
      ['list', '1, 2'],
      ['exponent', '1e3'],
      ['decimal', '1.0'],
      ['leading zero', '01'],
      ['boolean', 'true'],
      ['too large', '2147483648'],
    ])('PATCH and DELETE reject a %s revision header with SURFACE_REVISION_REQUIRED', async (_label, header) => {
      const created = await w.surface(w.a);
      const patched = await w.patch(w.a, created.id, header, { description: 'x' }).expect(400);
      expect(patched.body.code).toBe('SURFACE_REVISION_REQUIRED');
      expect((await w.del(w.a, created.id, header).expect(400)).body.code).toBe('SURFACE_REVISION_REQUIRED');
      expect((await w.row(created.id))!.description).toBe('');
      expect((await w.row(created.id))!.deletedAt).toBeNull();
    });

    it('edits metadata, bumps the revision per real change and keeps no-ops at the same revision', async () => {
      const created = await w.surface(w.a);
      const noop = await w.patch(w.a, created.id, created.revision, { name: created.name, price: created.price, targets: ['WALL', 'FLOOR'], description: '', currency: 'TRY', priceUnit: 'SQUARE_METRE' }).expect(200);
      expect(noop.body.revision).toBe(created.revision);
      expect((await w.row(created.id))!.updatedAt.toISOString()).toBe(new Date(created.updatedAt).toISOString());
      const renamed = await w.patch(w.a, created.id, created.revision, { name: `Yeni ad ${w.stamp}`, price: 450.5, brand: 'Marka', sku: `E-${w.stamp}` }).expect(200);
      expect(renamed.body).toMatchObject({ name: `Yeni ad ${w.stamp}`, price: 450.5, brand: 'Marka', sku: `E-${w.stamp}` });
      expect(renamed.body.revision).toBeGreaterThan(created.revision);
      const retargeted = await w.patch(w.a, created.id, renamed.body.revision, { targets: ['CEILING', 'FLOOR'] }).expect(200);
      expect(retargeted.body.targets).toEqual(['FLOOR', 'CEILING']);
      // CR-04: a targets-only edit moves updatedAt together with the revision.
      expect(new Date(retargeted.body.updatedAt).getTime()).toBeGreaterThan(new Date(renamed.body.updatedAt).getTime());
      expect(retargeted.body.revision).toBe(renamed.body.revision + 1);
      const cleared = await w.patch(w.a, created.id, retargeted.body.revision, { brand: '', sku: '', description: '' }).expect(200);
      expect(cleared.body).toMatchObject({ brand: null, sku: null, description: '' });
    });

    it('rejects a NUL character on edit and review with 400 and writes nothing', async () => {
      const created = await w.surface(w.a);
      await w.patch(w.a, created.id, created.revision, { name: 'ab\u0000cd' }).expect(400);
      await w.review(created.id, created.revision, w.admin, 'a\u0000b').expect(400);
      expect((await w.row(created.id))!.contentVersion).toBe(created.revision);
    });

    it('a foreign vendor sending an empty edit is audited and answered 404 (CR-09)', async () => {
      const created = await w.surface(w.a);
      const before = await w.t.prisma.tenantAccessLog.count({ where: { actorUserId: w.b.userId, resourceId: created.id } });
      await w.patch(w.b, created.id, created.revision, {}).expect(404);
      expect(await w.t.prisma.tenantAccessLog.count({ where: { actorUserId: w.b.userId, resourceId: created.id } })).toBe(before + 1);
    });

    it('rejects an empty edit, null properties, immutable fields and a mismatching currency/unit', async () => {
      const created = await w.surface(w.a);
      for (const body of [
        {}, { currency: 'TRY' }, { priceUnit: 'SQUARE_METRE' },
        { name: null }, { price: null }, { targets: null }, { categoryId: null }, { sku: null },
        { kind: 'OBJECT' }, { status: 'ACTIVE' }, { vendorId: w.b.id }, { width: null }, { variants: [] }, { stock: 1 }, { images: [] },
        { currency: 'USD', price: 3 }, { priceUnit: 'PACK', price: 3 }, { price: 1.234 },
      ]) {
        await w.patch(w.a, created.id, created.revision, body).expect(400);
      }
      const row = await w.row(created.id);
      expect(row!.contentVersion).toBe(created.revision);
      expect(row!.description).toBe('');
    });

    it('a stale token answers 409 SURFACE_REVISION_CONFLICT with no write', async () => {
      const created = await w.surface(w.a);
      const first = await w.patch(w.a, created.id, created.revision, { description: 'ilk' }).expect(200);
      const stale = await w.patch(w.a, created.id, created.revision, { description: 'ikinci' }).expect(409);
      expect(stale.body.code).toBe('SURFACE_REVISION_CONFLICT');
      expect((await w.del(w.a, created.id, created.revision).expect(409)).body.code).toBe('SURFACE_REVISION_CONFLICT');
      const row = await w.row(created.id);
      expect(row).toMatchObject({ description: 'ilk', deletedAt: null, status: 'DRAFT', contentVersion: first.body.revision });
    });

    it('removes with a soft delete, then the draft disappears and its SKU is free again', async () => {
      const created = await w.surface(w.a, { sku: `Del-${w.stamp}` });
      await w.del(w.a, created.id, created.revision).expect(204);
      const row = await w.row(created.id);
      expect(row).toMatchObject({ status: 'DELETED', kind: 'SURFACE' });
      expect(row!.deletedAt).not.toBeNull();
      expect(row!.surfaceProfile).not.toBeNull(); // the required profile survives soft deletion
      await w.t.http().get(`${v}/${created.id}`).set(bearer(w.a.token)).expect(404);
      await w.patch(w.a, created.id, created.revision, { description: 'x' }).expect(404);
      await w.del(w.a, created.id, created.revision).expect(404);
      await w.t.http().get(`${adminBase}/${created.id}`).set(bearer(w.admin)).expect(404);
      expect((await w.surface(w.a, { name: `Del yeniden ${w.stamp}`, sku: `Del-${w.stamp}` })).sku).toBe(`Del-${w.stamp}`);
    });
  });

  describe('tenant, role and account-status guards', () => {
    it('answers the generic 404 to a foreign vendor for every verb and records the attempt', async () => {
      const created = await w.surface(w.a);
      const before = await w.t.prisma.tenantAccessLog.count({ where: { actorUserId: w.b.userId, resourceId: created.id } });
      await w.t.http().get(`${v}/${created.id}`).set(bearer(w.b.token)).expect(404);
      await w.patch(w.b, created.id, created.revision, { description: 'x' }).expect(404);
      await w.del(w.b, created.id, created.revision).expect(404);
      expect(await w.t.prisma.tenantAccessLog.count({ where: { actorUserId: w.b.userId, resourceId: created.id, ownerVendorId: w.a.id } })).toBe(before + 3);
      const row = await w.row(created.id);
      expect(row).toMatchObject({ description: '', deletedAt: null, contentVersion: created.revision });
    });

    it('a foreign OBJECT id on the surface routes is audited and hidden the same way', async () => {
      const object = await w.object(w.b, 'foreign-object');
      const before = await w.t.prisma.tenantAccessLog.count({ where: { actorUserId: w.a.userId, resourceId: object.id } });
      await w.t.http().get(`${v}/${object.id}`).set(bearer(w.a.token)).expect(404);
      expect(await w.t.prisma.tenantAccessLog.count({ where: { actorUserId: w.a.userId, resourceId: object.id } })).toBe(before + 1);
    });

    it('requires a vendor account on the vendor routes and an admin on the admin routes', async () => {
      const created = await w.surface(w.a);
      for (const [method, path] of [['get', v], ['post', v], ['get', `${v}/${created.id}`]] as const) {
        await w.t.http()[method](path).expect(401);
        await w.t.http()[method](path).set(bearer(w.endUser)).expect(403);
        await w.t.http()[method](path).set(bearer(w.admin)).expect(403);
      }
      for (const [method, path] of [['get', adminBase], ['get', `${adminBase}/${created.id}`], ['post', `${adminBase}/${created.id}/reviewed`]] as const) {
        await w.t.http()[method](path).expect(401);
        await w.t.http()[method](path).set(bearer(w.endUser)).expect(403);
        await w.t.http()[method](path).set(bearer(w.a.token)).expect(403);
      }
    });

    it('PENDING keeps reading and editing existing drafts but cannot create; REJECTED/SUSPENDED are read-only', async () => {
      const vendor = await w.vendor('status', 'APPROVED');
      const created = await w.surface(vendor);
      await w.setVendorStatus(vendor, 'PENDING');
      const pending = await w.t.http().post(v).set(bearer(vendor.token)).send(w.surfaceBody({ name: `Beklemede ${w.stamp}` })).expect(403);
      expect(pending.body.code).toBe('VENDOR_NOT_APPROVED');
      const edited = await w.patch(vendor, created.id, created.revision, { description: 'Hazırlık' }).expect(200);
      expect(edited.body.readiness.vendorApproved).toBe(false);
      expect(edited.body.readiness.blockers).toEqual(['SURFACE_PUBLICATION_CLOSED', 'SURFACE_APPEARANCE_DEFERRED', 'VENDOR_NOT_APPROVED']);
      for (const status of ['REJECTED', 'SUSPENDED'] as const) {
        await w.setVendorStatus(vendor, status);
        await w.t.http().get(v).set(bearer(vendor.token)).expect(200);
        await w.t.http().get(`${v}/${created.id}`).set(bearer(vendor.token)).expect(200);
        expect((await w.patch(vendor, created.id, edited.body.revision, { description: 'x' }).expect(403)).body.code).toBe('VENDOR_READ_ONLY');
        expect((await w.del(vendor, created.id, edited.body.revision).expect(403)).body.code).toBe('VENDOR_READ_ONLY');
        await w.t.http().post(v).set(bearer(vendor.token)).send(w.surfaceBody()).expect(403);
      }
      expect((await w.row(created.id))!.contentVersion).toBe(edited.body.revision);
    });
  });

  describe('admin metadata acknowledgement', () => {
    it('lists drafts oldest change first with review-state and vendor filters and acknowledges an exact revision', async () => {
      const vendor = await w.vendor('admin-list', 'APPROVED');
      const one = await w.surface(vendor, { name: `Admin bir ${w.stamp}` });
      const two = await w.surface(vendor, { name: `Admin iki ${w.stamp}` });
      const list = (query: object) => w.t.http().get(adminBase).query({ vendorId: vendor.id, ...query }).set(bearer(w.admin)).expect(200);
      expect((await list({})).body).toMatchObject({ total: 2, page: 1, pageSize: 30 });
      expect((await list({ reviewState: 'pending' })).body.total).toBe(2);
      expect((await list({ reviewState: 'reviewed' })).body.total).toBe(0);
      const reviewed = await w.review(one.id, one.revision, w.admin, '  Metadata okundu  ').expect(200);
      expect(reviewed.body).toMatchObject({ id: one.id, metadataReviewed: true, reviewPending: false, moderatedVersion: one.revision, status: 'DRAFT' });
      expect(reviewed.body.moderatedById).toEqual(expect.any(String));
      expect(reviewed.body.readiness.publicationReady).toBe(false);
      expect((await list({ reviewState: 'pending' })).body.items.map((i: { id: string }) => i.id)).toEqual([two.id]);
      expect((await list({ reviewState: 'reviewed' })).body.items.map((i: { id: string }) => i.id)).toEqual([one.id]);
      expect((await w.t.http().get(adminBase).query({ vendorId: vendor.id, reviewState: 'bogus' }).set(bearer(w.admin)).expect(400)).body.code).toBe('VALIDATION_FAILED');
      await w.t.http().get(adminBase).query({ vendorId: 'x' }).set(bearer(w.admin)).expect(400);
      // The vendor sees only the boolean.
      const own = await w.t.http().get(`${v}/${one.id}`).set(bearer(vendor.token)).expect(200);
      expect(own.body.metadataReviewed).toBe(true);
      for (const hidden of ['moderatedVersion', 'moderatedAt', 'moderatedById', 'reviewPending']) expect(own.body).not.toHaveProperty(hidden);
      const audit = await w.t.prisma.adminAuditLog.findMany({ where: { targetId: one.id, action: 'surface_product.metadata_review' } });
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ targetType: 'surface_product', note: 'Metadata okundu', metadata: { vendorId: vendor.id, revision: one.revision, scope: 'metadata_only' } });
      expect(await w.t.prisma.adminAuditLog.count({ where: { targetId: one.id, action: 'product.review' } })).toBe(0);
    });

    it('refuses a stale or repeated acknowledgement, keeps the object queue unaware and invalidates it by a real edit', async () => {
      const created = await w.surface(w.a);
      await w.review(created.id, created.revision + 1).expect(409).then((r) => expect(r.body.code).toBe('SURFACE_REVISION_CONFLICT'));
      expect((await w.row(created.id))!.moderatedVersion).toBeNull();
      expect(await w.t.prisma.adminAuditLog.count({ where: { targetId: created.id } })).toBe(0);
      await w.review(created.id, created.revision).expect(200);
      await w.review(created.id, created.revision).expect(409).then((r) => expect(r.body.code).toBe('SURFACE_ALREADY_REVIEWED'));
      expect(await w.t.prisma.adminAuditLog.count({ where: { targetId: created.id, action: 'surface_product.metadata_review' } })).toBe(1);
      const edited = await w.patch(w.a, created.id, created.revision, { price: 500 }).expect(200);
      expect(edited.body.metadataReviewed).toBe(false);
      const detail = await w.t.http().get(`${adminBase}/${created.id}`).set(bearer(w.admin)).expect(200);
      expect(detail.body).toMatchObject({ reviewPending: true, moderatedVersion: created.revision, revision: edited.body.revision });
      await w.review(created.id, created.revision).expect(409).then((r) => expect(r.body.code).toBe('SURFACE_REVISION_CONFLICT'));
      await w.review(created.id, edited.body.revision).expect(200);
    });

    it('validates the body and the role: expectedRevision is required, a note is bounded, ANALYST is read-only', async () => {
      const created = await w.surface(w.a);
      for (const body of [{}, { expectedRevision: null }, { expectedRevision: '1' }, { expectedRevision: 0 }, { expectedRevision: 1.5 }, { expectedRevision: 2147483648 },
        { expectedRevision: 1, note: null }, { expectedRevision: 1, note: 'x'.repeat(2001) }, { expectedRevision: 1, status: 'ACTIVE' }]) {
        await w.t.http().post(`${adminBase}/${created.id}/reviewed`).set(bearer(w.admin)).send(body).expect(400);
      }
      await w.review(created.id, created.revision, w.analyst).expect(403);
      await w.t.http().get(adminBase).set(bearer(w.analyst)).expect(200);
      await w.t.http().get(`${adminBase}/${created.id}`).set(bearer(w.analyst)).expect(200);
      expect((await w.row(created.id))!.moderatedVersion).toBeNull();
      await w.review(newId(), 1).expect(404);
      await w.t.http().post(`${adminBase}/not-a-uuid/reviewed`).set(bearer(w.admin)).send({ expectedRevision: 1 }).expect(400);
    });

    it('may acknowledge an incomplete draft and still reports the failed checks', async () => {
      const created = await w.surface(w.a, { price: 0 });
      const reviewed = await w.review(created.id, created.revision).expect(200);
      expect(reviewed.body.metadataReviewed).toBe(true);
      expect(reviewed.body.readiness).toMatchObject({ metadataReady: false, checks: { price: false } });
    });

    it('does not expose a surface through the object moderation routes', async () => {
      const created = await w.surface(w.a);
      await w.t.http().get(`/api/v1/admin/products/${created.id}`).set(bearer(w.admin)).expect(404);
      await w.t.http().post(`/api/v1/admin/products/${created.id}/reviewed`).set(bearer(w.admin)).send({}).expect(404);
      expect(await w.t.prisma.adminAuditLog.count({ where: { targetId: created.id } })).toBe(0);
    });
  });

  it('exposes no activation, publication, gallery or placement route for a surface draft', async () => {
    const created = await w.surface(w.a);
    for (const [method, path] of [
      ['post', `${v}/${created.id}/activate`], ['post', `${v}/${created.id}/images`], ['put', `${v}/${created.id}`], ['post', `${v}/${created.id}/restore`],
    ] as const) {
      const res = await w.t.http()[method](path).set(bearer(w.a.token)).send({});
      expect(res.status).toBe(404);
    }
    expect((await w.row(created.id))!.status).toBe('DRAFT');
  });

  it('keeps the revision monotonic and invalidates a review through every content path', async () => {
    const created = await w.surface(w.a, { sku: `Rev-${w.stamp}` });
    let revision = created.revision;
    const steps: [string, Record<string, unknown>][] = [
      ['name', { name: `Rev ad ${w.stamp}` }], ['description', { description: 'a' }], ['price', { price: 12.5 }], ['brand', { brand: 'b' }],
      ['sku', { sku: `Rev2-${w.stamp}` }], ['category', { categoryId: w.leaf2Id }], ['targets', { targets: ['CEILING'] }],
    ];
    for (const [label, body] of steps) {
      await w.review(created.id, revision).expect(200);
      const res = await w.patch(w.a, created.id, revision, body).expect(200);
      expect(res.body.revision, label).toBeGreaterThan(revision);
      expect(res.body.metadataReviewed, label).toBe(false);
      revision = res.body.revision;
    }
  });
});
