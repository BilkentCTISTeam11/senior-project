import { describe, expect, it } from 'vitest';
import type { StairParams, Vec2 } from '@keyif/scene-schema';
import type { HomePlanInput } from './homePlan';
import { createStairEditorState, stairEditorHasScan, stairEditorReducer, stairEditorScan, stairEditorValidation, stairScanFor, stairScanPreview } from './stairEditor';
import { seedStairParams } from './stairSeed';
import { stairFits } from './stairDefaults';
import { stairScanEstimatedTread, type StairScanObject } from './stairFromScan';

/** P3-6l: the editor action, the selectors, "Alana sığdır" and the seed use the scanned stairs boxes. Synthetic boxes only. */
const HALF_PI = Math.PI / 2;
const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const box = (width: number, depth: number, height: number, x: number, y: number, z: number, rotationY = 0): StairScanObject => ({
  category: 'structure.stairs', width, depth, height, position: { x, y, z }, rotationY,
});
// An L: up along +z (x 0.1..1.1), then along +x. 16 risers, 2.8 m, going 0.21 m (the scan's usability gate refuses under 0.20 m).
const L_BOXES = [box(1, 2, 1.4, 0.6, 0, 1), box(1, 2, 1.4, 2.1, 1.4, 2, -HALF_PI)];
const levels = [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }];
const space = (id: string, levelId: string, poly: Vec2[], over: Record<string, unknown> = {}, roomOver: Record<string, unknown> = {}) => ({
  id, levelId, kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `r-${id}`, name: id, floorPolygon: poly, ceilingHeight: 2.6, openings: [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false, ...roomOver },
  ...over,
});
const ctx = (lower: unknown, upper: unknown = space('b', 'L1', rect(4, 3))): HomePlanInput =>
  ({ levels, spaces: [lower, upper], connections: [] }) as unknown as HomePlanInput;
const scanned = (over: Record<string, unknown> = {}, objects: StairScanObject[] = L_BOXES) =>
  space('a', 'L0', rect(3.2, 2.5), over, { hasCapturedStairs: true, stairObjects: objects });

describe('editor: Taramadaki merdivene oturt', () => {
  it('the button shows only when the lower room has flight boxes', () => {
    const withBoxes = createStairEditorState(ctx(scanned()), { lowerSpaceId: 'a', upperSpaceId: 'b' });
    expect(stairEditorHasScan(withBoxes, ctx(scanned()))).toBe(true);
    const plain = ctx(space('a', 'L0', rect(2.8, 2.2), { kind: 'STAIR_HALL' }));
    const none = createStairEditorState(plain, { lowerSpaceId: 'a', upperSpaceId: 'b' });
    expect(stairEditorHasScan(none, plain)).toBe(false);
    expect(stairEditorScan(none, plain)).toBeNull();
    expect(stairEditorReducer(none, { type: 'applyScan' }, plain)).toBe(none);
    const low = ctx(scanned({}, [box(1, 1, 0.2, 1, 0, 1)]));
    expect(stairEditorHasScan(createStairEditorState(low, { lowerSpaceId: 'a', upperSpaceId: 'b' }), low)).toBe(false);
  });

  it('applyScan replaces the draft in one undo step and flags it; the next edit clears the flag; nothing else changes', () => {
    const c = ctx(scanned());
    const st = createStairEditorState(c, { lowerSpaceId: 'a', upperSpaceId: 'b' });
    const before = st.draft;
    const next = stairEditorReducer(st, { type: 'applyScan' }, c);
    expect(next.draft).toMatchObject({ type: 'L', turn: 'LEFT', width: 1, riserCount: 16 });
    expect(next.scanApplied).toBe(true);
    expect(next.history).toEqual([before]);
    expect(next.lowerSpaceId).toBe('a');
    expect(stairEditorValidation(next, c).ok).toBe(true);
    const edited = stairEditorReducer(next, { type: 'setWidth', value: 1.1 }, c);
    expect(edited.scanApplied).toBeUndefined();
    const undone = stairEditorReducer(next, { type: 'undo' }, c);
    expect(undone.draft).toEqual(before);
    expect(undone.scanApplied).toBeUndefined();
    // A drag in progress keeps the note.
    expect(stairEditorReducer(next, { type: 'dragStart' }, c).scanApplied).toBe(true);
  });

  it('a stair the user edited is never changed without the press (nothing runs on its own)', () => {
    const c = ctx(scanned());
    let st = createStairEditorState(c, { lowerSpaceId: 'a', upperSpaceId: 'b' });
    st = stairEditorReducer(st, { type: 'setWidth', value: 1.3 }, c);
    expect(st.draft.width).toBe(1.3);
    expect(stairEditorReducer(st, { type: 'nudge', dx: 0.1, dz: 0 }, c).draft.width).toBe(1.3);
  });

  it('when the layout is not recognised the selector explains and applyScan does nothing', () => {
    const four = [box(1, 1.6, 0.8, 0.6, 0, 0.8), box(1, 1.6, 0.8, 1.9, 0.8, 1.6, -HALF_PI), box(1, 1.6, 0.8, 3, 1.6, 0.8), box(1, 1.6, 0.8, 4.3, 2.4, 1.6, -HALF_PI)];
    const c = ctx(scanned({}, four));
    const st = createStairEditorState(c, { lowerSpaceId: 'a', upperSpaceId: 'b' });
    const s = stairEditorScan(st, c)!;
    expect(s.homeParams).toBeNull();
    expect(s.reasons.map((r) => r.code)).toContain('LAYOUT_UNRECOGNISED');
    expect(stairEditorReducer(st, { type: 'applyScan' }, c)).toBe(st);
  });

  it('a suggestion that does not fit the hall: no homeParams, applyScan keeps the draft, the button is still offered; Alana sığdır uses the usual fit', () => {
    const c = ctx(space('a', 'L0', rect(1.4, 3.4), {}, { hasCapturedStairs: true, stairObjects: L_BOXES }));
    const st = createStairEditorState(c, { lowerSpaceId: 'a', upperSpaceId: 'b' });
    expect(stairEditorHasScan(st, c)).toBe(true);
    const s = stairEditorScan(st, c)!;
    expect(s.fits).toBe(false);
    expect(s.homeParams).toBeNull();
    expect(s.reasons.map((r) => r.code)).toContain('OUTSIDE_HALL');
    expect(stairScanFor(c, 'a', 'b')!.homeParams).toBeNull();
    expect(stairEditorReducer(st, { type: 'applyScan' }, c)).toBe(st);
    // "Alana sığdır" never takes a pose that does not fit: with the type of the (rejected) suggestion it is the plain fit.
    const L = stairEditorReducer(st, { type: 'setType', value: 'L' }, c);
    const fitted = stairEditorReducer(L, { type: 'fit' }, c);
    expect(fitted.draft.origin).not.toEqual([0.6, 0]);
  });

  it('Alana sığdır seats the stair at the scan placement when the type matches and it fits there; else the usual fit', () => {
    const c = ctx(scanned());
    let st = createStairEditorState(c, { lowerSpaceId: 'a', upperSpaceId: 'b' });
    st = stairEditorReducer(st, { type: 'applyScan' }, c);
    st = stairEditorReducer(st, { type: 'nudge', dx: 0.3, dz: 0.2 }, c);
    const fitted = stairEditorReducer(st, { type: 'fit' }, c);
    expect(fitted.draft.direction).toBeCloseTo(-HALF_PI, 9);
    expect(fitted.draft.origin[0]).toBeCloseTo(0.6, 6);
    expect(fitted.draft.origin[1]).toBeCloseTo(0, 6);
    // A different type: the plain fit decides (not the scan's pose).
    const straight = stairEditorReducer(createStairEditorState(c, { lowerSpaceId: 'a', upperSpaceId: 'b' }), { type: 'setType', value: 'STRAIGHT' }, c);
    const plain = stairEditorReducer(straight, { type: 'fit' }, c);
    expect(plain.draft.origin).not.toEqual([0.6, 0]);
  });
});

describe('seed: the scan first', () => {
  const input = (lower: unknown) => ({ levels, spaces: [lower, space('b', 'L1', (lower as { room: { floorPolygon: Vec2[] } }).room.floorPolygon, { kind: 'STAIR_HALL' }), space('n0', 'L0', rect(3, 3), { x: 20 }), space('n1', 'L1', rect(3, 3), { x: 20 })] }) as never;
  const ids = { spaceAId: 'a', spaceBId: 'b' };

  // A comfortable L (16 risers, going 0.27 m) with 0.6 m clear in front of the foot (z 0.7) and beyond the top, in a 4.2 x 3.8 hall.
  const comfy = (dz: number) => [box(1, 2.4, 1.4, 0.6, 0, 1.9 + dz), box(1, 2.4, 1.4, 2.3, 1.4, 3.1 + dz, -HALF_PI)];
  const roomy = (objects: StairScanObject[], roomOver: Record<string, unknown> = {}) =>
    space('a', 'L0', rect(4.2, 3.8), {}, { hasCapturedStairs: true, stairObjects: objects, ...roomOver });

  it('a hall with flight boxes seeds the stair they describe', () => {
    const p = seedStairParams(input(roomy(comfy(0))), ids)!;
    expect(p).not.toBeNull();
    expect(p).toMatchObject({ type: 'L', turn: 'LEFT', width: 1, riserCount: 16, direction: -HALF_PI });
    expect(p.origin[0]).toBeCloseTo(0.6, 6);
    expect(p.origin[1]).toBeCloseTo(0.7, 6);
    expect(p.railings).toMatchObject({ stairwellGuard: true });
    expect(stairFits(p, rect(4.2, 3.8), 0, 2.8)).toBe(true);
  });

  const atScan = (p: StairParams | null) => !!p && p.type === 'L' && Math.abs(p.origin[0] - 0.6) < 1e-6 && Math.abs(p.origin[1] - 0.7) < 1e-6;

  it('the scan seed keeps the clearances: a foot against the wall or a door strip in the way fall back to the shape seed', () => {
    // Foot on the wall (z 0.1): not the 0.6 m the foot needs in front of the first riser.
    const wall = seedStairParams(input(roomy(comfy(-0.6))), ids);
    expect(wall === null || !(wall.type === 'L' && Math.abs(wall.origin[0] - 0.6) < 1e-6 && Math.abs(wall.origin[1] - 0.1) < 1e-6)).toBe(true);
    // A door on the left wall: the footprint (0.1 m off that wall) overlaps the door's 0.6 m strip.
    const withDoor = seedStairParams(input(roomy(comfy(0), { openings: [{ type: 'DOOR', wallIndex: 3, offset: 1, width: 0.9, height: 2.0, sillHeight: 0 }] })), ids);
    expect(atScan(withDoor)).toBe(false);
    // The same hall without the door seeds from the scan, so the door is what changed it.
    expect(atScan(seedStairParams(input(roomy(comfy(0))), ids))).toBe(true);
  });

  it('the scan seed keeps the comfort warnings: a stair that is too steep or too short a going falls back', () => {
    // The first L boxes (16 risers over 1.6 + 1.6 m: going 0.157 m, TREAD_SHORT) are refused even with clear arrival areas.
    const steep = [box(1, 1.6, 1.4, 0.6, 0, 1.5), box(1, 1.6, 1.4, 1.9, 1.4, 2.3, -HALF_PI)];
    expect(atScan(seedStairParams(input(roomy(steep)), ids))).toBe(false);
  });

  it('a low-confidence scan (does not fit the hall) falls back to the hall-shape seed', () => {
    const small = space('a', 'L0', rect(1.4, 3.4), {}, { hasCapturedStairs: true, stairObjects: L_BOXES });
    const p = seedStairParams(input(small), ids);
    // The scan stair would stick out of a 1.4 m hall; whatever the fallback gives is not the scan's L along +z at x 0.6.
    expect(p === null || !(p.type === 'L' && Math.abs(p.origin[0] - 0.6) < 1e-6 && Math.abs(p.origin[1]) < 1e-6)).toBe(true);
  });

  it('a hall without flight boxes still seeds from its shape', () => {
    const plain = space('a', 'L0', rect(2.6, 4.2), { kind: 'STAIR_HALL' });
    expect(seedStairParams(input(plain), ids)!.type).toBe('U');
  });
});

describe('editor: the panel\'s preview reads with the draft\'s riser count', () => {
  // The owner-like stair hall: three boxes that are a winder turn's quarters, 3.2 m up.
  const HALL: Vec2[] = [[0, 0], [2.99, 0], [2.99, 0.19], [2.66, 0.19], [2.66, 1.64], [0, 1.64]];
  const TURN = [box(1.1, 1.64, 1.31, 0.55, 0, 0.82, Math.PI), box(0.99, 1.66, 1.28, 1.83, 1.33, 1.14, -HALF_PI), box(1.07, 0.64, 0.74, 2.13, 2.18, 0.79, 0)];
  const home = { levels: [levels[0], { id: 'L1', sortOrder: 1, elevation: 3.2 }], spaces: [space('a', 'L0', HALL, {}, { hasCapturedStairs: true, stairObjects: TURN }), space('b', 'L1', rect(4, 3))], connections: [] } as unknown as HomePlanInput;

  it('15 risers: offered (U on winders) with the tread marked as a guess; the default count for the rise (19): refused, as without a draft', () => {
    const at15 = stairScanPreview(home, 'a', 'b', 15)!;
    expect(at15.homeParams).not.toBeNull();
    expect(at15.homeParams!.type).toBe('U');
    expect(at15.homeParams!.riserCount).toBe(15);
    expect(stairScanEstimatedTread(at15)).toBe(at15.params!.treadDepth);
    expect(stairScanPreview(home, 'a', 'b', 19)!.homeParams).toBeNull();
    expect(stairScanFor(home, 'a', 'b')!.homeParams).toBeNull();
  });

  it('agrees with the press: the reducer\'s reading with the whole 15-riser draft gives the same stair', () => {
    const s0 = createStairEditorState(home, { lowerSpaceId: 'a', upperSpaceId: 'b' });
    const s15 = { ...s0, draft: { ...s0.draft, riserCount: 15 } };
    const pressed = stairEditorReducer(s15, { type: 'applyScan' }, home);
    expect(pressed.scanApplied).toBe(true);
    const preview = stairScanPreview(home, 'a', 'b', 15)!.homeParams!;
    expect(pressed.draft).toMatchObject({ type: preview.type, riserCount: preview.riserCount, treadDepth: preview.treadDepth, width: preview.width });
  });

  it('no stairs boxes, an unknown room: null', () => {
    expect(stairScanPreview(home, 'b', 'a', 15)).toBeNull();
    expect(stairScanPreview(home, 'zz', 'b', 15)).toBeNull();
  });
});
