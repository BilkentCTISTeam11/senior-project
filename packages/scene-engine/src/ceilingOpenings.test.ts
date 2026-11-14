import { describe, expect, it } from 'vitest';
import { SceneDocumentSchema, emptyScene, rectangularRoomPolygon, type DesignZone, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { ceilingOpeningCorners, ceilingOpeningProductFit, ceilingOpeningProductIssues, ceilingOpeningWell } from './ceilingOpenings';
import { ceilingHolePlanes, ceilingOpeningHoles } from './ceilingHoles';
import { designLayerIssues } from './designZones';
import { designOf, effectiveRoom } from './effectiveRoom';
import { signedArea } from './polygon';
import { validateScene, type ProductDims } from './validation';

/** An 8 x 8 m flat-ceiling room, no openings or areas. */
const room = (over: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(8, 8),
  ceilingHeight: 3,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  ...over,
});
const sky = (id: string, over: object = {}) => ({ id, kind: 'CEILING_OPENING', x: 4, z: 4, width: 1, depth: 1, wellDepth: 0.2, host: 'ROOF', ...over });
const zones = (list: unknown[]): DesignZone[] => SceneDocumentSchema.parse({ ...emptyScene('r'), designZones: list }).designZones as DesignZone[];
const sceneOf = (list: unknown[], items: PlacedItem[] = []): SceneDocument => ({ ...emptyScene('r'), items, designZones: zones(list) });
const resolve = (list: unknown[], r: RoomDocument = room()) => {
  const eff = effectiveRoom(r, sceneOf(list));
  return { eff, design: designOf(eff) };
};
const codes = (list: unknown[], r?: RoomDocument) => resolve(list, r).design.conflicts.map((c) => [c.zoneId, c.code]);

describe('CEILING_OPENING schema (LV-8g)', () => {
  it('parses out-of-bound stored values (the validator, not the schema, bounds them) and keeps SLAB_CUT', () => {
    for (const ok of [{ width: 3.5 }, { depth: 0.1 }, { splay: 1.5 }, { host: 'SLAB_CUT' }, { planeId: 'roof-1', roofPlaneId: 'p_2' }])
      expect(SceneDocumentSchema.safeParse({ ...emptyScene('r'), designZones: [sky('s', ok)] }).success, JSON.stringify(ok)).toBe(true);
    expect(SceneDocumentSchema.safeParse({ ...emptyScene('r'), designZones: [sky('s', { planeId: 'a b' })] }).success).toBe(false);
  });
  it('a stored 3.5 m opening and splay 1.5 are dropped by the validator, BLOCK new, WARNING stored', () => {
    for (const bad of [{ width: 3.5 }, { splay: 1.5 }]) {
      const list = zones([sky('s', bad)]);
      expect(codes([sky('s', bad)])).toEqual([['s', 'DESIGN_ZONE_GEOMETRY']]);
      const eff = effectiveRoom(room(), sceneOf([sky('s', bad)]));
      expect(designLayerIssues(list, designOf(eff), undefined)[0]).toMatchObject({ severity: 'BLOCK' });
      expect(designLayerIssues(list, designOf(eff), list)[0]).toMatchObject({ severity: 'WARNING' });
    }
  });
});

describe('resolveDesign: skylights (spec §4.1)', () => {
  it('accepts a rectangle in the flat ceiling and carries its centre-based outline', () => {
    const { design } = resolve([sky('s', { x: 4, z: 3, width: 2, depth: 1, rotationY: 0 })]);
    expect(design.conflicts).toEqual([]);
    expect(design.ceilingOpenings).toHaveLength(1);
    const xs = design.ceilingOpenings[0]!.polygon.map((p) => p[0]);
    const zs = design.ceilingOpenings[0]!.polygon.map((p) => p[1]);
    expect([Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)].map((n) => Math.round(n * 1e6) / 1e6)).toEqual([3, 5, 2.5, 3.5]);
    expect(signedArea(design.ceilingOpenings[0]!.polygon)).toBeGreaterThan(0);
    expect(ceilingOpeningCorners({ x: 4, z: 3, width: 2, depth: 1, rotationY: Math.PI / 2 }).map((p) => p.map((n) => Math.round(n * 1e6) / 1e6))).toContainEqual([4.5, 2]);
  });

  it('refuses SLAB_CUT with its own code and keeps the zone in storage', () => {
    expect(codes([sky('s', { host: 'SLAB_CUT' })])).toEqual([['s', 'CEILING_OPENING_HOST_UNSUPPORTED']]);
    expect(resolve([sky('s', { host: 'SLAB_CUT' })]).design.ceilingOpenings).toEqual([]);
  });

  it('refuses an opening outside the room, and one closer than 0.50 m to a wall', () => {
    expect(codes([sky('out', { x: 7.9 })])).toEqual([['out', 'DESIGN_ZONE_OUTSIDE_ROOM']]);
    expect(codes([sky('near', { x: 0.99 })])).toEqual([['near', 'CEILING_OPENING_CLEARANCE']]);
    expect(codes([sky('ok', { x: 1.0 })])).toEqual([]);
  });

  it('turns by rotationY about its centre (a 3 m side turned 90 deg still fits where it should)', () => {
    expect(codes([sky('r', { x: 4, z: 1.9, width: 3, depth: 0.3, rotationY: 0 })])).toEqual([]);
    expect(codes([sky('r', { x: 4, z: 1.9, width: 3, depth: 0.3, rotationY: Math.PI / 2 })])).toEqual([['r', 'CEILING_OPENING_CLEARANCE']]);
  });

  it('must lie wholly in the flat plane: a dropped area, a ring and a frame refuse it; touching counts', () => {
    const area = { id: 'a', x: 3, z: 3, width: 2, depth: 2, elevation: 0.2 };
    expect(codes([sky('s', { x: 4, z: 4 })], room({ ceilingAreas: [area] }))).toEqual([['s', 'CEILING_OPENING_OVERLAPS_AREA']]);
    expect(codes([sky('s', { x: 4, z: 4 })], room({ ceilingAreas: [{ ...area, x: 1.5, z: 1.5, width: 1, depth: 1 }] }))).toEqual([]);
    // Touching the area's edge is not "clear of it".
    expect(codes([sky('s', { x: 4, z: 4 })], room({ ceilingAreas: [{ ...area, x: 4.5, z: 3, width: 1, depth: 2 }] }))).toEqual([['s', 'CEILING_OPENING_OVERLAPS_AREA']]);
    // A ring ceiling counts as an area even when the opening lies in its hole.
    const ring = { id: 'ring', x: 2, z: 2, width: 4, depth: 4, elevation: 0.2, holes: [[[3, 3], [3, 5], [5, 5], [5, 3]]] };
    expect(codes([sky('s', { x: 4, z: 4 })], room({ ceilingAreas: [ring] }))).toEqual([['s', 'CEILING_OPENING_OVERLAPS_AREA']]);
    expect(codes([sky('s', { x: 4, z: 4 })], room({ ceilingFrame: { width: 0.6, elevation: 0.15 } }))).toEqual([]);
    expect(codes([sky('s', { x: 4, z: 4 })], room({ ceilingFrame: { width: 3.6, elevation: 0.15 } }))).toEqual([['s', 'CEILING_OPENING_OVERLAPS_AREA']]);
  });

  it('sees a designed ceiling preset that comes LATER in the layer (the check runs after the merge)', () => {
    const preset = { id: 'cp', kind: 'CEILING_PRESET', preset: { kind: 'TRAY', params: { anchor: [4, 4], inset: 0.3 } }, areas: [{ id: 'a', x: 3, z: 3, width: 2, depth: 2, elevation: 0.1, split: { a: [3, 3], b: [5, 3], side: 1 } }] };
    const found = codes([sky('s'), preset]);
    expect(found).toContainEqual(['s', 'CEILING_OPENING_OVERLAPS_AREA']);
  });

  it('two openings: overlap is the cut rule, less than 0.50 m apart the clearance rule; the earlier one stays', () => {
    expect(codes([sky('a', { x: 3 }), sky('b', { x: 3.5 })])).toEqual([['b', 'CEILING_OPENING_OVERLAPS_CUT']]);
    expect(codes([sky('a', { x: 3 }), sky('b', { x: 4.3 })])).toEqual([['b', 'CEILING_OPENING_CLEARANCE']]);
    expect(codes([sky('a', { x: 3 }), sky('b', { x: 4.6 })])).toEqual([]);
    const { design } = resolve([sky('a', { x: 3 }), sky('b', { x: 3.5 })]);
    expect(design.conflicts[0]!.details).toMatchObject({ otherZoneId: 'a' });
    expect(design.ceilingOpenings.map((o) => o.id)).toEqual(['a']);
  });

  it('a dropped opening is a BLOCK when new and a WARNING when stored; a layer without openings is untouched', () => {
    const list = zones([sky('s', { host: 'SLAB_CUT' })]);
    const eff = effectiveRoom(room(), sceneOf(list));
    expect(designLayerIssues(list, designOf(eff), undefined)[0]).toMatchObject({ code: 'CEILING_OPENING_HOST_UNSUPPORTED', severity: 'BLOCK' });
    expect(designLayerIssues(list, designOf(eff), list)[0]).toMatchObject({ code: 'CEILING_OPENING_HOST_UNSUPPORTED', severity: 'WARNING' });
    const plain = room();
    expect(effectiveRoom(plain, sceneOf([]))).toBe(plain);
  });
});

describe('API facts: top storey and stairwell (CeilingOpeningEnv)', () => {
  const list = zones([sky('s')]);
  const issues = (env: Parameters<typeof designLayerIssues>[3], previous?: readonly DesignZone[]) => designLayerIssues(list, designOf(effectiveRoom(room(), sceneOf(list))), previous, env).map((i) => [i.code, i.severity]);
  it('COVERED blocks a new opening and warns a stored one; UNKNOWN is a non-blocking WARNING; TOP and no env add nothing', () => {
    expect(issues({ exposure: 'COVERED' })).toEqual([['CEILING_OPENING_NOT_TOP_STOREY', 'BLOCK']]);
    expect(issues({ exposure: 'COVERED' }, list)).toEqual([['CEILING_OPENING_NOT_TOP_STOREY', 'WARNING']]);
    expect(issues({ exposure: 'UNKNOWN' })).toEqual([['CEILING_OPENING_TOP_UNKNOWN', 'WARNING']]);
    expect(issues({ exposure: 'TOP' })).toEqual([]);
    expect(issues(undefined)).toEqual([]);
  });
  it('any stair ceiling ring blocks (the shell cut is all-or-nothing)', () => {
    expect(issues({ exposure: 'TOP', stairRings: [[[6, 6], [7, 6], [7, 7]]] })).toEqual([['CEILING_OPENING_STAIRWELL', 'BLOCK']]);
    expect(issues({ stairRings: [[[6, 6], [7, 6], [7, 7]]] }, list)).toEqual([['CEILING_OPENING_STAIRWELL', 'WARNING']]);
  });
});

describe('ceilingOpeningHoles and the hole feed (spec §4.2)', () => {
  const spot: ProductDims = { productId: 'rec100', width: 0.1, depth: 0.1, height: 0.068, anchorType: 'CEILING', allowedAnchors: ['CEILING'], fixtureType: 'SPOT', resolvedRecessDepth: 0.065, recessEligible: true, recessShape: 'CIRCLE', recessPlacementReason: null };
  const dims = new Map([[spot.productId, spot]]);
  const guest = (id: string, x: number, z: number): PlacedItem => ({ id, productId: 'rec100', variantId: null, assetVersion: 1, anchor: 'CEILING', position: { x, y: 2.9, z }, rotationY: 0, origin: 'MANUAL' });

  it('is independent of the recess early return: a skylight alone cuts the flat plane, clockwise, tagged with its id', () => {
    const { eff } = resolve([sky('s')]);
    expect(ceilingOpeningHoles(eff).map((h) => [h.openingId, signedArea(h.polygon) < 0])).toEqual([['s', true]]);
    const planes = ceilingHolePlanes(eff, { items: [] }, dims);
    expect([...planes.keys()]).toEqual(['flat']);
    const flat = planes.get('flat')!;
    expect(flat.planeY).toBe(3);
    expect(flat.innerHoles).toEqual([]);
    expect(flat.holes).toEqual([{ guestId: '', polygon: expect.any(Array), openingId: 's' }]);
  });

  it('a raw room, a room without openings and a layer-less scene give the same empty feed as before', () => {
    const plain = room();
    expect(ceilingHolePlanes(plain, { items: [] }, dims).size).toBe(0);
    expect(ceilingHolePlanes(effectiveRoom(plain, sceneOf([])), { items: [] }, dims).size).toBe(0);
    expect(ceilingOpeningHoles(plain)).toEqual([]);
    const only = ceilingHolePlanes(plain, { items: [guest('a', 2, 2)] }, dims).get('flat')!;
    expect(only.holes).toHaveLength(1);
    expect('openingId' in only.holes[0]!).toBe(false);
  });

  it('merges with recess holes in one plane: a far spot keeps its hole, one touching the skylight is dropped, order does not matter', () => {
    const { eff } = resolve([sky('s')]);
    for (const items of [[guest('far', 1.2, 1.2), guest('near', 4.4, 4)], [guest('near', 4.4, 4), guest('far', 1.2, 1.2)]]) {
      const flat = ceilingHolePlanes(eff, { items }, dims).get('flat')!;
      expect(flat.holes.map((h) => [h.guestId, h.openingId])).toEqual([['far', undefined], ['', 's']]);
      expect(flat.dropped.map((d) => d.guestId)).toEqual(['near']);
    }
  });
});

describe('validateScene: items next to a skylight (spec §4.1)', () => {
  const spot: ProductDims = { productId: 'rec100', width: 0.1, depth: 0.1, height: 0.068, anchorType: 'CEILING', allowedAnchors: ['CEILING'], fixtureType: 'SPOT', resolvedRecessDepth: 0.065, recessEligible: true, recessShape: 'CIRCLE', recessPlacementReason: null };
  const lamp: ProductDims = { productId: 'lamp', width: 0.4, depth: 0.4, height: 0.2, anchorType: 'CEILING', allowedAnchors: ['CEILING'], fixtureType: 'NONE' };
  const dims = new Map([[spot.productId, spot], [lamp.productId, lamp]]);
  const put = (id: string, productId: string, x: number, z: number): PlacedItem => ({ id, productId, variantId: null, assetVersion: 1, anchor: 'CEILING', position: { x, y: productId === 'lamp' ? 2.8 : 2.9, z }, rotationY: 0, origin: 'MANUAL' });
  const run = (items: PlacedItem[], opts = {}) => validateScene(room(), sceneOf([sky('s')], items), dims, opts).issues.filter((i) => i.code.startsWith('CEILING_OPENING'));

  it('a ceiling item within 5 cm of the polygon is CEILING_OPENING_ITEM; a recessed spot within 0.50 m too; one inside the cut is OVERLAPS_CUT', () => {
    expect(run([put('far', 'lamp', 1.5, 1.5)])).toEqual([]);
    expect(run([put('l', 'lamp', 4, 3.74)])).toMatchObject([{ code: 'CEILING_OPENING_ITEM', severity: 'BLOCK', itemIds: ['l'], details: { zoneId: 's' } }]);
    expect(run([put('l', 'lamp', 4, 3.26)])).toMatchObject([{ code: 'CEILING_OPENING_ITEM' }]);
    expect(run([put('l', 'lamp', 4, 3.2)])).toEqual([]);
    expect(run([put('p', 'rec100', 4.9, 4)])).toMatchObject([{ code: 'CEILING_OPENING_ITEM', itemIds: ['p'] }]);
    expect(run([put('p', 'rec100', 5.2, 4)])).toEqual([]);
    expect(run([put('p', 'rec100', 4, 4)])).toMatchObject([{ code: 'CEILING_OPENING_OVERLAPS_CUT', itemIds: ['p'], details: { zoneId: 's' } }]);
  });

  it('a kept item next to an unchanged opening only warns; a new or moved item, or a changed opening, blocks', () => {
    const items = [put('l', 'lamp', 4, 3.26)];
    const stored = sceneOf([sky('s')], items);
    const base = { previousDesignZones: stored.designZones!, previousItems: stored.items };
    expect(run(items, base)).toMatchObject([{ severity: 'WARNING' }]);
    expect(run([put('l', 'lamp', 4, 3.25)], base)).toMatchObject([{ severity: 'BLOCK' }]);
    expect(run([put('n', 'lamp', 4, 3.26)], base)).toMatchObject([{ severity: 'BLOCK' }]);
    expect(run(items, { ...base, previousDesignZones: zones([sky('s', { wellDepth: 0.3 })]) })).toMatchObject([{ severity: 'BLOCK' }]);
    expect(run(items, { previousDesignZones: stored.designZones! })).toMatchObject([{ severity: 'BLOCK' }]);
  });

  it('a scene without a skylight gets none of these issues; the product-size hook is off unless sizes are passed', () => {
    const plain = validateScene(room(), { ...emptyScene('r'), items: [put('l', 'lamp', 4, 4)] }, dims);
    expect(plain.issues.filter((i) => i.code.startsWith('CEILING_OPENING'))).toEqual([]);
    const withProduct = sceneOf([sky('s', { productId: '00000000-0000-4000-8000-0000000000aa' })]);
    expect(validateScene(room(), withProduct, dims).issues.some((i) => i.code === 'CEILING_OPENING_PRODUCT_SIZE')).toBe(false);
    const sized = validateScene(room(), withProduct, dims, { openingProductSizes: new Map([['00000000-0000-4000-8000-0000000000aa', { clearWidth: 1.1, clearHeight: 1 }]]) });
    expect(sized.issues.find((i) => i.code === 'CEILING_OPENING_PRODUCT_SIZE')).toMatchObject({ severity: 'BLOCK', details: { zoneId: 's' } });
  });
});

describe('catalogue binding hook and the well (8g-3 / render follow-up)', () => {
  it('fits within 2 cm in either orientation', () => {
    const o = { width: 1.2, depth: 0.8 };
    expect(ceilingOpeningProductFit(o, { clearWidth: 1.2, clearHeight: 0.8 })).toBe(true);
    expect(ceilingOpeningProductFit(o, { clearWidth: 1.22, clearHeight: 0.78 })).toBe(true);
    expect(ceilingOpeningProductFit(o, { clearWidth: 0.8, clearHeight: 1.2 })).toBe(true);
    expect(ceilingOpeningProductFit(o, { clearWidth: 1.23, clearHeight: 0.8 })).toBe(false);
    const { design } = resolve([sky('s', { width: 1.2, depth: 0.8, productId: '00000000-0000-4000-8000-0000000000aa' })]);
    expect(ceilingOpeningProductIssues(design.ceilingOpenings, new Map())).toEqual([]);
    expect(ceilingOpeningProductIssues(design.ceilingOpenings, new Map([['00000000-0000-4000-8000-0000000000aa', { clearWidth: 1.5, clearHeight: 0.8 }]]))).toEqual([{ zoneId: 's', productId: '00000000-0000-4000-8000-0000000000aa' }]);
  });

  it('describes the shaft from the ceiling plane to the glass, wider at the top with a splay', () => {
    const { design } = resolve([sky('s', { splay: 0.2, wellDepth: 0.3 })]);
    const well = ceilingOpeningWell(room(), design.ceilingOpenings[0]!, 0.1);
    expect(well.bottomY).toBe(3);
    expect(well.glassY).toBeCloseTo(3.4, 9);
    const w = (ring: number[][]) => Math.max(...ring.map((p) => p[0]!)) - Math.min(...ring.map((p) => p[0]!));
    expect(w(well.top)).toBeCloseTo(1.4, 9);
    expect(w(well.bottom)).toBeCloseTo(1, 9);
  });
});
