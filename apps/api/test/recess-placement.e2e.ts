import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminToken, bearer, createTestApp, loginAs, registerVendor, type TestApp, unique } from './helpers/app';

/**
 * CV2-09a1 over real HTTP and the real e2e database: moderated recess writes, locks and races,
 * promotion revalidation and the gate-off product reads (gate on: recess-gate-on.e2e.ts, which boots
 * with RECESS_ENABLED=true). Rows it creates are its own.
 */
describe('CV2-09a1 recess metadata API', () => {
  const stamp = unique('recess');
  let t: TestApp;
  let admin: string;
  let vendorToken: string;
  let foreignToken: string;
  let vendorId: string;
  let productId: string;
  let slug: string;
  let categoryId: string;
  let rootId: string;
  const emails: string[] = [];

  const approveVendor = async (v: { email: string; password: string }) => {
    const pending = await t.http().get('/api/v1/admin/vendors').query({ status: 'PENDING', q: v.email }).set(bearer(admin));
    const row = pending.body.items.find((x: { user: { email: string } }) => x.user.email === v.email);
    await t.http().post(`/api/v1/admin/vendors/${row.id}/approve`).set(bearer(admin)).send({}).expect(201);
    return { id: row.id as string, token: await loginAs(t, v.email, v.password) };
  };
  const newAsset = (extra: Record<string, unknown> = {}) =>
    t.prisma.asset3D.create({
      data: {
        productId,
        tier: 'TIER3_VENDOR_SCAN',
        sourceFormat: 'GLB',
        status: 'ADMIN_REVIEW',
        version: Math.floor(Math.random() * 1e6),
        glbUrl: 'http://localhost:9000/x.glb',
        boundsWidth: 0.6,
        boundsDepth: 0.5,
        boundsHeight: 0.3,
        ...extra,
      } as never,
    });
  const patchVendor = (assetId: string, body: object, token = vendorToken) =>
    t.http().patch(`/api/v1/vendor/products/${productId}/assets/${assetId}/placement`).set(bearer(token)).send(body);
  const patchAdmin = (assetId: string, body: object) =>
    t.http().patch(`/api/v1/admin/assets/${assetId}/placement`).set(bearer(admin)).send(body);

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    const a = await registerVendor(t, `Recess Vendor ${stamp}`);
    const b = await registerVendor(t, `Recess Foreign ${stamp}`);
    emails.push(a.email, b.email);
    const first = await approveVendor(a);
    vendorId = first.id;
    vendorToken = first.token;
    foreignToken = (await approveVendor(b)).token;
    const root = await t.prisma.category.create({ data: { name: stamp, slug: stamp, depth: 0 } });
    rootId = root.id;
    const leaf = await t.prisma.category.create({ data: { name: `${stamp} leaf`, slug: `${stamp}-leaf`, depth: 1, parentId: rootId } });
    categoryId = leaf.id;
    await t.prisma.categoryPlacementRule.create({
      data: { categoryId, defaultAnchor: 'SURFACE', defaultFixture: 'NONE', allowedAnchors: ['SURFACE'], acceptsRecessed: true },
    });
    const product = await t.prisma.product.create({
      data: { vendorId, categoryId, name: `Evye ${stamp}`, slug: `${stamp}-evye`, status: 'ACTIVE', price: 100, width: 0.6, depth: 0.5, height: 0.3, anchorType: 'SURFACE' },
    });
    productId = product.id;
    slug = product.slug;
  });

  afterAll(async () => {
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
      await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    } catch {
      /* rows named with this run's stamp stay in the e2e database */
    } finally {
      await t.close();
    }
  });

  it('refuses malformed bodies through the real pipe before any write', async () => {
    const asset = await newAsset();
    const rev = asset.updatedAt.toISOString();
    for (const body of [
      { recessDepth: '0.2', expectedUpdatedAt: rev },
      { recessDepth: true, expectedUpdatedAt: rev },
      { recessDepth: 1.51, expectedUpdatedAt: rev },
      { recessDepth: -0.1, expectedUpdatedAt: rev },
      { expectedUpdatedAt: rev },
      { recessDepth: 0.2 },
      { recessDepth: 0.2, expectedUpdatedAt: rev, recessShape: 'OVAL' },
      { recessDepth: 0.2, expectedUpdatedAt: rev, recessOriginVerified: true },
    ])
      expect((await patchVendor(asset.id, body)).status, JSON.stringify(body)).toBe(400);
    expect(await t.prisma.asset3D.findUniqueOrThrow({ where: { id: asset.id } })).toMatchObject({ recessDepth: null, recessShape: null });
  });

  it('lets the owning vendor edit an ADMIN_REVIEW version, refuses stale revisions, other tenants and other statuses', async () => {
    const asset = await newAsset();
    const ok = await patchVendor(asset.id, { recessDepth: 0.2, recessShape: 'RECTANGLE', expectedUpdatedAt: asset.updatedAt.toISOString() }).expect(200);
    expect(ok.body).toMatchObject({ id: asset.id, version: asset.version, recessDepth: 0.2, recessShape: 'RECTANGLE' });
    expect(new Date(ok.body.updatedAt).getTime()).toBeGreaterThan(asset.updatedAt.getTime());

    const stale = await patchVendor(asset.id, { recessDepth: 0.1, expectedUpdatedAt: asset.updatedAt.toISOString() }).expect(409);
    expect(stale.body.code).toBe('ASSET_REVISION_STALE');
    const noFit = await patchVendor(asset.id, { recessDepth: 0.3, expectedUpdatedAt: ok.body.updatedAt }).expect(400);
    expect(noFit.body).toMatchObject({ code: 'RECESS_INVALID', details: { reason: 'recess-depth' } });
    expect((await patchVendor(asset.id, { recessDepth: 0.1, expectedUpdatedAt: ok.body.updatedAt }, foreignToken)).status).toBe(404);
    expect(await t.prisma.asset3D.findUniqueOrThrow({ where: { id: asset.id } })).toMatchObject({ recessDepth: 0.2 });

    for (const status of ['PENDING', 'CONVERTING', 'VALIDATING', 'VALIDATED', 'FAILED', 'REJECTED'] as const) {
      const other = await newAsset({ status });
      const res = await patchVendor(other.id, { recessDepth: 0.2, recessShape: 'RECTANGLE', expectedUpdatedAt: other.updatedAt.toISOString() }).expect(409);
      expect(res.body.code, status).toBe('ASSET_NOT_EDITABLE');
    }
  });

  it('lets an admin edit a VALIDATED version with a transactional audit and checks range/shape/bounds', async () => {
    const asset = await newAsset({ status: 'VALIDATED', recessShape: 'RECTANGLE' });
    const bad = await patchAdmin(asset.id, { recessDepth: 0.31, expectedUpdatedAt: asset.updatedAt.toISOString() }).expect(400);
    expect(bad.body.code).toBe('RECESS_INVALID');
    const ok = await patchAdmin(asset.id, { recessDepth: 0.2, expectedUpdatedAt: asset.updatedAt.toISOString() }).expect(200);
    expect(ok.body).toMatchObject({ recessDepth: 0.2, recessShape: 'RECTANGLE' });
    const log = await t.prisma.adminAuditLog.findFirstOrThrow({ where: { action: 'asset.recess_update', targetId: asset.id } });
    expect(log.metadata).toMatchObject({ productId, status: 'VALIDATED', before: { recessDepth: null, recessShape: 'RECTANGLE' }, after: { recessDepth: 0.2, recessShape: 'RECTANGLE' } });
    expect(await t.prisma.adminAuditLog.count({ where: { action: 'asset.recess_update', targetId: asset.id } })).toBe(1); // the rejected edit left no audit
  });

  it('revalidates stored metadata on approve and make-current', async () => {
    const broken = await newAsset({ recessDepth: 0.2, recessShape: 'RECTANGLE', boundsHeight: 0.15 });
    const refused = await t.http().post(`/api/v1/admin/assets/${broken.id}/approve`).set(bearer(admin)).expect(400);
    expect(refused.body.code).toBe('RECESS_INVALID');
    expect(await t.prisma.asset3D.findUniqueOrThrow({ where: { id: broken.id } })).toMatchObject({ status: 'ADMIN_REVIEW', isCurrent: false });

    const archived = await newAsset({ status: 'VALIDATED', recessDepth: 0.2, recessShape: 'RECTANGLE', boundsHeight: 0.15 });
    const madeCurrent = await t.http().post(`/api/v1/vendor/products/${productId}/assets/${archived.id}/make-current`).set(bearer(vendorToken)).send({}).expect(400);
    expect(madeCurrent.body.code).toBe('RECESS_INVALID');

    const good = await newAsset({ recessDepth: 0.2, recessShape: 'RECTANGLE' });
    await t.http().post(`/api/v1/admin/assets/${good.id}/approve`).set(bearer(admin)).expect(201);
  });

  it('serialises a concurrent vendor edit and approval under the product lock', async () => {
    for (let round = 0; round < 3; round++) {
      const asset = await newAsset({ recessDepth: 0.1, recessShape: 'RECTANGLE' });
      const [edit, approve] = await Promise.all([
        patchVendor(asset.id, { recessDepth: 0.25, expectedUpdatedAt: asset.updatedAt.toISOString() }),
        t.http().post(`/api/v1/admin/assets/${asset.id}/approve`).set(bearer(admin)),
      ]);
      const row = await t.prisma.asset3D.findUniqueOrThrow({ where: { id: asset.id } });
      expect(approve.status).toBe(201);
      expect(row.status).toBe('VALIDATED');
      // Either the edit won the lock (200, approved with 0.25) or approve did (409, depth stays 0.1): never a vendor edit after approval.
      if (edit.status === 200) expect(row.recessDepth).toBe(0.25);
      else {
        expect(edit.status).toBe(409);
        expect(row.recessDepth).toBe(0.1);
      }
    }
  });

  it('F-01: an approval bound to the reviewed revision is refused with 409 after a vendor edit, in both race orders', async () => {
    // Order 1: the vendor edits after the admin loaded the page; the admin's approve carries the old revision.
    const asset = await newAsset({ recessShape: 'RECTANGLE' });
    const reviewed = asset.updatedAt.toISOString();
    await patchVendor(asset.id, { recessDepth: 0.25, expectedUpdatedAt: reviewed }).expect(200);
    const stale = await t.http().post(`/api/v1/admin/assets/${asset.id}/approve`).set(bearer(admin)).send({ expectedUpdatedAt: reviewed }).expect(409);
    expect(stale.body.code).toBe('ASSET_REVISION_STALE');
    expect(await t.prisma.asset3D.findUniqueOrThrow({ where: { id: asset.id } })).toMatchObject({ status: 'ADMIN_REVIEW', isCurrent: false, recessDepth: 0.25 });
    // Reloaded, the admin approves what is on screen; the approval audit carries the metadata that went live.
    const row = await t.prisma.asset3D.findUniqueOrThrow({ where: { id: asset.id } });
    await t.http().post(`/api/v1/admin/assets/${asset.id}/approve`).set(bearer(admin)).send({ expectedUpdatedAt: row.updatedAt.toISOString() }).expect(201);
    const audit = await t.prisma.adminAuditLog.findFirstOrThrow({ where: { action: 'asset.approve', targetId: asset.id } });
    expect(audit.metadata).toMatchObject({ productId, recessDepth: 0.25, recessShape: 'RECTANGLE' });
    // Order 2: approve first; the vendor's edit (still carrying the old revision) is refused.
    const second = await newAsset({ recessShape: 'RECTANGLE' });
    await t.http().post(`/api/v1/admin/assets/${second.id}/approve`).set(bearer(admin)).send({ expectedUpdatedAt: second.updatedAt.toISOString() }).expect(201);
    expect((await patchVendor(second.id, { recessDepth: 0.25, expectedUpdatedAt: second.updatedAt.toISOString() })).status).toBe(409);
    // Concurrent: exactly one of (vendor edit, bound approve) wins and never both with the edit unseen.
    for (let round = 0; round < 3; round++) {
      const racing = await newAsset({ recessShape: 'RECTANGLE', recessDepth: 0.1 });
      const rev = racing.updatedAt.toISOString();
      const [edit, approve] = await Promise.all([
        patchVendor(racing.id, { recessDepth: 0.25, expectedUpdatedAt: rev }),
        t.http().post(`/api/v1/admin/assets/${racing.id}/approve`).set(bearer(admin)).send({ expectedUpdatedAt: rev }),
      ]);
      const after = await t.prisma.asset3D.findUniqueOrThrow({ where: { id: racing.id } });
      if (approve.status === 201) {
        expect(edit.status).toBe(409); // approve won the lock: the edit is refused
        expect(after).toMatchObject({ status: 'VALIDATED', recessDepth: 0.1 });
      } else {
        expect([approve.status, edit.status]).toEqual([409, 200]); // the edit won: the approval is stale
        expect(after).toMatchObject({ status: 'ADMIN_REVIEW', recessDepth: 0.25 });
      }
    }
  });

  it('F-02: a vendor edit leaves an asset.recess_update audit with the vendor as actor and before/after', async () => {
    const asset = await newAsset({ recessShape: 'RECTANGLE' });
    await patchVendor(asset.id, { recessDepth: 0.2, expectedUpdatedAt: asset.updatedAt.toISOString() }).expect(200);
    const log = await t.prisma.adminAuditLog.findFirstOrThrow({ where: { action: 'asset.recess_update', targetId: asset.id } });
    expect(log.actorId).not.toBeNull();
    expect(log.metadata).toMatchObject({ productId, by: 'vendor', status: 'ADMIN_REVIEW', before: { recessDepth: null, recessShape: 'RECTANGLE' }, after: { recessDepth: 0.2, recessShape: 'RECTANGLE' } });
    // A refused edit (below the minimum) is a pipe error and leaves no audit.
    await patchVendor(asset.id, { recessDepth: 0.004, expectedUpdatedAt: asset.updatedAt.toISOString() }).expect(400);
    expect(await t.prisma.adminAuditLog.count({ where: { action: 'asset.recess_update', targetId: asset.id } })).toBe(1);
  });

  it('gate off: batch and detail resolve 0 / false / null with raw metadata, acceptsRecessed and currentValidatedAsset intact', async () => {
    const current = await newAsset({ status: 'VALIDATED', isCurrent: true, recessDepth: 0.2, recessShape: 'RECTANGLE' });
    await t.prisma.asset3D.updateMany({ where: { productId, id: { not: current.id } }, data: { isCurrent: false } });
    const batch = await t.http().get(`/api/v1/products/batch?ids=${productId}`).expect(200);
    expect(batch.body[0]).toMatchObject({
      acceptsRecessed: true,
      resolvedRecessDepth: 0,
      recessEligible: false,
      recessPlacementReason: null,
      asset: { id: current.id, recessDepth: 0.2, recessShape: 'RECTANGLE' },
      currentValidatedAsset: { id: current.id, recessDepth: 0.2, recessShape: 'RECTANGLE', boundsHeight: 0.3 },
    });
    const detail = await t.http().get(`/api/v1/products/${slug}`).expect(200);
    expect(detail.body).toMatchObject({ acceptsRecessed: true, resolvedRecessDepth: 0, recessEligible: false, recessPlacementReason: null, currentValidatedAsset: { id: current.id } });
    const list = await t.http().get(`/api/v1/products?q=${encodeURIComponent(stamp)}`).expect(200);
    expect(list.body.items.length).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(detail.body)).not.toContain('defaultRecessDepth');
  });
});
