import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TestApp } from './helpers/app';
import type { RecessWorld } from './helpers/recess-fixture';

/**
 * CV2-09a2 with the activation gate ON, over real HTTP and the real e2e database: the trusted server
 * validation (check, save, load) of recessed guests with a real raster support map. The env is parsed when
 * AppModule is first imported, so RECESS_ENABLED is set before the dynamic imports (gate off:
 * recess-engine-gate-off.e2e.ts). Rows are the run's own and removed afterwards.
 */
describe('CV2-09a2 depth-1 recess engine, gate on', () => {
  let t: TestApp;
  let w: RecessWorld;
  let version = 1;
  let restorePlan = async (): Promise<void> => undefined;
  const reasons = (v: { issues: { code: string; details?: { reason?: string } }[] }) =>
    v.issues.filter((i) => i.code === 'ANCHOR_SURFACE').map((i) => i.details?.reason);

  beforeAll(async () => {
    process.env.RECESS_ENABLED = 'true';
    const { createTestApp, pinPlanLimits } = await import('./helpers/app');
    const { createRecessWorld } = await import('./helpers/recess-fixture');
    t = await createTestApp();
    // R-02 saves 13 items as a free user: pin the free plan's per-room placements to 50 (the former CI value), restored after.
    restorePlan = await pinPlanLimits(t, 'user_free', { placementQuota: 50, placementTotalQuota: null });
    w = await createRecessWorld(t, 'cv2-09a2-on');
  });

  afterAll(async () => {
    delete process.env.RECESS_ENABLED;
    try {
      await restorePlan();
      await w?.cleanup();
    } finally {
      await t?.close();
    }
  });

  it('accepts a basin at the derived base on the real map, saves and reloads it clean', async () => {
    const scene = w.scene([w.hostItem(), w.sink('s', 0.2, 0.02)]);
    expect(await w.check(scene)).toMatchObject({ ok: true, issues: [] });
    const saved = await w.save(scene, version).expect(200);
    version = saved.body.version;
    expect(saved.body).toMatchObject({ scene, validation: { ok: true, issues: [] } });
    const loaded = await t.http().get(`/api/v1/designs/${w.designId}`).set(w.headers).expect(200);
    expect(loaded.body).toMatchObject({ scene, validation: { ok: true } });
  });

  it('blocks the ordinary top, the 3 cm margin and an overlapping pair with the new reasons', async () => {
    expect(reasons(await w.check(w.scene([w.hostItem(), w.sink('s', 0, 0, 0.9)])))).toEqual(['base-height']);
    // Root half width 1.0, basin half 0.15: |lx| <= 0.82 keeps 3 cm; 0.83 does not.
    expect(await w.check(w.scene([w.hostItem(), w.sink('s', 0.82)]))).toMatchObject({ ok: true });
    expect(reasons(await w.check(w.scene([w.hostItem(), w.sink('s', 0.83)])))).toEqual(['recess-margin']);
    const pair = await w.check(w.scene([w.hostItem(), w.sink('a', 0), w.sink('b', 0.2)]));
    expect(pair.ok).toBe(false);
    expect(pair.issues.map((i) => [i.code, i.severity, i.details?.reason])).toEqual([['ANCHOR_SURFACE', 'BLOCK', 'recess-overlap']]);
    const blocked = await w.save(w.scene([w.hostItem(), w.sink('a', 0), w.sink('b', 0.2)]), version).expect(400);
    expect(blocked.body.code).toBe('PLACEMENT_BLOCKED');
  });

  it('warns once for a tap over a basin and keeps edge contact free of issues', async () => {
    const over = await w.check(w.scene([w.hostItem(), w.sink('s', 0), w.tap('t', 0.02)]));
    expect(over.ok).toBe(true);
    expect(over.issues.map((i) => [i.code, i.severity, i.details?.kind])).toEqual([['ITEM_OVERLAP', 'WARNING', 'surface-guests']]);
    expect(await w.check(w.scene([w.hostItem(), w.sink('a', -0.15), w.sink('b', 0.15)]))).toMatchObject({ ok: true, issues: [] });
  });

  it('marks the host and all five children once when a crafted scene exceeds four openings', async () => {
    const children = [-0.8, -0.4, 0, 0.4, 0.8].map((lx, i) => w.sink(`c${5 - i}`, lx));
    const result = await w.check(w.scene([w.hostItem(), ...children]));
    const limit = result.issues.filter((i) => i.details?.reason === 'cutout-limit');
    expect(limit).toHaveLength(1);
    expect(limit[0]!.itemIds).toEqual([w.hostItem().id, ...children.map((c) => c.id).sort()]);
    expect(await w.check(w.scene([w.hostItem(), ...children.slice(0, 4)]))).toMatchObject({ ok: true });
  });

  it('keeps a capability downgrade a WARNING only for the unchanged saved tuple', async () => {
    const scene = w.scene([w.hostItem(), w.sink('s', 0.2, 0.02)]);
    await t.prisma.categoryPlacementRule.update({ where: { categoryId: w.hostCategoryId }, data: { acceptsRecessed: false } });
    const unchanged = await w.check(scene);
    expect(unchanged.ok).toBe(true);
    expect(unchanged.issues.map((i) => [i.code, i.severity])).toEqual([['SURFACE_HOST_NO_LONGER_ALLOWED', 'WARNING']]);
    const kept = await w.save(scene, version).expect(200);
    version = kept.body.version;
    const added = await w.check(w.scene([w.hostItem(), w.sink('s', 0.2, 0.02), w.sink('new', -0.4)]));
    expect(reasons(added)).toEqual(['recess-host-disabled']);
    // Geometry never inherits the exemption.
    expect(reasons(await w.check(w.scene([w.hostItem(), w.sink('s', 1.3)])))).toContain('recess-margin');
    await t.prisma.categoryPlacementRule.update({ where: { categoryId: w.hostCategoryId }, data: { acceptsRecessed: true } });
  });

  it('never borrows a non-current asset: only a newest validated version leaves the basin ordinary', async () => {
    await t.prisma.asset3D.update({ where: { id: w.sinkAssetId }, data: { isCurrent: false } });
    // Ordinary now: standing at the recessed base is the legacy base-height BLOCK, the top is valid.
    expect(reasons(await w.check(w.scene([w.hostItem(), w.sink('s', 0)])))).toEqual(['base-height']);
    expect(await w.check(w.scene([w.hostItem(), w.sink('s', 0, 0, 0.9)]))).toMatchObject({ ok: true });
    await t.prisma.asset3D.update({ where: { id: w.sinkAssetId }, data: { isCurrent: true } });
  });

  it('R-04: client-sent recess keys have no effect and are not persisted', async () => {
    const injected = {
      resolvedRecessDepth: 0.2, recessEligible: true, recessShape: 'RECTANGLE', recessPlacementReason: null, rootGeometry: { height: 5 },
      acceptsRecessed: true, recessDepth: 0.2,
    };
    const plain = w.scene([w.hostItem(), w.tap('t', 0.5), w.sink('s', -0.4)]);
    const crafted = { ...plain, items: plain.items.map((i) => ({ ...i, ...injected })) } as unknown as typeof plain;
    const a = await w.check(plain);
    const b = await w.check(crafted);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(a.ok).toBe(true);
    // An ordinary tap standing at the recessed base is still base-height whatever keys it carries.
    const lowTap = { ...w.tap('low', 0.5, 0, 0.7), ...injected };
    expect(reasons(await w.check({ ...plain, items: [w.hostItem(), lowTap] } as never))).toEqual(['base-height']);
    const saved = await w.save(crafted, version).expect(200);
    version = saved.body.version;
    const loaded = await t.http().get(`/api/v1/designs/${w.designId}`).set(w.headers).expect(200);
    for (const item of loaded.body.scene.items) for (const key of Object.keys(injected)) expect(item).not.toHaveProperty(key);
    expect(loaded.body.scene).toEqual(plain);
  });

  it('R-04: an unusable positive request is reported through the real catalogue (recess-depth), also with no current asset and a positive default', async () => {
    const sceneAtTop = w.scene([w.hostItem(), w.sink('s', 0, 0, 0.9)]);
    await t.prisma.asset3D.update({ where: { id: w.sinkAssetId }, data: { recessDepth: 0.3 } }); // equals no fit: 0.3 >= bounds height 0.25
    expect(reasons(await w.check(sceneAtTop))).toContain('recess-depth');
    await t.prisma.asset3D.update({ where: { id: w.sinkAssetId }, data: { recessDepth: 0.2 } });
    expect(await w.check(sceneAtTop)).toMatchObject({ ok: false }); // sanity: recess is back, the top is base-height
    // No current asset while the category default is positive: a request that needs no asset.
    await t.prisma.asset3D.update({ where: { id: w.sinkAssetId }, data: { isCurrent: false, recessDepth: null } });
    const category = await t.prisma.product.findUniqueOrThrow({ where: { id: w.sinkProductId }, select: { categoryId: true } });
    await t.prisma.categoryPlacementRule.update({ where: { categoryId: category.categoryId }, data: { defaultRecessDepth: 0.2 } });
    expect(reasons(await w.check(sceneAtTop))).toContain('recess-depth');
    await t.prisma.categoryPlacementRule.update({ where: { categoryId: category.categoryId }, data: { defaultRecessDepth: null } });
    await t.prisma.asset3D.update({ where: { id: w.sinkAssetId }, data: { isCurrent: true, recessDepth: 0.2 } });
  });

  it('R-04: a root without a current asset uses listing geometry in the recess path, never a historical model', async () => {
    // The host's only asset is non-current and claims a 1.4 m height; the listing (0.9 m) must decide the base.
    await t.prisma.asset3D.update({ where: { id: w.hostAssetId }, data: { isCurrent: false, boundsHeight: 1.4, heightMap: undefined } });
    expect(await w.check(w.scene([w.hostItem(), w.sink('s', 0.2)]))).toMatchObject({ ok: true, issues: [] });
    expect(reasons(await w.check(w.scene([w.hostItem(), w.sink('s', 0.2, 0, 1.2)])))).toEqual(['base-height']);
    await t.prisma.asset3D.update({ where: { id: w.hostAssetId }, data: { isCurrent: true, boundsHeight: w.hostProduct.height } });
  });

  it('R-01/R-04: a stale saved sink at the ordinary top stays readable but is a save-blocker once the gate is on', async () => {
    const stale = w.scene([w.hostItem(), w.sink('stale', 0.2, 0, 0.9)]);
    const row = await t.prisma.design.update({
      where: { id: w.designId },
      data: { scene: stale as never, version: { increment: 1 } },
    });
    version = row.version;
    const got = await t.http().get(`/api/v1/designs/${w.designId}`).set(w.headers).expect(200);
    expect(got.body.validation.ok).toBe(false);
    expect(reasons(got.body.validation)).toEqual(['base-height']);
    // Even an autosave touching only an unrelated change is refused until the sink is relevelled.
    const refused = await w.save(stale, version).expect(400);
    expect(refused.body.code).toBe('PLACEMENT_BLOCKED');
    expect(refused.body.details.issues.map((i: { details?: { reason?: string } }) => i.details?.reason)).toEqual(['base-height']);
    const relevelled = w.scene([w.hostItem(), w.sink('stale', 0.2, 0, 0.7)]);
    const ok = await w.save(relevelled, version).expect(200);
    version = ok.body.version;
  });

  it('R-02: the PLACEMENT_BLOCKED body is capped while validateScene still reports every issue', async () => {
    const many = Array.from({ length: 12 }, (_, i) => w.sink(`m${i}`, 0.5, 0, 0.9)); // 12 ordinary-height sinks: 12 base-height BLOCKs plus one cutout-limit
    const scene = w.scene([w.hostItem(), ...many]);
    const checked = await w.check(scene);
    expect(checked.issues.filter((i) => i.details?.reason === 'base-height')).toHaveLength(12);
    const refused = await w.save(scene, version).expect(400);
    expect(refused.body.code).toBe('PLACEMENT_BLOCKED');
    expect(refused.body.details).toMatchObject({ ok: false, truncated: true, issueCount: checked.issues.length });
    expect(refused.body.details.issues).toHaveLength(10);
  });
});
