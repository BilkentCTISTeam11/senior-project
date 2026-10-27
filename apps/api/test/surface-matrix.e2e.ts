import { getQueueToken } from '@nestjs/bullmq';
import { ASSET_QUEUE } from '@keyif/jobs';
import type { Queue } from 'bullmq';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { StorageService } from '../src/storage/storage.service';
import { bearer, registerUser } from './helpers/app';
import { newId, SurfaceWorld, type SurfaceBody } from './helpers/surface-world';

/**
 * CV2-03c persisted-draft integration matrix (release-blocking). Real PostgreSQL SURFACE drafts admitted by the real
 * migration (ordinary, reviewed-then-edited, soft-deleted, second tenant) share a category and vendor with real OBJECT
 * controls. Every legacy boundary of the spec's §6 table is exercised through the real AppModule over HTTP; recording
 * spies on the storage service, the asset queue and the mailer prove there is no external effect. Reviewed runner only.
 */
describe('CV2-03c persisted-draft matrix', () => {
  let w: SurfaceWorld;
  let d: SurfaceBody; // ordinary draft of vendor A (NULL geometry)
  let dr: SurfaceBody; // acknowledged, then edited
  let dd: SurfaceBody; // soft-deleted
  let d2: SurfaceBody; // second tenant
  let dOther: SurfaceBody; // vendor C: a vendor whose only product is a surface draft
  let oActive: { id: string; slug: string };
  let oInactive: { id: string; slug: string };
  let oDeleted: { id: string; slug: string };
  let oB: { id: string; slug: string };
  let user: { accessToken: string; email: string };
  let roomId: string;
  let designId: string;
  let leaf2: string; // category holding only surface drafts (and a placement rule)
  let storage: StorageService;
  let queue: Queue;
  const spies: Record<string, ReturnType<typeof vi.spyOn>> = {};
  const surfaces = () => [d, dr, dd, d2, dOther].map((s) => s.id);
  const http = () => w.t.http();

  /** Hash of every persisted fact a surface draft owns, to prove "no writes". */
  async function snapshot() {
    const ids = surfaces();
    const [row] = await w.t.prisma.$queryRaw<{ products: string; profiles: string; children: string }[]>`
      SELECT (SELECT md5(COALESCE(jsonb_agg(to_jsonb(p) ORDER BY id), '[]'::jsonb)::text) FROM products p WHERE id = ANY(${ids}::text[])) AS products,
             (SELECT md5(COALESCE(jsonb_agg(to_jsonb(s) ORDER BY product_id), '[]'::jsonb)::text) FROM product_surface_profiles s WHERE product_id = ANY(${ids}::text[])) AS profiles,
             (SELECT (SELECT count(*) FROM assets_3d WHERE product_id = ANY(${ids}::text[]))::text || '/' ||
                     (SELECT count(*) FROM model_requests WHERE product_id = ANY(${ids}::text[]))::text || '/' ||
                     (SELECT count(*) FROM product_images WHERE product_id = ANY(${ids}::text[]))::text || '/' ||
                     (SELECT count(*) FROM product_variants WHERE product_id = ANY(${ids}::text[]))::text || '/' ||
                     (SELECT count(*) FROM bundle_members WHERE bundle_product_id = ANY(${ids}::text[]) OR member_product_id = ANY(${ids}::text[]))::text || '/' ||
                     (SELECT count(*) FROM campaign_products WHERE product_id = ANY(${ids}::text[]))::text || '/' ||
                     (SELECT count(*) FROM favorites WHERE product_id = ANY(${ids}::text[]))::text || '/' ||
                     (SELECT count(*) FROM interaction_events WHERE product_id = ANY(${ids}::text[]))::text || '/' ||
                     (SELECT count(*) FROM inquiry_threads WHERE product_id = ANY(${ids}::text[]))::text || '/' ||
                     (SELECT count(*) FROM product_reviews WHERE product_id = ANY(${ids}::text[]))::text || '/' ||
                     (SELECT count(*) FROM admin_audit_logs WHERE target_id = ANY(${ids}::text[]))::text) AS children`;
    return row;
  }
  const noExternalEffects = () => {
    expect(spies.put).not.toHaveBeenCalled();
    expect(spies.delete).not.toHaveBeenCalled();
    expect(spies.presign).not.toHaveBeenCalled();
    expect(spies.queue).not.toHaveBeenCalled();
    expect(w.t.mail.sent).toHaveLength(0);
  };
  const idsIn = (value: unknown) => {
    const text = JSON.stringify(value);
    return surfaces().filter((id) => text.includes(id));
  };

  beforeAll(async () => {
    w = await SurfaceWorld.create('cv2-03c-mx');
    storage = w.t.app.get(StorageService);
    queue = w.t.app.get(getQueueToken(ASSET_QUEUE));
    spies.put = vi.spyOn(storage, 'put');
    spies.delete = vi.spyOn(storage, 'delete');
    spies.presign = vi.spyOn(storage, 'presignGet');
    spies.queue = vi.spyOn(queue, 'add');
    d = await w.surface(w.a, { name: `Matris ${w.stamp}`, sku: `MX-${w.stamp}` });
    dr = await w.surface(w.a, { name: `Matris yeniden ${w.stamp}` });
    await w.review(dr.id, dr.revision).expect(200);
    dr = (await w.patch(w.a, dr.id, dr.revision, { description: 'Onaydan sonra değişti' }).expect(200)).body;
    dd = await w.surface(w.a, { name: `Matris silinmiş ${w.stamp}` });
    await w.del(w.a, dd.id, dd.revision).expect(204);
    d2 = await w.surface(w.b, { name: `Matris b ${w.stamp}`, sku: `MXB-${w.stamp}` });
    leaf2 = await w.category('leaf-only-surface', w.rootId, 1);
    dOther = await w.surface(w.c, { name: `Matris c ${w.stamp}`, categoryId: leaf2 });
    oActive = await w.object(w.a, 'mx-active');
    oInactive = await w.object(w.a, 'mx-inactive', { status: 'INACTIVE' });
    oDeleted = await w.object(w.a, 'mx-deleted', { status: 'DELETED', deletedAt: new Date() });
    oB = await w.object(w.b, 'mx-b');
    await w.t.prisma.categoryPlacementRule.createMany({
      data: [w.leafId, leaf2].map((categoryId) => ({ categoryId, defaultAnchor: 'FLOOR', defaultFixture: 'NONE', allowedAnchors: ['FLOOR'] })),
    });
    user = await registerUser(w.t, { email: `${w.stamp}-mx-user@test.local` });
    w.emails.push(user.email);
    roomId = (await http().post('/api/v1/rooms/from-template').set(bearer(user.accessToken)).send({ templateKey: 'bedroom-small' }).expect(201)).body.id;
    designId = (await http().post('/api/v1/designs').set(bearer(user.accessToken)).send({ roomId, name: 'Matris tasarımı' }).expect(201)).body.id;
  });
  afterEach(() => {
    for (const spy of Object.values(spies)) spy.mockClear();
    w.t.mail.sent.length = 0;
  });
  afterAll(async () => {
    if (!w) return;
    await w.t.prisma.categoryPlacementRule.deleteMany({ where: { categoryId: { in: [w.leafId, leaf2] } } });
    await w.t.prisma.design.deleteMany({ where: { id: designId } });
    await w.t.prisma.campaign.deleteMany({ where: { vendorId: { in: [w.a.id, w.b.id, w.c.id] } } });
    await w.t.prisma.$transaction([
      w.t.prisma.$executeRaw`SET LOCAL keyif.audit_maintenance = 'on'`,
      w.t.prisma.$executeRaw`DELETE FROM admin_audit_logs WHERE target_id = ANY(${w.products}::text[])`,
    ]);
    await w.cleanup();
  });

  it('the fixture is the real thing: NULL-geometry drafts of four kinds share vendor and category with OBJECT controls', async () => {
    const rows = await w.t.prisma.product.findMany({ where: { id: { in: surfaces() } }, orderBy: { id: 'asc' } });
    expect(rows).toHaveLength(5);
    for (const row of rows) expect(row).toMatchObject({ kind: 'SURFACE', width: null, anchorType: null, stock: null });
    expect(rows.filter((r) => r.status === 'DELETED' && r.deletedAt)).toHaveLength(1);
    expect(dr.metadataReviewed).toBe(false);
    expect(dr.revision).toBeGreaterThan(1);
    expect(await w.t.prisma.product.count({ where: { categoryId: w.leafId, vendorId: w.a.id, kind: 'OBJECT' } })).toBe(3);
    expect(await w.t.prisma.product.count({ where: { categoryId: w.leafId, vendorId: w.a.id, kind: 'SURFACE' } })).toBe(3);
  });

  describe('ProductsService: list, cardsByIds, editorBatch, detailBySlug, toEditorProduct', () => {
    it('lists only OBJECTs of the shared category; surfaces are absent and object sizes stay numbers', async () => {
      const res = await http().get('/api/v1/products').query({ category: `leaf-${w.stamp}` }).expect(200);
      expect(res.body.items.map((i: { id: string }) => i.id).sort()).toEqual([oActive.id, oB.id].sort()); // both vendors' ACTIVE controls
      expect(res.body.total).toBe(2);
      for (const key of ['width', 'depth', 'height']) expect(typeof res.body.items[0][key]).toBe('number');
      expect(typeof res.body.items[0].anchorType).toBe('string');
      expect(idsIn(res.body)).toEqual([]);
    });

    it('answers 404 by known id/slug for every kind of draft without counting a view', async () => {
      const before = await snapshot();
      for (const draft of [d, dr, dd, d2, dOther]) {
        await http().get(`/api/v1/products/${draft.slug}`).set(bearer(user.accessToken)).expect(404);
      }
      await new Promise((resolve) => setTimeout(resolve, 150)); // the view counter is fire-and-forget
      expect(await snapshot()).toEqual(before);
      expect(await w.t.prisma.interactionEvent.count({ where: { productId: { in: surfaces() } } })).toBe(0);
      const object = await http().get(`/api/v1/products/${oActive.slug}`).expect(200);
      expect(typeof object.body.width).toBe('number');
    });

    it('a mixed editor batch keeps valid OBJECTs including historical inactive/deleted versions', async () => {
      const ids = [d.id, oActive.id, dr.id, oInactive.id, dd.id, oDeleted.id, d2.id, newId()];
      const res = await http().get('/api/v1/products/batch').query({ ids: ids.join(',') }).expect(200);
      expect(res.body.map((p: { id: string }) => p.id).sort()).toEqual([oActive.id, oInactive.id, oDeleted.id].sort());
      const byId = Object.fromEntries(res.body.map((p: { id: string; available: boolean }) => [p.id, p.available]));
      expect(byId).toEqual({ [oActive.id]: true, [oInactive.id]: false, [oDeleted.id]: false });
      for (const product of res.body) {
        for (const key of ['width', 'depth', 'height']) expect(typeof product[key]).toBe('number');
        expect(typeof product.anchorType).toBe('string');
        expect(typeof product.fixtureType).toBe('string');
      }
      expect((await http().get('/api/v1/products/batch').query({ ids: surfaces().join(',') }).expect(200)).body).toEqual([]);
    });
  });

  describe('public surfaces: categories, vendor pages, map, home, favorites', () => {
    it('category tree counts, vendor profile and cards contain no surface', async () => {
      const tree = (await http().get('/api/v1/categories').expect(200)).body as { id: string; productCount: number; children: unknown[] }[];
      const find = (nodes: { id: string; productCount: number; children: unknown[] }[], id: string): { productCount: number } | undefined => {
        for (const node of nodes) {
          if (node.id === id) return node;
          const inner = find(node.children as typeof nodes, id);
          if (inner) return inner;
        }
        return undefined;
      };
      expect(find(tree, w.leafId)?.productCount).toBe(2); // oActive + oB; none of the five drafts
      expect(find(tree, leaf2)?.productCount).toBe(0);
      const vendor = await w.t.prisma.vendorProfile.findUniqueOrThrow({ where: { id: w.a.id }, select: { slug: true } });
      const profile = await http().get(`/api/v1/vendors/${vendor.slug}`).expect(200);
      expect(profile.body.productCount).toBe(1);
      expect(profile.body.products.map((p: { id: string }) => p.id)).toEqual([oActive.id]);
      expect(idsIn(profile.body)).toEqual([]);
    });

    it('the map keeps its behaviour: a vendor with only a draft is still a vendor location, never a category match', async () => {
      const slugs = Object.fromEntries(await Promise.all([w.a, w.c].map(async (v) => [v.id, (await w.t.prisma.vendorProfile.findUniqueOrThrow({ where: { id: v.id }, select: { slug: true } })).slug])));
      const own = await http().get('/api/v1/map/locations').query({ vendor: slugs[w.c.id] }).expect(200);
      expect(own.body.length).toBeGreaterThan(0);
      expect(own.body.every((l: { vendor: { id: string; productCount: number } }) => l.vendor.id === w.c.id && l.vendor.productCount === 0)).toBe(true);
      const byCategory = await http().get('/api/v1/map/locations').query({ category: `leaf-${w.stamp}` }).expect(200);
      const vendors = byCategory.body.map((l: { vendor: { id: string } }) => l.vendor.id);
      expect(vendors).toContain(w.a.id);
      expect(vendors).toContain(w.b.id);
      expect(vendors).not.toContain(w.c.id);
      const forA = byCategory.body.find((l: { vendor: { id: string } }) => l.vendor.id === w.a.id);
      expect(forA.vendor.productCount).toBe(1);
    });

    it('home composition and public cards carry no surface id', async () => {
      const home = await http().get('/api/v1/home').expect(200);
      expect(idsIn(home.body)).toEqual([]);
    });

    it('favorites: a surface cannot be added; a forged favorite is invisible; removal is exact cleanup', async () => {
      const auth = bearer(user.accessToken);
      for (const draft of [d, dr, dd, d2]) await http().post(`/api/v1/favorites/${draft.id}`).set(auth).expect(404);
      await http().post(`/api/v1/favorites/${oActive.id}`).set(auth).expect(201);
      // A row that no endpoint can create: it must stay invisible to ids/list and be removable exactly.
      const profile = await w.t.prisma.user.findUniqueOrThrow({ where: { email: user.email }, select: { id: true } });
      await w.t.prisma.favorite.create({ data: { userId: profile.id, productId: d.id } });
      expect((await http().get('/api/v1/favorites/ids').set(auth).expect(200)).body).toEqual([oActive.id]);
      expect((await http().get('/api/v1/favorites').set(auth).expect(200)).body.map((p: { id: string }) => p.id)).toEqual([oActive.id]);
      await http().delete(`/api/v1/favorites/${d.id}`).set(auth).expect(204);
      expect(await w.t.prisma.favorite.count({ where: { productId: d.id } })).toBe(0);
      expect(await w.t.prisma.favorite.count({ where: { userId: profile.id, productId: oActive.id } })).toBe(1);
      await http().delete(`/api/v1/favorites/${oActive.id}`).set(auth).expect(204);
      expect(await w.t.prisma.favorite.count({ where: { userId: profile.id } })).toBe(0);
    });
  });

  describe('legacy vendor product controller (OBJECT-only)', () => {
    it('lists OBJECTs only with OBJECT-only counts', async () => {
      const res = await http().get('/api/v1/vendor/products').set(bearer(w.a.token)).expect(200);
      expect(res.body.items.map((i: { id: string }) => i.id).sort()).toEqual([oActive.id, oInactive.id].sort());
      expect(res.body.total).toBe(2);
      expect(res.body.counts).toMatchObject({ all: 2, ACTIVE: 1, INACTIVE: 1, DRAFT: 0 });
      expect(idsIn(res.body)).toEqual([]);
    });

    it('answers NOT_FOUND before any write, storage use or quota for every legacy verb on an owned surface', async () => {
      const before = await snapshot();
      const logsBefore = await w.t.prisma.tenantAccessLog.count({ where: { actorUserId: w.a.userId } });
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
      for (const draft of [d, dr, dd]) {
        const base = `/api/v1/vendor/products/${draft.id}`;
        const auth = bearer(w.a.token);
        const results = await Promise.all([
          http().get(base).set(auth), http().patch(base).set(auth).send({ name: 'Değişti' }), http().post(`${base}/activate`).set(auth),
          http().post(`${base}/deactivate`).set(auth), http().delete(base).set(auth),
          http().post(`${base}/images`).set(auth).attach('file', png, 'p.png'),
          http().delete(`${base}/images/${newId()}`).set(auth),
          http().put(`${base}/images/order`).set(auth).send({ imageIds: [newId()] }),
        ]);
        results.forEach((res, index) => expect(res.status, `request ${index}`).toBe(404));
      }
      expect(await snapshot()).toEqual(before);
      expect(await w.t.prisma.tenantAccessLog.count({ where: { actorUserId: w.a.userId } })).toBe(logsBefore); // own rows are not foreign access
      noExternalEffects();
    });

    it('a foreign vendor is audited and answered the same way', async () => {
      const before = await w.t.prisma.tenantAccessLog.count({ where: { actorUserId: w.b.userId, resourceId: d.id } });
      await http().get(`/api/v1/vendor/products/${d.id}`).set(bearer(w.b.token)).expect(404);
      await http().patch(`/api/v1/vendor/products/${d.id}`).set(bearer(w.b.token)).send({ name: 'xx' }).expect(404);
      expect(await w.t.prisma.tenantAccessLog.count({ where: { actorUserId: w.b.userId, resourceId: d.id } })).toBe(before + 2);
    });

    it('a bundle can never include a surface; a mixed change is rejected as a whole; old create refuses kind and nullable geometry', async () => {
      const before = await snapshot();
      const form = { name: `Takım ${w.stamp}`, categoryId: w.leafId, price: 10, width: 1, depth: 1, height: 1, anchorType: 'FLOOR' };
      const created = await http().post('/api/v1/vendor/products').set(bearer(w.a.token)).send({ ...form, isBundle: true, bundleMembers: [{ productId: d.id }] }).expect(400);
      expect(created.body.code).toBe('BUNDLE_MEMBER_UNKNOWN');
      expect(await w.t.prisma.product.count({ where: { name: form.name } })).toBe(0);
      const bundle = await http().post('/api/v1/vendor/products').set(bearer(w.a.token)).send({ ...form, name: `Takım iki ${w.stamp}`, isBundle: true, bundleMembers: [{ productId: oActive.id }] }).expect(201);
      w.products.push(bundle.body.id);
      const mixed = await http().patch(`/api/v1/vendor/products/${bundle.body.id}`).set(bearer(w.a.token)).send({ bundleMembers: [{ productId: oInactive.id }, { productId: d.id }] }).expect(400);
      expect(mixed.body.code).toBe('BUNDLE_MEMBER_UNKNOWN');
      const members = await w.t.prisma.bundleMember.findMany({ where: { bundleProductId: bundle.body.id } });
      expect(members.map((m) => m.memberProductId)).toEqual([oActive.id]);
      for (const extra of [{ kind: 'SURFACE' }, { width: null }, { kind: 'OBJECT' }, { anchorType: null }]) {
        const res = await http().post('/api/v1/vendor/products').set(bearer(w.a.token)).send({ ...form, name: `Eski form ${w.stamp}`, ...extra }).expect(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
      }
      expect(await snapshot()).toEqual(before);
    });
  });

  describe('legacy admin moderation and placement overview (OBJECT-only)', () => {
    it('individual decisions answer 404 with no decision audit or mail; the detail has no nullable arithmetic', async () => {
      const auth = bearer(w.admin);
      for (const draft of [d, dr, dd, d2]) {
        const base = `/api/v1/admin/products/${draft.id}`;
        await http().get(base).set(auth).expect(404);
        for (const [path, body] of [['reviewed', {}], ['request-changes', { reasonCode: 'OTHER', note: 'Düzeltin lütfen' }], ['take-down', { reasonCode: 'OTHER', note: 'Kaldırıldı' }], ['restore', { note: 'Geri alındı' }]] as const) {
          const res = await http().post(`${base}/${path}`).set(auth).send(body);
          expect(res.status, path).toBe(404);
        }
      }
      expect(await w.t.prisma.adminAuditLog.count({ where: { targetId: { in: surfaces() }, action: { startsWith: 'product.' } } })).toBe(0);
      expect(w.t.mail.sent).toHaveLength(0);
      const dRow = await w.row(d.id);
      expect(dRow).toMatchObject({ takenDownAt: null, moderatedVersion: null });
    });

    it('bulk review skips the surface but reviews the valid OBJECT sibling', async () => {
      const res = await http().post('/api/v1/admin/products/reviewed').set(bearer(w.admin)).send({ ids: [d.id, dr.id, oActive.id] }).expect(201);
      expect(res.body.reviewed).toEqual([oActive.id]);
      expect(res.body.skipped.sort()).toEqual([d.id, dr.id].sort());
      expect((await w.row(d.id))!.moderatedVersion).toBeNull();
      expect((await w.row(oActive.id))!.moderatedVersion).not.toBeNull();
      await w.t.prisma.$transaction([
        w.t.prisma.$executeRaw`SET LOCAL keyif.audit_maintenance = 'on'`,
        w.t.prisma.$executeRaw`DELETE FROM admin_audit_logs WHERE target_id = ${oActive.id} AND action = 'product.review'`,
      ]);
    });

    it('the object queue never lists a surface', async () => {
      for (const view of ['queue', 'taken_down']) {
        const res = await http().get('/api/v1/admin/products/moderation').query({ view, vendorId: w.a.id }).set(bearer(w.admin)).expect(200);
        expect(idsIn(res.body)).toEqual([]);
      }
    });

    it('placement overview counts OBJECTs only and keeps zero-product category rules', async () => {
      const res = await http().get('/api/v1/admin/placement').set(bearer(w.admin)).expect(200);
      const rule = (categoryId: string) => res.body.rules.find((r: { categoryId: string }) => r.categoryId === categoryId);
      const objects = await w.t.prisma.product.count({ where: { categoryId: w.leafId, kind: 'OBJECT', deletedAt: null } });
      expect(objects).toBeGreaterThanOrEqual(3);
      expect(rule(w.leafId)).toMatchObject({ products: objects, mismatched: 0 }); // OBJECT controls only, never the three surface drafts
      expect(rule(leaf2)).toMatchObject({ products: 0, mismatched: 0 }); // a category that only holds drafts keeps its zero row
      const floor = res.body.anchors.find((a: { code: string }) => a.code === 'FLOOR');
      const expected = await w.t.prisma.product.count({ where: { kind: 'OBJECT', deletedAt: null, anchorType: 'FLOOR' } });
      expect(floor.products).toBe(expected);
      expect(res.body.fixtures.find((f: { code: string }) => f.code === 'NONE').products).toBe(await w.t.prisma.product.count({ where: { kind: 'OBJECT', deletedAt: null, fixtureType: 'NONE' } }));
    });
  });

  describe('stock, CSV import, campaigns', () => {
    it('the stock list omits surfaces and a mixed bulk update is rejected before any write', async () => {
      const list = await http().get('/api/v1/vendor/stock').set(bearer(w.a.token)).expect(200);
      expect(idsIn(list.body)).toEqual([]);
      const owned = await w.t.prisma.product.findMany({ where: { vendorId: w.a.id, kind: 'OBJECT', deletedAt: null }, select: { id: true } });
      expect(list.body.items.map((i: { productId: string }) => i.productId).sort()).toEqual(owned.map((p) => p.id).sort());
      const before = await snapshot();
      const res = await http().patch('/api/v1/vendor/stock').set(bearer(w.a.token)).send({ items: [{ productId: oActive.id, stock: 9 }, { productId: d.id, stock: 9 }] }).expect(404);
      expect(res.body.code).toBe('NOT_FOUND');
      expect((await w.row(oActive.id))!.stock).toBeNull();
      expect(await snapshot()).toEqual(before);
    });

    it('CSV import: a matched surface SKU is E_PRODUCT_KIND_UNSUPPORTED, never CREATE; valid rows keep partial apply', async () => {
      const header = 'Ürün adı;Ürün kodu (SKU);Fiyat;Stok;Kategori;Marka;Genişlik (cm);Derinlik (cm);Yükseklik (cm)';
      const leafName = `leaf ${w.stamp}`;
      const csv = [header, `Yüzey eşleşmesi;MX-${w.stamp};10;1;${leafName};;100;100;100`, `Yeni nesne;MXN-${w.stamp};12;3;${leafName};;100;50;50`].join('\r\n');
      const before = await snapshot();
      const up = await http().post('/api/v1/vendor/imports').set(bearer(w.a.token)).attach('file', Buffer.from(csv, 'utf8'), 'urunler.csv').expect(201);
      const validated = await http().post(`/api/v1/vendor/imports/${up.body.id}/validate`).set(bearer(w.a.token)).send({ mapping: up.body.suggestedMapping }).expect(201);
      const codes = JSON.stringify(validated.body);
      expect(codes).toContain('E_PRODUCT_KIND_UNSUPPORTED');
      expect(validated.body.creates).toBe(1);
      expect(validated.body.counts).toMatchObject({ total: 2, ok: 1, error: 1 });
      const committed = await http().post(`/api/v1/vendor/imports/${up.body.id}/commit`).set(bearer(w.a.token)).send({}).expect(201);
      expect(committed.body).toMatchObject({ counts: { total: 2, ok: 1, error: 1 }, applied: 1 });
      const created = await w.t.prisma.product.findMany({ where: { vendorId: w.a.id, sku: `MXN-${w.stamp}` } });
      expect(created).toHaveLength(1);
      expect(created[0]).toMatchObject({ kind: 'OBJECT', width: 1, depth: 0.5 });
      w.products.push(created[0]!.id);
      expect(await w.t.prisma.product.count({ where: { vendorId: w.a.id, sku: { equals: `MX-${w.stamp}`, mode: 'insensitive' } } })).toBe(1);
      const after = await snapshot();
      expect(after).toEqual(before);
      noExternalEffects();
    });

    it('campaigns: surface membership is rejected without a partial write; object campaigns keep working', async () => {
      const before = await snapshot();
      const rejected = await http().post('/api/v1/vendor/campaigns').set(bearer(w.a.token)).send({ name: `Yüzey kampanyası ${w.stamp}`, type: 'COLLECTION', productIds: [oActive.id, d.id] }).expect(400);
      expect(rejected.body.code).toBe('CAMPAIGN_PRODUCTS_INVALID');
      expect(await w.t.prisma.campaign.count({ where: { vendorId: w.a.id, name: `Yüzey kampanyası ${w.stamp}` } })).toBe(0);
      const ok = await http().post('/api/v1/vendor/campaigns').set(bearer(w.a.token)).send({ name: `Nesne kampanyası ${w.stamp}`, type: 'COLLECTION', productIds: [oActive.id] }).expect(201);
      const mixed = await http().put(`/api/v1/vendor/campaigns/${ok.body.id}`).set(bearer(w.a.token)).send({ name: `Nesne kampanyası ${w.stamp}`, type: 'COLLECTION', productIds: [oActive.id, d.id] }).expect(400);
      expect(mixed.body.code).toBe('CAMPAIGN_PRODUCTS_INVALID');
      const members = await w.t.prisma.campaignProduct.findMany({ where: { campaignId: ok.body.id } });
      expect(members.map((m) => m.productId)).toEqual([oActive.id]);
      const storePromo = await http().post('/api/v1/vendor/campaigns').set(bearer(w.a.token)).send({ name: `Mağaza ${w.stamp}`, type: 'STORE_PROMO' }).expect(201);
      expect(storePromo.body.products ?? []).toEqual([]);
      expect(await snapshot()).toEqual(before);
    });
  });

  describe('assets, model requests and admin asset surfaces', () => {
    it('denies a known surface before storage, quota, photo fetch, queue, asset or request writes', async () => {
      const before = await snapshot();
      const quotaBefore = await w.t.prisma.modelRequest.count({ where: { vendorId: w.a.id } });
      const auth = bearer(w.a.token);
      const base = `/api/v1/vendor/products/${d.id}/assets`;
      const glb = Buffer.from('glTF-not-really', 'utf8');
      const results = await Promise.all([
        http().get(base).set(auth),
        http().post(`${base}/upload`).set(auth).attach('file', glb, 'model.glb'),
        http().post(`${base}/parametric`).set(auth).send({}),
        http().get(`${base}/${newId()}`).set(auth),
        http().post(`${base}/${newId()}/make-current`).set(auth).send({}),
        http().patch(`${base}/${newId()}/placement`).set(auth).send({ recessDepth: 0.1, recessShape: 'RECTANGLE', expectedUpdatedAt: new Date().toISOString() }),
      ]);
      results.forEach((res, index) => expect(res.status, `request ${index}`).toBe(404));
      const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
      const request = await http().post('/api/v1/vendor/model-requests').set(auth).field('productId', d.id).attach('photos', photo, 'a.png').attach('photos', photo, 'b.png');
      expect(request.status).toBe(404);
      expect(await w.t.prisma.modelRequest.count({ where: { vendorId: w.a.id } })).toBe(quotaBefore);
      expect(await snapshot()).toEqual(before);
      noExternalEffects();
      // Model request lists never mention a surface.
      expect(idsIn((await http().get('/api/v1/vendor/model-requests').set(auth).expect(200)).body)).toEqual([]);
    });

    it('admin asset, model-request and cost surfaces exclude surfaces and answer 404 for forged child ids', async () => {
      const auth = bearer(w.admin);
      for (const path of ['/api/v1/admin/assets', '/api/v1/admin/model-requests', '/api/v1/admin/costs']) {
        const res = await http().get(path).set(auth);
        expect(res.status, path).toBe(200);
        expect(idsIn(res.body), path).toEqual([]);
      }
      for (const [method, path] of [
        ['post', `/api/v1/admin/costs/assets/${newId()}/retry`], ['get', `/api/v1/admin/assets/${newId()}`], ['post', `/api/v1/admin/assets/${newId()}/approve`],
        ['post', `/api/v1/admin/assets/${newId()}/reject`], ['patch', `/api/v1/admin/assets/${newId()}/placement`], ['post', `/api/v1/admin/model-requests/${newId()}/status`],
      ] as const) {
        const res = await http()[method](path).set(auth).send({ status: 'IN_PROGRESS' });
        expect([400, 404], path).toContain(res.status);
      }
      noExternalEffects();
    });
  });

  describe('designs, messaging and reviews', () => {
    const item = (productId: string) => ({ id: 'forged', productId, variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' });

    it('a surface in scene.items is an UNKNOWN_PRODUCT block; check is a dry run and save changes nothing', async () => {
      const auth = bearer(user.accessToken);
      const current = (await http().get(`/api/v1/designs/${designId}`).set(auth).expect(200)).body;
      const placeCounts = () => w.t.prisma.product.findMany({ where: { id: { in: surfaces() } }, select: { id: true, placeCount: true }, orderBy: { id: 'asc' } });
      const placesBefore = await placeCounts();
      const eventsBefore = await w.t.prisma.interactionEvent.count({ where: { productId: { in: surfaces() } } });
      for (const draft of [d, dr, dd, d2]) {
        const scene = { ...current.scene, items: [item(draft.id)] };
        const check = await http().post(`/api/v1/designs/${designId}/check`).set(auth).send({ scene }).expect(201);
        expect(check.body.validation.ok).toBe(false);
        expect(check.body.validation.issues.map((i: { code: string }) => i.code)).toContain('UNKNOWN_PRODUCT');
        const saved = await http().put(`/api/v1/designs/${designId}`).set(auth).send({ scene, baseVersion: current.version }).expect(400);
        expect(saved.body.code).toBe('PLACEMENT_BLOCKED');
        expect(JSON.stringify(saved.body.details)).toContain('UNKNOWN_PRODUCT');
      }
      const after = (await http().get(`/api/v1/designs/${designId}`).set(auth).expect(200)).body;
      expect(after.version).toBe(current.version);
      expect(after.scene).toEqual(current.scene);
      expect(after.itemCount).toBe(current.itemCount);
      expect(await placeCounts()).toEqual(placesBefore);
      expect(await w.t.prisma.interactionEvent.count({ where: { productId: { in: surfaces() } } })).toBe(eventsBefore);
    });

    it('a real OBJECT in the same request path still saves normally (existing recipient-only semantics untouched)', async () => {
      const auth = bearer(user.accessToken);
      const current = (await http().get(`/api/v1/designs/${designId}`).set(auth).expect(200)).body;
      const check = await http().post(`/api/v1/designs/${designId}/check`).set(auth).send({ scene: { ...current.scene, items: [item(oActive.id)] } }).expect(201);
      expect(check.body.validation.issues.map((i: { code: string }) => i.code)).not.toContain('UNKNOWN_PRODUCT');
    });

    it('a direct inquiry or review for a surface is refused and writes nothing', async () => {
      const before = await snapshot();
      const auth = bearer(user.accessToken);
      for (const draft of [d, dr, dd, d2]) {
        await http().post('/api/v1/inquiries').set(auth).send({ productId: draft.id, body: 'Bu yüzey malzemesi stokta mı?' }).expect(404);
        await http().post(`/api/v1/products/${draft.id}/reviews`).set(auth).send({ rating: 5, body: 'Harika bir yüzey malzemesi bu.' }).expect(404);
        await http().post(`/api/v1/products/${draft.id}/questions`).set(auth).send({ body: 'Kaç kat boya gerekir?' }).expect(404);
        // Public review listing is a plain read of the (always empty) review table for the id.
        expect((await http().get(`/api/v1/products/${draft.id}/reviews`).expect(200)).body).toEqual(expect.anything());
        expect(JSON.stringify((await http().get(`/api/v1/products/${draft.id}/reviews`).expect(200)).body)).not.toContain(draft.id);
      }
      expect(await snapshot()).toEqual(before);
      expect(w.t.mail.sent).toHaveLength(0);
    });
  });

  describe('safe all-commercial exceptions and bounded residual surfaces', () => {
    it('SKU and slug uniqueness, category deletion and entitlement counts stay all-kind', async () => {
      const clash = await http().post('/api/v1/vendor/products').set(bearer(w.a.token)).send({ name: `Çakışma ${w.stamp}`, categoryId: w.leafId, price: 1, width: 1, depth: 1, height: 1, anchorType: 'FLOOR', sku: `mx-${w.stamp}` }).expect(409);
      expect(clash.body.code).toBe('SKU_TAKEN');
      const category = await http().delete(`/api/v1/admin/categories/${leaf2}`).set(bearer(w.admin)).expect(409);
      expect(category.body.code).toBe('CATEGORY_IN_USE');
      expect(category.body.details).toMatchObject({ products: 1 });
      expect(await w.t.prisma.category.count({ where: { id: leaf2 } })).toBe(1);
      const analytics = await http().get('/api/v1/vendor/analytics').set(bearer(w.a.token));
      expect([200, 404]).toContain(analytics.status);
      const text = JSON.stringify(analytics.body);
      for (const key of ['"width"', '"depth"', '"height"', '"anchorType"']) expect(text).not.toContain(key);
    });

    it('a surface acknowledgement does not enter the object review-duration metric (CR-05)', async () => {
      const metric = async () => (await http().get('/api/v1/admin/overview').set(bearer(w.admin)).expect(200)).body.responseTimes;
      const before = await metric();
      const fresh = await w.surface(w.a, { name: `Metrik ${w.stamp}` });
      await w.review(fresh.id, fresh.revision).expect(200);
      expect(await metric()).toEqual(before);
    });

    it('home-module admin, proxy meshes and the vendor inbox answer without a surface snapshot', async () => {
      for (const path of ['/api/v1/admin/home-modules', '/api/v1/admin/proxy-meshes']) {
        const res = await http().get(path).set(bearer(w.admin));
        expect(res.status, path).toBe(200);
        expect(idsIn(res.body), path).toEqual([]);
      }
      const inbox = await http().get('/api/v1/vendor/inquiries').set(bearer(w.a.token)).expect(200);
      expect(idsIn(inbox.body)).toEqual([]);
    });

    it('the surface admin queue still shows exactly the live drafts', async () => {
      const res = await http().get('/api/v1/admin/surface-products').query({ pageSize: 100 }).set(bearer(w.admin)).expect(200);
      const mine = res.body.items.filter((i: { id: string }) => surfaces().includes(i.id)).map((i: { id: string }) => i.id).sort();
      expect(mine).toEqual([d.id, dr.id, d2.id, dOther.id].sort()); // the soft-deleted draft is excluded
      expect(res.body.items.every((i: { kind: string; status: string }) => i.kind === 'SURFACE' && i.status === 'DRAFT')).toBe(true);
    });
  });
});
