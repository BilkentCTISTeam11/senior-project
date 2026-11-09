/**
 * CV2-16g1b-1c (spec `CV2-16g1b-sliding-doors.md` rev 2, sections 2.8 and 9.10): interior-wall face 1 for a SURFACE (barn) door. `OUTWARD_*` is
 * face 1 (`interiorWallFaces(host)[1]`), LEFT/RIGHT stays "seen from face 0". Mirror matrix (face 0/1 x LEFT/RIGHT) for the engine: the face
 * choice, `effectiveFit` normalisation, the clearance strip, validation and the atomic pick. POCKET, IN_FRAME, outer walls and hinged doors keep
 * their behaviour (pinned by the goldens and `slidingModes.test.ts`).
 */
import { describe, expect, it } from 'vitest';
import { rectangularRoomPolygon, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { effectiveDoorClearanceOnWall } from './geometry';
import { effectiveFit, type OpeningFitContext } from './openingProducts';
import { interiorWallFaces } from './structureOpenings';
import { slideFaceOf } from './slidingDoors';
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
/** Barn: leaf 1.0 x 2.2 over a 0.9 x 2.1 hole. */
const barn = (extra: Partial<Spec> = {}) => spec({ slideMode: 'SURFACE', clearWidth: 0.9, clearHeight: 2.1, ...extra });
const pocket = () => spec({ slideMode: 'POCKET', clearWidth: 0.9, clearHeight: 2.1, width: 0.9, height: 2.1, slideDepth: 0.01 });
const surme = () => spec({ slideMode: 'IN_FRAME', clearWidth: 0.9, clearHeight: 2.1, width: 0.9, height: 2.1, slideDepth: 0.05 });
const sizeOf = (s: Spec) => ({ width: s.width, height: s.height });
const opening = (swing: string, extra: Partial<Parameters<typeof effectiveFit>[2]> = {}): Parameters<typeof effectiveFit>[2] => ({
  type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, swing: swing as 'NONE', offset: 1.5, ...extra,
});
const ctx = (extra: Partial<OpeningFitContext> = {}): OpeningFitContext => ({ wallLength: 4, ceilingHeight: 2.7, siblings: [], wallDepth: 0.1, interiorWall: true, ...extra });

const wall = { id: 'iw', kind: 'WALL' as const, shape: 'RECT' as const, x: 2.5, z: 2, width: 4, depth: 0.1, rotationY: 0 };
const [face0, face1] = interiorWallFaces(wall);
const xs = (poly: readonly (readonly number[])[]) => poly.map((p) => p[0]!);
const zs = (poly: readonly (readonly number[])[]) => poly.map((p) => p[1]!);

describe('slideFaceOf', () => {
  it('is face 1 only for a SURFACE door on an interior wall with an OUTWARD swing', () => {
    for (const swing of ['OUTWARD_LEFT', 'OUTWARD_RIGHT']) {
      expect(slideFaceOf(swing, 'SURFACE', true)).toBe(1);
      expect(slideFaceOf(swing, 'SURFACE', false)).toBe(0);
      expect(slideFaceOf(swing, 'POCKET', true)).toBe(0);
      expect(slideFaceOf(swing, 'IN_FRAME', true)).toBe(0);
      expect(slideFaceOf(swing, null, true)).toBe(0);
    }
    for (const swing of ['INWARD_LEFT', 'INWARD_RIGHT', 'NONE']) expect(slideFaceOf(swing, 'SURFACE', true)).toBe(0);
  });
});

describe('effectiveFit: an interior SURFACE door keeps its face', () => {
  const s = barn();
  it('keeps OUTWARD_<side> on an interior wall (and the side), instead of forcing INWARD', () => {
    expect(effectiveFit(s, sizeOf(s), opening('OUTWARD_LEFT'), ctx()).patch).toBeNull();
    expect(effectiveFit(s, sizeOf(s), opening('OUTWARD_RIGHT'), ctx()).patch).toBeNull();
    expect(effectiveFit(s, sizeOf(s), opening('OUTWARD_LEFT'), ctx()).needsSwing).toBe(false);
    // a resize keeps the face
    expect(effectiveFit(s, sizeOf(s), opening('OUTWARD_RIGHT', { width: 0.7, height: 2.0 }), ctx()).patch).toMatchObject({ width: 0.9, height: 2.1 });
    expect(effectiveFit(s, sizeOf(s), opening('OUTWARD_RIGHT', { width: 0.7, height: 2.0 }), ctx()).patch).not.toHaveProperty('swing');
  });
  it('flips the SIDE in the same patch and keeps OUTWARD when the side has no free wall', () => {
    // a hole at 0.3 of a 4 m wall: 0.3 free on the left, plenty on the right
    const flipped = effectiveFit(s, sizeOf(s), opening('OUTWARD_LEFT', { offset: 0.3 }), ctx());
    expect(flipped.blocked).toBeNull();
    expect(flipped.patch).toMatchObject({ swing: 'OUTWARD_RIGHT' });
    expect(effectiveFit(s, sizeOf(s), opening('INWARD_LEFT', { offset: 0.3 }), ctx()).patch).toMatchObject({ swing: 'INWARD_RIGHT' });
    // neither side: blocked, whatever the face
    const none = effectiveFit(s, sizeOf(s), opening('OUTWARD_LEFT', { offset: 1.5 }), ctx({ siblings: [{ offset: 0.2, width: 1.2 }, { offset: 2.6, width: 1.2 }] }));
    expect(none.blocked).toBe('NO_STACK_SPACE');
  });
  it('a hinged OUTWARD interior door swapped to a barn lands on face 1 (OUTWARD = the other room), and a barn swapped back to hinged keeps its swing', () => {
    // a hinged door's OUTWARD swing opens into the other room; the barn keeps that swing, so it hangs on that room's face
    const hinged = { openingType: 'DOOR' as const, operation: 'SINGLE_LEAF' as const, width: 0.9, height: 2.1 };
    for (const swing of ['OUTWARD_LEFT', 'OUTWARD_RIGHT']) {
      const toBarn = effectiveFit(s, sizeOf(s), opening(swing), ctx());
      expect(toBarn.patch, swing).toBeNull(); // the swing is kept (no `swing` in a patch)
      expect(slideFaceOf(swing, 'SURFACE', true)).toBe(1);
      const back = effectiveFit(hinged, hinged, opening(swing), ctx());
      expect(back.patch, swing).toBeNull();
      expect(back.needsSwing).toBe(false);
    }
    // an INWARD hinged door stays on face 0 as a barn, and a barn that was NONE gets INWARD
    expect(effectiveFit(s, sizeOf(s), opening('INWARD_RIGHT'), ctx()).patch).toBeNull();
    expect(slideFaceOf('INWARD_RIGHT', 'SURFACE', true)).toBe(0);
  });
  it('a pick on NONE or INWARD still lands on face 0', () => {
    expect(effectiveFit(s, sizeOf(s), opening('NONE'), ctx()).patch).toMatchObject({ swing: 'INWARD_LEFT' });
    expect(effectiveFit(barn({ stackHint: 'RIGHT' }), sizeOf(s), opening('NONE'), ctx()).patch).toMatchObject({ swing: 'INWARD_RIGHT' });
    expect(effectiveFit(s, sizeOf(s), opening('INWARD_RIGHT'), ctx()).patch).toBeNull();
  });
  it('normalises OUTWARD to INWARD everywhere else: an outer wall, POCKET, IN_FRAME', () => {
    // outer wall: no `interiorWall` in the context (the one-face case the 1a-ii tests pin)
    expect(effectiveFit(s, sizeOf(s), opening('OUTWARD_RIGHT'), ctx({ interiorWall: undefined })).patch).toMatchObject({ swing: 'INWARD_RIGHT' });
    expect(effectiveFit(s, sizeOf(s), opening('OUTWARD_RIGHT')).patch).toMatchObject({ swing: 'INWARD_RIGHT' });
    for (const other of [pocket(), surme()])
      expect(effectiveFit(other, sizeOf(other), opening('OUTWARD_RIGHT'), ctx({ wallDepth: 0.2 })).patch).toMatchObject({ swing: 'INWARD_RIGHT' });
  });
  it('leaves a hinged door untouched (its patch has no swing change for an OUTWARD door)', () => {
    const hinged = { openingType: 'DOOR' as const, operation: 'SINGLE_LEAF' as const, width: 0.9, height: 2.1 };
    expect(effectiveFit(hinged, hinged, opening('OUTWARD_RIGHT'), ctx()).patch).toBeNull();
    expect(effectiveFit(hinged, hinged, opening('NONE'), ctx()).patch).toMatchObject({ swing: 'INWARD_LEFT' });
  });
});

describe('clearance strip: face x side mirror matrix', () => {
  // hole x 2.0..2.9 (offset 1.5 on a wall starting at x 0.5), leaf 1.0, overhang 0.05
  const cases = [
    { side: 'LEFT', x: [1.0, 2.95] },
    { side: 'RIGHT', x: [1.95, 3.9] },
  ] as const;
  for (const { side, x } of cases) {
    it(`stack ${side}: the same along range on both faces, on each face's own side of the wall`, () => {
      const open = opening(`INWARD_${side}`);
      const a = effectiveDoorClearanceOnWall(face0, open, barn())[0]!;
      const b = effectiveDoorClearanceOnWall(face1, opening(`OUTWARD_${side}`), barn())[0]!;
      for (const strip of [a, b]) {
        expect(Math.min(...xs(strip))).toBeCloseTo(x[0]);
        expect(Math.max(...xs(strip))).toBeCloseTo(x[1]);
      }
      // face 0 at z 2.05 looking +z; face 1 at z 1.95 looking -z; strip depth slideDepth + 0.02
      expect(Math.min(...zs(a))).toBeCloseTo(2.05);
      expect(Math.max(...zs(a))).toBeCloseTo(2.17);
      expect(Math.max(...zs(b))).toBeCloseTo(1.95);
      expect(Math.min(...zs(b))).toBeCloseTo(1.83);
    });
  }
  it('the swing prefix does not change the zone, only the face the caller passes does', () => {
    expect(effectiveDoorClearanceOnWall(face1, opening('INWARD_LEFT'), barn())).toEqual(effectiveDoorClearanceOnWall(face1, opening('OUTWARD_LEFT'), barn()));
  });
});

describe('validation: a barn on face 1 of an interior wall', () => {
  const polygon = rectangularRoomPolygon(5, 4);
  const roomOf = (swing: string, openingExtra = {}): RoomDocument => ({
    schemaVersion: 1,
    source: 'CONFIGURATOR_RECT',
    originClass: 'C',
    floorPolygon: polygon,
    ceilingHeight: 2.7,
    openings: [],
    capturedObjects: [],
    raisedAreas: [],
    ceilingAreas: [],
    structures: [wall],
    structureOpenings: [{ id: 'sd', structureId: 'iw', type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1.5, swing: swing as 'NONE', ...openingExtra }],
  });
  const product = (s: Spec): ProductDims => ({ productId: 'p', width: s.width, depth: 0.1, height: s.height, anchorType: 'WALL', openingSpec: s });
  const crate: ProductDims = { productId: 'crate', width: 0.2, depth: 0.2, height: 0.8, anchorType: 'FLOOR' };
  const sceneOf = (items: SceneDocument['items']): SceneDocument => ({
    schemaVersion: 1,
    roomId: 'r',
    items,
    openings: [{ openingId: 'sd', productId: 'p' }],
    floor: { key: 'floor/oak-light' },
    defaultWall: { key: 'wall/paint-white' },
    walls: [],
    lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
  });
  const floorAt = (id: string, x: number, z: number): SceneDocument['items'][number] => ({
    id, productId: 'crate', variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL',
  });
  const run = (room: RoomDocument, items: SceneDocument['items'], s: Spec, options = {}) =>
    validateScene(room, sceneOf(items), new Map([crate, product(s)].map((d) => [d.productId, d])), { skipWalkway: true, ...options });
  const of = (r: { issues: { code: string }[] }, code: string) => r.issues.filter((i) => i.code === code);
  const fresh = { previousOpeningProducts: new Map() };
  const kept = { previousOpeningProducts: new Map([['sd', 'p']]) };
  // face 0 z 2.05..2.17, face 1 z 1.83..1.95 (the wall's centre line is z = 2); stack-left strip x 1.0..2.95, stack-right x 1.95..3.9
  const on0 = (id: string, x: number) => floorAt(id, x, 2.2);
  const on1 = (id: string, x: number) => floorAt(id, x, 1.8);

  it('OUTWARD judges the strip on face 1 and not on face 0; INWARD the reverse', () => {
    const items = [on0('f0', 1.5), on1('f1', 1.5)];
    const outward = run(roomOf('OUTWARD_LEFT'), items, barn(), fresh);
    expect(of(outward, 'DOOR_SLIDE_CLEARANCE').map((i) => [i.itemIds[0], i.severity])).toEqual([['f1', 'BLOCK']]);
    const inward = run(roomOf('INWARD_LEFT'), items, barn(), fresh);
    expect(of(inward, 'DOOR_SLIDE_CLEARANCE').map((i) => [i.itemIds[0], i.severity])).toEqual([['f0', 'BLOCK']]);
    expect(outward.ok).toBe(false);
  });
  it('mirror matrix: face x side, along-wall numbers equal on both faces, WARNING when the product is kept', () => {
    // x 1.3 is in the stack-left strip only, x 3.5 in the stack-right strip only, x 2.4 in both
    const row = (id: string, x: number, face: 0 | 1) => (face === 0 ? on0 : on1)(id, x);
    for (const face of [0, 1] as const) {
      const prefix = face === 0 ? 'INWARD' : 'OUTWARD';
      const items = [row('l', 1.3, face), row('m', 2.4, face), row('r', 3.5, face), row('out', 4.3, face)];
      const left = run(roomOf(`${prefix}_LEFT`), items, barn(), fresh);
      expect(of(left, 'DOOR_SLIDE_CLEARANCE').map((i) => i.itemIds[0])).toEqual(['l', 'm']);
      const right = run(roomOf(`${prefix}_RIGHT`), items, barn({ stackHint: 'RIGHT' }), kept);
      expect(of(right, 'DOOR_SLIDE_CLEARANCE').map((i) => [i.itemIds[0], i.severity])).toEqual([['m', 'WARNING'], ['r', 'WARNING']]);
    }
  });
  it('an item on the other face of the wall is never in the strip', () => {
    expect(of(run(roomOf('OUTWARD_LEFT'), [on0('f0', 1.3), on0('f0b', 2.4)], barn(), fresh), 'DOOR_SLIDE_CLEARANCE')).toEqual([]);
    expect(of(run(roomOf('INWARD_LEFT'), [on1('f1', 1.3), on1('f1b', 2.4)], barn(), fresh), 'DOOR_SLIDE_CLEARANCE')).toEqual([]);
  });
  it('has no swing arc on either face', () => {
    const items = [on0('a', 2.4), on1('b', 2.4)];
    expect(of(run(roomOf('OUTWARD_LEFT'), items, barn()), 'DOOR_SWING')).toEqual([]);
    expect(of(run(roomOf('INWARD_LEFT'), items, barn()), 'DOOR_SWING')).toEqual([]);
  });
  it('OPENING_SLIDE_NO_SPACE is the same on both faces (the run is along the wall)', () => {
    const tight = { offset: 0.5 };
    for (const swing of ['INWARD_LEFT', 'OUTWARD_LEFT'])
      expect(of(run(roomOf(swing, tight), [], barn(), fresh), 'OPENING_SLIDE_NO_SPACE').map((i) => i.severity)).toEqual(['BLOCK']);
    for (const swing of ['INWARD_RIGHT', 'OUTWARD_RIGHT'])
      expect(of(run(roomOf(swing, tight), [], barn({ stackHint: 'RIGHT' }), fresh), 'OPENING_SLIDE_NO_SPACE')).toEqual([]);
  });
  it('the atomic pick refuses an item on face 1 for an OUTWARD barn, and the quarter arc is not used', () => {
    const dims = new Map([crate, product(barn())].map((d) => [d.productId, d]));
    const blocked = openingProductRuleIssues(roomOf('OUTWARD_LEFT'), sceneOf([on1('stack', 1.3)]), dims, new Map());
    expect(blocked.map((i) => [i.code, i.severity])).toEqual([['DOOR_SLIDE_CLEARANCE', 'BLOCK']]);
    expect(openingProductRuleIssues(roomOf('OUTWARD_LEFT'), sceneOf([on0('stack', 1.3)]), dims, new Map())).toEqual([]);
  });
  it('POCKET and IN_FRAME ignore OUTWARD: POCKET has no strip, IN_FRAME judges face 0 as before', () => {
    // pocket in a 0.2 wall (not too thin); no floor strip on either face
    const thick = { ...roomOf('OUTWARD_LEFT'), structures: [{ ...wall, depth: 0.2 }] };
    expect(of(run(thick, [on0('a', 2.2), on1('b', 2.2)], pocket(), fresh), 'DOOR_SLIDE_CLEARANCE')).toEqual([]);
    // sürme stack left: rectangle x 2.0..2.45 on face 0 (offset 1.5 + 0.5), depth 0.05
    const r = run(roomOf('OUTWARD_LEFT'), [floorAt('in0', 2.2, 2.08), floorAt('in1', 2.2, 1.92)], surme(), fresh);
    expect(of(r, 'DOOR_SLIDE_CLEARANCE').map((i) => i.itemIds[0])).toEqual(['in0']);
  });
  it('slidingDoorSpecs keeps the door on either face (no arc anywhere)', () => {
    const dims = new Map([['p', product(barn())]]);
    for (const swing of ['INWARD_LEFT', 'OUTWARD_LEFT'])
      expect(slidingDoorSpecs(roomOf(swing), sceneOf([]), dims).size).toBe(1);
  });
});

// A wall turned 90 degrees (rotationY = pi/2): dir = (0, -1), normal = (1, 0), so along runs toward -z and face 0 looks +x. The world-space strip numbers
// must still be the same along range on both faces on each face's own side, with the stack side unchanged ("seen from face 0").
describe('clearance and validation on a wall turned 90 degrees (world space)', () => {
  const turned = { id: 'iw', kind: 'WALL' as const, shape: 'RECT' as const, x: 2, z: 2.5, width: 4, depth: 0.1, rotationY: Math.PI / 2 };
  const [t0, t1] = interiorWallFaces(turned);
  // wall axis start (2, 4.5); door offset 1.5 (along 1.5..2.4 = z 3.0..2.1). LEFT strip along 0.5..2.45 = z 4.0..2.05, RIGHT along 1.45..3.4 = z 3.05..1.1.
  const strips = { LEFT: [2.05, 4.0], RIGHT: [1.1, 3.05] } as const;
  for (const side of ['LEFT', 'RIGHT'] as const)
    it(`stack ${side}: z range equal on both faces, x on each face's own side (face 0 x 2.05..2.17, face 1 x 1.83..1.95)`, () => {
      const a = effectiveDoorClearanceOnWall(t0, opening(`INWARD_${side}`), barn())[0]!;
      const b = effectiveDoorClearanceOnWall(t1, opening(`OUTWARD_${side}`), barn())[0]!;
      for (const strip of [a, b]) {
        expect(Math.min(...zs(strip))).toBeCloseTo(strips[side][0]);
        expect(Math.max(...zs(strip))).toBeCloseTo(strips[side][1]);
      }
      expect(Math.min(...xs(a))).toBeCloseTo(2.05);
      expect(Math.max(...xs(a))).toBeCloseTo(2.17);
      expect(Math.min(...xs(b))).toBeCloseTo(1.83);
      expect(Math.max(...xs(b))).toBeCloseTo(1.95);
    });

  const roomOf = (swing: string): RoomDocument => ({
    schemaVersion: 1,
    source: 'CONFIGURATOR_RECT',
    originClass: 'C',
    floorPolygon: rectangularRoomPolygon(5, 5),
    ceilingHeight: 2.7,
    openings: [],
    capturedObjects: [],
    raisedAreas: [],
    ceilingAreas: [],
    structures: [turned],
    structureOpenings: [{ id: 'sd', structureId: 'iw', type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1.5, swing: swing as 'NONE' }],
  });
  const dims = new Map<string, ProductDims>([
    ['p', { productId: 'p', width: 1, depth: 0.1, height: 2.2, anchorType: 'WALL', openingSpec: barn() }],
    ['crate', { productId: 'crate', width: 0.2, depth: 0.2, height: 0.8, anchorType: 'FLOOR' }],
  ]);
  const scene = (items: SceneDocument['items']): SceneDocument => ({
    schemaVersion: 1,
    roomId: 'r',
    items,
    openings: [{ openingId: 'sd', productId: 'p' }],
    floor: { key: 'floor/oak-light' },
    defaultWall: { key: 'wall/paint-white' },
    walls: [],
    lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
  });
  const crate = (id: string, x: number, z: number): SceneDocument['items'][number] => ({
    id, productId: 'crate', variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL',
  });
  const hit = (swing: string, items: SceneDocument['items']) =>
    validateScene(roomOf(swing), scene(items), dims, { skipWalkway: true }).issues.filter((i) => i.code === 'DOOR_SLIDE_CLEARANCE').map((i) => i.itemIds[0]);

  it('OUTWARD judges the x < 2 side and INWARD the x > 2 side; the stack side runs along -z the same on both', () => {
    // z 3.6 is in the LEFT strip only (z 2.05..4.0), z 1.5 in the RIGHT strip only (1.1..3.05)
    const faceItems = (x: number) => [crate('l', x, 3.6), crate('r', x, 1.5)];
    expect(hit('INWARD_LEFT', faceItems(2.2))).toEqual(['l']);
    expect(hit('INWARD_RIGHT', faceItems(2.2))).toEqual(['r']);
    expect(hit('OUTWARD_LEFT', faceItems(1.8))).toEqual(['l']);
    expect(hit('OUTWARD_RIGHT', faceItems(1.8))).toEqual(['r']);
    // the other face's side is never in the strip
    expect(hit('INWARD_LEFT', faceItems(1.8))).toEqual([]);
    expect(hit('OUTWARD_LEFT', faceItems(2.2))).toEqual([]);
  });
});
