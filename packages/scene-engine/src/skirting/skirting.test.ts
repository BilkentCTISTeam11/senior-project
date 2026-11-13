import { describe, expect, it } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type Baseboard, type RoomDocument, type SceneDocument, type Vec2 } from '@keyif/scene-schema';
import { validateScene } from '../validation';
import { changedSkirting } from './changed';
import { skirtingIssues } from './issues';
import { SKIRTING_PROFILE_IDS, isKnownSkirtingProfile, resolveSkirtingProfile } from './profiles';
import { defaultSkirtingStyle, resolveSkirtingWalls } from './resolve';

// Rectangle 4 x 3: walls start at (0,0) (0), (4,0) (1), (4,3) (2), (0,3) (3), counter-clockwise.
const polygon = rectangularRoomPolygon(4, 3);
const room = (floorPolygon: Vec2[] = polygon): RoomDocument => ({
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon, ceilingHeight: 2.7,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
});
const base = { key: 'wall/paint-white', height: 0.1 };
const sceneOf = (baseboard?: Baseboard): SceneDocument => ({ ...emptyScene('room'), ...(baseboard ? { baseboard } : {}) });
const wall = (wallIndex: number, at: Vec2, extra: object = {}) => ({ wallIndex, at, enabled: true, ...extra });
const polyStarts = (r: RoomDocument) => r.floorPolygon;

describe('profile registry (CV2-25a1, F1)', () => {
  it('knows flat, chamfered, bullnose; anything else renders flat and never throws', () => {
    expect([...SKIRTING_PROFILE_IDS]).toEqual(['flat', 'chamfered', 'bullnose']);
    expect(resolveSkirtingProfile(undefined)).toBe('flat');
    expect(resolveSkirtingProfile('bullnose')).toBe('bullnose');
    for (const unknown of ['ogee', 'future-2', '', 'Flat', 'constructor', '__proto__']) {
      expect(isKnownSkirtingProfile(unknown)).toBe(false);
      expect(resolveSkirtingProfile(unknown)).toBe('flat');
    }
  });
});

describe('resolveSkirtingWalls (CV2-25 §3.1)', () => {
  it('no baseboard: nothing; legacy baseboard: every wall enabled with the room default', () => {
    expect(resolveSkirtingWalls(room(), sceneOf())).toEqual({ walls: [], orphans: [] });
    const out = resolveSkirtingWalls(room(), sceneOf(base));
    expect(out.walls.map((w) => [w.wallIndex, w.enabled, w.overrideIndex])).toEqual([[0, true, null], [1, true, null], [2, true, null], [3, true, null]]);
    expect(out.walls[0]!.style).toEqual(base);
    expect(out.orphans).toEqual([]);
  });

  it('the default style carries only the present fields', () => {
    expect(defaultSkirtingStyle({ ...base, thickness: 0.02, profile: 'bullnose', matchFloor: true })).toEqual({
      key: base.key, height: 0.1, thickness: 0.02, profile: 'bullnose', matchFloor: true,
    });
  });

  it('inherit (enabled without style), snapshot style, and enabled:false', () => {
    const style = { key: 'skirting/oak', height: 0.12, profile: 'chamfered' };
    const out = resolveSkirtingWalls(room(), sceneOf({
      ...base, profile: 'flat', wallOverrides: [wall(0, [0, 0]), wall(1, [4, 0], { style }), wall(2, [4, 3], { enabled: false })],
    }));
    expect(out.walls[0]).toMatchObject({ enabled: true, overrideIndex: 0, style: { key: base.key, profile: 'flat' } });
    expect(out.walls[1]).toMatchObject({ enabled: true, overrideIndex: 1, style });
    expect(out.walls[2]).toMatchObject({ enabled: false, overrideIndex: 2 });
    expect(out.walls[3]).toMatchObject({ enabled: true, overrideIndex: null });
  });

  it('matches within 1e-3 m and not beyond', () => {
    const near = resolveSkirtingWalls(room(), sceneOf({ ...base, wallOverrides: [wall(1, [4.0005, 0.0004], { enabled: false })] }));
    expect(near.walls[1]!.enabled).toBe(false);
    const far = resolveSkirtingWalls(room(), sceneOf({ ...base, wallOverrides: [wall(1, [4.002, 0], { enabled: false })] }));
    expect(far.walls[1]!.enabled).toBe(true);
    expect(far.orphans.map((o) => o.reason)).toEqual(['no-match']);
  });

  it('a wrong index follows the one wall that starts at `at` (insert/delete shifted the indices)', () => {
    const out = resolveSkirtingWalls(room(), sceneOf({ ...base, wallOverrides: [wall(2, [0, 3], { enabled: false })] }));
    expect(out.walls.map((w) => w.enabled)).toEqual([true, true, true, false]);
    expect(out.walls[3]!.wallIndex).toBe(3);
    expect(out.orphans).toEqual([]);
    // An index out of range follows the point too, and never throws.
    const high = resolveSkirtingWalls(room(), sceneOf({ ...base, wallOverrides: [wall(99, [4, 3], { enabled: false })] }));
    expect(high.walls[2]!.enabled).toBe(false);
  });

  it('orphans: no match, and two matches (both walls start at `at`); kept with a reason, the default applies, never reassigned', () => {
    const pinched = room([[0, 0], [2, 0], [2, 0], [2, 2], [0, 2]]);
    const two = resolveSkirtingWalls(pinched, sceneOf({ ...base, wallOverrides: [wall(4, [2, 0], { enabled: false })] }));
    expect(two.orphans.map((o) => [o.overrideIndex, o.reason])).toEqual([[0, 'ambiguous']]);
    expect(two.walls.every((w) => w.enabled)).toBe(true);
    const none = resolveSkirtingWalls(room(), sceneOf({ ...base, wallOverrides: [wall(0, [9, 9], { enabled: false })] }));
    expect(none.orphans[0]!.override.wallIndex).toBe(0);
    expect(none.walls.every((w) => w.enabled && w.overrideIndex === null)).toBe(true);
  });

  it('two overrides claiming one wall: the first wins, the later is an orphan', () => {
    const out = resolveSkirtingWalls(room(), sceneOf({
      ...base, wallOverrides: [wall(0, [0, 0], { enabled: false }), wall(5, [0.0005, 0])],
    }));
    expect(out.walls[0]).toMatchObject({ enabled: false, overrideIndex: 0 });
    expect(out.orphans.map((o) => [o.overrideIndex, o.reason])).toEqual([[1, 'claimed']]);
  });

  it('an exact match is never beaten by an earlier follower (two passes): the follower is the orphan', () => {
    // A (index 5, out of range) points at wall 1's start; B (index 1) is the exact match for it and comes later in the array.
    const out = resolveSkirtingWalls(room(), sceneOf({
      ...base, wallOverrides: [wall(5, [4, 0], { enabled: false }), wall(1, [4, 0], { style: { key: 'skirting/oak', height: 0.12 } })],
    }));
    expect(out.walls[1]).toMatchObject({ enabled: true, overrideIndex: 1, style: { key: 'skirting/oak' } });
    expect(out.orphans.map((o) => [o.overrideIndex, o.reason])).toEqual([[0, 'claimed']]);
    // Without the exact match the follower still follows.
    expect(resolveSkirtingWalls(room(), sceneOf({ ...base, wallOverrides: [wall(5, [4, 0], { enabled: false })] })).walls[1]!.enabled).toBe(false);
  });

  it('works on the counter-clockwise polygon: a clockwise room resolves like its mirror', () => {
    const cw = room([...polygon].reverse());
    // reversed [(0,0),(4,0),(4,3),(0,3)] = [(0,3),(4,3),(4,0),(0,0)] -> ensureCounterClockwise reverses it back to the original.
    const out = resolveSkirtingWalls(cw, sceneOf({ ...base, wallOverrides: [wall(1, [4, 0], { enabled: false })] }));
    expect(out.walls[1]!.enabled).toBe(false);
    expect(polyStarts(cw)).toHaveLength(4);
  });

  it('is deterministic and does not mutate its inputs', () => {
    const scene = sceneOf({ ...base, wallOverrides: [wall(1, [4, 0], { enabled: false })] });
    const frozen = JSON.stringify(scene);
    expect(resolveSkirtingWalls(room(), scene)).toEqual(resolveSkirtingWalls(room(), scene));
    expect(JSON.stringify(scene)).toBe(frozen);
  });
});

describe('skirting WARNINGs (CV2-25a1, §3.2)', () => {
  const codes = (board: Baseboard) => skirtingIssues(room(), sceneOf(board)).map((i) => [i.code, i.severity, i.details]);

  it('nothing without the new fields, for a known profile, or a resolved override', () => {
    expect(skirtingIssues(room(), sceneOf())).toEqual([]);
    expect(codes(base)).toEqual([]);
    expect(codes({ ...base, profile: 'chamfered', wallOverrides: [wall(0, [0, 0])] })).toEqual([]);
  });

  it('BASEBOARD_PROFILE_UNKNOWN for an unknown default or override profile', () => {
    expect(codes({ ...base, profile: 'ogee' })).toEqual([['BASEBOARD_PROFILE_UNKNOWN', 'WARNING', { profile: 'ogee' }]]);
    expect(codes({ ...base, wallOverrides: [wall(1, [4, 0], { style: { key: 'a', height: 0.1, profile: 'x-1' } })] })).toEqual([
      ['BASEBOARD_PROFILE_UNKNOWN', 'WARNING', { profile: 'x-1', wallIndex: 1 }],
    ]);
  });

  it('BASEBOARD_WALL_UNRESOLVED per orphan override', () => {
    expect(codes({ ...base, wallOverrides: [wall(0, [9, 9]), wall(1, [4, 0])] })).toEqual([['BASEBOARD_WALL_UNRESOLVED', 'WARNING', { wallIndex: 0 }]]);
  });

  it('validateScene reports them as WARNINGs and never blocks the save', () => {
    const result = validateScene(room(), sceneOf({ ...base, profile: 'ogee', wallOverrides: [wall(0, [9, 9])] }), new Map());
    const mine = result.issues.filter((i) => i.code.startsWith('BASEBOARD_'));
    expect(mine.map((i) => [i.code, i.severity])).toEqual([['BASEBOARD_PROFILE_UNKNOWN', 'WARNING'], ['BASEBOARD_WALL_UNRESOLVED', 'WARNING']]);
    expect(result.ok).toBe(true);
    expect(validateScene(room(), sceneOf(base), new Map()).issues.filter((i) => i.code.startsWith('BASEBOARD_'))).toEqual([]);
  });
});

describe('changedSkirting (flag change test)', () => {
  const o1 = wall(0, [0, 0], { enabled: false });
  const rich: Baseboard = { ...base, profile: 'chamfered', matchFloor: true, wallOverrides: [o1, wall(1, [4, 0])] };

  it('new or changed content is a change', () => {
    expect(changedSkirting(undefined, { ...base, profile: 'flat' })).toBe(true);
    expect(changedSkirting(base, { ...base, profile: 'flat' })).toBe(true);
    expect(changedSkirting(rich, { ...rich, profile: 'bullnose' })).toBe(true);
    expect(changedSkirting(rich, { ...rich, matchFloor: undefined, productId: '0b9a7c1e-6f1d-4a5b-9c2e-3d4f5a6b7c8d' })).toBe(true);
    expect(changedSkirting(rich, { ...rich, wallOverrides: [o1, wall(1, [4, 0]), wall(2, [4, 3])] })).toBe(true);
    expect(changedSkirting(rich, { ...rich, wallOverrides: [{ ...o1, enabled: true }, wall(1, [4, 0])] })).toBe(true);
    expect(changedSkirting(rich, { ...rich, wallOverrides: [o1, wall(1, [4, 0], { style: { key: 'a', height: 0.1 } })] })).toBe(true);
    const styled = wall(1, [4, 0], { style: { key: 'a', height: 0.1, profile: 'flat' } });
    const withStyle: Baseboard = { ...rich, wallOverrides: [o1, styled] };
    expect(changedSkirting(withStyle, { ...rich, wallOverrides: [o1, wall(1, [4, 0], { style: { key: 'a', height: 0.1, profile: 'bullnose' } })] })).toBe(true);
    expect(changedSkirting(withStyle, { ...rich, wallOverrides: [o1, wall(1, [4, 0], { style: { key: 'a', height: 0.1, profile: 'flat', matchFloor: true } })] })).toBe(true);
  });

  it('unchanged and removal-only edits are not', () => {
    expect(changedSkirting(undefined, undefined)).toBe(false);
    expect(changedSkirting(rich, rich)).toBe(false);
    expect(changedSkirting(rich, structuredClone(rich))).toBe(false);
    expect(changedSkirting(rich, undefined)).toBe(false);
    expect(changedSkirting(rich, base)).toBe(false);
    expect(changedSkirting(rich, { ...base, matchFloor: true, wallOverrides: rich.wallOverrides! })).toBe(false);
    expect(changedSkirting(rich, { ...rich, wallOverrides: [o1] })).toBe(false);
    expect(changedSkirting(rich, { ...rich, wallOverrides: [] })).toBe(false);
    // An empty list counts as absent: a legacy baseboard with [] is not skirting content.
    expect(changedSkirting(base, { ...base, wallOverrides: [] })).toBe(false);
    expect(changedSkirting(undefined, { ...base, wallOverrides: [] })).toBe(false);
    // Narrowing inside an override: dropping a style field or the style, enabled true -> false, a moved wallIndex.
    const styled = wall(1, [4, 0], { style: { key: 'a', height: 0.1, profile: 'flat', matchFloor: true as const } });
    const withStyle: Baseboard = { ...rich, wallOverrides: [o1, styled] };
    expect(changedSkirting(withStyle, { ...rich, wallOverrides: [o1, wall(1, [4, 0], { style: { key: 'a', height: 0.1, profile: 'flat' } })] })).toBe(false);
    expect(changedSkirting(withStyle, { ...rich, wallOverrides: [o1, wall(1, [4, 0])] })).toBe(false);
    expect(changedSkirting(withStyle, { ...rich, wallOverrides: [o1, { ...wall(1, [4, 0]), enabled: false }] })).toBe(false);
    expect(changedSkirting(withStyle, { ...rich, wallOverrides: [o1, { ...styled, wallIndex: 3 }] })).toBe(false);
    // Legacy fields alone are not skirting-v1 content.
    expect(changedSkirting(base, { key: 'wall/paint-sage', height: 0.12, thickness: 0.02 })).toBe(false);
    expect(changedSkirting(rich, { ...rich, height: 0.15, key: 'wall/paint-sage' })).toBe(false);
  });
});
