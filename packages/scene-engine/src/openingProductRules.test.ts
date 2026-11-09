import { describe, expect, it } from 'vitest';
import { rectangularRoomPolygon, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { previousAnchorsOf } from './anchors';
import { openingLinePrice } from './cost';
import { doorSwingPolygon, effectiveDoorClearance } from './geometry';
import { productDimsOf } from './productDims';
import { previousOpeningProductsOf, validateScene, type ProductDims } from './validation';

const polygon = rectangularRoomPolygon(4, 3);
const room = (swing: RoomDocument['openings'][number]['swing'] = 'INWARD_LEFT', width = 1.6): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: polygon,
  ceilingHeight: 2.7,
  openings: [
    { id: 'door', wallIndex: 0, type: 'DOOR', width, height: 2.1, sillHeight: 0, offset: 1, swing },
    { id: 'win', wallIndex: 2, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1, swing: 'NONE' },
  ],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
});
const spec = (extra: Partial<NonNullable<ProductDims['openingSpec']>> = {}): NonNullable<ProductDims['openingSpec']> => ({
  openingType: 'DOOR',
  operation: 'SLIDING',
  sillHeight: 0,
  stackHint: 'LEFT',
  slideDepth: 0.1,
  width: 1.6,
  height: 2.1,
  ...extra,
});
const sliding = (extra: Partial<NonNullable<ProductDims['openingSpec']>> = {}): ProductDims => ({
  productId: 'slider',
  width: 1.6,
  depth: 0.1,
  height: 2.1,
  anchorType: 'WALL',
  openingSpec: spec(extra),
});
const catalogue = (...dims: ProductDims[]) => new Map(dims.map((d) => [d.productId, d]));
const sofa: ProductDims = { productId: 'sofa', width: 0.4, depth: 0.1, height: 1, anchorType: 'FLOOR' };
const rug: ProductDims = { productId: 'rug', width: 0.4, depth: 0.1, height: 0.01, anchorType: 'FLOOR', categorySlug: 'hali' };
const shelf: ProductDims = { productId: 'shelf', width: 0.4, depth: 0.1, height: 0.3, anchorType: 'WALL' };

const sceneOf = (items: SceneDocument['items'], openings: SceneDocument['openings'] = []): SceneDocument => ({
  schemaVersion: 1,
  roomId: 'r',
  items,
  openings,
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
});
const at = (id: string, productId: string, anchor: 'FLOOR' | 'WALL', x: number, z: number, y = 0): SceneDocument['items'][number] => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y, z },
  rotationY: 0,
  anchor,
  ...(anchor === 'WALL' ? { wallIndex: 0 } : {}),
  origin: 'MANUAL',
});
const codes = (r: ReturnType<typeof validateScene>, code: string) => r.issues.filter((i) => i.code === code);
const run = (r: RoomDocument, s: SceneDocument, dims: ProductDims[], options = {}) =>
  validateScene(r, s, catalogue(...dims), { skipWalkway: true, ...options });

describe('OPENING_PRODUCT_AS_ITEM (CV2-16d0c)', () => {
  const door: ProductDims = { productId: 'door', width: 0.9, depth: 0.1, height: 2.1, anchorType: 'WALL', openingSpec: spec({ operation: 'SINGLE_LEAF', slideDepth: null, stackHint: null, width: 0.9 }) };
  const placed = sceneOf([at('i1', 'door', 'WALL', 3, 0.05)]);

  it('blocks a new door product placed as an item', () => {
    const result = run(room(), placed, [door]);
    expect(codes(result, 'OPENING_PRODUCT_AS_ITEM')).toEqual([expect.objectContaining({ severity: 'BLOCK', itemIds: ['i1'] })]);
    expect(result.ok).toBe(false);
  });

  it('only warns when the stored design already holds the same item, product and anchor', () => {
    const result = run(room(), placed, [door], { previousAnchors: previousAnchorsOf(placed) });
    expect(codes(result, 'OPENING_PRODUCT_AS_ITEM')).toEqual([expect.objectContaining({ severity: 'WARNING' })]);
  });

  it('is silent for an ordinary product', () => {
    expect(codes(run(room(), sceneOf([at('s', 'sofa', 'FLOOR', 2, 2)]), [sofa]), 'OPENING_PRODUCT_AS_ITEM')).toEqual([]);
  });
});

describe('OPENING_PRODUCT_MISFIT / TYPE_MISMATCH (CV2-16d0c)', () => {
  it('warns when the opening no longer matches the product, not when it fits', () => {
    const finish = [{ openingId: 'door', productId: 'slider' }];
    const exact = run(room('INWARD_LEFT', 1.6), sceneOf([], finish), [sliding()]);
    expect(codes(exact, 'OPENING_PRODUCT_MISFIT')).toEqual([]);
    const off = run(room('INWARD_LEFT', 1.2), sceneOf([], finish), [sliding()]);
    expect(codes(off, 'OPENING_PRODUCT_MISFIT')).toEqual([expect.objectContaining({ severity: 'WARNING', details: { openingId: 'door' } })]);
    expect(off.ok).toBe(true);
  });

  it('warns when the product is for the other type, and does not also judge its size', () => {
    const result = run(room(), sceneOf([], [{ openingId: 'win', productId: 'slider' }]), [sliding()]);
    expect(codes(result, 'OPENING_PRODUCT_TYPE_MISMATCH')).toHaveLength(1);
    expect(codes(result, 'OPENING_PRODUCT_MISFIT')).toEqual([]);
  });

  it('ignores a finish whose opening or product is unknown', () => {
    const result = run(room(), sceneOf([], [{ openingId: 'gone', productId: 'slider' }, { openingId: 'door', productId: 'nobody' }]), [sliding()]);
    expect(result.issues).toEqual([]);
  });
});

describe('DOOR_SLIDE_CLEARANCE (CV2-16d0c)', () => {
  // The door spans x 1..2.6 on wall 0 (z = 0) and stacks left: the zone is x 1..1.8, z 0..0.1.
  const finish = [{ openingId: 'door', productId: 'slider' }];
  const wallItem = at('w', 'shelf', 'WALL', 1.4, 0.05, 1);
  const floorItem = at('f', 'sofa', 'FLOOR', 1.4, 0.05);

  it('blocks a wall item and a tall floor item in the stack zone when the product is new on its opening', () => {
    const result = run(room(), sceneOf([wallItem, floorItem], finish), [sliding(), shelf, sofa], { previousOpeningProducts: new Map() });
    expect(codes(result, 'DOOR_SLIDE_CLEARANCE').map((i) => [i.itemIds[0], i.severity])).toEqual([['w', 'BLOCK'], ['f', 'BLOCK']]);
  });

  it('only warns for a product the stored design already had, and with no baseline', () => {
    const scene = sceneOf([wallItem, floorItem], finish);
    for (const previousOpeningProducts of [previousOpeningProductsOf(scene), undefined]) {
      const result = run(room(), scene, [sliding(), shelf, sofa], { previousOpeningProducts });
      expect(codes(result, 'DOOR_SLIDE_CLEARANCE').map((i) => i.severity)).toEqual(['WARNING', 'WARNING']);
    }
  });

  it('blocks when the stored design had another product on that opening', () => {
    const result = run(room(), sceneOf([wallItem], finish), [sliding(), shelf], { previousOpeningProducts: new Map([['door', 'other']]) });
    expect(codes(result, 'DOOR_SLIDE_CLEARANCE')[0]).toMatchObject({ severity: 'BLOCK' });
  });

  it('leaves the free half, a rug, an item above the door and a hinged door alone', () => {
    const base = { previousOpeningProducts: new Map() };
    const far = at('far', 'sofa', 'FLOOR', 2.3, 0.05); // the unstacked half
    const rugItem = at('r', 'rug', 'FLOOR', 1.4, 0.05);
    const high = at('h', 'shelf', 'WALL', 1.4, 0.05, 2.2);
    expect(codes(run(room(), sceneOf([far, rugItem, high], finish), [sliding(), sofa, rug, shelf], base), 'DOOR_SLIDE_CLEARANCE')).toEqual([]);
    const hinged = sliding({ operation: 'SINGLE_LEAF', slideDepth: null, stackHint: null });
    expect(codes(run(room(), sceneOf([wallItem], finish), [hinged, shelf], base), 'DOOR_SLIDE_CLEARANCE')).toEqual([]);
  });
});

describe('effectiveDoorClearance (CV2-16d0c)', () => {
  const opening = { wallIndex: 0, offset: 1, width: 1.6, swing: 'INWARD_LEFT' };

  it('is today\'s arc without a spec or for a hinged single leaf', () => {
    const arc = doorSwingPolygon(polygon, opening);
    expect(effectiveDoorClearance(polygon, opening)).toEqual([arc]);
    expect(effectiveDoorClearance(polygon, opening, { operation: 'SINGLE_LEAF' })).toEqual([arc]);
    expect(effectiveDoorClearance(polygon, { ...opening, swing: 'NONE' })).toEqual([]);
    expect(effectiveDoorClearance(polygon, { ...opening, swing: 'OUTWARD_LEFT' })).toEqual([]);
  });

  it('sweeps two half-width arcs for a double leaf', () => {
    const [left, right] = effectiveDoorClearance(polygon, opening, { operation: 'DOUBLE_LEAF' });
    expect(left![0]).toEqual([1, 0]); // hinge at the left jamb
    expect(right![0]![0]).toBeCloseTo(2.6); // hinge at the right jamb
    const reach = (poly: number[][]) => Math.max(...poly.map(([x, z]) => Math.hypot(x! - poly[0]![0]!, z! - poly[0]![1]!)));
    expect(reach(left!)).toBeCloseTo(0.8);
    expect(reach(right!)).toBeCloseTo(0.8);
  });

  it('is a slide_depth-deep rectangle over the stack half for a sliding door, whichever way inward/outward points', () => {
    const slide = { operation: 'SLIDING' as const, slideDepth: 0.12 };
    expect(effectiveDoorClearance(polygon, opening, slide)).toEqual([[[1, 0], [1.8, 0], [1.8, 0.12], [1, 0.12]]]);
    for (const swing of ['INWARD_RIGHT', 'OUTWARD_RIGHT'])
      expect(effectiveDoorClearance(polygon, { ...opening, swing }, slide)[0]![0]).toEqual([1.8, 0]);
    // no side on the opening: the product's own, else the whole width; no depth: nothing
    expect(effectiveDoorClearance(polygon, { ...opening, swing: 'NONE' }, { ...slide, stackHint: 'RIGHT' })[0]![0]).toEqual([1.8, 0]);
    expect(effectiveDoorClearance(polygon, { ...opening, swing: 'NONE' }, slide)[0]![1]).toEqual([2.6, 0]);
    expect(effectiveDoorClearance(polygon, opening, { operation: 'SLIDING' })).toEqual([]);
  });
});

describe('openingLinePrice and productDimsOf (CV2-16d0c)', () => {
  it('prices by the piece: list price plus the variant difference, rounded to kuruş', () => {
    expect(openingLinePrice({ price: 4600 })).toEqual({ unitPrice: 4600, unit: 'PIECE' });
    expect(openingLinePrice({ price: 4600 }, { priceDelta: 250.005 }).unitPrice).toBe(4850.01);
    expect(openingLinePrice({ price: 100 }, null).unitPrice).toBe(100);
  });

  it('maps a product\'s opening spec and outer listing size into the dims, and nothing for other products', () => {
    const dims = productDimsOf({
      id: 'p',
      anchorType: 'WALL',
      width: 1.04,
      depth: 0.13,
      height: 2.17,
      opening: { openingType: 'DOOR', operation: 'SLIDING', sillHeight: 0, slideDepth: 0.1, stackHint: 'RIGHT' },
    });
    // CV2-16g1b-1a-i: a spec without the new columns reads null (as before) and is available unless the caller says otherwise.
    expect(dims.openingSpec).toEqual({ openingType: 'DOOR', operation: 'SLIDING', sillHeight: 0, slideDepth: 0.1, stackHint: 'RIGHT', clearWidth: null, clearHeight: null, slideMode: null, available: true, width: 1.04, height: 2.17 });
    expect(productDimsOf({ id: 'q', anchorType: 'FLOOR', width: 1, depth: 1, height: 1 }).openingSpec).toBeUndefined();
  });

  it('carries clearWidth, clearHeight, slideMode and the availability (CV2-16g1b-1a-i), identically for any caller of the shared mapper', () => {
    const base = { id: 'barn', anchorType: 'WALL' as const, width: 1, depth: 0.1, height: 2.2 };
    const opening = { openingType: 'DOOR' as const, operation: 'SLIDING' as const, sillHeight: 0, slideDepth: 0.1, stackHint: 'LEFT', clearWidth: 0.9, clearHeight: 2.1, slideMode: 'SURFACE' };
    expect(productDimsOf({ ...base, opening }).openingSpec).toMatchObject({ clearWidth: 0.9, clearHeight: 2.1, slideMode: 'SURFACE', stackHint: 'LEFT', available: true });
    expect(productDimsOf({ ...base, opening, available: false }).openingSpec).toMatchObject({ available: false });
    expect(productDimsOf({ ...base, opening, available: true }).openingSpec).toMatchObject({ available: true });
    for (const slideMode of ['POCKET', 'IN_FRAME'])
      expect(productDimsOf({ ...base, opening: { ...opening, slideMode } }).openingSpec?.slideMode).toBe(slideMode);
    // Only the three known modes pass; anything else reads as no mode.
    for (const slideMode of ['BARN', '', null, undefined])
      expect(productDimsOf({ ...base, opening: { ...opening, slideMode } }).openingSpec?.slideMode).toBeNull();
    // An item (no opening spec) gets no spec whatever its availability.
    expect(productDimsOf({ ...base, available: false }).openingSpec).toBeUndefined();
  });
});
