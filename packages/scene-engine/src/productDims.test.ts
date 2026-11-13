import { describe, expect, it } from 'vitest';
import { productDimsOf, recessFieldsOf, recessRootGeometryOf, type ProductDimsSource } from './productDims';
import { curtainLayerRole } from './curtainLayers';
import { recessCutoutsByHost } from './recessPlacement';
import { validateScene } from './validation';
import { atLocal, counterFixture, hostItem, polygon, productMap, room, sceneOf, sinkAt } from './recessTestKit';

const current = { id: 'a-current', version: 2, recessShape: 'RECTANGLE', glbUrl: 'https://cdn/c.glb', boundsWidth: 2, boundsDepth: 0.6, boundsHeight: 0.9, heightMap: null };
const historic = { glbUrl: 'https://cdn/old.glb', boundsWidth: 1, boundsDepth: 0.5, boundsHeight: 0.5, heightMap: null };

const root = (extra: Partial<ProductDimsSource> = {}): ProductDimsSource => ({
  id: 'counter',
  width: 1.8,
  depth: 0.7,
  height: 0.85,
  anchorType: 'FLOOR',
  allowedAnchors: ['FLOOR'],
  carriesItems: true,
  categorySlug: 'tezgah',
  asset: current,
  acceptsRecessed: true,
  currentValidatedAsset: current,
  ...extra,
});

describe('productDimsOf: the one mapper for server and web', () => {
  it('keeps geometry and capability exactly as before and defaults the recess fields to ordinary', () => {
    const dims = productDimsOf({ id: 'p', width: 1, depth: 2, height: 3, anchorType: 'SURFACE' });
    expect(dims).toEqual({
      productId: 'p', width: 1, depth: 2, height: 3, anchorType: 'SURFACE', allowedAnchors: undefined,
      carriesItems: false, categorySlug: undefined, heightMap: undefined,
      acceptsRecessed: false, resolvedRecessDepth: 0, recessShape: null, recessPlacementReason: null,
      recessEligible: false, recessAssetId: null, recessAssetVersion: null,
    });
    const measured = productDimsOf(root());
    expect(measured).toMatchObject({ width: 2, depth: 0.6, height: 0.9, acceptsRecessed: true });
  });

  it('CV2-21 21a0: carries the catalogue curtain type only for a typed perde product (stale rows and untyped products add no key)', () => {
    const base = { id: 'k', width: 1.4, depth: 0.1, height: 2.5, anchorType: 'WALL' as const };
    expect(productDimsOf({ ...base, categorySlug: 'perde', curtain: { curtainType: 'SHEER' } }).curtainType).toBe('SHEER');
    expect(productDimsOf({ ...base, categorySlug: 'perde', curtain: { curtainType: 'BLACKOUT' } }).curtainType).toBe('BLACKOUT');
    // untyped: no key, the layer role falls back to the name
    expect('curtainType' in productDimsOf({ ...base, categorySlug: 'perde', curtain: null })).toBe(false);
    expect('curtainType' in productDimsOf({ ...base, categorySlug: 'perde' })).toBe(false);
    // R8: a stale row on a product that left `perde` is ignored
    expect('curtainType' in productDimsOf({ ...base, categorySlug: 'stor', curtain: { curtainType: 'DRAPE' } })).toBe(false);
    expect(curtainLayerRole({ ...productDimsOf({ ...base, categorySlug: 'perde', curtain: { curtainType: 'DRAPE' } }), name: 'Tül perde' })).toBe('DRAPE');
  });

  it('task 61 review (C2): carries the fixture type, so server and web tell rod-hung from flush ceiling items alike', () => {
    expect(productDimsOf({ id: 's', width: 0.1, depth: 0.1, height: 0.08, anchorType: 'CEILING', fixtureType: 'SPOT' }).fixtureType).toBe('SPOT');
    expect(productDimsOf({ id: 'c', width: 0.6, depth: 0.6, height: 0.6, anchorType: 'CEILING', fixtureType: 'CHANDELIER' }).fixtureType).toBe('CHANDELIER');
  });

  it('takes the recess columns only from the resolved fields and the strict current asset', () => {
    const dims = productDimsOf({
      ...root(), resolvedRecessDepth: 0.2, recessEligible: true,
      // A non-current displayed model: its raw fields must never reach the engine.
      asset: { ...historic, recessDepth: 0.4, recessShape: 'RECTANGLE' } as never,
    });
    expect(recessFieldsOf(dims)).toEqual({
      resolvedRecessDepth: 0.2, recessEligible: true, recessPlacementReason: null, acceptsRecessed: true,
      recessShape: 'RECTANGLE', recessAssetId: 'a-current', recessAssetVersion: 2,
    });
    const none = productDimsOf(root({ currentValidatedAsset: null, asset: historic, recessPlacementReason: 'recess-depth' }));
    expect(recessFieldsOf(none)).toMatchObject({ resolvedRecessDepth: 0, recessEligible: false, recessPlacementReason: 'recess-depth', recessShape: null, recessAssetId: null, recessAssetVersion: null });
  });

  it('CV2-04g: a CIRCLE shape on the current asset is admitted (a ceiling guest); an unknown shape still is recess-shape', () => {
    const spot = (recessShape: string | null) =>
      productDimsOf({ id: 'spot', width: 0.1, depth: 0.1, height: 0.068, anchorType: 'CEILING', fixtureType: 'SPOT', resolvedRecessDepth: 0.065, recessEligible: true, currentValidatedAsset: { ...current, recessShape } });
    expect(recessFieldsOf(spot('CIRCLE'))).toMatchObject({ resolvedRecessDepth: 0.065, recessEligible: true, recessPlacementReason: null, recessShape: 'CIRCLE' });
    expect(recessFieldsOf(spot('OVAL'))).toMatchObject({ resolvedRecessDepth: 0, recessEligible: false, recessPlacementReason: 'recess-shape' });
  });

  it('F1: a positive depth without an authored RECTANGLE on the current asset becomes one loud recess-shape request', () => {
    for (const recessShape of [null, 'ELLIPSE', undefined]) {
      const dims = productDimsOf({
        ...root(), id: 'sink', resolvedRecessDepth: 0.2, recessEligible: true, currentValidatedAsset: { ...current, recessShape },
      });
      expect(recessFieldsOf(dims)).toMatchObject({ resolvedRecessDepth: 0, recessEligible: false, recessPlacementReason: 'recess-shape' });
    }
    // No current asset at all with a resolved depth is the same loud request, never a depth.
    expect(recessFieldsOf(productDimsOf({ ...root(), resolvedRecessDepth: 0.2, recessEligible: true, currentValidatedAsset: null })))
      .toMatchObject({ resolvedRecessDepth: 0, recessEligible: false, recessPlacementReason: 'recess-shape' });
    // A RECTANGLE asset keeps the depth; a zero depth never gets a reason from here (gate off stays inert).
    expect(recessFieldsOf(productDimsOf({ ...root(), resolvedRecessDepth: 0.2, recessEligible: true }))).toMatchObject({ resolvedRecessDepth: 0.2, recessEligible: true, recessPlacementReason: null });
    expect(recessFieldsOf(productDimsOf({ ...root(), currentValidatedAsset: { ...current, recessShape: null } }))).toMatchObject({ resolvedRecessDepth: 0, recessEligible: false, recessPlacementReason: null });
  });

  it('F1: validateScene then blocks the downgraded sink with recess-shape, on both mapper paths', () => {
    const host = hostItem();
    const bad = productDimsOf({
      id: 'sink', width: 0.6, depth: 0.4, height: 0.25, anchorType: 'SURFACE', resolvedRecessDepth: 0.2, recessEligible: true,
      currentValidatedAsset: { ...current, id: 'sink-current', recessShape: 'ELLIPSE' },
    });
    const issues = validateScene(room, sceneOf([host, { ...sinkAt('s', host), position: { ...atLocal(host, 0, 0), y: 0.9 } }]), productMap(productDimsOf(fixtureRootFor()), bad), { skipWalkway: true }).issues;
    expect(issues.map((i) => i.details?.reason)).toEqual(['recess-shape']);
  });

  it('S-04: the shared dims keep today geometry; only the per-query override carries strict-current geometry', () => {
    // A root used both as a recess root and as an ordinary host, with no current asset: the editor still
    // displays the newest validated (historical) model for ordinary use.
    const source = root({ currentValidatedAsset: null, asset: historic });
    const dims = productDimsOf(source);
    expect(dims).toMatchObject({ width: 1, depth: 0.5, height: 0.5 });
    const override = recessRootGeometryOf(source);
    // No current asset: the recess path uses the listing size, as the server does.
    expect(override).toMatchObject({ width: 1.8, depth: 0.7, height: 0.85 });
    expect(dims.width).not.toBe(override.width);
    // With a current asset both agree.
    expect(recessRootGeometryOf(root())).toMatchObject({ width: 2, depth: 0.6, height: 0.9 });
    // The override never mutates or leaks into the shared dims.
    expect(productDimsOf(source)).toEqual(dims);
  });
});

const fixtureRootFor = (): ProductDimsSource => {
  const f = counterFixture('counter');
  const asset = { glbUrl: 'c', boundsWidth: f.width, boundsDepth: f.depth, boundsHeight: f.height, heightMap: f.heightMap };
  return { id: 'counter', width: 2, depth: 0.6, height: 0.9, anchorType: 'FLOOR', carriesItems: true, acceptsRecessed: true, categorySlug: 'tezgah', asset };
};

describe('server/browser parity of the validator output (same fixture, both mappers)', () => {
  const host = hostItem();
  const sinkSource = (extra: Partial<ProductDimsSource> = {}): ProductDimsSource => ({
    id: 'sink', width: 0.6, depth: 0.4, height: 0.25, anchorType: 'SURFACE',
    asset: { glbUrl: 'x', boundsWidth: 0.6, boundsDepth: 0.4, boundsHeight: 0.25 },
    currentValidatedAsset: { id: 'sink-current', version: 1, recessShape: 'RECTANGLE', glbUrl: 'x', boundsWidth: 0.6, boundsDepth: 0.4, boundsHeight: 0.25 },
    resolvedRecessDepth: 0.2, recessEligible: true, ...extra,
  });
  const fixtureRoot = (extra: Partial<ProductDimsSource> = {}): ProductDimsSource => {
    const f = counterFixture('counter');
    const asset = { glbUrl: 'c', boundsWidth: f.width, boundsDepth: f.depth, boundsHeight: f.height, heightMap: f.heightMap };
    return root({ asset, currentValidatedAsset: { ...asset, id: 'root-current', version: 1 }, ...extra });
  };
  const scene = sceneOf([host, sinkAt('s', host, 0.2, 0.02), { ...sinkAt('t', host, -0.5, 0), productId: 'sink', position: { ...atLocal(host, -0.5, 0), y: 0.7 } }]);

  it('server-shaped and web-shaped sources give identical issues, baseY/topY and descriptors', () => {
    // Server: dims geometry is the strict current row. Web: the displayed model is the current row too.
    const server = productMap(productDimsOf(fixtureRoot()), productDimsOf(sinkSource()));
    const webSources = [fixtureRoot(), sinkSource()];
    const web = new Map(webSources.map((s) => [s.id, productDimsOf(s)]));
    const overrides = new Map(webSources.map((s) => [s.id, recessRootGeometryOf(s)]));
    const a = validateScene(room, scene, server, { skipWalkway: true });
    const b = validateScene(room, scene, web, { skipWalkway: true, recessRootGeometry: overrides });
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(JSON.stringify(recessCutoutsByHost(scene, web, polygon, overrides))).toBe(JSON.stringify(recessCutoutsByHost(scene, server, polygon)));
  });

  it('a root without a current asset: the override keeps web equal to server; without it the web would drift', () => {
    const f = counterFixture('counter');
    const displayed = { glbUrl: 'old', boundsWidth: f.width, boundsDepth: f.depth, boundsHeight: 1.4, heightMap: null };
    const noCurrent = (displayed2: typeof displayed | null) => fixtureRoot({ asset: displayed2, currentValidatedAsset: null, width: f.width!, depth: f.depth!, height: f.height! });
    // Server: no current row, so listing geometry (0.9 high) for everything.
    const server = productMap(productDimsOf(noCurrent(null)), productDimsOf(sinkSource()));
    // Web: shows the historical 1.4 m model for ordinary use, but the recess path must still use listing size.
    const webRoot = noCurrent(displayed);
    const web = new Map([[webRoot.id, productDimsOf(webRoot)], ['sink', productDimsOf(sinkSource())]]);
    const withOverride = new Map([[webRoot.id, recessRootGeometryOf(webRoot)]]);
    const guests = sceneOf([host, sinkAt('s', host, 0, 0)]);
    const expected = JSON.stringify(validateScene(room, guests, server, { skipWalkway: true }));
    expect(JSON.stringify(validateScene(room, guests, web, { skipWalkway: true, recessRootGeometry: withOverride }))).toBe(expected);
    // Without the override the historical 1.4 m top would be used for the base, and the sink at 0.7 is blocked.
    expect(JSON.stringify(validateScene(room, guests, web, { skipWalkway: true }))).not.toBe(expected);
  });
});
