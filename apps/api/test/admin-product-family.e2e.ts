import { randomUUID } from 'node:crypto';
import { type ArgumentsHost } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ProductsService } from '../src/catalog/products.service';
import { HttpExceptionFilter } from '../src/common/http-exception.filter';
import { mapFamilyMemberDbError } from '../src/admin/admin-product-family.service';
import { adminToken, bearer, createTestApp, loginAs, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** What the global filter answers for an error (the status/body a client would see). */
function filtered(error: unknown): { status: number; body: Json } {
  const json = vi.fn();
  const status = vi.fn().mockReturnValue({ json });
  new HttpExceptionFilter().catch(error, { switchToHttp: () => ({ getResponse: () => ({ status }) }) } as unknown as ArgumentsHost);
  return { status: status.mock.calls[0]![0] as number, body: json.mock.calls[0]![0] as Json };
}
const thrown = async (action: () => Promise<unknown>): Promise<unknown> => {
  try {
    await action();
  } catch (error) {
    return error;
  }
  throw new Error('The database accepted a change it must refuse.');
};

/**
 * CV2-05v-3c: the admin family block, the audited admin-only PATCH `admin/products/:id/family-member` and the vendor
 * read-only family line. Own fixtures only: an approved vendor with a six-member family (two public with 3D models and
 * placement, one INACTIVE, one taken down, one DRAFT, one deleted), a standalone product, a second vendor, a customer and
 * admin staff of several roles.
 */
describe('admin family block, audited family-member PATCH and vendor family line (CV2-05v-3c)', () => {
  let t: TestApp;
  const stamp = unique('cv2-05v-3c');
  const emails: string[] = [];
  let admin = '';
  let vendorToken = '';
  let otherVendorToken = '';
  let customerToken = '';
  let analystToken = '';
  let editorToken = '';
  let opsToken = '';
  let moderatorToken = '';
  let categoryId = '';
  let vendorId = '';
  const familyId = randomUUID();
  const ids: Record<string, string> = {};
  const slugs: Record<string, string> = {};

  const patch = (key: string, body: Record<string, unknown>, token = admin) =>
    t.http().patch(`/api/v1/admin/products/${ids[key]}/family-member`).set(bearer(token)).send(body);
  const member = (key: string) => t.prisma.productFamilyMember.findUniqueOrThrow({ where: { productId: ids[key]! } });
  const snapshot = async () =>
    JSON.stringify(
      await t.prisma.productFamilyMember.findMany({ where: { familyId }, orderBy: { productId: 'asc' } }),
    );
  const auditRows = (action = 'product.family_member_update') =>
    t.prisma.adminAuditLog.findMany({ where: { action, targetId: { in: Object.values(ids) } }, orderBy: { createdAt: 'asc' } });
  const asset = (productId: string, n: number) =>
    t.prisma.asset3D.create({
      data: { productId, tier: 'TIER1_TEAM', sourceFormat: 'GLB', glbUrl: `http://localhost/${stamp}-${n}.glb`, version: 1, status: 'VALIDATED', isCurrent: true, boundsWidth: 1, boundsDepth: 1, boundsHeight: 1 },
    });
  const product = async (key: string, vendor: string, o: Record<string, unknown> = {}) => {
    const slug = `${stamp}-${key}`;
    const row = await t.prisma.product.create({
      data: { vendorId: vendor, categoryId, name: `Koltuk ${key}, ${key} ${stamp}`, slug, price: 100, width: 1, depth: 0.5, height: 0.8, anchorType: 'FLOOR', status: 'ACTIVE', ...o },
    });
    ids[key] = row.id;
    slugs[key] = slug;
    return row;
  };
  const staff = async (role: 'ANALYST' | 'CONTENT_EDITOR' | 'VENDOR_OPS' | 'MODERATOR') => {
    const user = await registerUser(t);
    emails.push(user.email);
    const promoted = await t.prisma.user.update({ where: { email: user.email }, data: { role: 'ADMIN' } });
    await t.prisma.adminMember.create({ data: { userId: promoted.id, role } });
    return loginAs(t, user.email, user.password);
  };

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    const vendor = await registerVendor(t, `Family admin vendor ${stamp}`);
    const other = await registerVendor(t, `Other family vendor ${stamp}`);
    const customer = await registerUser(t);
    emails.push(vendor.email, other.email, customer.email);
    vendorId = (await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: vendor.email } } })).id;
    const otherId = (await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: other.email } } })).id;
    for (const id of [vendorId, otherId]) await t.http().post(`/api/v1/admin/vendors/${id}/approve`).set(bearer(admin)).send({}).expect(201);
    vendorToken = await loginAs(t, vendor.email, vendor.password);
    otherVendorToken = await loginAs(t, other.email, other.password);
    customerToken = await loginAs(t, customer.email, customer.password);
    analystToken = await staff('ANALYST');
    editorToken = await staff('CONTENT_EDITOR');
    opsToken = await staff('VENDOR_OPS');
    moderatorToken = await staff('MODERATOR');
    categoryId = (await t.prisma.category.create({ data: { name: `Family admin ${stamp}`, slug: `family-admin-${stamp}`, depth: 0 } })).id;

    await t.prisma.productFamily.create({ data: { id: familyId, vendorId } });
    await product('gri', vendorId, { price: 100 });
    await product('bej', vendorId, { price: 110 });
    await product('pasif', vendorId, { status: 'INACTIVE' });
    await product('kaldirildi', vendorId, { takenDownAt: new Date(), takedownReason: 'test' });
    await product('taslak', vendorId, { status: 'DRAFT' });
    await product('silinmis', vendorId, { deletedAt: new Date() });
    await product('solo', vendorId);
    await product('baska', otherId);
    await Promise.all(['gri', 'bej', 'pasif'].map((k, i) => asset(ids[k]!, i)));
    await t.prisma.productFamilyMember.createMany({
      data: [
        { productId: ids.gri!, familyId, label: 'Gri', axis: 'COLOUR', colourHex: '#8e8e8e', isDefault: true, sortOrder: 0 },
        { productId: ids.bej!, familyId, label: 'Bej', axis: 'COLOUR', colourHex: '#d8c8a8', sortOrder: 1 },
        { productId: ids.pasif!, familyId, label: 'Pasif', axis: 'MATERIAL', sortOrder: 2 },
        { productId: ids.kaldirildi!, familyId, label: 'Kaldırıldı', axis: 'SIZE', sortOrder: 3 },
        { productId: ids.taslak!, familyId, label: 'Taslak', axis: 'OTHER', sortOrder: 4 },
        { productId: ids.silinmis!, familyId, label: 'Silinmiş', axis: 'COLOUR', colourHex: '#111111', sortOrder: 5 },
      ],
    });
  });

  afterAll(async () => {
    await t.prisma.product.deleteMany({ where: { vendorId: { in: (await t.prisma.vendorProfile.findMany({ where: { user: { email: { in: emails } } }, select: { id: true } })).map((v) => v.id) } } });
    await t.prisma.productFamily.deleteMany({ where: { id: familyId } });
    await t.prisma.category.deleteMany({ where: { id: categoryId } });
    // The e2e admin's audit rows are removed by global-setup; the staff accounts below have none that matter.
    await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    await t.close();
  });

  describe('GET admin/products/:id family block', () => {
    it('lists every member including hidden and deleted ones, with name, status and visibility', async () => {
      const res = await t.http().get(`/api/v1/admin/products/${ids.gri}`).set(bearer(admin)).expect(200);
      const family = res.body.family as Json;
      expect(family.id).toBe(familyId);
      expect(family.axis).toBe('COLOUR_MATERIAL_SIZE');
      expect(family.visibleCount).toBe(2);
      const by = Object.fromEntries((family.members as Json[]).map((m) => [m.label, m]));
      expect(Object.keys(by)).toEqual(['Gri', 'Bej', 'Pasif', 'Kaldırıldı', 'Taslak', 'Silinmiş']);
      expect(by.Gri).toMatchObject({ id: ids.gri, slug: slugs.gri, name: `Koltuk gri, gri ${stamp}`, axis: 'COLOUR', colourHex: '#8e8e8e', isDefault: true, sortOrder: 0, status: 'ACTIVE', takenDown: false, visible: true });
      expect(by.Pasif).toMatchObject({ status: 'INACTIVE', visible: false });
      expect(by.Kaldırıldı).toMatchObject({ takenDown: true, visible: false });
      expect(by.Taslak).toMatchObject({ status: 'DRAFT', visible: false });
      expect(by.Silinmiş).toMatchObject({ status: 'DELETED', visible: false });
    });

    it('the same block from a hidden member, and null for a standalone product', async () => {
      const hidden = await t.http().get(`/api/v1/admin/products/${ids.pasif}`).set(bearer(admin)).expect(200);
      expect(hidden.body.family.id).toBe(familyId);
      const solo = await t.http().get(`/api/v1/admin/products/${ids.solo}`).set(bearer(admin)).expect(200);
      expect(solo.body.family).toBeNull();
    });
  });

  describe('authorisation', () => {
    it('answers 401 without a token and 403 for a customer, a vendor (also the owner) and staff outside the catalogue area', async () => {
      const before = await snapshot();
      await t.http().patch(`/api/v1/admin/products/${ids.gri}/family-member`).send({ label: 'X' }).expect(401);
      for (const token of [customerToken, vendorToken, otherVendorToken]) {
        const res = await patch('gri', { label: 'Hacked' }, token).expect(403);
        expect(res.body.code).toBe('ROLE_FORBIDDEN');
      }
      for (const token of [analystToken, editorToken]) {
        const res = await patch('gri', { label: 'Hacked' }, token).expect(403);
        expect(res.body.code).toBe('ADMIN_AREA_FORBIDDEN');
      }
      expect(await snapshot()).toBe(before);
      expect(await auditRows()).toHaveLength(0);
    });

    it('lets a catalogue admin (VENDOR_OPS, MODERATOR) edit, and the analyst still read the block', async () => {
      await t.http().get(`/api/v1/admin/products/${ids.gri}`).set(bearer(analystToken)).expect(200);
      await patch('bej', { sortOrder: 7 }, opsToken).expect(200);
      expect((await member('bej')).sortOrder).toBe(7);
      await patch('bej', { sortOrder: 1 }, opsToken).expect(200);
      await patch('bej', { sortOrder: 8 }, moderatorToken).expect(200);
      await patch('bej', { sortOrder: 1 }, moderatorToken).expect(200);
      expect(await auditRows()).toHaveLength(4);
    });
  });

  describe('validation (400, never 500) and 404', () => {
    const bad: [string, Record<string, unknown>, string][] = [
      ['an empty body', {}, 'FAMILY_UPDATE_EMPTY'],
      ['an empty label', { label: '' }, 'FAMILY_LABEL_INVALID'],
      ['only spaces', { label: '   ' }, 'FAMILY_LABEL_INVALID'],
      ['a 41 character label', { label: 'a'.repeat(41) }, 'FAMILY_LABEL_INVALID'],
      ['a newline', { label: 'Gri\nBej' }, 'FAMILY_LABEL_INVALID'],
      ['a zero width space', { label: 'Gri​Bej' }, 'FAMILY_LABEL_INVALID'],
      ['a non-breaking space', { label: 'Gri Bej' }, 'FAMILY_LABEL_INVALID'],
      ['a label that is not a string', { label: 5 }, 'VALIDATION_FAILED'],
      ['a null label', { label: null }, 'VALIDATION_FAILED'],
      ['a null axis', { axis: null }, 'VALIDATION_FAILED'],
      ['a null sort order', { sortOrder: null }, 'VALIDATION_FAILED'],
      ['a null default flag', { isDefault: null }, 'VALIDATION_FAILED'],
      ['axis MOUNT', { axis: 'MOUNT' }, 'VALIDATION_FAILED'],
      ['an unknown axis', { axis: 'WEIGHT' }, 'VALIDATION_FAILED'],
      ['a lowercase axis', { axis: 'colour' }, 'VALIDATION_FAILED'],
      ['a colour name', { colourHex: 'red' }, 'FAMILY_COLOUR_INVALID'],
      ['a short hex', { colourHex: '#fff' }, 'FAMILY_COLOUR_INVALID'],
      ['a hex without hash', { colourHex: 'ff0000' }, 'FAMILY_COLOUR_INVALID'],
      ['a colour on a member without a colour axis', { axis: 'SIZE', colourHex: '#112233' }, 'FAMILY_COLOUR_AXIS'],
      ['an axis change that leaves a stale colour', { axis: 'SIZE' }, 'FAMILY_COLOUR_AXIS'],
      ['a negative sort order', { sortOrder: -1 }, 'VALIDATION_FAILED'],
      ['a fractional sort order', { sortOrder: 1.5 }, 'VALIDATION_FAILED'],
      ['a huge sort order', { sortOrder: 5000 }, 'VALIDATION_FAILED'],
      ['isDefault as text', { isDefault: 'yes' }, 'VALIDATION_FAILED'],
      ['unsetting the default', { isDefault: false }, 'FAMILY_DEFAULT_REQUIRED'],
      ['an unknown field (the product name is not editable here)', { name: 'Rename' }, 'VALIDATION_FAILED'],
    ];
    it.each(bad)('refuses %s with 400 and writes nothing', async (_name, body, code) => {
      const before = await snapshot();
      const res = await patch('gri', body).expect(400);
      expect(res.body.code).toBe(code);
      expect(JSON.stringify(res.body)).not.toMatch(/product_family|23514|constraint|prisma/i);
      expect(await snapshot()).toBe(before);
      expect(await auditRows()).toHaveLength(4); // the writes of the authorisation test only
    });

    it('answers 404 for a product that is not a family member, a deleted member, an unknown id; 400 for a malformed id', async () => {
      const solo = await patch('solo', { label: 'X' }).expect(404);
      expect(solo.body.code).toBe('FAMILY_MEMBER_NOT_FOUND');
      await patch('silinmis', { label: 'Yeni' }).expect(404);
      await t.http().patch(`/api/v1/admin/products/${randomUUID()}/family-member`).set(bearer(admin)).send({ label: 'X' }).expect(404);
      await t.http().patch('/api/v1/admin/products/not-a-uuid/family-member').set(bearer(admin)).send({ label: 'X' }).expect(400);
      expect((await member('silinmis')).label).toBe('Silinmiş');
    });

    it('maps a database CHECK / unique refusal of a member row to 400 / 409 instead of 500', async () => {
      const cases: [string, () => Promise<unknown>, number, string][] = [
        ['bad label', () => t.prisma.$executeRaw`UPDATE product_family_members SET label = '' WHERE product_id = ${ids.bej}`, 400, 'FAMILY_LABEL_INVALID'],
        ['bad hex', () => t.prisma.$executeRaw`UPDATE product_family_members SET colour_hex = 'red' WHERE product_id = ${ids.bej}`, 400, 'FAMILY_COLOUR_INVALID'],
        ['hex on SIZE', () => t.prisma.$executeRaw`UPDATE product_family_members SET axis = 'SIZE' WHERE product_id = ${ids.bej}`, 400, 'FAMILY_COLOUR_AXIS'],
        ['second default', () => t.prisma.$executeRaw`UPDATE product_family_members SET is_default = true WHERE product_id = ${ids.bej}`, 409, 'FAMILY_DEFAULT_CONFLICT'],
        ['duplicate label', () => t.prisma.$executeRaw`UPDATE product_family_members SET label = 'Gri' WHERE product_id = ${ids.bej}`, 409, 'FAMILY_LABEL_TAKEN'],
      ];
      for (const [name, run, status, code] of cases) {
        const error = await thrown(run);
        const mapped = filtered(mapFamilyMemberDbError(error));
        expect({ name, status: mapped.status, code: mapped.body.code }, name).toEqual({ name, status, code });
        expect(JSON.stringify(mapped.body)).not.toMatch(/product_family_members|23514|23505|violates/i);
      }
      // an unrelated error is returned untouched for the global filter (still a 500 there)
      const other = new Error('boom');
      expect(mapFamilyMemberDbError(other)).toBe(other);
    });
  });

  describe('edits', () => {
    it('edits the label, trims and NFC-normalises it, keeps the product name, writes one audit row with before/after', async () => {
      const nameBefore = (await t.prisma.product.findUniqueOrThrow({ where: { id: ids.gri } })).name;
      const rows = (await auditRows()).length;
      const res = await patch('gri', { label: '  Koyu Gri ' }).expect(200);
      const gri = (res.body.members as Json[]).find((m) => m.id === ids.gri)!;
      expect(gri).toMatchObject({ label: 'Koyu Gri', name: nameBefore });
      expect((await t.prisma.product.findUniqueOrThrow({ where: { id: ids.gri } })).name).toBe(nameBefore);
      const audit = await auditRows();
      expect(audit).toHaveLength(rows + 1);
      const last = audit.at(-1)!;
      expect(last).toMatchObject({ action: 'product.family_member_update', targetType: 'product', targetId: ids.gri, targetLabel: nameBefore });
      expect(last.metadata).toEqual({
        familyId,
        vendorId,
        changes: { label: { from: 'Gri', to: 'Koyu Gri' } },
        nameUnchanged: true,
      });
      expect(last.actorId).toBe((await t.prisma.user.findFirstOrThrow({ where: { email: 'e2e-admin@test.local' } })).id);
    });

    it('edits colour, axis and order together; null clears the colour; the audit row lists exactly the changed fields', async () => {
      const rows = (await auditRows()).length;
      await patch('bej', { axis: 'COLOUR_SIZE', colourHex: '#D8C8A9', sortOrder: 9 }).expect(200);
      expect(await member('bej')).toMatchObject({ axis: 'COLOUR_SIZE', colourHex: '#d8c8a9', sortOrder: 9 });
      await patch('bej', { axis: 'SIZE', colourHex: null, sortOrder: 1 }).expect(200);
      expect(await member('bej')).toMatchObject({ axis: 'SIZE', colourHex: null, sortOrder: 1 });
      await patch('bej', { axis: 'COLOUR', colourHex: '#d8c8a8' }).expect(200);
      const audit = (await auditRows()).slice(rows);
      expect(audit).toHaveLength(3);
      expect((audit[0]!.metadata as Json).changes).toEqual({
        axis: { from: 'COLOUR', to: 'COLOUR_SIZE' },
        colourHex: { from: '#d8c8a8', to: '#d8c8a9' },
        sortOrder: { from: 1, to: 9 },
      });
      expect((audit[1]!.metadata as Json).changes).toEqual({
        axis: { from: 'COLOUR_SIZE', to: 'SIZE' },
        colourHex: { from: '#d8c8a9', to: null },
        sortOrder: { from: 9, to: 1 },
      });
    });

    it('a request that changes nothing answers 200 and writes no audit row', async () => {
      const rows = (await auditRows()).length;
      const res = await patch('bej', { label: 'Bej', sortOrder: 1, isDefault: false }).expect(200);
      expect(res.body.id).toBe(familyId);
      expect(await auditRows()).toHaveLength(rows);
    });

    it('refuses a label another option already has, exactly or by case, with 409 and no write or audit row', async () => {
      const before = await snapshot();
      const rows = (await auditRows()).length;
      for (const label of ['Koyu Gri', 'koyu gri', 'KOYU GRİ', 'KOYU GRI']) {
        const res = await patch('bej', { label }).expect(409);
        expect(res.body.code).toBe('FAMILY_LABEL_TAKEN');
      }
      expect(await snapshot()).toBe(before);
      expect(await auditRows()).toHaveLength(rows);
      // a deleted option still holds its label (the database unique index sees it)
      expect((await patch('bej', { label: 'Silinmiş' }).expect(409)).body.code).toBe('FAMILY_LABEL_TAKEN');
      // swapping case on its own label is an edit of itself, not a conflict
      await patch('gri', { label: 'koyu gri' }).expect(200);
      await patch('gri', { label: 'Koyu Gri' }).expect(200);
    });

    it('switches the default atomically: the old default is cleared in the same transaction and recorded', async () => {
      const rows = (await auditRows()).length;
      await patch('bej', { isDefault: true }).expect(200);
      const defaults = await t.prisma.productFamilyMember.findMany({ where: { familyId, isDefault: true } });
      expect(defaults.map((d) => d.productId)).toEqual([ids.bej]);
      const audit = await auditRows();
      expect(audit.length).toBe(rows + 2);
      const last = audit.filter((r) => r.targetId === ids.bej).at(-1)!;
      expect(last.metadata).toMatchObject({ changes: { isDefault: { from: false, to: true } }, previousDefaultProductId: ids.gri });
      // the cleared default has its own row, so a search of the log by that product finds it
      const old = audit.filter((r) => r.targetId === ids.gri).at(-1)!;
      expect(old.metadata).toMatchObject({ familyId, vendorId, changes: { isDefault: { from: true, to: false } }, newDefaultProductId: ids.bej, nameUnchanged: true });
      expect(old.actorId).toBe(last.actorId);
      // unsetting the current default is refused; switching back works
      expect((await patch('bej', { isDefault: false }).expect(400)).body.code).toBe('FAMILY_DEFAULT_REQUIRED');
      await patch('gri', { isDefault: true }).expect(200);
      expect((await t.prisma.productFamilyMember.findMany({ where: { familyId, isDefault: true } })).map((d) => d.productId)).toEqual([ids.gri]);
    });

    it('serialises concurrent default switches and concurrent label claims (one family, one writer at a time)', async () => {
      const results = await Promise.all([patch('bej', { isDefault: true }), patch('gri', { isDefault: true }), patch('bej', { isDefault: true })]);
      expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
      expect(await t.prisma.productFamilyMember.count({ where: { familyId, isDefault: true } })).toBe(1);
      const claims = await Promise.all([patch('bej', { label: 'Yarış' }), patch('pasif', { label: 'yarış' })]);
      expect(claims.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(new Set((await t.prisma.productFamilyMember.findMany({ where: { familyId }, select: { label: true } })).map((m) => m.label.toLocaleLowerCase('tr-TR'))).size).toBe(6);
      await t.prisma.productFamilyMember.update({ where: { productId: ids.bej! }, data: { label: 'Bej' } });
      await t.prisma.productFamilyMember.update({ where: { productId: ids.pasif! }, data: { label: 'Pasif' } });
      await t.prisma.productFamilyMember.updateMany({ where: { familyId }, data: { isDefault: false } });
      await t.prisma.productFamilyMember.update({ where: { productId: ids.gri! }, data: { isDefault: true } });
    });

    it('refuses a default that customers cannot see (inactive, draft, taken down) with 400 and writes nothing', async () => {
      const before = await snapshot();
      const rows = (await auditRows()).length;
      for (const key of ['pasif', 'kaldirildi', 'taslak']) {
        const res = await patch(key, { isDefault: true }).expect(400);
        expect(res.body.code).toBe('FAMILY_DEFAULT_NOT_VISIBLE');
      }
      expect(await snapshot()).toBe(before);
      expect(await auditRows()).toHaveLength(rows);
      // other edits of a hidden member are fine
      await patch('pasif', { sortOrder: 12 }).expect(200);
    });

    it('a failed edit rolls back completely: the default switch is undone when the label is then refused', async () => {
      const before = await snapshot();
      const rows = (await auditRows()).length;
      // label is taken (409) while the same request also asks for the default: nothing may stick
      await patch('bej', { label: 'Koyu Gri', isDefault: true }).expect(409);
      expect(await snapshot()).toBe(before);
      expect(await auditRows()).toHaveLength(rows);
    });
  });

  describe('audit trail and the public read', () => {
    it('the edit is in the admin audit log under the product group, and the log stays append-only', async () => {
      const res = await t.http().get('/api/v1/admin/audit-log').query({ action: 'product.', limit: 100 }).set(bearer(admin)).expect(200);
      const mine = (res.body.items as Json[]).filter((r) => r.action === 'product.family_member_update' && Object.values(ids).includes(r.targetId));
      expect(mine.length).toBeGreaterThan(3);
      await expect(t.prisma.$executeRaw`UPDATE admin_audit_logs SET note = 'x' WHERE action = 'product.family_member_update'`).rejects.toThrow();
    });

    it('customers see the edited label, colour and order, and the saved-design batch still knows a withdrawn sibling', async () => {
      await patch('bej', { label: 'Açık Bej', sortOrder: 0 }).expect(200);
      await patch('gri', { sortOrder: 1 }).expect(200);
      const family = (await t.http().get(`/api/v1/products/${ids.gri}/family`).expect(200)).body as Json;
      expect((family.members as Json[]).map((m) => m.label)).toEqual(['Açık Bej', 'Koyu Gri']);
      // withdraw the retained pair's sibling (take-down), keep the other: the placed withdrawn product still reports its family
      const takeDown = await t.http().post(`/api/v1/admin/products/${ids.bej}/take-down`).set(bearer(admin)).send({ reasonCode: 'QUALITY', note: 'test take-down' });
      expect(takeDown.status).toBe(201);
      const batch = await t.http().get(`/api/v1/products/batch?ids=${ids.bej},${ids.gri}`).expect(200);
      expect((batch.body as Json[]).map((p) => p.id)).toEqual([ids.gri]); // GENEL-25: a visitor holds no design with the withdrawn one
      const by = Object.fromEntries((await t.app.get(ProductsService).editorBatch([ids.bej!, ids.gri!], { placement: 'saved' })).map((p) => [p.id, p]));
      expect(by[ids.bej!]).toMatchObject({ familyId, available: false });
      expect(by[ids.gri!]).toMatchObject({ familyId, available: true });
      await t.http().post(`/api/v1/admin/products/${ids.bej}/restore`).set(bearer(admin)).send({ note: 'test restore' }).expect(201);
    });

    it('take-down and restore audit rows of a member carry metadata.familyId; those of a standalone product do not', async () => {
      const rows = await t.prisma.adminAuditLog.findMany({ where: { action: { in: ['product.take_down', 'product.restore'] }, targetId: ids.bej } });
      expect(rows.map((r) => r.action).sort()).toEqual(['product.restore', 'product.take_down']);
      for (const row of rows) expect(row.metadata).toMatchObject({ vendorId, familyId });
      await t.http().post(`/api/v1/admin/products/${ids.solo}/take-down`).set(bearer(admin)).send({ reasonCode: 'QUALITY', note: 'test take-down' }).expect(201);
      const solo = await t.prisma.adminAuditLog.findFirstOrThrow({ where: { action: 'product.take_down', targetId: ids.solo } });
      expect(solo.metadata).toEqual({ vendorId });
      await t.http().post(`/api/v1/admin/products/${ids.solo}/restore`).set(bearer(admin)).send({ note: 'test restore' }).expect(201);
    });
  });

  describe('vendor read-only family line', () => {
    it('GET vendor/products/:id and the list carry { id, label, memberCount } for a member and null otherwise', async () => {
      const detail = await t.http().get(`/api/v1/vendor/products/${ids.gri}`).set(bearer(vendorToken)).expect(200);
      expect(detail.body.family).toEqual({ id: familyId, label: 'Koyu Gri', memberCount: 5 }); // the deleted member is not counted
      const solo = await t.http().get(`/api/v1/vendor/products/${ids.solo}`).set(bearer(vendorToken)).expect(200);
      expect(solo.body.family).toBeNull();
      const list = await t.http().get('/api/v1/vendor/products').query({ pageSize: 30 }).set(bearer(vendorToken)).expect(200);
      const by = Object.fromEntries((list.body.items as Json[]).map((p) => [p.id, p]));
      expect(by[ids.gri!].family).toEqual({ id: familyId, label: 'Koyu Gri', memberCount: 5 });
      expect(by[ids.pasif!].family).toMatchObject({ id: familyId, label: 'Pasif' });
      expect(by[ids.solo!].family).toBeNull();
    });

    it('a vendor cannot reach another vendor’s family line and still cannot edit a member (403 on the admin route, 404 on foreign detail)', async () => {
      await t.http().get(`/api/v1/vendor/products/${ids.gri}`).set(bearer(otherVendorToken)).expect(404);
      await t.http().patch(`/api/v1/vendor/products/${ids.gri}`).set(bearer(vendorToken)).send({ isBundle: true }).expect(409);
    });
  });
});
