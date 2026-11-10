import { describe, expect, it } from 'vitest';
import {
  type CurtainRail,
  emptyScene,
  rectangularRoomPolygon,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import { previousAnchorsOf } from './anchors';
import { CURTAIN_RAIL_STANDOFF, railAt, railForWindow } from './curtainRails';
import { reconcileOpeningBindings } from './openingBindings';
import { wallsOf } from './polygon';
import { type ProductDims, validateScene } from './validation';

// 4 x 3 room; wall 0 runs along z = 0 from x = 0 to 4.
const window1 = { id: 'w', wallIndex: 0, type: 'WINDOW' as const, width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.4, swing: 'NONE' as const };
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7,
  openings: [window1],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const withWindow = (patch: Partial<typeof window1>, base = room): RoomDocument => ({
  ...base,
  openings: base.openings.map((o) => (o.id === 'w' ? { ...o, ...patch } : o)),
});
const wall = wallsOf(room.floorPolygon)[0]!;
const rail: CurtainRail = railForWindow(window1, wall, room, 'r'); // 1.25 .. 2.75
const products = new Map<string, ProductDims>([
  ['curtain', { productId: 'curtain', width: 1.4, depth: 0.1, height: 2.1, anchorType: 'WALL', categorySlug: 'perde' }],
  ['chair', { productId: 'chair', width: 0.5, depth: 0.5, height: 0.9, anchorType: 'FLOOR', categorySlug: 'sandalye' }],
]);
const curtainAt = (id: string, x: number): SceneDocument['items'][number] => ({
  id,
  productId: 'curtain',
  variantId: null,
  assetVersion: 1,
  position: { x, y: 0.15, z: CURTAIN_RAIL_STANDOFF },
  rotationY: 0,
  anchor: 'WALL',
  wallIndex: 0,
  origin: 'MANUAL',
});
const scene = (over: Partial<SceneDocument> = {}): SceneDocument => ({
  ...emptyScene('room'),
  curtainRails: [rail],
  items: [curtainAt('c', 2)],
  ...over,
});
const onRailBlocks = (r: RoomDocument, s: SceneDocument, previous?: SceneDocument) =>
  validateScene(r, s, products, {
    skipWalkway: true,
    ...(previous ? { previousAnchors: previousAnchorsOf(previous) } : {}),
  }).issues.filter((i) => i.code === 'CURTAIN_NOT_ON_RAIL' && i.severity === 'BLOCK');
const alongOf = (s: SceneDocument, id: string) => s.items.find((i) => i.id === id)!.position.x;

describe('reconcileOpeningBindings (CV2-16d0b)', () => {
  it('returns the very same scene when nothing changes', () => {
    const s = scene();
    const out = reconcileOpeningBindings(room, room, s, products);
    expect(out.scene).toBe(s);
    expect(out.notes).toEqual([]);
    // an unrelated change (the sill) does not touch rails either
    expect(reconcileOpeningBindings(room, withWindow({ sillHeight: 1 }), s, products).scene).toBe(s);
  });

  it('moves the rail and its curtain with the window', () => {
    const next = withWindow({ offset: 2 }); // centre 1.4+0.6=2.0 -> 2.6: +0.6
    const out = reconcileOpeningBindings(room, next, scene(), products);
    const r = out.scene.curtainRails![0]!;
    expect(r.offset).toBeCloseTo(1.85);
    expect(r.length).toBeCloseTo(1.5);
    expect(alongOf(out.scene, 'c')).toBeCloseTo(2.6);
    expect(railAt(out.scene.curtainRails, 0, alongOf(out.scene, 'c'))).not.toBeNull();
    expect(onRailBlocks(next, out.scene)).toEqual([]);
    expect(out.notes).toEqual(
      expect.arrayContaining([
        { code: 'RAIL_FOLLOWED_WINDOW', railId: 'r', openingId: 'w' },
        { code: 'CURTAIN_FOLLOWED_RAIL', railId: 'r', itemId: 'c' },
      ]),
    );
  });

  it('keeps every curtain on its rail when the window narrows (the review blocker)', () => {
    // Without the reconcile the old rail is still 1.5 m but the user-visible bug is the opposite: window 0.5 wide, rail follows.
    const next = withWindow({ width: 0.5, offset: 2.0 }); // centre 2.25
    const s = scene({ items: [curtainAt('c', 2.6), curtainAt('d', 1.4)] });
    const out = reconcileOpeningBindings(room, next, s, products);
    const r = out.scene.curtainRails![0]!;
    expect(r.length).toBeCloseTo(0.8); // 1.5 - 0.7
    for (const id of ['c', 'd']) {
      const a = alongOf(out.scene, id);
      expect(a).toBeGreaterThanOrEqual(r.offset - 1e-9);
      expect(a).toBeLessThanOrEqual(r.offset + r.length + 1e-9);
    }
    expect(onRailBlocks(next, out.scene)).toEqual([]);
  });

  it('keeps a curtain wider than the new rail centred on it, with no CURTAIN_NOT_ON_RAIL', () => {
    const next = withWindow({ width: 0.4, offset: 1.8 }); // rail 0.7 m, curtain 1.4 m
    const out = reconcileOpeningBindings(room, next, scene(), products);
    const r = out.scene.curtainRails![0]!;
    expect(r.length).toBeCloseTo(0.7);
    expect(alongOf(out.scene, 'c')).toBeCloseTo(r.offset + r.length / 2);
    expect(onRailBlocks(next, out.scene)).toEqual([]);
  });

  it('a user-lengthened rail keeps its extra when the window grows or shrinks', () => {
    const long: CurtainRail = { ...rail, offset: 0.75, length: 2.5 }; // 1 m longer than the default
    const out = reconcileOpeningBindings(room, withWindow({ width: 1.6, offset: 1.2 }), scene({ curtainRails: [long] }), products);
    expect(out.scene.curtainRails![0]!.length).toBeCloseTo(2.9);
    expect(out.scene.curtainRails![0]!.offset).toBeCloseTo(0.55); // centre unchanged (2.0)
  });

  it('clamps a rail to the wall ends', () => {
    const out = reconcileOpeningBindings(room, withWindow({ offset: 2.9, width: 1.1 }), scene(), products);
    const r = out.scene.curtainRails![0]!;
    expect(r.offset).toBeGreaterThanOrEqual(0);
    expect(r.offset + r.length).toBeLessThanOrEqual(wall.length + 1e-9);
    expect(onRailBlocks(withWindow({ offset: 2.9, width: 1.1 }), out.scene)).toEqual([]);
  });

  it('re-hangs the curtain under a rail whose window got taller', () => {
    const next = withWindow({ sillHeight: 1.2, offset: 1.5 });
    const out = reconcileOpeningBindings(room, next, scene(), products);
    const r = out.scene.curtainRails![0]!;
    expect(r.height).toBeGreaterThan(rail.height);
    expect(out.scene.items[0]!.position.y).toBeCloseTo(Math.max(0, r.height - 2.1));
  });

  it('a deleted window leaves its rail and curtain exactly where they are, and prunes its finish', () => {
    const s = scene({ openings: [{ openingId: 'w', productId: '00000000-0000-4000-8000-0000000000d1' }, { openingId: 'x', color: 'white' }] });
    const next: RoomDocument = { ...room, openings: [] };
    const out = reconcileOpeningBindings(room, next, s, products);
    expect(out.scene.curtainRails).toBe(s.curtainRails);
    expect(out.scene.items).toBe(s.items);
    // 'x' was never an opening of the old room (a draft, a stale read): it stays; only the really deleted 'w' goes
    expect(out.scene.openings).toEqual([{ openingId: 'x', color: 'white' }]);
    expect(out.notes.filter((n) => n.code === 'FINISH_PRUNED')).toEqual([{ code: 'FINISH_PRUNED', openingId: 'w' }]);
    expect(onRailBlocks(next, out.scene)).toEqual([]);
  });

  it('keeps a finish whose id survives a wall change, and leaves the rail alone', () => {
    const s = scene({ openings: [{ openingId: 'w', color: 'white' }] });
    const next = withWindow({ wallIndex: 1, offset: 0.5 });
    const out = reconcileOpeningBindings(room, next, s, products);
    expect(out.scene).toBe(s);
  });

  it('leaves the rail alone when the opening stops being a window (type change)', () => {
    const s = scene();
    const out = reconcileOpeningBindings(room, withWindow({ type: 'DOOR' as never, offset: 0.2 }), s, products);
    expect(out.scene).toBe(s);
  });

  it('with no pre-edit room (load, stale room) it prunes nothing and never moves a rail', () => {
    const s = scene({ openings: [{ openingId: 'gone', color: 'white' }] });
    const out = reconcileOpeningBindings(null, withWindow({ offset: 2 }), s, products);
    expect(out.scene).toBe(s);
  });

  it('keeps a finish keyed by a draft id that the old room never had (the server mints a new id on confirm)', () => {
    const s = scene({ openings: [{ openingId: 'draft-1', color: 'white' }, { openingId: 'w', color: 'oak' }] });
    const next = withWindow({ offset: 2 });
    const out = reconcileOpeningBindings(room, next, s, products);
    expect(out.scene.openings).toBe(s.openings);
  });

  it('recomputes the rail height when only the window sill or height changes', () => {
    const next = withWindow({ sillHeight: 1.3 }); // head 2.5
    const out = reconcileOpeningBindings(room, next, scene(), products);
    const r = out.scene.curtainRails![0]!;
    expect(r.offset).toBe(rail.offset);
    expect(r.height).toBeGreaterThan(rail.height);
    expect(out.scene.items[0]!.position.y).toBeCloseTo(Math.max(0, r.height - 2.1));
    // a change that leaves the height as it was moves nothing
    const s = scene();
    expect(reconcileOpeningBindings(room, withWindow({ sillHeight: 0.8 }), s, products).scene).toBe(s);
  });

  it('moves only the rail of the window that changed (two windows on one wall)', () => {
    const second = { ...window1, id: 'w2', offset: 2.9, width: 0.8 };
    const two: RoomDocument = { ...room, openings: [window1, second] };
    const other = railForWindow(second, wall, two, 'r2', 'WALL', [rail]);
    const s = scene({ curtainRails: [rail, other], items: [curtainAt('c', 2), curtainAt('c2', 3.3)] });
    const next: RoomDocument = { ...two, openings: [window1, { ...second, offset: 3.0 }] };
    const out = reconcileOpeningBindings(two, next, s, products);
    expect(out.scene.curtainRails![0]).toBe(rail);
    expect(out.scene.curtainRails![1]!.offset).toBeCloseTo(other.offset + 0.1);
    expect(alongOf(out.scene, 'c')).toBe(2);
    expect(onRailBlocks(next, out.scene)).toEqual([]);
  });

  it('trims a moved rail short of its neighbour instead of overlapping it', () => {
    const second = { ...window1, id: 'w2', offset: 2.9, width: 0.8 };
    const two: RoomDocument = { ...room, openings: [window1, second] };
    const other = railForWindow(second, wall, two, 'r2', 'WALL', [rail]);
    // window 1 grows to the right: its rail (1.25..2.75) would run into r2 (starts 2.75..)
    const next: RoomDocument = { ...two, openings: [{ ...window1, width: 1.5 }, second] };
    const out = reconcileOpeningBindings(two, next, scene({ curtainRails: [rail, other], items: [] }), products);
    const [a, b] = out.scene.curtainRails!;
    expect(a!.offset + a!.length).toBeLessThanOrEqual(b!.offset + 1e-9);
  });

  it('ignores items that are not curtains', () => {
    const chair = { ...curtainAt('k', 2), productId: 'chair', anchor: 'FLOOR' as const };
    const s = scene({ items: [chair, curtainAt('c', 2)] });
    const out = reconcileOpeningBindings(room, withWindow({ offset: 2 }), s, products);
    expect(out.scene.items[0]).toBe(chair);
  });

  it('CURTAIN_NOT_ON_RAIL stays a BLOCK for a stored curtain dragged off its rail (no downgrade)', () => {
    const stored = scene();
    const dragged = { ...stored, items: [curtainAt('c', 3.6)] };
    const issues = validateScene(room, dragged, products, {
      skipWalkway: true,
      previousAnchors: previousAnchorsOf(stored),
    }).issues.filter((i) => i.code === 'CURTAIN_NOT_ON_RAIL');
    expect(issues).toEqual([expect.objectContaining({ severity: 'BLOCK', itemIds: ['c'] })]);
  });
});
