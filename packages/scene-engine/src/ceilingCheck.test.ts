/** Task 61-H — the room-save ceiling check (load pipeline + the validator's vertical predicate). */
import { describe, expect, it } from 'vitest';
import { rectangularRoomPolygon, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import {
  capturedOverflows,
  ceilingOverflows,
  newCeilingOffenders,
  openingsAboveCeiling,
  resupportGuests,
  settleFloorItems,
} from './ceilingCheck';
import { validateScene, type ProductDims } from './validation';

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

const dims = new Map<string, ProductDims>([
  ['wardrobe', { productId: 'wardrobe', width: 1.2, depth: 0.6, height: 2.4, anchorType: 'FLOOR', carriesItems: true }],
  ['tall', { productId: 'tall', width: 1.2, depth: 0.6, height: 2.1, anchorType: 'FLOOR' }],
  ['cabinet', { productId: 'cabinet', width: 0.8, depth: 0.5, height: 1.8, anchorType: 'FLOOR', carriesItems: true }],
  ['vase', { productId: 'vase', width: 0.2, depth: 0.2, height: 0.3, anchorType: 'SURFACE' }],
  ['shelf', { productId: 'shelf', width: 0.8, depth: 0.25, height: 0.3, anchorType: 'WALL', carriesItems: true }],
  ['painting', { productId: 'painting', width: 0.8, depth: 0.04, height: 0.3, anchorType: 'WALL', categorySlug: 'tablo' }],
  ['panel', { productId: 'panel', width: 1, depth: 0.05, height: 2.2, anchorType: 'WALL' }],
  ['curtain', { productId: 'curtain', width: 1.4, depth: 0.05, height: 2.1, anchorType: 'WALL', categorySlug: 'perde' }],
  ['shortCurtain', { productId: 'shortCurtain', width: 1.4, depth: 0.05, height: 1.98, anchorType: 'WALL', categorySlug: 'perde' }],
  ['chandelier', { productId: 'chandelier', width: 0.6, depth: 0.6, height: 0.6, anchorType: 'CEILING', fixtureType: 'CHANDELIER' }],
  ['spot', { productId: 'spot', width: 0.1, depth: 0.1, height: 0.08, anchorType: 'CEILING', fixtureType: 'SPOT' }],
]);

const item = (id: string, productId: string, position: PlacedItem['position'], extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position,
  rotationY: 0,
  anchor: dims.get(productId)!.anchorType,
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
  openings: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
  ...extra,
});

const keys = (m: Map<string, number>) => [...m.keys()].sort();
/** The validator's above-ceiling items on the same (already adapted) scene. */
const aboveIssues = (r: RoomDocument, s: SceneDocument) =>
  validateScene(r, s, dims, { skipWalkway: true })
    .issues.filter(
      (i) => i.code === 'TOO_TALL_FOR_ROOM' || (i.code === 'VERTICAL_BOUNDARY' && i.details?.reason === 'above-ceiling'),
    )
    .flatMap((i) => i.itemIds)
    .sort();

describe('ceilingOverflows', () => {
  it('floor items: on the floor, on a raised-area podium, under a dropped area', () => {
    expect(ceilingOverflows(room(2.0), scene([item('w', 'wardrobe', { x: 2, y: 0, z: 2 })]), dims).get('w')).toBeCloseTo(0.4, 6);
    const podium = room(2.3, { raisedAreas: [{ id: 'p', x: 1, z: 1, width: 2, depth: 2, elevation: 0.3 }] });
    expect(ceilingOverflows(podium, scene([item('t', 'tall', { x: 2, y: 0.3, z: 2 })]), dims).get('t')).toBeCloseTo(0.1, 6);
    const dropped = room(2.3, { ceilingAreas: [{ id: 'a', x: 1, z: 1, width: 2, depth: 2, elevation: 0.55 }] });
    expect(ceilingOverflows(dropped, scene([item('c', 'cabinet', { x: 2, y: 0, z: 2 })]), dims).get('c')).toBeCloseTo(0.05, 6);
  });

  it('wall and ceiling items are lifted under the ceiling first; only what still pokes out counts', () => {
    const s = scene([
      item('p', 'painting', { x: 1, y: 2.4, z: 3.98 }, { wallIndex: 2 }),
      item('big', 'panel', { x: 3, y: 0.3, z: 3.975 }, { wallIndex: 2 }),
      item('c', 'chandelier', { x: 2, y: 2.0, z: 2 }),
      item('s', 'spot', { x: 1, y: 2.77, z: 1 }),
    ]);
    const m = ceilingOverflows(room(2.0), s, dims);
    expect(keys(m)).toEqual(['big']);
    expect(m.get('big')).toBeCloseTo(0.2, 6);
  });

  it('curtains: taller than the room overflows, longer than the rod but shorter than the room does not', () => {
    const rail = { id: 'r', wallIndex: 2, offset: 1, length: 2, height: 1.96, mount: 'CEILING' as const };
    const s = scene(
      [item('c', 'curtain', { x: 2, y: 0, z: 4 - 0.22 }, { wallIndex: 2 }), item('s', 'shortCurtain', { x: 2, y: 0, z: 4 - 0.22 }, { wallIndex: 2 })],
      { curtainRails: [rail] },
    );
    expect(keys(ceilingOverflows(room(2.0), s, dims))).toEqual(['c']);
  });

  it('guests: on a floor host, and on a wall shelf that is lowered (re-supported like the load)', () => {
    const onFloor = scene([item('c', 'cabinet', { x: 2, y: 0, z: 2 }), item('v', 'vase', { x: 2, y: 1.8, z: 2 }, { parentItemId: 'c' })]);
    expect(ceilingOverflows(room(2.0), onFloor, dims).get('v')).toBeCloseTo(0.1, 6);
    const shelf = item('sh', 'shelf', { x: 2, y: 1.9, z: 4 - 0.125 }, { wallIndex: 2 });
    const vase = item('v', 'vase', { x: 2, y: 2.2, z: 4 - 0.125 }, { parentItemId: 'sh' });
    const s = scene([shelf, vase]);
    // 2.40: the shelf fits (top 2.20), the vase on it does not (top 2.50).
    expect(ceilingOverflows(room(2.4), s, dims).get('v')).toBeCloseTo(0.1, 6);
    // 2.00: the shelf is lifted down to 1.70, the vase follows it to 2.00 and still pokes out 0.30.
    const m = ceilingOverflows(room(2.0), s, dims);
    expect(keys(m)).toEqual(['v']);
    expect(m.get('v')).toBeCloseTo(0.3, 6);
  });

  it('agrees with the validator on the adapted scene (one predicate)', () => {
    const s = scene([
      item('w', 'wardrobe', { x: 1, y: 0, z: 1 }),
      item('big', 'panel', { x: 3, y: 0.3, z: 3.975 }, { wallIndex: 2 }),
      item('c', 'cabinet', { x: 3, y: 0, z: 1.5 }),
      item('v', 'vase', { x: 3, y: 1.8, z: 1.5 }, { parentItemId: 'c' }),
    ]);
    const r = room(2.0);
    const lifted = scene(s.items.map((i) => (i.id === 'big' ? { ...i, position: { ...i.position, y: 0 } } : i)));
    expect(keys(ceilingOverflows(r, s, dims))).toEqual(aboveIssues(r, lifted));
  });
});

describe('resupportGuests', () => {
  it('puts a guest back on its host top and leaves a fitting one alone', () => {
    const s = scene([item('c', 'cabinet', { x: 2, y: 0, z: 2 }), item('v', 'vase', { x: 2, y: 1.5, z: 2 }, { parentItemId: 'c' })]);
    expect(resupportGuests(room(2.85), s, dims).items[1]!.position.y).toBeCloseTo(1.8, 6);
    const fitting = scene([s.items[0]!, { ...s.items[1]!, position: { x: 2, y: 1.8, z: 2 } }]);
    expect(resupportGuests(room(2.85), fitting, dims)).toBe(fitting);
  });
});

describe('newCeilingOffenders', () => {
  const s = scene([item('w', 'wardrobe', { x: 2, y: 0, z: 2 }), item('t', 'tall', { x: 1, y: 0, z: 1 })]);
  it('new: lowering puts an item above the ceiling', () => {
    expect(newCeilingOffenders(room(2.85), room(2.0), s, dims).items.sort()).toEqual(['t', 'w']);
    expect(newCeilingOffenders(room(2.85), room(2.2), s, dims).items).toEqual(['w']);
  });
  it('worse: a legacy offender lowered further; improved: raised but still above is not new', () => {
    expect(newCeilingOffenders(room(2.2), room(2.0), s, dims).items.sort()).toEqual(['t', 'w']);
    expect(newCeilingOffenders(room(2.0), room(2.2), s, dims).items).toEqual([]);
    expect(newCeilingOffenders(room(2.2), room(2.2, { name: 'x' } as Partial<RoomDocument>), s, dims).items).toEqual([]);
  });
  it('captured objects (owner Q2): visible ones count, hidden ones in this design do not', () => {
    const scanned = (c: number) =>
      room(c, {
        capturedObjects: [
          { id: 'cap', category: 'storage', userCorrected: false, position: { x: 2, y: 0, z: 2 }, width: 0.8, depth: 0.5, height: 2.3, rotationY: 0, visible: true },
        ] as RoomDocument['capturedObjects'],
      });
    expect(newCeilingOffenders(scanned(2.85), scanned(2.0), scene([]), dims).captured).toEqual(['cap']);
    expect(keys(capturedOverflows(scanned(2.0), scene([])))).toEqual(['cap']);
    const hidden = scene([], { capturedEdits: [{ capturedId: 'cap', hidden: true }] });
    expect(newCeilingOffenders(scanned(2.85), scanned(2.0), hidden, dims).captured).toEqual([]);
  });
});

describe('openingsAboveCeiling', () => {
  const door = { id: 'd', type: 'DOOR' as const, wallIndex: 0, offset: 1, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' as const };
  it('new, worse, unchanged legacy, raised', () => {
    expect(openingsAboveCeiling(room(2.85, { openings: [door] }), room(2.0, { openings: [door] })).map((o) => o.id)).toEqual(['d']);
    const tall = { ...door, height: 2.3 };
    expect(openingsAboveCeiling(room(2.2, { openings: [tall] }), room(2.2, { openings: [tall] }))).toEqual([]);
    expect(openingsAboveCeiling(room(2.2, { openings: [tall] }), room(2.25, { openings: [tall] }))).toEqual([]);
    expect(openingsAboveCeiling(room(2.2, { openings: [tall] }), room(2.1, { openings: [tall] })).map((o) => o.id)).toEqual(['d']);
    // An openings-tab edit making the door taller than the ceiling.
    expect(openingsAboveCeiling(room(2.2, { openings: [door] }), room(2.2, { openings: [tall] })).map((o) => o.id)).toEqual(['d']);
  });
  it('matches a re-ided opening by its geometry; an unmatched new one counts from 0', () => {
    const tall = { ...door, height: 2.3 };
    expect(openingsAboveCeiling(room(2.2, { openings: [tall] }), room(2.2, { openings: [{ ...tall, id: 'fresh' }] }))).toEqual([]);
    const moved = { ...tall, id: 'fresh', offset: 2 };
    expect(openingsAboveCeiling(room(2.2, { openings: [tall] }), room(2.2, { openings: [moved] })).map((o) => o.id)).toEqual(['fresh']);
  });
  it('ignores ceiling frames and dropped areas (stated exception)', () => {
    const framed = room(2.85, { openings: [door], ceilingFrame: { width: 0.3, elevation: 0.8 } });
    expect(openingsAboveCeiling(room(2.85, { openings: [door] }), framed)).toEqual([]);
  });
});

describe('floor items settle on their local floor (61-H review 3)', () => {
  const podium = { id: 'p', x: 1, z: 1, width: 2, depth: 2, elevation: 0.3 };
  const s = scene([item('t', 'tall', { x: 2, y: 0.3, z: 2 })]);
  it('settleFloorItems puts a floor item on the floor under it', () => {
    expect(settleFloorItems(room(2.85), s).items[0]!.position.y).toBe(0);
    expect(settleFloorItems(room(2.85, { raisedAreas: [podium] }), s)).toBe(s);
  });
  it('removing a podium and lowering the ceiling in one edit: judged on the floor, not at the stored podium height', () => {
    const before = room(2.85, { raisedAreas: [podium] });
    const after = room(2.2);
    expect(ceilingOverflows(after, s, dims).size).toBe(0);
    expect(newCeilingOffenders(before, after, s, dims).items).toEqual([]);
    // Lower still (2.0): the 2.10 m item pokes out on the floor too.
    expect(newCeilingOffenders(before, room(2.0), s, dims).items).toEqual(['t']);
  });
});
