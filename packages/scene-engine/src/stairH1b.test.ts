import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import type { HomePlanConnection, HomePlanInput } from './homePlan';
import { homeStairs } from './homeStairs';
import { levelFloorReference } from './levelFloor';
import {
  createStairEditorState,
  stairEditorCanUndo,
  stairEditorPlacement,
  stairEditorReducer,
  stairEditorV2View,
  stairEditorWarnings,
  type StairEditorAction,
  type StairEditorState,
} from './stairEditor';
import { stairFootprintCentre } from './stairDefaults';
import { spaceFocus, stairFocus } from './stairFocus';

const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const room = (id: string, poly: Vec2[] = rect(8, 4), openings: unknown[] = []) => ({
  id: `r-${id}`, name: id, floorPolygon: poly, ceilingHeight: 2.6, openings, structureOpenings: [], structures: [], raisedAreas: [], invalid: false,
});
const sp = (id: string, levelId: string, over: Record<string, unknown> = {}) => ({
  id, levelId, kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true, room: room(id), ...over,
});
const levels = [
  { id: 'L0', sortOrder: 0, elevation: 0 },
  { id: 'L1', sortOrder: 1, elevation: 2.8 },
  { id: 'L2', sortOrder: 2, elevation: 5.6 },
];
const straight = (origin: Vec2, over: Record<string, unknown> = {}) => ({ version: 1, type: 'STRAIGHT', origin, direction: 0, width: 1, riserCount: 14, treadDepth: 0.25, ...over });
const uStair = (origin: Vec2) => ({ version: 1, type: 'U', turn: 'LEFT', origin, direction: 0, width: 1, riserCount: 14, flightSplit: 7, treadDepth: 0.25, flightGap: 0.1 });
const conn = (id: string, a: string, b: string | null, params: unknown): HomePlanConnection =>
  ({ id, kind: 'STAIR', spaceAId: a, spaceBId: b, openingAId: null, openingBId: null, stale: false, params }) as HomePlanConnection;
const input = (connections: HomePlanConnection[], spaces: unknown[]): HomePlanInput => ({ levels, spaces, connections }) as unknown as HomePlanInput;
const base2 = [sp('a', 'L0'), sp('b', 'L1')];
const codes = (s: { warnings: { code: string }[] }) => s.warnings.map((w) => w.code);

describe('homeStairs wall contact wiring (h1b.1)', () => {
  const rails = { inner: { kind: 'BALUSTER' }, outer: { kind: 'BALUSTER' } };
  const withRails = (origin: Vec2) => straight(origin, { version: 2, railings: rails });
  it('a stair against a lower-room wall gets autoWall on that side', () => {
    // walking +X: left edge is z = origin.z - 0.5 = 0 (the wall z = 0), right edge z = 1
    const [s] = homeStairs(input([conn('c1', 'a', 'b', withRails([1, 0.5]))], base2));
    expect(s!.railings!.autoWall).toEqual(expect.objectContaining({ left: true, right: false }));
    expect(s!.railings!.paths.map((p) => p.kind)).toContain('wall');
  });
  it('a free-standing stair has no autoWall', () => {
    const [s] = homeStairs(input([conn('c1', 'a', 'b', withRails([1, 2]))], base2));
    expect(s!.railings!.autoWall.left || s!.railings!.autoWall.right).toBe(false);
  });
  it('a clockwise room polygon gives the same result', () => {
    const cw = rect(8, 4).reverse();
    const [s] = homeStairs(input([conn('c1', 'a', 'b', withRails([1, 0.5]))], [sp('a', 'L0', { room: room('a', cw) }), sp('b', 'L1')]));
    expect(s!.railings!.autoWall.left).toBe(true);
  });
  it('a door over the whole wall removes the contact', () => {
    const door = { id: 'o1', type: 'DOOR', wallIndex: 0, offset: 0, width: 8, height: 2.1, sillHeight: 0 };
    const [s] = homeStairs(input([conn('c1', 'a', 'b', withRails([1, 0.5]))], [sp('a', 'L0', { room: room('a', rect(8, 4), [door]) }), sp('b', 'L1')]));
    expect(s!.railings!.autoWall.left).toBe(false);
  });
  it('an explicit wallSide NONE keeps the auto-wall off', () => {
    const [s] = homeStairs(input([conn('c1', 'a', 'b', { ...withRails([1, 0.5]), wallSide: 'NONE' })], base2));
    expect(s!.railings!.autoWall.left).toBe(false);
  });
  it('walls of a level strictly between lower and upper count too', () => {
    const [s] = homeStairs(input([conn('c1', 'a', 'c', withRails([1, 0.5]))], [sp('a', 'L0', { room: room('a', rect(8, 4)) }), sp('b', 'L1'), sp('c', 'L2')]));
    expect(s!.layout).not.toBeNull();
    expect(s!.railings!.autoWall.left).toBe(true); // the L0 room's wall; the L1 room is checked as well, no throw
  });
});

describe('stair overlap (h1b.2)', () => {
  const overlapOf = (s: { warnings: { code: string; value: number }[] }) => s.warnings.find((w) => w.code === 'STAIR_OVERLAP');
  it('two stairs on the same level overlapping: both warn with the area', () => {
    const stairs = homeStairs(input([conn('c1', 'a', 'b', straight([1, 1])), conn('c2', 'a', 'b', straight([2, 1.5]))], base2));
    for (const s of stairs) expect(overlapOf(s)!.value).toBeGreaterThan(0.5);
    expect(stairs[0]!.warnings.find((w) => w.code === 'STAIR_OVERLAP')!.otherConnectionId).toBe('c2');
  });
  it('apart: no warning', () => {
    const stairs = homeStairs(input([conn('c1', 'a', 'b', straight([1, 1])), conn('c2', 'a', 'b', straight([1, 3]))], base2));
    for (const s of stairs) expect(codes(s)).not.toContain('STAIR_OVERLAP');
  });
  it('touching edges: no warning', () => {
    // widths 1 at z 1 and z 2: the sides meet at z = 1.5
    const stairs = homeStairs(input([conn('c1', 'a', 'b', straight([1, 1])), conn('c2', 'a', 'b', straight([1, 2]))], base2));
    for (const s of stairs) expect(codes(s)).not.toContain('STAIR_OVERLAP');
  });
  const three = [sp('a', 'L0'), sp('b', 'L1'), sp('c', 'L2')];
  it('stacked identical U stairs (L0-L1 and L1-L2): no warning', () => {
    const stairs = homeStairs(input([conn('c1', 'a', 'b', uStair([1, 1])), conn('c2', 'b', 'c', uStair([1, 1]))], three));
    expect(stairs.every((s) => s.layout !== null)).toBe(true);
    for (const s of stairs) expect(codes(s)).not.toContain('STAIR_OVERLAP');
  });
  it('a stair standing in the stairwell opening of the one below: both warn', () => {
    const stairs = homeStairs(input([conn('c1', 'a', 'b', straight([1, 1])), conn('c2', 'b', 'c', straight([3.5, 1]))], three));
    expect(stairs[0]!.stairwell.length).toBeGreaterThan(0);
    for (const s of stairs) expect(overlapOf(s)!.value).toBeGreaterThan(0.1);
  });
  it('a stair starting beyond the opening: no warning', () => {
    const stairs = homeStairs(input([conn('c1', 'a', 'b', straight([1, 1])), conn('c2', 'b', 'c', straight([5.6, 1]))], three));
    for (const s of stairs) expect(codes(s)).not.toContain('STAIR_OVERLAP');
  });
  it('editor placement: overlapsOther follows the draft against the other stairs', () => {
    const conns = [conn('c1', 'a', 'b', straight([1, 1])), conn('c2', 'a', 'b', straight([2, 1.5]))];
    const ctx = input(conns, base2);
    let st = createStairEditorState(ctx, { connection: { id: 'c2', spaceAId: 'a', spaceBId: 'b', params: conns[1]!.params } });
    expect(stairEditorPlacement(st, ctx).overlapsOther).toBe(true);
    st = stairEditorReducer(st, { type: 'moveCentreTo', point: [5, 3.2] }, ctx);
    expect(stairEditorPlacement(st, ctx).overlapsOther).toBe(false);
    // a stair alone never overlaps itself
    const solo = input([conns[0]!], base2);
    const st1 = createStairEditorState(solo, { connection: { id: 'c1', spaceAId: 'a', spaceBId: 'b', params: conns[0]!.params } });
    expect(stairEditorPlacement(st1, solo).overlapsOther).toBe(false);
    // a new stair (no connection id yet) is checked as well
    const fresh = createStairEditorState(solo, { lowerSpaceId: 'a', upperSpaceId: 'b' });
    const moved = stairEditorReducer(fresh, { type: 'moveCentreTo', point: [2.5, 1] }, solo);
    expect(stairEditorPlacement(moved, solo).overlapsOther).toBe(true);
  });
});

describe('floor mismatch (h1b.3)', () => {
  // The "Evim" shape: a stair hall recorded at -1.001, the other rooms of the level between -0.18 and +0.14.
  const evim = (hall: number) => [
    sp('a', 'L0', { kind: 'STAIR_HALL', elevation: hall }),
    sp('r1', 'L0', { elevation: -0.18 }),
    sp('r2', 'L0', { elevation: 0.14 }),
    sp('r3', 'L0', { elevation: 0.0 }),
    sp('b', 'L1'),
  ];
  const p = straight([1, 1], { riserCount: 20 });
  it('value about -1.0, side lower, info severity, space id in the payload', () => {
    const [s] = homeStairs(input([conn('c1', 'a', 'b', p)], evim(-1.001)));
    const w = s!.warnings.filter((x) => x.code === 'STAIR_FLOOR_MISMATCH');
    expect(w).toHaveLength(1);
    expect(w[0]!.value).toBeCloseTo(-1.001, 3);
    expect(w[0]).toEqual(expect.objectContaining({ side: 'lower', spaceId: 'a', severity: 'info' }));
  });
  it('within 0.25 m: none', () => {
    const [s] = homeStairs(input([conn('c1', 'a', 'b', straight([1, 1]))], evim(-0.2)));
    expect(codes(s!)).not.toContain('STAIR_FLOOR_MISMATCH');
  });
  it('the upper end is checked too', () => {
    const spaces = [sp('a', 'L0'), sp('b', 'L1', { kind: 'STAIR_HALL', elevation: 0.5 }), sp('x', 'L1', { elevation: 0 })];
    const [s] = homeStairs(input([conn('c1', 'a', 'b', straight([1, 1]))], spaces));
    const w = s!.warnings.find((x) => x.code === 'STAIR_FLOOR_MISMATCH')!;
    expect(w).toEqual(expect.objectContaining({ side: 'upper', spaceId: 'b' }));
    expect(w.value).toBeCloseTo(0.5, 9);
  });
  it('levelFloorReference: median of the other placed non-hall spaces, null without any', () => {
    const ctx = input([], evim(-1.001));
    expect(levelFloorReference(ctx, 'L0', 'a')).toBeCloseTo(0, 9);
    expect(levelFloorReference(ctx, 'L0', 'r3')).toBeCloseTo((-0.18 + 0.14) / 2, 9); // r1, r2
    expect(levelFloorReference(ctx, 'L2', null)).toBeNull();
    expect(levelFloorReference(input([], [sp('a', 'L0', { kind: 'STAIR_HALL', elevation: -1 })]), 'L0', null)).toBeNull();
    expect(levelFloorReference(input([], [sp('u', 'L0', { elevation: 3, placed: false })]), 'L0', null)).toBeNull();
  });
  it('no reference room on the level: no mismatch warning (home and editor), not a bogus one against 0', () => {
    // The hall is the only room of its level (recorded at -1.001): there is nothing to compare it with.
    const spaces = [sp('a', 'L0', { kind: 'STAIR_HALL', elevation: -1.001 }), sp('b', 'L1')];
    const [s] = homeStairs(input([conn('c1', 'a', 'b', p)], spaces));
    expect(codes(s!)).not.toContain('STAIR_FLOOR_MISMATCH');
    const ctx = input([conn('c1', 'a', 'b', p)], spaces);
    const st = createStairEditorState(ctx, { connection: { id: 'c1', spaceAId: 'a', spaceBId: 'b', params: p } });
    expect(stairEditorWarnings(st, ctx).some((x) => x.code === 'STAIR_FLOOR_MISMATCH')).toBe(false);
  });
  it('the editor warnings carry it as well', () => {
    const ctx = input([conn('c1', 'a', 'b', p)], evim(-1.001));
    const st = createStairEditorState(ctx, { connection: { id: 'c1', spaceAId: 'a', spaceBId: 'b', params: p } });
    const w = stairEditorWarnings(st, ctx).find((x) => x.code === 'STAIR_FLOOR_MISMATCH')!;
    expect(w.spaceId).toBe('a');
    expect(w.side).toBe('lower');
    const ok = input([conn('c1', 'a', 'b', p)], evim(-0.1));
    expect(stairEditorWarnings(st, ok).some((x) => x.code === 'STAIR_FLOOR_MISMATCH')).toBe(false);
  });
});

describe('spaceFocus (h1b.4)', () => {
  const ctx = input([], [sp('r', 'L1', { x: 10, z: 20, elevation: 0.1, room: room('r', rect(4, 3)) })]);
  it('frames one room: centre, floor height and a radius from its size', () => {
    const f = spaceFocus(ctx, 'r')!;
    expect(f.target.x).toBeCloseTo(12, 9);
    expect(f.target.z).toBeCloseTo(21.5, 9);
    expect(f.target.y).toBeCloseTo(2.8 + 0.1 + 1.2, 9);
    expect(f.radius).toBeCloseTo(Math.hypot(4, 2.4, 3) / 2, 9);
    expect(Object.keys(f).sort()).toEqual(Object.keys(stairFocus(input([], base2), { spaceAId: 'a', spaceBId: 'b' })!).sort());
  });
  it('null for an unknown or missing space', () => {
    expect(spaceFocus(ctx, 'nope')).toBeNull();
    expect(spaceFocus(ctx, null)).toBeNull();
  });
});

describe('editor actions (h1b.5)', () => {
  const ctx = input([], base2);
  const start = (): StairEditorState => createStairEditorState(ctx, { lowerSpaceId: 'a', upperSpaceId: 'b' });
  const run = (s: StairEditorState, ...a: StairEditorAction[]) => a.reduce((acc, x) => stairEditorReducer(acc, x, ctx), s);
  it('setBalusterStyle sets the style and keeps kind, height and spacing', () => {
    const s = run(start(), { type: 'setRailingSide', side: 'inner', kind: 'BALUSTER', height: 1, spacing: 0.1 }, { type: 'setBalusterStyle', side: 'inner', style: 'TURNED' });
    expect(s.draft.railings!.inner).toEqual({ kind: 'BALUSTER', height: 1, spacing: 0.1, style: 'TURNED' });
    expect(stairEditorV2View(s).railings.inner.style).toBe('TURNED');
  });
  it('setRailingSide keeps a stored style', () => {
    const s = run(start(), { type: 'setBalusterStyle', side: 'outer', style: 'TURNED' }, { type: 'setRailingSide', side: 'outer', height: 1.1 }, { type: 'setRailingSide', side: 'outer', kind: 'GLASS' });
    expect(s.draft.railings!.outer!.style).toBe('TURNED');
    expect(s.draft.railings!.outer!.height).toBe(1.1);
    expect(s.draft.railings!.outer!.kind).toBe('GLASS');
  });
  it('setRailingSide without a style leaves none', () => {
    const s = run(start(), { type: 'setRailingSide', side: 'inner', kind: 'BALUSTER' });
    expect('style' in s.draft.railings!.inner!).toBe(false);
  });
  it('setGuardStyle sets railings.guard.style', () => {
    const s = run(start(), { type: 'setGuardStyle', style: 'TURNED' });
    expect(s.draft.railings!.guard).toEqual({ style: 'TURNED' });
    expect(stairEditorV2View(s).railings.guard.style).toBe('TURNED');
    expect(run(s, { type: 'setGuardStyle', style: 'SQUARE' }).draft.railings!.guard).toEqual({ style: 'SQUARE' });
  });
  it('invalid style values change nothing', () => {
    const s0 = start();
    expect(run(s0, { type: 'setGuardStyle', style: 'X' as never })).toBe(s0);
    expect(run(s0, { type: 'setBalusterStyle', side: 'inner', style: 'X' as never })).toBe(s0);
  });
  it('a click that moves nothing leaves no history entry (dragStart then dragEnd, or a move to the same spot)', () => {
    const s0 = start();
    let s = run(s0, { type: 'dragStart' });
    expect(s.history).toBeUndefined(); // nothing recorded at pointer down
    expect(stairEditorCanUndo(s)).toBe(false);
    s = run(s, { type: 'dragEnd' });
    expect(s.history).toBeUndefined();
    expect(s.dragStartDraft).toBeUndefined();
    expect(s.draft).toEqual(s0.draft);
    // a "move" that lands where the stair already is changes nothing either
    const centre = stairFootprintCentre(s0.draft, 0, 2.8);
    s = run(s0, { type: 'dragStart' }, { type: 'moveCentreTo', point: centre }, { type: 'dragEnd' });
    expect(s.history).toBeUndefined();
    expect(stairEditorCanUndo(s)).toBe(false);
  });
  it('a drag with moves pushes exactly one undo entry (the first changing move), undo returns to the start', () => {
    const s0 = start();
    let s = run(s0, { type: 'dragStart' });
    s = run(s, { type: 'moveCentreTo', point: [3, 1] });
    expect(s.history).toHaveLength(1);
    expect(s.dragStartDraft).toBeUndefined();
    expect(stairEditorCanUndo(s)).toBe(true);
    s = run(s, { type: 'moveCentreTo', point: [4, 1.5] }, { type: 'moveCentreTo', point: [5, 2] }, { type: 'dragEnd' });
    expect(s.history).toHaveLength(1);
    expect(s.draft.origin).not.toEqual(s0.draft.origin);
    s = run(s, { type: 'undo' });
    expect(s.draft).toEqual(s0.draft);
    expect(stairEditorCanUndo(s)).toBe(false);
  });
  it('two drags give two entries; moves without a drag (plan click) give none', () => {
    let s = start();
    s = run(s, { type: 'dragStart' }, { type: 'moveCentreTo', point: [3, 1] }, { type: 'dragEnd' }, { type: 'dragStart' }, { type: 'moveCentreTo', point: [4, 2] }, { type: 'dragEnd' });
    expect(s.history).toHaveLength(2);
    s = run(s, { type: 'moveCentreTo', point: [2, 2] });
    expect(s.history).toHaveLength(2);
  });
  it('drag history is capped like presets, and the drag actions are ignored while read-only', () => {
    let s = start();
    for (let i = 0; i < 15; i++) s = run(s, { type: 'dragStart' }, { type: 'moveCentreTo', point: [2 + (i % 2), 1 + i * 0.05] }, { type: 'dragEnd' });
    expect(s.history).toHaveLength(10);
    const ro = createStairEditorState(ctx, { connection: { id: 'c1', spaceAId: 'a', spaceBId: 'b', params: { version: 9 } } });
    expect(run(ro, { type: 'dragStart' })).toBe(ro);
    expect(run(ro, { type: 'dragEnd' })).toBe(ro);
  });
});
