import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProductStatus } from '../src/generated/prisma/client';
import { adminToken, bearer, createTestApp, loginAs, registerVendor, type TestApp, unique } from './helpers/app';

/** Only product decisions and own-category overview fixtures. Never imports legacy admin-moderation/SCONCE teardown. */
describe('CV2-03b3b bounded OBJECT admin products and placement', () => {
  const stamp = unique('cv2-03b3b');
  const categoryIds: string[] = [];
  let t: TestApp | undefined;
  let admin: string;
  let vendorId: string | undefined;
  let vendorEmail: string | undefined;
  let detailCategory: string;
  let populatedCategory: string;
  let emptyCategory: string;
  let sconceCaptured = false;
  let originalSconce: unknown;

  async function newProduct(label: string, status: ProductStatus = 'ACTIVE', categoryId = detailCategory, anchorType: 'FLOOR' | 'WALL' = 'FLOOR') {
    return t!.prisma.product.create({ data: {
      vendorId: vendorId!, categoryId, name: `${label} ${stamp}`, slug: `${label}-${stamp}`,
      price: 120, width: 1, depth: 0.5, height: 0.5, status, anchorType,
    } });
  }
  const sconce = () => t!.prisma.placementType.findUnique({ where: { kind_code: { kind: 'fixture', code: 'SCONCE' } } });
  const race = async (requests: PromiseLike<{ status: number }>[]) => (await Promise.all(requests)).map(r => r.status).sort();
  const queueSize = async (name: string) => (await t!.http().get('/api/v1/admin/products/moderation').query({ q: name }).set(bearer(admin)).expect(200)).body.total as number;

  beforeAll(async () => {
    t = await createTestApp(); admin = await adminToken(t);
    originalSconce = await sconce(); sconceCaptured = true;
    const v = await registerVendor(t, `Admin product fixture ${stamp}`); vendorEmail = v.email;
    const profile = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: v.email } } }); vendorId = profile.id;
    await t.http().post(`/api/v1/admin/vendors/${vendorId}/approve`).set(bearer(admin)).send({}).expect(201);
    // Reuse the normal auth path; no vendor uploads, models or queue jobs are needed.
    await loginAs(t, v.email, v.password);
    for (const label of ['detail', 'populated', 'empty']) {
      const created = await t.prisma.category.create({ data: { id: randomUUID(), name: `${label} ${stamp}`, slug: `${label}-${stamp}`, depth: 0 } });
      categoryIds.push(created.id); // Track only successful creations, never an undefined deletion predicate.
    }
    [detailCategory, populatedCategory, emptyCategory] = categoryIds as [string, string, string];
    for (const categoryId of [populatedCategory, emptyCategory]) {
      await t.prisma.categoryPlacementRule.create({ data: {
        categoryId, defaultAnchor: 'FLOOR', defaultFixture: 'NONE', allowedAnchors: ['FLOOR'],
      } });
    }
  });

  afterAll(async () => {
    if (!t) return;
    try {
      // Only products under this run's registered vendor are selected, then exact ids constrain deletion.
      if (vendorEmail) {
        const owned = await t.prisma.vendorProfile.findFirst({ where: { user: { email: vendorEmail } }, select: { id: true } });
        if (owned) {
          const products = await t.prisma.product.findMany({ where: { vendorId: owned.id }, select: { id: true } });
          const ids = products.map(p => p.id);
          await t.prisma.product.deleteMany({ where: { id: { in: ids }, vendorId: owned.id } });
          expect(await t.prisma.product.count({ where: { id: { in: ids } } })).toBe(0);
        }
      }
      // Empty in-arrays remain bounded even when category/rule setup did not complete.
      await t.prisma.categoryPlacementRule.deleteMany({ where: { categoryId: { in: categoryIds } } });
      await t.prisma.category.deleteMany({ where: { id: { in: categoryIds } } });
      if (vendorEmail) await t.prisma.user.deleteMany({ where: { email: vendorEmail } });
      expect(await t.prisma.category.count({ where: { id: { in: categoryIds } } })).toBe(0);
      expect(await t.prisma.categoryPlacementRule.count({ where: { categoryId: { in: categoryIds } } })).toBe(0);
      if (vendorEmail) expect(await t.prisma.user.count({ where: { email: vendorEmail } })).toBe(0);
      if (sconceCaptured) expect(await sconce()).toEqual(originalSconce); // Read/verify only; never restore a seed default.
      // Dedicated global-setup admin teardown owns its own audit cleanup, not this suite.
    } finally { await t.close(); }
  });

  it('keeps non-ACTIVE detail/bulk eligibility and actual one-winner review/content re-queue semantics', async () => {
    const draft = await newProduct('draft', 'DRAFT'); const inactive = await newProduct('inactive', 'INACTIVE');
    for (const product of [draft, inactive]) {
      const detail = await t!.http().get(`/api/v1/admin/products/${product.id}`).set(bearer(admin)).expect(200);
      expect(detail.body).toMatchObject({ id: product.id, status: product.status, width: 1, inQueue: false, model: null });
      expect(detail.body.checks.failed).toEqual(expect.arrayContaining(['images', 'description', 'materials']));
    }
    const missing = randomUUID();
    const bulk = await t!.http().post('/api/v1/admin/products/reviewed').set(bearer(admin)).send({ ids: [draft.id, missing, inactive.id] }).expect(201);
    expect(bulk.body.reviewed.sort()).toEqual([draft.id, inactive.id].sort()); expect(bulk.body.skipped).toEqual([missing]);
    const product = await newProduct('review-race');
    expect(await queueSize(product.name)).toBe(1);
    expect(await race([0, 1].map(() => t!.http().post(`/api/v1/admin/products/${product.id}/reviewed`).set(bearer(admin)).send({})))).toEqual([201, 409]);
    expect(await t!.prisma.adminAuditLog.count({ where: { targetId: product.id, action: 'product.review' } })).toBe(1);
    expect(await queueSize(product.name)).toBe(0);
    const edited = await t!.prisma.product.update({ where: { id: product.id }, data: { description: `Changed content ${stamp}` } });
    expect(edited.contentVersion).toBeGreaterThan(product.contentVersion); expect(await queueSize(product.name)).toBe(1);
    const note = `Update the materials ${stamp}`;
    await t!.http().post(`/api/v1/admin/products/${product.id}/request-changes`).set(bearer(admin)).send({ reasonCode: 'QUALITY', note }).expect(201);
    await t!.http().post(`/api/v1/admin/products/${product.id}/request-changes`).set(bearer(admin)).send({ reasonCode: 'QUALITY', note }).expect(409);
    expect(await t!.prisma.adminAuditLog.count({ where: { targetId: product.id, action: 'product.request_changes' } })).toBe(1);
    expect(t!.mail.sent.some(m => m.to === vendorEmail && m.text.includes(note))).toBe(true); expect(await queueSize(product.name)).toBe(0);
    const final = await t!.prisma.product.findUniqueOrThrow({ where: { id: product.id } });
    expect(final.moderatedVersion).toBe(final.contentVersion);
  });

  it('claims take-down and restore once, preserves content version and emits one audit/notification per committed decision', async () => {
    const product = await newProduct('visibility-race'); const mailBefore = t!.mail.sent.length;
    const body = { reasonCode: 'COPYRIGHT', note: `Evidence requested ${stamp}` };
    expect(await race([0, 1].map(() => t!.http().post(`/api/v1/admin/products/${product.id}/take-down`).set(bearer(admin)).send(body)))).toEqual([201, 409]);
    await t!.http().get(`/api/v1/products/${product.slug}`).expect(404);
    const down = await t!.http().get('/api/v1/admin/products/moderation').query({ view: 'taken_down', q: product.name }).set(bearer(admin)).expect(200);
    expect(down.body.items.map((p: { id: string }) => p.id)).toEqual([product.id]);
    expect(await race([0, 1].map(() => t!.http().post(`/api/v1/admin/products/${product.id}/restore`).set(bearer(admin)).send({ note: `Evidence received ${stamp}` })))).toEqual([201, 409]);
    const final = await t!.prisma.product.findUniqueOrThrow({ where: { id: product.id } });
    expect(final).toMatchObject({ status: 'ACTIVE', takenDownAt: null, contentVersion: product.contentVersion, moderatedVersion: product.contentVersion });
    for (const action of ['product.take_down', 'product.restore']) expect(await t!.prisma.adminAuditLog.count({ where: { targetId: product.id, action } })).toBe(1);
    expect(t!.mail.sent.slice(mailBefore).filter(m => m.to === vendorEmail)).toHaveLength(2);
    await t!.http().get(`/api/v1/products/${product.slug}`).expect(200);
  });

  it('counts own OBJECT category rules including zero-product rules without editing SCONCE/types/settings', async () => {
    const before = await t!.http().get('/api/v1/admin/placement').set(bearer(admin)).expect(200);
    await newProduct('placement-floor', 'DRAFT', populatedCategory, 'FLOOR');
    await newProduct('placement-wall', 'INACTIVE', populatedCategory, 'WALL');
    const deleted = await newProduct('placement-deleted', 'DELETED', populatedCategory, 'FLOOR');
    await t!.prisma.product.update({ where: { id: deleted.id }, data: { deletedAt: new Date() } });
    const overview = await t!.http().get('/api/v1/admin/placement').set(bearer(admin)).expect(200);
    expect(overview.body.rules.find((r: { categoryId: string }) => r.categoryId === populatedCategory)).toMatchObject({ products: 2, mismatched: 1 });
    expect(overview.body.rules.find((r: { categoryId: string }) => r.categoryId === emptyCategory)).toMatchObject({ products: 0, mismatched: 0 });
    for (const code of ['FLOOR', 'WALL']) {
      const previous = before.body.anchors.find((a: { code: string }) => a.code === code);
      const current = overview.body.anchors.find((a: { code: string }) => a.code === code);
      expect(current.products).toBe(previous.products + 1); expect(current.proxyMeshes).toBe(previous.proxyMeshes);
    }
    expect(overview.body.categories.filter((c: { id: string }) => categoryIds.includes(c.id))).toHaveLength(3);
    expect(await sconce()).toEqual(originalSconce);
  });
});
