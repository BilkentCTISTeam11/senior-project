import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminToken, bearer, createTestApp, loginAs, registerVendor, type TestApp, unique } from './helpers/app';

/**
 * CV2-21 21a0 (spec 3.5, R6-R9): the curtain type ("perde türü") end to end. Self-contained: it creates its own vendor, a throwaway
 * second leaf and its own products (the photo is a database row, nothing is uploaded), and removes them again.
 */
describe('CV2-21 curtain type (Tül / Fon / Karartma)', () => {
  const stamp = unique('cv221');
  let t: TestApp;
  let vendor: string;
  let admin: string;
  let vendorId: string;
  let perdeId: string;
  let otherId: string | undefined;
  const productIds: string[] = [];

  const body = (name: string, categoryId: string, extra: Record<string, unknown> = {}) => ({
    name: `${name} ${stamp}`, categoryId, price: 1250, width: 2, depth: 0.1, height: 2.5, anchorType: 'WALL', ...extra,
  });
  const create = async (name: string, categoryId = perdeId, extra: Record<string, unknown> = {}) => {
    const res = await t.http().post('/api/v1/vendor/products').set(bearer(vendor)).send(body(name, categoryId, extra));
    if (res.status === 201) productIds.push(res.body.id);
    return res;
  };
  const photo = (id: string) => t.prisma.productImage.create({ data: { productId: id, objectKey: `cv221/${id}.jpg`, url: `http://localhost/cv221/${id}.jpg` } });
  const versions = async (id: string) => t.prisma.product.findUniqueOrThrow({ where: { id }, select: { contentVersion: true, moderatedVersion: true } });
  const patch = (id: string, send: Record<string, unknown>) => t.http().patch(`/api/v1/vendor/products/${id}`).set(bearer(vendor)).send(send);
  const adminPatch = (id: string, send: unknown) => t.http().patch(`/api/v1/admin/products/${id}/curtain-type`).set(bearer(admin)).send(send as object);
  const activate = (id: string) => t.http().post(`/api/v1/vendor/products/${id}/activate`).set(bearer(vendor)).send({});

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    const v = await registerVendor(t, `Curtain ${stamp}`);
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
    vendorId = me.body.id;
    await t.http().post(`/api/v1/admin/vendors/${vendorId}/approve`).set(bearer(admin)).send({}).expect(201);
    vendor = await loginAs(t, v.email, v.password);
    perdeId = (await t.prisma.category.findUniqueOrThrow({ where: { slug: 'perde' } })).id;
    const root = await t.prisma.category.findUniqueOrThrow({ where: { slug: 'dekorasyon' } });
    otherId = (await t.prisma.category.create({ data: { slug: stamp, name: stamp, depth: root.depth + 1, parentId: root.id } })).id;
  });
  afterAll(async () => {
    if (!t) return;
    await t.prisma.product.deleteMany({ where: { id: { in: productIds } } });
    if (otherId) await t.prisma.category.deleteMany({ where: { id: otherId } }); // never an undefined predicate
    await t.close();
  });

  it('create, edit and draft never require a type; the response says curtain: null', async () => {
    const res = await create('Tül draft');
    expect(res.status).toBe(201);
    expect(res.body.curtain).toBeNull();
    expect(res.body.category).toBeUndefined();
    const edited = await patch(res.body.id, { name: `Tül draft 2 ${stamp}` }).expect(200);
    expect(edited.body.curtain).toBeNull();
  });

  it('CURTAIN_TYPE_REQUIRED at activation only; an active untyped curtain stays editable', async () => {
    const p = (await create('Fon activate')).body.id as string;
    await photo(p);
    const refused = await activate(p).expect(400);
    expect(refused.body.code).toBe('CURTAIN_TYPE_REQUIRED');
    const typed = await patch(p, { curtain: { curtainType: 'DRAPE' } }).expect(200);
    expect(typed.body.curtain).toEqual({ curtainType: 'DRAPE' });
    expect((await activate(p).expect(201)).body.curtain).toEqual({ curtainType: 'DRAPE' });
    // an ACTIVE untyped curtain (removal of the type, or an importer curtain) is not re-checked on edit
    const removed = await patch(p, { curtain: null }).expect(200);
    expect(removed.body.curtain).toBeNull();
    await patch(p, { name: `Fon renamed ${stamp}` }).expect(200);
    expect(await t.prisma.productCurtainSpec.count({ where: { productId: p } })).toBe(0);
  });

  it('CURTAIN_TYPE_INVALID outside the perde leaf, on create, edit and category move; a bad enum value is a 400', async () => {
    const onCreate = await create('Not a curtain', otherId, { curtain: { curtainType: 'SHEER' } });
    expect(onCreate.status).toBe(400);
    expect(onCreate.body.code).toBe('CURTAIN_TYPE_INVALID');
    const other = (await create('Other leaf', otherId)).body.id as string;
    const onEdit = await patch(other, { curtain: { curtainType: 'SHEER' } }).expect(400);
    expect(onEdit.body.code).toBe('CURTAIN_TYPE_INVALID');
    const p = (await create('Move target')).body.id as string;
    const onMove = await patch(p, { categoryId: otherId, curtain: { curtainType: 'SHEER' } }).expect(400);
    expect(onMove.body.code).toBe('CURTAIN_TYPE_INVALID');
    await patch(p, { curtain: { curtainType: 'VELVET' } }).expect(400);
    expect(await t.prisma.productCurtainSpec.count({ where: { productId: { in: [other, p] } } })).toBe(0);
  });

  it('exposes curtain on batch and detail; a category move keeps the row but responses show null (R8)', async () => {
    const p = (await create('Tül public', perdeId, { curtain: { curtainType: 'SHEER' } })).body.id as string;
    await photo(p);
    await activate(p).expect(201);
    const batch = await t.http().get(`/api/v1/products/batch?ids=${p}`).expect(200);
    expect(batch.body[0].curtain).toEqual({ curtainType: 'SHEER' });
    const detail = await t.http().get(`/api/v1/products/${batch.body[0].slug}`).expect(200);
    expect(detail.body.curtain).toEqual({ curtainType: 'SHEER' });
    const detailVendor = await t.http().get(`/api/v1/vendor/products/${p}`).set(bearer(vendor)).expect(200);
    expect(detailVendor.body.curtain).toEqual({ curtainType: 'SHEER' });
    const list = await t.http().get('/api/v1/vendor/products').set(bearer(vendor)).expect(200);
    expect(list.body.items.find((x: { id: string }) => x.id === p).curtain).toEqual({ curtainType: 'SHEER' });
    // move away: the row stays, every response says null
    const moved = await patch(p, { categoryId: otherId }).expect(200);
    expect(moved.body.curtain).toBeNull();
    expect(await t.prisma.productCurtainSpec.count({ where: { productId: p } })).toBe(1);
    expect((await t.http().get(`/api/v1/products/batch?ids=${p}`).expect(200)).body[0].curtain).toBeNull();
    // and it comes back when the product returns to perde
    expect((await patch(p, { categoryId: perdeId }).expect(200)).body.curtain).toEqual({ curtainType: 'SHEER' });
  });

  it('removing the type bumps the content version in the same transaction (no DELETE trigger); a same-value edit does not', async () => {
    const p = (await create('Bump', perdeId, { curtain: { curtainType: 'DRAPE' } })).body.id as string;
    const v0 = (await versions(p)).contentVersion;
    await patch(p, { curtain: { curtainType: 'DRAPE' } }).expect(200);
    expect((await versions(p)).contentVersion).toBe(v0);
    await patch(p, { curtain: { curtainType: 'BLACKOUT' } }).expect(200);
    expect((await versions(p)).contentVersion).toBe(v0 + 1);
    await patch(p, { curtain: null }).expect(200);
    expect((await versions(p)).contentVersion).toBe(v0 + 2);
    await patch(p, { curtain: null }).expect(200); // nothing to remove
    expect((await versions(p)).contentVersion).toBe(v0 + 2);
  });

  describe('admin PATCH /admin/products/:id/curtain-type (R9)', () => {
    it('keeps a reviewed product reviewed, leaves a pending one pending, and is audited with before/after', async () => {
      const reviewed = (await create('Admin reviewed', perdeId, { curtain: { curtainType: 'SHEER' } })).body.id as string;
      const pending = (await create('Admin pending', perdeId, { curtain: { curtainType: 'SHEER' } })).body.id as string;
      await t.prisma.$executeRaw`UPDATE products SET moderated_version = content_version WHERE id = ${reviewed}`;
      const before = await versions(reviewed);
      const res = await adminPatch(reviewed, { curtain: { curtainType: 'BLACKOUT' } }).expect(200);
      expect(res.body).toEqual({ id: reviewed, curtain: { curtainType: 'BLACKOUT' } });
      const after = await versions(reviewed);
      expect(after.contentVersion).toBe(before.contentVersion + 1);
      expect(after.moderatedVersion).toBe(after.contentVersion);
      const pendingBefore = await versions(pending);
      expect(pendingBefore.moderatedVersion === null || pendingBefore.moderatedVersion < pendingBefore.contentVersion).toBe(true);
      await adminPatch(pending, { curtain: { curtainType: 'DRAPE' } }).expect(200);
      const pendingAfter = await versions(pending);
      expect(pendingAfter.moderatedVersion === null || pendingAfter.moderatedVersion < pendingAfter.contentVersion).toBe(true);
      const log = await t.prisma.adminAuditLog.findFirstOrThrow({ where: { action: 'product.curtain_type_update', targetId: reviewed } });
      expect(log.metadata).toMatchObject({ before: 'SHEER', after: 'BLACKOUT', moderationKept: true });
      expect(log.targetType).toBe('product');
      // a same-value edit changes nothing and writes no second audit row
      await adminPatch(reviewed, { curtain: { curtainType: 'BLACKOUT' } }).expect(200);
      expect(await t.prisma.adminAuditLog.count({ where: { action: 'product.curtain_type_update', targetId: reviewed } })).toBe(1);
      // removal (Belirtilmemiş) keeps moderation current too
      await adminPatch(reviewed, { curtain: null }).expect(200);
      const removed = await versions(reviewed);
      expect(removed.moderatedVersion).toBe(removed.contentVersion);
      expect(await t.prisma.productCurtainSpec.count({ where: { productId: reviewed } })).toBe(0);
      const detail = await t.http().get(`/api/v1/admin/products/${reviewed}`).set(bearer(admin)).expect(200);
      expect(detail.body.curtain).toBeNull();
      await adminPatch(reviewed, { curtain: { curtainType: 'SHEER' } }).expect(200);
      expect((await t.http().get(`/api/v1/admin/products/${reviewed}`).set(bearer(admin)).expect(200)).body.curtain).toEqual({ curtainType: 'SHEER' });
    });

    it('refuses a non-perde product, a missing body key, a bad value, and a non-admin', async () => {
      const other = (await create('Admin other leaf', otherId)).body.id as string;
      expect((await adminPatch(other, { curtain: { curtainType: 'SHEER' } }).expect(400)).body.code).toBe('CURTAIN_TYPE_INVALID');
      const p = (await create('Admin refusals')).body.id as string;
      await adminPatch(p, {}).expect(400);
      await adminPatch(p, { curtain: { curtainType: 'VELVET' } }).expect(400);
      await adminPatch('00000000-0000-4000-8000-000000000000', { curtain: null }).expect(404);
      await t.http().patch(`/api/v1/admin/products/${p}/curtain-type`).set(bearer(vendor)).send({ curtain: null }).expect(403);
    });
  });
});
