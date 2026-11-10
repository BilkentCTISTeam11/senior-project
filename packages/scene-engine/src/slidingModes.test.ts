/**
 * CV2-16g1b-1a-ii (spec `CV2-16g1b-sliding-doors.md` rev 2, sections 2.1, 2.6, 2.7, 9.9): the three slide modes in the engine. Fit and hole
 * (`openingHoleOf`, `effectiveFit`), the stack side and the free wall, `WALL_TOO_THIN`, the clearance on a wall face, the validation codes
 * and the structure swing. A NULL mode (today's live products) is pinned by `liveShapesUnchanged.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { rectangularRoomPolygon, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { effectiveDoorClearance, effectiveDoorClearanceOnWall, pocketRunZones } from './geometry';
import { effectiveFit, type OpeningFitContext } from './openingProducts';
import { wallsOf } from './polygon';
import { interiorWallFaces } from './structureOpenings';
import { openingHoleOf, POCKET_MIN_WALL_DEPTH, slideRunBeyond, slideSideOf, slideStackSpace } from './slidingDoors';
import { validateStructures } from './structures';
import { openingProductRuleIssues, slidingDoorSpecs, validateScene, type ProductDims } from './validation';

type Spec = NonNullable<ProductDims['openingSpec']>;
const spec = (extra: Partial<Spec>): Spec => ({
  openingType: 'DOOR',
  operation: 'SLIDING',
  sillHeight: 0,
  stackHint: 'LEFT',
  slideDepth: 0.1,
  width: 1,
  height: 2.2,
  ...extra,
});
/** Barn: leaf 1.0 x 2.2 (to the rail top) over a 0.9 x 2.1 hole. */
const barn = (extra: Partial<Spec> = {}) => spec({ slideMode: 'SURFACE', clearWidth: 0.9, clearHeight: 2.1, ...extra });
/** Pocket: the leaf and the hole are 0.9 x 2.1. */
const pocket = (extra: Partial<Spec> = {}) => spec({ slideMode: 'POCKET', clearWidth: 0.9, clearHeight: 2.1, width: 0.9, height: 2.1, slideDepth: 0.01, ...extra });
/** Sürme: the whole unit is the hole. */
const surme = (extra: Partial<Spec> = {}) => spec({ slideMode: 'IN_FRAME', clearWidth: 1.8, clearHeight: 2.2, width: 1.8, height: 2.2, slideDepth: 0.05, ...extra });
const sizeOf = (s: Spec) => ({ width: s.width, height: s.height });
const opening = (extra: Partial<Parameters<typeof effectiveFit>[2]> = {}): Parameters<typeof effectiveFit>[2] => ({
  type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE', offset: 1.5, ...extra,
});
const ctx = (extra: Partial<OpeningFitContext> = {}): OpeningFitContext => ({ wallLength: 5, ceilingHeight: 2.7, siblings: [], wallDepth: 0.1, ...extra });

describe('openingHoleOf', () => {
  it('is the clear size for SURFACE only, the outer size for everything else', () => {
    const outer = { width: 1, height: 2.2 };
    expect(openingHoleOf(barn(), outer)).toEqual({ width: 0.9, height: 2.1 });
    for (const s of [pocket(), surme(), spec({ clearWidth: 0.9, clearHeight: 2.1 }), spec({ slideMode: null, clearWidth: 0.9, clearHeight: 2.1 })])
      expect(openingHoleOf(s, outer)).toEqual(outer);
    expect(openingHoleOf(undefined, outer)).toEqual(outer);
    expect(openingHoleOf(null, outer)).toEqual(outer);
    // stale data without a clear size stays defined
    expect(openingHoleOf(barn({ clearWidth: null }), outer)).toEqual(outer);
    expect(openingHoleOf(barn({ clearHeight: 0 }), outer)).toEqual(outer);
  });
  it('sides and the free run', () => {
    expect(slideSideOf('INWARD_RIGHT')).toBe('RIGHT');
    expect(slideSideOf('OUTWARD_LEFT', 'RIGHT')).toBe('LEFT');
    expect(slideSideOf('NONE', 'RIGHT')).toBe('RIGHT');
    expect(slideSideOf('NONE')).toBe('LEFT');
    const hole = { offset: 1.5, width: 0.9 };
    expect(slideRunBeyond('LEFT', hole, 5, [])).toBeCloseTo(1.5);
    expect(slideRunBeyond('RIGHT', hole, 5, [])).toBeCloseTo(2.6);
    expect(slideRunBeyond('LEFT', hole, 5, [{ offset: 0.2, width: 0.6 }])).toBeCloseTo(0.7);
    expect(slideRunBeyond('RIGHT', hole, 5, [{ offset: 3.6, width: 0.6 }])).toBeCloseTo(1.2);
    expect(slideStackSpace('LEFT', hole, 1, 5, [])).toBe(true);
    expect(slideStackSpace('LEFT', { offset: 1.01, width: 0.9 }, 1, 5, [])).toBe(false); // 1.01 - 0.02 < 1
    expect(slideStackSpace('LEFT', { offset: 1.02, width: 0.9 }, 1, 5, [])).toBe(true);
  });
});

describe('effectiveFit: SURFACE (barn)', () => {
  const s = barn();
  it('cuts the hole at the clear size, not the leaf size', () => {
    const exact = effectiveFit(s, sizeOf(s), opening({ swing: 'INWARD_LEFT' }), ctx());
    expect(exact.state).toBe('EXACT');
    expect(exact.patch).toBeNull();
    expect(exact.blocked).toBeNull();
    const resize = effectiveFit(s, sizeOf(s), opening({ width: 0.7, height: 2.0, swing: 'INWARD_LEFT' }), ctx());
    expect(resize.state).toBe('RESIZE');
    expect(resize.dWidth).toBeCloseTo(0.2);
    expect(resize.dHeight).toBeCloseTo(0.1);
    expect(resize.patch).toMatchObject({ width: 0.9, height: 2.1, offset: 1.4, sillHeight: 0 });
    // an opening as big as the leaf is NOT a fit (the leaf overhangs the hole): within 5 cm of the hole only
    expect(effectiveFit(s, sizeOf(s), opening({ width: 1.0, height: 2.2, swing: 'INWARD_LEFT' }), ctx()).state).toBe('RESIZE');
    expect(effectiveFit(s, sizeOf(s), opening({ width: 0.93, height: 2.12, swing: 'INWARD_LEFT' }), ctx()).state).toBe('FIT');
  });
  it('needs the rail bar to fit under the ceiling (outer height + 8 mm), not only the hole', () => {
    const fit = (ceilingHeight: number, sillHeight = 0) => effectiveFit(barn({ sillHeight }), sizeOf(s), opening({ swing: 'INWARD_LEFT' }), ctx({ ceilingHeight }));
    expect(fit(2.21).blocked).toBeNull();
    expect(fit(2.2).blocked).toBe('TOO_TALL');
    expect(fit(2.7, 0.49).blocked).toBeNull();
    expect(fit(2.7, 0.6).blocked).toBe('TOO_TALL');
    // without a context nothing is checked
    expect(effectiveFit(s, sizeOf(s), opening({ swing: 'INWARD_LEFT' })).blocked).toBeNull();
  });
  it('defaults the side from the stack hint, keeps the current side, normalises OUTWARD', () => {
    expect(effectiveFit(s, sizeOf(s), opening(), ctx()).patch).toMatchObject({ swing: 'INWARD_LEFT' });
    expect(effectiveFit(barn({ stackHint: 'RIGHT' }), sizeOf(s), opening(), ctx()).patch).toMatchObject({ swing: 'INWARD_RIGHT' });
    expect(effectiveFit(barn({ stackHint: 'RIGHT' }), sizeOf(s), opening({ swing: 'INWARD_LEFT' }), ctx()).patch).toBeNull();
    expect(effectiveFit(s, sizeOf(s), opening({ swing: 'OUTWARD_RIGHT' }), ctx()).patch).toMatchObject({ swing: 'INWARD_RIGHT' });
    expect(effectiveFit(s, sizeOf(s), opening({ swing: 'INWARD_RIGHT' }), ctx()).patch).toBeNull();
    expect(effectiveFit(s, sizeOf(s), opening(), ctx()).needsSwing).toBe(true);
    expect(effectiveFit(s, sizeOf(s), opening({ swing: 'INWARD_RIGHT' }), ctx()).needsSwing).toBe(false);
  });
  it('flips to the other side in the same patch when its side lacks the free wall, and blocks when neither has it', () => {
    // 1.0 leaf + 0.02: a hole at 0.5 has 0.5 free on the left, 3.6 on the right
    const left = opening({ offset: 0.5, swing: 'INWARD_LEFT' });
    const flipped = effectiveFit(s, sizeOf(s), left, ctx());
    expect(flipped.blocked).toBeNull();
    expect(flipped.patch).toMatchObject({ swing: 'INWARD_RIGHT', offset: 0.5 });
    // default side from the hint also flips
    expect(effectiveFit(s, sizeOf(s), opening({ offset: 0.5 }), ctx()).patch).toMatchObject({ swing: 'INWARD_RIGHT' });
    // a sibling window to the right takes the right side too
    const both = effectiveFit(s, sizeOf(s), left, ctx({ siblings: [{ offset: 1.6, width: 1 }] }));
    expect(both.blocked).toBe('NO_STACK_SPACE');
    expect(both.patch).toBeNull(); // nothing would change; the block is the verdict
    // the wall is just wide enough for hole + leaf on one side (0.9 + 1.0 + 0.02)
    expect(effectiveFit(s, sizeOf(s), opening({ offset: 0, swing: 'INWARD_RIGHT' }), ctx({ wallLength: 1.92 })).blocked).toBeNull();
    expect(effectiveFit(s, sizeOf(s), opening({ offset: 0, swing: 'INWARD_RIGHT' }), ctx({ wallLength: 1.91 })).blocked).toBe('NO_STACK_SPACE');
    // no context: no space check and no flip
    expect(effectiveFit(s, sizeOf(s), left).patch).toBeNull();
  });
  it('checks the space on the recentred hole', () => {
    // a 0.7 opening at 0.9 becomes the 0.9 hole at 0.8 (recentred), leaving 0.8 on the left but 3.3 on the right
    const r = effectiveFit(s, sizeOf(s), opening({ width: 0.7, offset: 0.9, swing: 'INWARD_LEFT' }), ctx());
    expect(r.patch).toMatchObject({ offset: 0.8, swing: 'INWARD_RIGHT' });
  });
  it('reports the resize rules before the slide rules', () => {
    const r = effectiveFit(s, sizeOf(s), opening({ width: 0.7, offset: 0.6, swing: 'INWARD_LEFT' }), ctx({ siblings: [{ offset: 1.6, width: 1 }, { offset: 1.3, width: 0.1 }] }));
    expect(r.patch).not.toBeNull();
    expect(r.blocked).toBe('OVERLAPS');
  });
});

describe('effectiveFit: POCKET', () => {
  const s = pocket();
  it('cuts the hole at the outer size and needs the cassette depth', () => {
    expect(effectiveFit(s, sizeOf(s), opening({ swing: 'INWARD_LEFT' }), ctx({ wallDepth: 0.2 })).patch).toBeNull();
    const thin = effectiveFit(s, sizeOf(s), opening({ swing: 'INWARD_LEFT' }), ctx({ wallDepth: 0.1 }));
    expect(thin.blocked).toBe('WALL_TOO_THIN');
    expect(thin.minWallDepth).toBe(POCKET_MIN_WALL_DEPTH);
    expect(POCKET_MIN_WALL_DEPTH).toBe(0.125);
    expect(effectiveFit(s, sizeOf(s), opening({ swing: 'INWARD_LEFT' }), ctx({ wallDepth: 0.125 })).blocked).toBeNull();
    expect(effectiveFit(s, sizeOf(s), opening({ swing: 'INWARD_LEFT' }), ctx({ wallDepth: 0.3 })).blocked).toBeNull();
    // a context without the wall depth does not check it
    const { wallDepth: _omit, ...noDepth } = ctx();
    expect(effectiveFit(s, sizeOf(s), opening({ swing: 'INWARD_LEFT' }), noDepth).blocked).toBeNull();
    // no minWallDepth key otherwise
    expect('minWallDepth' in effectiveFit(s, sizeOf(s), opening({ swing: 'INWARD_LEFT' }), ctx({ wallDepth: 0.2 }))).toBe(false);
  });
  it('is blocked for the picked hole too, and a resize still carries the new hole', () => {
    const r = effectiveFit(s, sizeOf(s), opening({ width: 0.7, swing: 'INWARD_LEFT' }), ctx({ wallDepth: 0.1 }));
    expect(r.state).toBe('RESIZE');
    expect(r.patch).toMatchObject({ width: 0.9, height: 2.1 });
    expect(r.blocked).toBe('WALL_TOO_THIN');
  });
  it('needs the free wall beside the hole like a barn; no space beats a thin wall', () => {
    expect(effectiveFit(s, sizeOf(s), opening({ offset: 0.5, swing: 'INWARD_LEFT' }), ctx({ wallDepth: 0.2 })).patch).toMatchObject({ swing: 'INWARD_RIGHT' });
    const none = effectiveFit(s, sizeOf(s), opening({ offset: 0.5, swing: 'INWARD_LEFT' }), ctx({ wallLength: 1.5, wallDepth: 0.1 }));
    expect(none.blocked).toBe('NO_STACK_SPACE');
    expect(none.minWallDepth).toBeUndefined();
  });
  it('has no rail height rule', () => {
    expect(effectiveFit(s, sizeOf(s), opening({ swing: 'INWARD_LEFT' }), ctx({ ceilingHeight: 2.1, wallDepth: 0.2 })).blocked).toBeNull();
  });
});

describe('effectiveFit: IN_FRAME (sürme)', () => {
  const s = surme();
  it('cuts the outer size, normalises the side, never checks space or wall depth', () => {
    const r = effectiveFit(s, sizeOf(s), opening({ width: 1.5, height: 2.1, swing: 'OUTWARD_RIGHT', offset: 0 }), ctx({ wallDepth: 0.05 }));
    expect(r.patch).toMatchObject({ width: 1.8, height: 2.2, swing: 'INWARD_RIGHT' });
    expect(r.blocked).toBeNull();
    expect(effectiveFit(s, sizeOf(s), opening({ width: 1.8, height: 2.2, swing: 'INWARD_LEFT', offset: 0 }), ctx({ wallLength: 1.8 })).blocked).toBeNull();
    expect(effectiveFit(s, sizeOf(s), opening({ width: 1.8, height: 2.2, swing: 'INWARD_LEFT', offset: 0 }), ctx({ wallLength: 1.8 })).patch).toBeNull();
  });
});

describe('effectiveFit: NULL mode and hinged doors are as before', () => {
  it('keeps an OUTWARD swing and ignores clear_* and the stack space', () => {
    const s = spec({ clearWidth: 0.5, clearHeight: 0.5 });
    const r = effectiveFit(s, sizeOf(s), opening({ width: 1, height: 2.2, offset: 0.1, swing: 'OUTWARD_LEFT' }), ctx({ wallLength: 1.2, wallDepth: 0.01 }));
    expect(r.state).toBe('EXACT');
    expect(r.patch).toBeNull();
    expect(r.blocked).toBeNull();
  });
});

const polygon = rectangularRoomPolygon(5, 4);
const wall0 = wallsOf(polygon)[0]!;
const xs = (zone: readonly (readonly number[])[]) => zone.map(([x]) => Math.round(x! * 1e6) / 1e6);
const zs = (zone: readonly (readonly number[])[]) => zone.map(([, z]) => Math.round(z! * 1e6) / 1e6);

describe('effectiveDoorClearanceOnWall', () => {
  const at = (swing: string, extra = {}) => ({ offset: 2, width: 0.9, swing, ...extra });
  it('SURFACE: a strip along the leaf extents, (W - C) / 2 past the hole on the shut side and W past the stack edge', () => {
    const left = effectiveDoorClearanceOnWall(wall0, at('INWARD_LEFT'), barn())[0]!;
    expect(Math.min(...xs(left))).toBeCloseTo(1.0); // hole left edge 2.0 - W
    expect(Math.max(...xs(left))).toBeCloseTo(2.95); // hole right edge 2.9 + 0.05 overhang
    expect(Math.max(...zs(left))).toBeCloseTo(0.12); // slide_depth 0.10 + 0.02
    expect(Math.min(...zs(left))).toBeCloseTo(0);
    const right = effectiveDoorClearanceOnWall(wall0, at('INWARD_RIGHT'), barn())[0]!;
    expect(Math.min(...xs(right))).toBeCloseTo(1.95);
    expect(Math.max(...xs(right))).toBeCloseTo(3.9);
    // OUTWARD is the same side; no side: the hint, else LEFT
    expect(effectiveDoorClearanceOnWall(wall0, at('OUTWARD_RIGHT'), barn())).toEqual([right]);
    expect(effectiveDoorClearanceOnWall(wall0, at('NONE'), barn({ stackHint: 'RIGHT' }))).toEqual([right]);
    expect(effectiveDoorClearanceOnWall(wall0, at('NONE'), barn({ stackHint: null }))).toEqual([left]);
    // no slide depth, no strip
    expect(effectiveDoorClearanceOnWall(wall0, at('INWARD_LEFT'), barn({ slideDepth: null }))).toEqual([]);
    // an opening wider than the hole keeps the leaf the larger of the two
    const wide = effectiveDoorClearanceOnWall(wall0, at('INWARD_LEFT', { width: 1.2 }), barn())[0]!;
    expect(Math.min(...xs(wide))).toBeCloseTo(0.8);
    expect(Math.max(...xs(wide))).toBeCloseTo(3.2);
  });
  it('SURFACE without the leaf width has no overhang', () => {
    const s = barn({ width: undefined as unknown as number });
    const z = effectiveDoorClearanceOnWall(wall0, at('INWARD_LEFT'), s)[0]!;
    expect(Math.min(...xs(z))).toBeCloseTo(1.1);
    expect(Math.max(...xs(z))).toBeCloseTo(2.9);
  });
  it('POCKET keeps nothing free in the room; its run is the wall beside the hole', () => {
    expect(effectiveDoorClearanceOnWall(wall0, at('INWARD_LEFT'), pocket())).toEqual([]);
    const run = pocketRunZones(wall0, at('INWARD_LEFT'), pocket());
    expect(run).toHaveLength(1);
    expect(Math.min(...xs(run[0]!))).toBeCloseTo(2 - 0.92);
    expect(Math.max(...xs(run[0]!))).toBeCloseTo(2);
    const right = pocketRunZones(wall0, at('INWARD_RIGHT'), pocket());
    expect(Math.min(...xs(right[0]!))).toBeCloseTo(2.9);
    expect(Math.max(...xs(right[0]!))).toBeCloseTo(3.82);
    expect(pocketRunZones(wall0, at('INWARD_LEFT'), barn())).toEqual([]);
    expect(pocketRunZones(wall0, at('INWARD_LEFT'), null)).toEqual([]);
  });
  it('IN_FRAME and NULL keep the half-opening rectangle; the polygon form is the same function on the wall', () => {
    for (const s of [surme(), spec({})]) {
      for (const swing of ['INWARD_LEFT', 'INWARD_RIGHT', 'OUTWARD_LEFT', 'NONE']) {
        const o = { wallIndex: 0, ...at(swing) };
        expect(effectiveDoorClearance(polygon, o, s)).toEqual(effectiveDoorClearanceOnWall(wall0, o, s));
      }
    }
    const rect = effectiveDoorClearanceOnWall(wall0, at('INWARD_LEFT'), surme())[0]!;
    expect(Math.min(...xs(rect))).toBeCloseTo(2);
    expect(Math.max(...xs(rect))).toBeCloseTo(2.45);
    expect(Math.max(...zs(rect))).toBeCloseTo(0.05);
  });
  it('works on both faces of an interior wall (face 1 looks the other way)', () => {
    const wall = { id: 'iw', kind: 'WALL' as const, shape: 'RECT' as const, x: 2.5, z: 2, width: 4, depth: 0.1, rotationY: 0 };
    const [f0, f1] = interiorWallFaces(wall);
    const s0 = effectiveDoorClearanceOnWall(f0, at('INWARD_LEFT'), barn())[0]!;
    const s1 = effectiveDoorClearanceOnWall(f1, at('INWARD_LEFT'), barn())[0]!;
    // the wall runs x 0.5..4.5 at z 2; face 0 stands at z 2.05 looking +z, face 1 at z 1.95 looking -z
    expect(Math.min(...zs(s0))).toBeCloseTo(2.05);
    expect(Math.max(...zs(s0))).toBeCloseTo(2.17);
    expect(Math.max(...zs(s1))).toBeCloseTo(1.95);
    expect(Math.min(...zs(s1))).toBeCloseTo(1.83);
    expect(Math.min(...xs(s0))).toBeCloseTo(0.5 + 2 - 1);
  });
  it('hinged shapes are the swing arcs of the wall form (wall form equals the polygon form)', () => {
    const hinged = { operation: 'SINGLE_LEAF' as const };
    for (const swing of ['INWARD_LEFT', 'INWARD_RIGHT', 'OUTWARD_LEFT', 'NONE'])
      expect(effectiveDoorClearanceOnWall(wall0, at(swing), hinged)).toEqual(effectiveDoorClearance(polygon, { wallIndex: 0, ...at(swing) }, hinged));
    expect(effectiveDoorClearanceOnWall(wall0, at('INWARD_LEFT'), hinged)).toHaveLength(1);
    expect(effectiveDoorClearanceOnWall(wall0, at('OUTWARD_LEFT'), hinged)).toEqual([]);
    expect(effectiveDoorClearanceOnWall(wall0, at('INWARD_LEFT'), { operation: 'DOUBLE_LEAF' })).toHaveLength(2);
  });
});

// ---- validation ----
const roomOf = (swing: string, extra: Partial<RoomDocument> = {}, openingExtra = {}): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: polygon,
  ceilingHeight: 2.7,
  openings: [{ id: 'door', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 2, swing, ...openingExtra } as RoomDocument['openings'][number]],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  ...extra,
});
const product = (s: Spec): ProductDims => ({ productId: 'p', width: s.width, depth: 0.1, height: s.height, anchorType: 'WALL', openingSpec: s });
const crate: ProductDims = { productId: 'crate', width: 0.2, depth: 0.2, height: 0.8, anchorType: 'FLOOR' };
const shelf: ProductDims = { productId: 'shelf', width: 0.4, depth: 0.1, height: 0.3, anchorType: 'WALL' };
const sceneOf = (items: SceneDocument['items'], openingId = 'door'): SceneDocument => ({
  schemaVersion: 1,
  roomId: 'r',
  items,
  openings: [{ openingId, productId: 'p' }],
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
});
const floorAt = (id: string, x: number, z: number): SceneDocument['items'][number] => ({
  id, productId: 'crate', variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL',
});
const wallAt = (id: string, x: number, y: number, z: number): SceneDocument['items'][number] => ({
  id, productId: 'shelf', variantId: null, assetVersion: 1, position: { x, y, z }, rotationY: 0, anchor: 'WALL', wallIndex: 0, origin: 'MANUAL',
});
const run = (room: RoomDocument, scene: SceneDocument, s: Spec, options = {}) =>
  validateScene(room, scene, new Map([crate, shelf, product(s)].map((d) => [d.productId, d])), { skipWalkway: true, ...options });
const of = (r: { issues: { code: string }[] }, code: string) => r.issues.filter((i) => i.code === code);

describe('validation: SURFACE (barn) on an outer wall', () => {
  it('judges the strip along the leaf extents, BLOCK when new and WARNING when kept', () => {
    // INWARD_LEFT: strip x 1.0..2.95, z 0..0.12. Items at x 1.3 (beyond the hole, where the leaf stacks) and x 2.93 (the shut overhang).
    const items = [floorAt('stack', 1.3, 0.15), floorAt('shut', 2.93, 0.15), floorAt('far', 3.4, 0.15), floorAt('deep', 1.3, 0.6)];
    const scene = sceneOf(items);
    const room = roomOf('INWARD_LEFT');
    const fresh = of(run(room, scene, barn(), { previousOpeningProducts: new Map() }), 'DOOR_SLIDE_CLEARANCE');
    expect(fresh.map((i) => [i.itemIds[0], i.severity])).toEqual([['stack', 'BLOCK'], ['shut', 'BLOCK']]);
    const kept = of(run(room, scene, barn(), { previousOpeningProducts: new Map([['door', 'p']]) }), 'DOOR_SLIDE_CLEARANCE');
    expect(kept.map((i) => i.severity)).toEqual(['WARNING', 'WARNING']);
    // INWARD_RIGHT mirrors it
    const right = of(run(roomOf('INWARD_RIGHT'), scene, barn({ stackHint: 'RIGHT' }), { previousOpeningProducts: new Map() }), 'DOOR_SLIDE_CLEARANCE');
    expect(right.map((i) => i.itemIds[0])).toEqual(['shut', 'far']);
  });
  it('has no swing arc and ignores a wall item above the head', () => {
    const scene = sceneOf([floorAt('probe', 1.5, 0.9), wallAt('hi', 1.3, 2.3, 0.05), wallAt('lo', 1.3, 1.2, 0.05)]);
    const r = run(roomOf('INWARD_LEFT'), scene, barn(), { previousOpeningProducts: new Map() });
    expect(of(r, 'DOOR_SWING')).toEqual([]);
    expect(of(r, 'DOOR_SLIDE_CLEARANCE').map((i) => i.itemIds[0])).toEqual(['lo']);
  });
  it('reports OPENING_SLIDE_NO_SPACE when a sibling opening or the wall end takes the run', () => {
    const roomWith = (swing: string, extra: Partial<RoomDocument['openings'][number]> = {}, offset = 2): RoomDocument => {
      const room = roomOf(swing, {}, { offset });
      room.openings.push({ id: 'win', wallIndex: 0, type: 'WINDOW', width: 0.5, height: 1.2, sillHeight: 0.9, offset: 0.2, swing: 'NONE', ...extra });
      return room;
    };
    const scene = sceneOf([]);
    // free left run: 2.0 - 0.7 (window end) = 1.3 >= 1.02: fine
    expect(of(run(roomWith('INWARD_LEFT'), scene, barn()), 'OPENING_SLIDE_NO_SPACE')).toEqual([]);
    // a window ends at 1.5: 0.5 left
    const blocked = run(roomWith('INWARD_LEFT', { offset: 1, width: 0.5 }), scene, barn(), { previousOpeningProducts: new Map() });
    expect(of(blocked, 'OPENING_SLIDE_NO_SPACE')).toEqual([expect.objectContaining({ severity: 'BLOCK', details: { openingId: 'door' } })]);
    expect(blocked.ok).toBe(false);
    const warned = run(roomWith('INWARD_LEFT', { offset: 1, width: 0.5 }), scene, barn(), { previousOpeningProducts: new Map([['door', 'p']]) });
    expect(of(warned, 'OPENING_SLIDE_NO_SPACE').map((i) => i.severity)).toEqual(['WARNING']);
    // the right side is free: no issue after flipping
    expect(of(run(roomWith('INWARD_RIGHT', { offset: 1, width: 0.5 }), scene, barn({ stackHint: 'RIGHT' })), 'OPENING_SLIDE_NO_SPACE')).toEqual([]);
    // the wall end: a hole at 0.5 has 0.5 free on the left
    expect(of(run(roomOf('INWARD_LEFT', {}, { offset: 0.5 }), scene, barn()), 'OPENING_SLIDE_NO_SPACE')).toHaveLength(1);
  });
  it('is part of the atomic pick rules too (openingProductRuleIssues)', () => {
    const room = roomOf('INWARD_LEFT', {}, { offset: 0.5 });
    const dims = new Map([crate, shelf, product(barn())].map((d) => [d.productId, d]));
    const issues = openingProductRuleIssues(room, sceneOf([floorAt('stack', 0.2, 0.15)]), dims, new Map());
    expect(issues.map((i) => i.code).sort()).toEqual(['DOOR_SLIDE_CLEARANCE', 'OPENING_SLIDE_NO_SPACE']);
    expect(issues.every((i) => i.severity === 'BLOCK')).toBe(true);
  });
  it('flags a leaf that no longer matches its hole as MISFIT against the HOLE, not the leaf', () => {
    expect(of(run(roomOf('INWARD_LEFT'), sceneOf([]), barn()), 'OPENING_PRODUCT_MISFIT')).toEqual([]);
    expect(of(run(roomOf('INWARD_LEFT', {}, { width: 1.0, height: 2.2 }), sceneOf([]), barn()), 'OPENING_PRODUCT_MISFIT')).toHaveLength(1);
  });
});

describe('validation: POCKET and IN_FRAME', () => {
  // An interior wall x 0.5..4.5 at z 2, depth `depth`; the door at offset 1.5 (x 2.0..2.9).
  const interiorRoom = (swing: string, depth: number, s: Spec = pocket()): [RoomDocument, Spec] => [
    {
      ...roomOf('NONE'),
      openings: [],
      structures: [{ id: 'iw', kind: 'WALL', shape: 'RECT', x: 2.5, z: 2, width: 4, depth, rotationY: 0 }],
      structureOpenings: [{ id: 'sd', structureId: 'iw', type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1.5, swing: swing as 'NONE' }],
    },
    s,
  ];
  const interiorRun = (swing: string, depth: number, s: Spec, items: SceneDocument['items'], options = {}) => {
    const [room] = interiorRoom(swing, depth, s);
    return run(room, sceneOf(items, 'sd'), s, options);
  };

  it('OPENING_POCKET_WALL_THIN below 0.125, with the minimum', () => {
    const thin = interiorRun('INWARD_LEFT', 0.1, pocket(), [], { previousOpeningProducts: new Map() });
    expect(of(thin, 'OPENING_POCKET_WALL_THIN')).toEqual([
      expect.objectContaining({ severity: 'BLOCK', details: { openingId: 'sd', depth: 0.1, minDepth: 0.125 } }),
    ]);
    expect(thin.ok).toBe(false);
    expect(of(interiorRun('INWARD_LEFT', 0.1, pocket(), [], { previousOpeningProducts: new Map([['sd', 'p']]) }), 'OPENING_POCKET_WALL_THIN').map((i) => i.severity)).toEqual(['WARNING']);
    expect(of(interiorRun('INWARD_LEFT', 0.125, pocket(), []), 'OPENING_POCKET_WALL_THIN')).toEqual([]);
    expect(of(interiorRun('INWARD_LEFT', 0.2, pocket(), []), 'OPENING_POCKET_WALL_THIN')).toEqual([]);
    // an outer wall is 0.10 deep: a pocket door there is always too thin; a barn or sürme never asks for depth
    expect(of(run(roomOf('INWARD_LEFT'), sceneOf([]), pocket()), 'OPENING_POCKET_WALL_THIN')).toHaveLength(1);
    expect(of(interiorRun('INWARD_LEFT', 0.05, barn(), []), 'OPENING_POCKET_WALL_THIN')).toEqual([]);
    expect(of(interiorRun('INWARD_LEFT', 0.05, surme(), []), 'OPENING_POCKET_WALL_THIN')).toEqual([]);
  });
  it('warns for a WALL item over the pocket run on either face, never blocks, and ignores floor items and items above the head', () => {
    // run: x 1.08..2.0 (0.9 leaf + 0.02, stacking left). Face 0 stands at z 2.05 looking +z, face 1 at z 1.95 looking -z.
    const items = [
      wallAt('face0', 1.5, 1.2, 2.1),
      wallAt('face1', 1.5, 1.2, 1.9),
      wallAt('beside', 3.4, 1.2, 2.1),
      wallAt('above', 1.5, 2.2, 2.1),
      floorAt('floor', 1.5, 2.1),
    ];
    const r = interiorRun('INWARD_LEFT', 0.125, pocket(), items, { previousOpeningProducts: new Map() });
    expect(of(r, 'DOOR_POCKET_RUN_ITEM').map((i) => [i.itemIds[0], i.severity])).toEqual([['face0', 'WARNING'], ['face1', 'WARNING']]);
    // a pocket door keeps no floor zone and sweeps no arc
    expect(of(r, 'DOOR_SLIDE_CLEARANCE')).toEqual([]);
    expect(of(r, 'DOOR_SWING')).toEqual([]);
    // mirrored for the right side: the run is x 2.9..3.82
    const right = interiorRun('INWARD_RIGHT', 0.125, pocket({ stackHint: 'RIGHT' }), [wallAt('l', 1.5, 1.2, 2.1), wallAt('r', 3.4, 1.2, 2.1)], {});
    expect(of(right, 'DOOR_POCKET_RUN_ITEM').map((i) => i.itemIds[0])).toEqual(['r']);
  });
  it('an interior barn judges its strip on face 0; the arc is gone', () => {
    const items = [floorAt('f0', 1.5, 2.2), floorAt('other-face', 1.5, 1.8), floorAt('far', 3.5, 2.2)];
    const r = interiorRun('INWARD_LEFT', 0.1, barn(), items, { previousOpeningProducts: new Map() });
    // face 0 strip: x 1.0..2.95 (offset 2.0 - 1.0 .. 2.9 + 0.05), z 2.05..2.17 (the wall's centre line is z = 2)
    expect(of(r, 'DOOR_SLIDE_CLEARANCE').map((i) => [i.itemIds[0], i.severity])).toEqual([['f0', 'BLOCK']]);
    expect(of(r, 'DOOR_SWING')).toEqual([]);
  });
  it('an interior sürme judges its half-opening rectangle on face 0', () => {
    const r = interiorRun('INWARD_LEFT', 0.1, surme({ width: 0.9, height: 2.1, clearWidth: 0.9, clearHeight: 2.1 }), [floorAt('in', 2.2, 2.14), floorAt('out', 2.7, 2.14)], { previousOpeningProducts: new Map() });
    expect(of(r, 'DOOR_SLIDE_CLEARANCE').map((i) => i.itemIds[0])).toEqual(['in']);
  });
});

describe('NULL-mode sliding doors on an interior wall behave as before (review A)', () => {
  const nullMode = (): Spec => spec({ width: 0.9, height: 2.1 });
  const interior = (swing: string): RoomDocument => ({
    ...roomOf('NONE'),
    openings: [],
    structures: [{ id: 'iw', kind: 'WALL', shape: 'RECT', x: 2.5, z: 2, width: 4, depth: 0.1, rotationY: 0 }],
    structureOpenings: [{ id: 'sd', structureId: 'iw', type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1.5, swing: swing as 'NONE' }],
  });
  const arcs = (swing: string, s: Spec, z: number) => {
    const r = run(interior(swing), sceneOf([floorAt('probe', 2.4, z)], 'sd'), s, { previousOpeningProducts: new Map() });
    return { swing: of(r, 'DOOR_SWING').length, slide: of(r, 'DOOR_SLIDE_CLEARANCE').length };
  };
  it('keeps the quarter arc on face 0 (INWARD) and face 1 (OUTWARD) and builds no slide clearance', () => {
    expect(arcs('INWARD_LEFT', nullMode(), 2.5)).toEqual({ swing: 1, slide: 0 });
    expect(arcs('OUTWARD_LEFT', nullMode(), 1.5)).toEqual({ swing: 1, slide: 0 });
    expect(slidingDoorSpecs(interior('INWARD_LEFT'), sceneOf([], 'sd'), new Map([['p', product(nullMode())]])).size).toBe(0);
  });
  it('a product with a slide mode drops the arc', () => {
    expect(arcs('INWARD_LEFT', surme({ width: 0.9, height: 2.1 }), 2.5).swing).toBe(0);
    expect(slidingDoorSpecs(interior('INWARD_LEFT'), sceneOf([], 'sd'), new Map([['p', product(surme({ width: 0.9, height: 2.1 }))]])).size).toBe(1);
  });
});

describe('SURFACE wall-item head check (review B)', () => {
  // The barn leaf is 2.2 high, so its rail top is 2.208; the hole head is 2.1. `position.y` is a wall item's base.
  const probe = (s: Spec, y: number, x = 1.3) => of(run(roomOf('INWARD_LEFT'), sceneOf([wallAt('w', x, y, 0.05)]), s, { previousOpeningProducts: new Map() }), 'DOOR_SLIDE_CLEARANCE').length;
  it('judges an item whose base is between the head and the rail top', () => {
    expect(probe(barn(), 2.0)).toBe(1);
    expect(probe(barn(), 2.15)).toBe(1);
    expect(probe(barn(), 2.207)).toBe(1);
    expect(probe(barn(), 2.209)).toBe(0);
  });
  it('keeps the hole head for the other modes', () => {
    expect(probe(surme({ width: 0.9, height: 2.2, clearWidth: 0.9, clearHeight: 2.1 }), 2.15, 2.2)).toBe(0);
    expect(probe(surme({ width: 0.9, height: 2.2, clearWidth: 0.9, clearHeight: 2.1 }), 2.0, 2.2)).toBe(1);
  });
});

describe('structures: STRUCTURE_DOOR_SWING for a sliding door', () => {
  const column = (x: number, z: number) => ({ id: 'c', kind: 'COLUMN' as const, shape: 'ROUND' as const, x, z, width: 0.4, depth: 0.4, rotationY: 0 });
  const room = (x: number, z: number, swing = 'INWARD_LEFT'): RoomDocument => roomOf(swing, { structures: [column(x, z)] });
  const slidingDoors = (s: Spec, swing: string) => slidingDoorSpecs(roomOf(swing), sceneOf([]), new Map([['p', product(s)]]));

  it('without products every door keeps its quarter arc (as before)', () => {
    expect(validateStructures(room(2.3, 0.6)).map((i) => i.code)).toEqual(['STRUCTURE_DOOR_SWING']);
    expect(validateStructures(room(2.3, 0.6), {}).map((i) => i.code)).toEqual(['STRUCTURE_DOOR_SWING']);
  });
  it('a sliding door has no arc: a column in the quarter disc is fine, one in the clearance is not', () => {
    const specs = new Map([['door', barn()]]);
    // quarter disc of radius 0.9 hinged left at x 2: (2.3, 0.6) is inside it, far from the strip (z 0..0.12)
    expect(validateStructures(room(2.3, 0.6), { slidingDoors: specs })).toEqual([]);
    // (1.5, 0.1): the column (r 0.2) overlaps the strip x 1.0..2.95, z 0..0.12 (and the room's wall bounds are tolerated)
    expect(validateStructures(room(1.5, 0.2), { slidingDoors: specs }).map((i) => i.code)).toEqual(['STRUCTURE_DOOR_SWING']);
    expect(validateStructures(room(3.6, 0.4), { slidingDoors: specs })).toEqual([]);
    // sürme: its half-opening rectangle x 2..2.45
    const frame = new Map([['door', surme({ width: 0.9, height: 2.1 })]]);
    expect(validateStructures(room(2.2, 0.2), { slidingDoors: frame }).map((i) => i.code)).toContain('STRUCTURE_DOOR_SWING');
    expect(validateStructures(room(2.2, 0.6), { slidingDoors: frame })).toEqual([]);
    // a door that is not in the map keeps its arc
    expect(validateStructures(room(2.3, 0.6), { slidingDoors: new Map([['other', barn()]]) }).map((i) => i.code)).toEqual(['STRUCTURE_DOOR_SWING']);
  });
  it('is built from the scene by slidingDoorSpecs (outer and interior doors, first finish, available, type)', () => {
    const scene = sceneOf([]);
    const dims = (s: Spec) => new Map([['p', product(s)]]);
    expect([...slidingDoorSpecs(roomOf('INWARD_LEFT'), scene, dims(barn())).keys()]).toEqual(['door']);
    expect(slidingDoors(barn(), 'INWARD_LEFT').get('door')).toMatchObject({ slideMode: 'SURFACE' });
    expect(slidingDoorSpecs(roomOf('INWARD_LEFT'), scene, dims(barn({ available: false }))).size).toBe(0);
    expect(slidingDoorSpecs(roomOf('INWARD_LEFT'), scene, dims(barn({ slideDepth: null }))).size).toBe(0);
    expect(slidingDoorSpecs(roomOf('INWARD_LEFT'), scene, dims(spec({ operation: 'SINGLE_LEAF' }))).size).toBe(0);
    expect(slidingDoorSpecs(roomOf('INWARD_LEFT'), scene, dims(barn({ openingType: 'WINDOW' }))).size).toBe(0);
  });
});
