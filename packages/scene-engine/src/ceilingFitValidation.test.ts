/** Task 61 — the validator's room-height issues (TOO_TALL_FOR_ROOM split, headroom, openings above the ceiling). */
import { describe, expect, it } from 'vitest';
import { rectangularRoomPolygon, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { roomOpeningsAboveCeiling, validateScene, type ProductDims } from './validation';

const room = (ceilingHeight: number, extra: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 4),
  ceilingHeight,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  ...extra,
});

const products = new Map<string, ProductDims>([
  ['wardrobe', { productId: 'wardrobe', width: 1.2, depth: 0.6, height: 2.4, anchorType: 'FLOOR', carriesItems: true }],
  ['vase', { productId: 'vase', width: 0.2, depth: 0.2, height: 0.3, anchorType: 'SURFACE' }],
  ['panel', { productId: 'panel', width: 1, depth: 0.05, height: 2.2, anchorType: 'WALL' }],
  ['curtain', { productId: 'curtain', width: 1.4, depth: 0.05, height: 2.1, anchorType: 'WALL', categorySlug: 'perde' }],
  ['shortCurtain', { productId: 'shortCurtain', width: 1.4, depth: 0.05, height: 1.98, anchorType: 'WALL', categorySlug: 'perde' }],
  ['chandelier', { productId: 'chandelier', width: 0.6, depth: 0.6, height: 0.6, anchorType: 'CEILING', fixtureType: 'CHANDELIER' }],
  ['spot', { productId: 'spot', width: 0.1, depth: 0.1, height: 0.08, anchorType: 'CEILING', fixtureType: 'SPOT' }],
  ['ledPanel', { productId: 'ledPanel', width: 0.6, depth: 0.6, height: 0.05, anchorType: 'CEILING', fixtureType: 'PANEL' }],
  ['ledStrip', { productId: 'ledStrip', width: 1, depth: 0.02, height: 0.02, anchorType: 'CEILING', fixtureType: 'LED_STRIP' }],
  ['table', { productId: 'table', width: 1.6, depth: 0.9, height: 0.75, anchorType: 'FLOOR', categorySlug: 'yemek-masasi' }],
  ['rug', { productId: 'rug', width: 2, depth: 2, height: 0.01, anchorType: 'FLOOR', categorySlug: 'hali' }],
  ['cabinet', { productId: 'cabinet', width: 0.8, depth: 0.5, height: 1.8, anchorType: 'FLOOR' }],
]);

const item = (id: string, productId: string, position: PlacedItem['position'], extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position,
  rotationY: 0,
  anchor: products.get(productId)!.anchorType,
  origin: 'MANUAL',
  ...extra,
});

const scene = (items: PlacedItem[], extra: Partial<SceneDocument> = {}): SceneDocument => ({
  schemaVersion: 1,
  roomId: 'r',
  items,
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
  ...extra,
});

const check = (r: RoomDocument, items: PlacedItem[], extra: Partial<SceneDocument> = {}) =>
  validateScene(r, scene(items, extra), products, { skipWalkway: true });
const issuesOf = (r: ReturnType<typeof check>, code: string) => r.issues.filter((i) => i.code === code);

describe('TOO_TALL_FOR_ROOM vs VERTICAL_BOUNDARY (B1)', () => {
  it('a floor item taller than the room, on the floor, is a BLOCK with the TOO_TALL copy (61-H)', () => {
    const v = check(room(2.0), [item('w', 'wardrobe', { x: 2, y: 0, z: 2 })]);
    expect(v.ok).toBe(false);
    expect(issuesOf(v, 'TOO_TALL_FOR_ROOM')).toEqual([
      expect.objectContaining({ severity: 'BLOCK', itemIds: ['w'], details: { heightCm: 240, ceilingCm: 200 } }),
    ]);
    expect(issuesOf(v, 'VERTICAL_BOUNDARY')).toEqual([]);
  });

  it('stays a BLOCK when it only fails under a dropped area (fixable by moving)', () => {
    const dropped = room(2.85, { ceilingAreas: [{ id: 'a', x: 1, z: 1, width: 2, depth: 2, elevation: 0.55 }] });
    const v = check(dropped, [item('w', 'wardrobe', { x: 2, y: 0, z: 2 })]);
    expect(issuesOf(v, 'VERTICAL_BOUNDARY')).toEqual([
      expect.objectContaining({ severity: 'BLOCK', details: { reason: 'above-ceiling' } }),
    ]);
    expect(issuesOf(v, 'TOO_TALL_FOR_ROOM')).toEqual([]);
  });

  it('stays a BLOCK under a ceiling frame and on a raised area', () => {
    const raised = room(2.6, { raisedAreas: [{ id: 'p', x: 1, z: 1, width: 2, depth: 2, elevation: 0.3 }] });
    const v = check(raised, [item('w', 'wardrobe', { x: 2, y: 0.3, z: 2 })]);
    expect(issuesOf(v, 'VERTICAL_BOUNDARY')).toHaveLength(1);
    expect(v.ok).toBe(false);
  });

  it('stays a BLOCK when the too-tall item is not at its lowest y, or below the floor', () => {
    const lifted = check(room(2.0), [item('w', 'wardrobe', { x: 2, y: 0.1, z: 2 })]);
    expect(issuesOf(lifted, 'VERTICAL_BOUNDARY')).toHaveLength(1);
    const sunk = check(room(2.0), [item('w', 'wardrobe', { x: 2, y: -0.1, z: 2 })]);
    expect(issuesOf(sunk, 'VERTICAL_BOUNDARY')).toEqual([expect.objectContaining({ details: { reason: 'below-floor' } })]);
    expect(issuesOf(sunk, 'TOO_TALL_FOR_ROOM')).toEqual([]);
  });

  it('a wall item taller than the room at y = 0 is a BLOCK (61-H)', () => {
    const v = check(room(2.0), [item('p', 'panel', { x: 2, y: 0, z: 3.975 }, { wallIndex: 2 })]);
    expect(issuesOf(v, 'TOO_TALL_FOR_ROOM')).toEqual([expect.objectContaining({ severity: 'BLOCK' })]);
    expect(v.ok).toBe(false);
  });

  it('a SURFACE guest on a too-tall host inherits the TOO_TALL copy; on a fitting host it stays a BLOCK', () => {
    const host = item('w', 'wardrobe', { x: 2, y: 0, z: 2 });
    const guest = item('g', 'vase', { x: 2, y: 2.4, z: 2 }, { parentItemId: 'w' });
    const v = check(room(2.0), [guest, host]);
    expect(issuesOf(v, 'TOO_TALL_FOR_ROOM').map((i) => i.itemIds[0]).sort()).toEqual(['g', 'w']);
    expect(issuesOf(v, 'VERTICAL_BOUNDARY')).toEqual([]);
    const fitting = check(room(2.5), [{ ...guest }, host]);
    expect(issuesOf(fitting, 'VERTICAL_BOUNDARY').map((i) => i.itemIds)).toEqual([['g']]);
  });

  it('a curtain taller than the room hangs to the floor and blocks (Part E, 61-H)', () => {
    const rail = { id: 'r', wallIndex: 2, offset: 1, length: 2, height: 1.96, mount: 'CEILING' as const };
    const curtain = item('c', 'curtain', { x: 2, y: 0, z: 4 - 0.22 }, { wallIndex: 2 });
    const v = check(room(2.0), [curtain], { curtainRails: [rail] });
    expect(issuesOf(v, 'TOO_TALL_FOR_ROOM').map((i) => i.itemIds)).toEqual([['c']]);
    expect(v.ok).toBe(false);
    // Longer than its rod (1.96 m) but shorter than the room: it rests on the floor with no vertical issue.
    const short = check(room(2.0), [item('s', 'shortCurtain', { x: 2, y: 0, z: 4 - 0.22 }, { wallIndex: 2 })], {
      curtainRails: [rail],
    });
    expect(issuesOf(short, 'TOO_TALL_FOR_ROOM')).toEqual([]);
    expect(issuesOf(short, 'VERTICAL_BOUNDARY')).toEqual([]);
  });
});

describe('CEILING_ITEM_LOW / CEILING_ITEM_CLASH', () => {
  it('warns about a low pendant over walkable floor, not over a table or with enough headroom', () => {
    const low = item('c', 'chandelier', { x: 2, y: 1.4, z: 2 });
    expect(issuesOf(check(room(2.0), [low]), 'CEILING_ITEM_LOW')).toEqual([
      expect.objectContaining({ severity: 'WARNING', itemIds: ['c'], details: { bottomCm: 140, minCm: 190 } }),
    ]);
    // A rug does not count as furniture.
    expect(issuesOf(check(room(2.0), [low, item('r', 'rug', { x: 2, y: 0, z: 2 })]), 'CEILING_ITEM_LOW')).toHaveLength(1);
    const overTable = check(room(2.0), [low, item('t', 'table', { x: 2, y: 0, z: 2 })]);
    expect(issuesOf(overTable, 'CEILING_ITEM_LOW')).toEqual([]);
    expect(issuesOf(overTable, 'CEILING_ITEM_CLASH')).toEqual([]);
    expect(issuesOf(check(room(2.85), [item('c', 'chandelier', { x: 2, y: 1.95, z: 2 })]), 'CEILING_ITEM_LOW')).toEqual([]);
  });

  it('measures headroom from a raised floor', () => {
    const raised = room(2.85, { raisedAreas: [{ id: 'p', x: 1, z: 1, width: 2, depth: 2, elevation: 0.3 }] });
    expect(issuesOf(check(raised, [item('c', 'chandelier', { x: 2, y: 2.0, z: 2 })]), 'CEILING_ITEM_LOW')).toHaveLength(1);
  });

  it('flags a pendant reaching into the furniture below it', () => {
    const v = check(room(2.85), [
      item('c', 'chandelier', { x: 2, y: 1.5, z: 2 }),
      item('k', 'cabinet', { x: 2, y: 0, z: 2 }),
    ]);
    expect(issuesOf(v, 'CEILING_ITEM_CLASH')).toEqual([
      expect.objectContaining({ severity: 'WARNING', itemIds: ['c', 'k'] }),
    ]);
    expect(v.ok).toBe(true);
  });
});

describe('flush fixtures get no headroom warning (review C2)', () => {
  // 1.85 m ceiling under a 15 cm frame of a 2.00 m room: a flush fixture there sits below HEADROOM_BOTTOM.
  const framed = room(2.0, { ceilingFrame: { width: 0.6, elevation: 0.15 } });
  const flush = (id: string, productId: string, x: number, z: number, ceiling: number) =>
    item(id, productId, { x, y: ceiling - products.get(productId)!.height, z });

  it('spots, panels and LED strips under a ceiling frame', () => {
    const items = [flush('s', 'spot', 0.3, 2, 1.85), flush('p', 'ledPanel', 0.35, 1, 1.85), flush('l', 'ledStrip', 2, 0.3, 1.85)];
    const v = check(framed, items);
    expect(issuesOf(v, 'CEILING_ITEM_LOW')).toEqual([]);
    expect(issuesOf(v, 'CEILING_ITEM_CLASH')).toEqual([]);
    // A chandelier at the same height still gets the warning.
    const chandelier = check(framed, [item('c', 'chandelier', { x: 0.35, y: 1.2, z: 2 })]);
    expect(issuesOf(chandelier, 'CEILING_ITEM_LOW')).toHaveLength(1);
  });

  it('spots and panels over a podium (raised area), and over a tall cabinet', () => {
    const podium = room(2.2, { raisedAreas: [{ id: 'p', x: 1, z: 1, width: 2, depth: 2, elevation: 0.4 }] });
    const items = [flush('s', 'spot', 2, 2, 2.2), flush('p', 'ledPanel', 1.6, 1.6, 2.2)];
    const v = check(podium, items);
    expect(issuesOf(v, 'CEILING_ITEM_LOW')).toEqual([]);
    const overCabinet = check(room(2.0), [flush('s', 'spot', 2, 2, 2.0), item('k', 'cabinet', { x: 2, y: 0, z: 2 })]);
    expect(issuesOf(overCabinet, 'CEILING_ITEM_CLASH')).toEqual([]);
    // Same podium, a chandelier hanging to 1.80 m above the raised floor: still warned.
    expect(issuesOf(check(podium, [item('c', 'chandelier', { x: 2, y: 2.2 - 0.6 - 0.2, z: 2 })]), 'CEILING_ITEM_LOW')).toHaveLength(1);
  });

  it('a ceiling item without a fixture type counts as rod-hung (the pre-61 default)', () => {
    const plain = new Map(products);
    plain.set('plain', { productId: 'plain', width: 0.6, depth: 0.6, height: 0.6, anchorType: 'CEILING' });
    const v = validateScene(room(2.0), scene([item('c', 'chandelier', { x: 2, y: 1.4, z: 2 }, { productId: 'plain' })]), plain, { skipWalkway: true });
    expect(issuesOf(v, 'CEILING_ITEM_LOW')).toHaveLength(1);
  });
});

describe('OPENING_ABOVE_CEILING (S3/N2)', () => {
  const door = { id: 'd', wallIndex: 0, type: 'DOOR' as const, width: 0.9, height: 2.1, sillHeight: 0, offset: 0.5, swing: 'INWARD_LEFT' as const };
  const window = { id: 'w', wallIndex: 1, type: 'WINDOW' as const, width: 1.2, height: 1.4, sillHeight: 0.9, offset: 1, swing: 'NONE' as const };

  it('one aggregated room-level warning for every opening above the ceiling', () => {
    const v = check(room(2.0, { openings: [door, window, { ...door, id: 'd2', wallIndex: 3 }] }), []);
    expect(issuesOf(v, 'OPENING_ABOVE_CEILING')).toEqual([
      expect.objectContaining({ severity: 'WARNING', itemIds: [], details: { count: 3, headCm: 230, ceilingCm: 200 } }),
    ]);
    expect(v.ok).toBe(true);
  });

  it('roomOpeningsAboveCeiling lists exactly the openings the warning counts (task 59 panel entries)', () => {
    const r = room(2.0, { openings: [door, window, { ...door, id: 'd2', wallIndex: 3 }] });
    expect(roomOpeningsAboveCeiling(r).map((o) => o.id)).toEqual(['d', 'w', 'd2']);
    expect(roomOpeningsAboveCeiling(room(2.35, { openings: [door, window] })).map((o) => o.id)).toEqual([]);
    expect(roomOpeningsAboveCeiling(room(2.2, { openings: [door, window] })).map((o) => o.id)).toEqual(['w']);
  });

  it('none for fitting openings, and a ceiling frame does not flag them', () => {
    expect(issuesOf(check(room(2.85, { openings: [door, window] }), []), 'OPENING_ABOVE_CEILING')).toEqual([]);
    const framed = room(2.4, { openings: [door, window], ceilingFrame: { width: 0.6, elevation: 0.3 } });
    expect(issuesOf(check(framed, []), 'OPENING_ABOVE_CEILING')).toEqual([]);
  });
});
