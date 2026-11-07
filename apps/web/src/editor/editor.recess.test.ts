import { describe, expect, it } from 'vitest';
import {
  emptyScene,
  rectangularRoomPolygon,
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import { customFurnitureBaselineOf, previousAnchorsOf, previousSurfaceBindingsOf, recessFieldsOf } from '@keyif/scene-engine';
import type { EditorProduct } from './editor.api';
import { dimsOf, recessRootGeometryMapOf, validateEditorScene } from './editor.store';

/**
 * CV2-09a2 browser column: `dimsOf` is one cell of the S-02 parity matrix, and the real store/validator
 * path (`validateEditorScene`) gives the saved-sink verdicts the server gives for the same data.
 */
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(6, 6),
  ceilingHeight: 3,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};

const asset = (id: string, version: number, extra: Partial<NonNullable<EditorProduct['asset']>> = {}) => ({
  id,
  version,
  tier: 'TIER3_VENDOR_SCAN',
  glbUrl: `https://cdn/${id}.glb`,
  boundsWidth: 0.6,
  boundsDepth: 0.4,
  boundsHeight: 0.25,
  recessDepth: null,
  recessShape: 'RECTANGLE',
  ...extra,
});
const product = (id: string, extra: Partial<EditorProduct> = {}): EditorProduct => ({
  id,
  slug: id,
  name: id,
  price: 10,
  currency: 'TRY',
  width: 0.6,
  depth: 0.4,
  height: 0.25,
  anchorType: 'SURFACE',
  fixtureType: 'NONE',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'v', slug: 'v', companyName: 'V' },
  variants: [],
  asset: null,
  assetVersion: undefined,
  assetVersions: [],
  ...extra,
} as EditorProduct);

type Triple = [number, boolean, string | null];
const tripleOf = (p: EditorProduct): Triple => {
  const f = recessFieldsOf(dimsOf({ [p.id]: p }).get(p.id)!);
  return [f.resolvedRecessDepth, f.recessEligible, f.recessPlacementReason];
};

/** What the API returns for the sink in each (current | newest-validated-only | none) x default cell. */
const cell = (state: 'current' | 'newest' | 'none', positive: boolean): EditorProduct => {
  const current = asset('current', 1);
  const newest = asset('newest', 2, { recessDepth: 0.25 });
  const resolved =
    state === 'current'
      ? positive ? { resolvedRecessDepth: 0.2, recessEligible: true, recessPlacementReason: null } : { resolvedRecessDepth: 0, recessEligible: false, recessPlacementReason: null }
      : positive ? { resolvedRecessDepth: 0, recessEligible: false, recessPlacementReason: 'recess-depth' as const } : { resolvedRecessDepth: 0, recessEligible: false, recessPlacementReason: null };
  return product('sink', {
    ...resolved,
    // The displayed legacy model: current, else the newest validated, else none.
    asset: state === 'current' ? current : state === 'newest' ? { ...newest, recessDepth: null, recessShape: null } : null,
    currentValidatedAsset: state === 'current' ? current : null,
  });
};

describe('web dimsOf is one column of the recess parity matrix', () => {
  const expected = (state: string, positive: boolean): Triple =>
    state === 'current' ? (positive ? [0.2, true, null] : [0, false, null]) : positive ? [0, false, 'recess-depth'] : [0, false, null];
  it.each(
    (['current', 'newest', 'none'] as const).flatMap((state) => [false, true].map((positive) => [state, positive] as const)),
  )('%s x positive default=%s', (state, positive) => {
    expect(tripleOf(cell(state, positive))).toEqual(expected(state, positive));
  });

  it('never reads the non-current asset raw metadata or the raw asset fields', () => {
    const dims = dimsOf({ sink: cell('newest', true) }).get('sink')!;
    expect(dims).toMatchObject({ recessShape: null, recessAssetId: null, recessAssetVersion: null });
    const current = dimsOf({ sink: cell('current', true) }).get('sink')!;
    expect(current).toMatchObject({ recessShape: 'RECTANGLE', recessAssetId: 'current', recessAssetVersion: 1 });
  });

  it('S-04: today geometry stays in dimsOf; the strict-current root geometry is a separate per-query map', () => {
    const historic = asset('old', 3, { boundsWidth: 1, boundsDepth: 0.5, boundsHeight: 0.5, recessShape: null });
    const root = product('counter', { anchorType: 'FLOOR', width: 1.8, depth: 0.7, height: 0.85, acceptsRecessed: true, asset: historic, currentValidatedAsset: null });
    expect(dimsOf({ counter: root }).get('counter')).toMatchObject({ width: 1, depth: 0.5, height: 0.5 });
    expect(recessRootGeometryMapOf({ counter: root }).get('counter')).toMatchObject({ width: 1.8, depth: 0.7, height: 0.85 });
  });
});

describe('the editor validator path gives the server verdicts for saved recessed sinks', () => {
  const host = (): PlacedItem => ({ id: 'host', productId: 'counter', variantId: null, assetVersion: 1, position: { x: 3, y: 0, z: 3 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' });
  const sink = (y: number): PlacedItem => ({ id: 'sink', productId: 'sink', variantId: null, assetVersion: 1, position: { x: 3, y, z: 3 }, rotationY: 0, anchor: 'SURFACE', parentItemId: 'host', origin: 'MANUAL' });
  const sceneOf = (y: number): SceneDocument => ({ ...emptyScene('r'), items: [host(), sink(y)] });
  const counter = (extra: Partial<EditorProduct> = {}) =>
    product('counter', { anchorType: 'FLOOR', width: 2, depth: 0.6, height: 0.9, carriesItems: true, acceptsRecessed: true, ...extra });
  // The editor's one validator entry with the saved scene as its baseline. The store's load/commit
  // resnapping of SURFACE guests (`supportGuest`) is 09b1 scope and is deliberately not exercised here.
  const verdict = (y: number, products: EditorProduct[]) => {
    const scene = sceneOf(y);
    return validateEditorScene(
      room, scene, Object.fromEntries(products.map((p) => [p.id, p])),
      previousAnchorsOf(scene), previousSurfaceBindingsOf(scene), customFurnitureBaselineOf(scene, new Map()),
    );
  };
  const reasonsOf = (y: number, products: EditorProduct[]) =>
    verdict(y, products).issues.filter((i) => i.code === 'ANCHOR_SURFACE').map((i) => i.details?.reason);

  it('a current recessed sink at baseY is clean and at the ordinary top is a base-height BLOCK', () => {
    const products = [counter(), cell('current', true)];
    expect(verdict(0.7, products).issues).toEqual([]);
    expect(reasonsOf(0.9, products)).toEqual(['base-height']);
  });

  it('gate off (resolved triple 0/false/null) behaves like an ordinary sink: the top is valid, baseY is base-height', () => {
    const products = [counter(), cell('current', false)];
    expect(verdict(0.9, products).issues).toEqual([]);
    expect(reasonsOf(0.7, products)).toEqual(['base-height']);
  });

  it('no current asset and no positive default: a sink saved at baseY gets the legacy base-height BLOCK', () => {
    expect(reasonsOf(0.7, [counter(), cell('none', false)])).toEqual(['base-height']);
    expect(reasonsOf(0.7, [counter(), cell('newest', false)])).toEqual(['base-height']);
  });

  it('a root without a current asset uses listing geometry in the recess path, like the server', () => {
    // The displayed (historical) model is 1.4 m high; the listing is 0.9 m, so the base is 0.7, not 1.2.
    const historic = asset('old', 3, { boundsWidth: 2, boundsDepth: 0.6, boundsHeight: 1.4, recessShape: null });
    const root = counter({ asset: historic, currentValidatedAsset: null });
    expect(verdict(0.7, [root, cell('current', true)]).issues).toEqual([]);
  });
});
