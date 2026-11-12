import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import type { HomePlanConnection, HomePlanInput } from './homePlan';
import { homeStairs } from './homeStairs';
import { railingsInWall } from './stairRailingWall';
import { createStairEditorState, stairEditorCanUndo, stairEditorCanUseAutoWall, stairEditorReducer, stairEditorWarnings, type StairEditorState } from './stairEditor';

const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const room = (id: string, poly: Vec2[] = rect(8, 4)) => ({
  id: `r-${id}`, name: id, floorPolygon: poly, ceilingHeight: 2.6, openings: [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false,
});
const sp = (id: string, levelId: string) => ({ id, levelId, kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true, room: room(id) });
const levels = [
  { id: 'L0', sortOrder: 0, elevation: 0 },
  { id: 'L1', sortOrder: 1, elevation: 2.8 },
];
const conn = (params: unknown): HomePlanConnection =>
  ({ id: 'c1', kind: 'STAIR', spaceAId: 'a', spaceBId: 'b', openingAId: null, openingBId: null, stale: false, params }) as HomePlanConnection;
const ctxOf = (params: unknown): HomePlanInput => ({ levels, spaces: [sp('a', 'L0'), sp('b', 'L1')], connections: [conn(params)] }) as unknown as HomePlanInput;
/** Walking +X; the right edge is z = origin z + 0.5 (the outer side of a STRAIGHT stair). Room: z 0..4. */
const stair = (origin: Vec2, railings: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
  version: 2, type: 'STRAIGHT', origin, direction: 0, width: 1, riserCount: 14, treadDepth: 0.25, railings, ...over,
});
// Evim: saved before auto wall existed: explicit wall handrail RIGHT and an explicit outer BALUSTER; the stair's right
// edge sits 8 cm beyond the wall z = 4 (it does not quite fit its room).
const evimRails = { inner: { kind: 'BALUSTER' }, outer: { kind: 'BALUSTER' }, wallHandrail: 'RIGHT' };
const evim = () => stair([1, 3.58], evimRails);
const codes = (s: { warnings: { code: string }[] }) => s.warnings.map((w) => w.code);

describe('RAILING_IN_WALL', () => {
  it('Evim-like: an explicit outer BALUSTER against a wall warns with depth and side', () => {
    const [s] = homeStairs(ctxOf(evim()));
    const w = s!.warnings.find((x) => x.code === 'RAILING_IN_WALL')!;
    expect(w).toBeDefined();
    expect(w.severity).toBeUndefined();
    expect(w.side).toBe('outer');
    // The rail runs 3 cm inside the edge that is 8 cm beyond the wall (5 cm); the join to the guard end, 3 cm further out, reaches ~10 cm.
    expect(w.value).toBeGreaterThanOrEqual(0.05);
    expect(w.value).toBeLessThan(0.12);
    expect(s!.railings!.autoWall.outer).toBe(false); // the explicit wallHandrail turns the auto wall off
  });
  it('a free-standing stair gives none (explicit params or not)', () => {
    expect(codes(homeStairs(ctxOf(stair([1, 2], evimRails)))[0]!)).not.toContain('RAILING_IN_WALL');
    expect(codes(homeStairs(ctxOf(stair([1, 2], { inner: { kind: 'BALUSTER' }, outer: { kind: 'BALUSTER' } })))[0]!)).not.toContain('RAILING_IN_WALL');
  });
  it('a stair flush against the wall (rails 3 cm inside) gives none', () => {
    expect(codes(homeStairs(ctxOf(stair([1, 3.5], evimRails)))[0]!)).not.toContain('RAILING_IN_WALL');
  });
  it('a stair sticking out of its room warns', () => {
    const [s] = homeStairs(ctxOf(stair([6, 2], { inner: { kind: 'BALUSTER' }, outer: { kind: 'BALUSTER' } })));
    const w = s!.warnings.find((x) => x.code === 'RAILING_IN_WALL')!;
    expect(w).toBeDefined();
    expect(w.value).toBeGreaterThan(1);
  });
  it('a wall handrail alone (no side railing) never counts', () => {
    const [s] = homeStairs(ctxOf(stair([1, 3.58], { wallHandrail: 'RIGHT' })));
    expect(codes(s!)).not.toContain('RAILING_IN_WALL');
  });
  it('without lower-level polygons nothing is reported', () => {
    const [s] = homeStairs(ctxOf(evim()));
    expect(railingsInWall(s!.railings, [], s!.upperY!)).toBeNull();
    expect(railingsInWall(null, [rect(8, 4)], 2.8)).toBeNull();
  });
});

describe('useAutoWall', () => {
  const start = (params: unknown): { st: StairEditorState; ctx: HomePlanInput } => {
    const ctx = ctxOf(params);
    return { ctx, st: createStairEditorState(ctx, { connection: { id: 'c1', spaceAId: 'a', spaceBId: 'b', params } }) };
  };
  it('the editor warnings carry RAILING_IN_WALL for the draft', () => {
    const { st, ctx } = start(evim());
    expect(stairEditorWarnings(st, ctx).some((w) => w.code === 'RAILING_IN_WALL')).toBe(true);
    expect(stairEditorCanUseAutoWall(st)).toBe(true);
  });
  it('removes wallSide and wallHandrail, keeps inner and outer, turns the auto wall on and clears the warning; one undo entry', () => {
    const { st, ctx } = start(stair([1, 3.58], evimRails, { wallSide: 'RIGHT' }));
    const next = stairEditorReducer(st, { type: 'useAutoWall' }, ctx);
    expect(next.draft.wallSide).toBeUndefined();
    expect('wallSide' in next.draft).toBe(false);
    expect(next.draft.railings).toEqual({ inner: { kind: 'BALUSTER' }, outer: { kind: 'BALUSTER' } });
    expect(stairEditorWarnings(next, ctx).some((w) => w.code === 'RAILING_IN_WALL')).toBe(false);
    const [s] = homeStairs({ ...ctx, connections: [conn(next.draft)] });
    expect(s!.railings!.autoWall.outer).toBe(true);
    expect(s!.railings!.autoWall.inner).toBe(false);
    expect(s!.railings!.paths.some((p) => p.kind === 'wall')).toBe(true);
    expect(next.history).toHaveLength(1);
    expect(stairEditorCanUndo(next)).toBe(true);
    expect(stairEditorCanUseAutoWall(next)).toBe(false);
    const undone = stairEditorReducer(next, { type: 'undo' }, ctx);
    expect(undone.draft).toEqual(st.draft);
  });
  it('removes an explicit wallHandrail NONE too, and does nothing (no history) when neither is set', () => {
    const { st, ctx } = start(stair([1, 3.58], { ...evimRails, wallHandrail: 'NONE' }));
    expect(stairEditorReducer(st, { type: 'useAutoWall' }, ctx).draft.railings!.wallHandrail).toBeUndefined();
    const plain = start(stair([1, 3.58], { outer: { kind: 'BALUSTER' } }));
    const same = stairEditorReducer(plain.st, { type: 'useAutoWall' }, plain.ctx);
    expect(same).toBe(plain.st);
  });
  it('is ignored read-only and for radial stairs', () => {
    const { st, ctx } = start(evim());
    expect(stairEditorReducer({ ...st, readOnly: true }, { type: 'useAutoWall' }, ctx).draft).toEqual(st.draft);
    expect(stairEditorCanUseAutoWall({ ...st, draft: { ...st.draft, type: 'SPIRAL' } })).toBe(false);
  });
});
