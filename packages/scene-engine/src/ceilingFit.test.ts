import { describe, expect, it } from 'vitest';
import { rectangularRoomPolygon, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import {
  dropOf,
  dropRange,
  FLUSH_SNAP,
  HEADROOM_BOTTOM,
  isHangingItem,
  itemYForDrop,
  keepHangingDrops,
  liftUnderCeiling,
  localCeilingOver,
  snapDrop,
  tallerThanRoom,
  type FitProduct,
} from './ceilingFit';
import { pinFixedItems } from './mountRules';
import { floorElevationAt } from './raisedAreas';
import { validateScene, type ProductDims } from './validation';
import { reprojectWallItems } from './wallReproject';

const room = (ceilingHeight: number, extra: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 4),
  ceilingHeight,
  openings: [
    { id: 'door', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 0.5, swing: 'INWARD_LEFT' },
  ],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  ...extra,
});

const products: Record<string, FitProduct & { anchorType: ProductDims['anchorType'] }> = {
  chandelier: { width: 0.6, depth: 0.6, height: 0.6, fixtureType: 'PENDANT', anchorType: 'CEILING' },
  spot: { width: 0.1, depth: 0.1, height: 0.06, fixtureType: 'SPOT', anchorType: 'CEILING' },
  wardrobe: { width: 1.2, depth: 0.6, height: 2.4, fixtureType: 'NONE', anchorType: 'FLOOR' },
  ac: { width: 0.8, depth: 0.2, height: 0.3, fixtureType: 'NONE', categorySlug: 'klima', anchorType: 'WALL' },
  table: { width: 1.6, depth: 0.9, height: 0.75, fixtureType: 'NONE', categorySlug: 'yemek-masasi', anchorType: 'FLOOR' },
};
const dims = new Map<string, ProductDims>(
  Object.entries(products).map(([id, p]) => [
    id,
    { productId: id, width: p.width, depth: p.depth, height: p.height, anchorType: p.anchorType, categorySlug: p.categorySlug },
  ]),
);

const item = (id: string, productId: string, position: PlacedItem['position'], extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position,
  rotationY: 0,
  anchor: products[productId]!.anchorType,
  origin: 'MANUAL',
  ...extra,
});

const scene = (items: PlacedItem[]): SceneDocument => ({
  schemaVersion: 1,
  roomId: 'r',
  items,
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
});

const size = (productId: string) => products[productId]!;
const y = (s: SceneDocument, id: string) => s.items.find((i) => i.id === id)!.position.y;

/** The engine part of the editor's `relevelForRoom`: re-attach -> keep drops -> pin -> floor relevel. */
function relevel(oldRoom: RoomDocument, newRoom: RoomDocument, original: SceneDocument): SceneDocument {
  const attached = reprojectWallItems(oldRoom, newRoom, original, dims);
  const kept = keepHangingDrops(oldRoom, newRoom, attached, products);
  const pinned = pinFixedItems(newRoom, kept, products);
  return {
    ...pinned,
    items: pinned.items.map((i) =>
      i.anchor === 'FLOOR' ? { ...i, position: { ...i.position, y: floorElevationAt(newRoom, i.position.x, i.position.z) } } : i,
    ),
  };
}

describe('localCeilingOver / dropOf / itemYForDrop', () => {
  it('samples the centre and the corners, so a dropped area under one corner counts', () => {
    const dropped = room(2.85, { ceilingAreas: [{ id: 'a', x: 2.2, z: 0, width: 1.8, depth: 4, elevation: 0.3 }] });
    const chandelier = item('c', 'chandelier', { x: 2, y: 1.95, z: 2 });
    expect(localCeilingOver(dropped, chandelier, size('chandelier'))).toBeCloseTo(2.55, 9);
    expect(localCeilingOver(room(2.85), chandelier, size('chandelier'))).toBeCloseTo(2.85, 9);
    expect(dropOf(room(2.85), chandelier, size('chandelier'))).toBeCloseTo(0.3, 9);
    expect(dropOf(dropped, chandelier, size('chandelier'))).toBeCloseTo(0, 9);
    expect(itemYForDrop(room(2.85), chandelier, size('chandelier'), 0.3)).toBeCloseTo(1.95, 9);
    expect(itemYForDrop(room(2.0), chandelier, size('chandelier'), 5)).toBe(0);
  });

  it('dropRange keeps the bottom at HANG_MIN_BOTTOM and clamps at 0 for a tall fixture (N3)', () => {
    const chandelier = item('c', 'chandelier', { x: 2, y: 1.95, z: 2 });
    expect(dropRange(room(2.85), chandelier, size('chandelier')).max).toBeCloseTo(2.85 - 0.6 - 1.0, 9);
    const raised = room(2.85, { raisedAreas: [{ id: 'p', x: 1, z: 1, width: 2, depth: 2, elevation: 0.4 }] });
    expect(dropRange(raised, chandelier, size('chandelier')).max).toBeCloseTo(2.85 - 0.6 - 1.4, 9);
    const tall = { ...size('chandelier'), height: 1.5 };
    expect(dropRange(room(2.0), chandelier, tall).max).toBe(0);
  });

  it('snapDrop clamps, rounds to 1 cm and snaps flush within 3 cm', () => {
    expect(snapDrop(0.123, 1)).toBeCloseTo(0.12, 9);
    expect(snapDrop(FLUSH_SNAP - 0.001, 1)).toBe(0);
    // 61-G: the snap uses the rounded value, so anything that reads "3 cm" goes flush.
    expect(snapDrop(0.03, 1)).toBe(0);
    expect(snapDrop(0.034, 1)).toBe(0);
    expect(snapDrop(0.036, 1)).toBeCloseTo(0.04, 9);
    expect(snapDrop(0.04, 1)).toBeCloseTo(0.04, 9);
    expect(snapDrop(0.034, 0.02)).toBe(0);
    expect(snapDrop(-1, 1)).toBe(0);
    expect(snapDrop(2, 0.555)).toBeCloseTo(0.55, 9);
    expect(snapDrop(Number.NaN, 1)).toBe(0);
  });

  it('only rod-hung ceiling items are hanging items', () => {
    expect(isHangingItem({ anchor: 'CEILING' }, products.chandelier!)).toBe(true);
    expect(isHangingItem({ anchor: 'CEILING' }, products.spot!)).toBe(false);
    expect(isHangingItem({ anchor: 'WALL' }, products.ac!)).toBe(false);
  });

  it('tallerThanRoom compares with the full ceiling height', () => {
    expect(tallerThanRoom(room(2.0), 2.4)).toBe(true);
    expect(tallerThanRoom(room(2.4), 2.4)).toBe(false);
  });
});

describe('keepHangingDrops (D1/D4, B2)', () => {
  const chandelier = item('c', 'chandelier', { x: 2, y: 1.95, z: 2 }); // 30 cm drop under 2.85

  it('keeps the drop when the ceiling goes up (200 -> 285)', () => {
    const low = item('c', 'chandelier', { x: 2, y: 1.1, z: 2 }); // 30 cm drop under 2.00
    const out = keepHangingDrops(room(2.0), room(2.85), scene([low]), products);
    expect(y(out, 'c')).toBeCloseTo(1.95, 9);
    expect(dropOf(room(2.85), out.items[0]!, size('chandelier'))).toBeCloseTo(0.3, 9);
  });

  it('keeps the drop when lowering leaves the bottom above 1.90 m', () => {
    const out = keepHangingDrops(room(2.85), room(2.8), scene([chandelier]), products);
    expect(dropOf(room(2.8), out.items[0]!, size('chandelier'))).toBeCloseTo(0.3, 9);
    expect(y(out, 'c')).toBeCloseTo(1.9, 9);
  });

  it('shortens the drop to keep the bottom at 1.90 m, then goes flush (285 -> 250, 285 -> 200)', () => {
    const mid = keepHangingDrops(room(2.85), room(2.6), scene([chandelier]), products);
    expect(y(mid, 'c')).toBeCloseTo(HEADROOM_BOTTOM, 9);
    expect(dropOf(room(2.6), mid.items[0]!, size('chandelier'))).toBeCloseTo(0.1, 9);
    const low = keepHangingDrops(room(2.85), room(2.0), scene([chandelier]), products);
    expect(y(low, 'c')).toBeCloseTo(1.4, 9); // flush, still under 1.90 m (validation warns)
    expect(dropOf(room(2.0), low.items[0]!, size('chandelier'))).toBeCloseTo(0, 9);
  });

  it('keeps a user-chosen bottom under 1.90 m instead of lifting it', () => {
    const chosen = item('c', 'chandelier', { x: 2, y: 1.7, z: 2 }); // drop 0.55 under 2.85
    const out = keepHangingDrops(room(2.85), room(2.5), scene([chosen]), products);
    expect(y(out, 'c')).toBeCloseTo(1.7, 9);
  });

  it('moves nothing when the local ceiling is unchanged (opening edits, refresh)', () => {
    const s = scene([chandelier]);
    expect(keepHangingDrops(room(2.85), room(2.85, { openings: [] }), s, products)).toBe(s);
    const elsewhere = room(2.85, { ceilingAreas: [{ id: 'a', x: 0, z: 0, width: 0.5, depth: 0.5, elevation: 0.3 }] });
    expect(keepHangingDrops(room(2.85), elsewhere, s, products)).toBe(s);
  });

  it('follows a dropped area under one corner (corner sampling)', () => {
    const dropped = room(2.85, { ceilingAreas: [{ id: 'a', x: 2.2, z: 0, width: 1.8, depth: 4, elevation: 0.3 }] });
    const out = keepHangingDrops(room(2.85), dropped, scene([chandelier]), products);
    // 2.55 local ceiling, 30 cm drop would put the bottom at 1.65 < 1.90: shortened to 1.90.
    expect(y(out, 'c')).toBeCloseTo(1.9, 9);
  });

  it('leaves flush fixtures and other anchors to pinFixedItems / reprojectWallItems', () => {
    const spot = item('s', 'spot', { x: 1, y: 2.79, z: 1 });
    const ac = item('a', 'ac', { x: 2, y: 2.4, z: 3.9 }, { wallIndex: 2 });
    const s = scene([spot, ac]);
    expect(keepHangingDrops(room(2.85), room(2.0), s, products)).toBe(s);
  });

  it('is identity on a second call with the same rooms', () => {
    const once = keepHangingDrops(room(2.85), room(2.0), scene([chandelier]), products);
    expect(keepHangingDrops(room(2.0), room(2.0), once, products)).toBe(once);
  });
});

describe('liftUnderCeiling (load, S5)', () => {
  it('only moves items poking through, flush, idempotent', () => {
    const through = item('c', 'chandelier', { x: 2, y: 1.95, z: 2 });
    const fine = item('d', 'chandelier', { x: 1, y: 1.0, z: 1 });
    const ac = item('a', 'ac', { x: 2, y: 2.4, z: 3.9 }, { wallIndex: 2 });
    const spot = item('s', 'spot', { x: 3, y: 2.79, z: 3 });
    const s = scene([through, fine, ac, spot]);
    const once = liftUnderCeiling(room(2.0), s, products);
    expect(y(once, 'c')).toBeCloseTo(1.4, 9);
    expect(y(once, 'd')).toBe(1.0);
    expect(y(once, 'a')).toBeCloseTo(1.7, 9);
    expect(y(once, 's')).toBe(2.79); // a flush fixture is pinFixedItems' job
    expect(liftUnderCeiling(room(2.0), once, products)).toBe(once);
    const untouched = scene([fine]);
    expect(liftUnderCeiling(room(2.0), untouched, products)).toBe(untouched);
  });
});

describe('285 -> 200 cm scenario (spec probe)', () => {
  const before = scene([
    item('chandelier', 'chandelier', { x: 2, y: 1.95, z: 2 }),
    item('wardrobe', 'wardrobe', { x: 3.3, y: 0, z: 2 }, { rotationY: -Math.PI / 2 }),
    item('ac', 'ac', { x: 2.5, y: 2.4, z: 3.9 }, { wallIndex: 2 }),
  ]);

  it('was clean at 285 cm', () => {
    const v = validateScene(room(2.85), before, dims, { skipWalkway: true });
    expect(v.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    expect(v.issues.map((i) => i.code)).not.toContain('OPENING_ABOVE_CEILING');
  });

  it('at 200 cm: chandelier shortened, AC lowered, the too-tall wardrobe blocks the design (61-H), the door warns', () => {
    const after = relevel(room(2.85), room(2.0), before);
    expect(y(after, 'chandelier')).toBeCloseTo(1.4, 6);
    expect(y(after, 'ac')).toBeCloseTo(1.7, 6);
    expect(y(after, 'wardrobe')).toBe(0);
    const v = validateScene(room(2.0), after, dims, { skipWalkway: true });
    expect(v.ok).toBe(false);
    const byCode = (code: string) => v.issues.filter((i) => i.code === code);
    expect(byCode('TOO_TALL_FOR_ROOM')).toEqual([
      expect.objectContaining({ severity: 'BLOCK', itemIds: ['wardrobe'], details: { heightCm: 240, ceilingCm: 200 } }),
    ]);
    expect(byCode('CEILING_ITEM_LOW')).toEqual([
      expect.objectContaining({ severity: 'WARNING', itemIds: ['chandelier'], details: { bottomCm: 140, minCm: 190 } }),
    ]);
    expect(byCode('OPENING_ABOVE_CEILING')).toEqual([
      expect.objectContaining({ severity: 'WARNING', itemIds: [], details: { count: 1, headCm: 210, ceilingCm: 200 } }),
    ]);
    expect(byCode('VERTICAL_BOUNDARY')).toEqual([]);
  });
});
