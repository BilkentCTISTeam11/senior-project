import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import type { HomePlanConnection, HomePlanInput } from './homePlan';
import { homeStairs } from './homeStairs';
import { createStairEditorState, stairEditorPlacement, stairEditorReducer, stairEditorSavePayload, stairEditorValidation } from './stairEditor';
import { findFreeStairPose } from './stairFreeSpot';
import { defaultStairSpaces, hasCapturedStairs, stairRoomEligible } from './stairRoom';
import { seedStairParams } from './stairSeed';
import { defaultStairParams, fitStair, stairFits } from './stairDefaults';

/** P3-6k: no overlap, only in a stair room. */
const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const room = (id: string, poly: Vec2[], over: Record<string, unknown> = {}) => ({
  id: `r-${id}`, name: id, floorPolygon: poly, ceilingHeight: 2.6, openings: [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false, ...over,
});
const sp = (id: string, levelId: string, over: Record<string, unknown> = {}, roomOver: Record<string, unknown> = {}, poly: Vec2[] = rect(8, 4)) => ({
  id, levelId, kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true, room: room(id, poly, roomOver), ...over,
});
const levels = [
  { id: 'L0', sortOrder: 0, elevation: 0 },
  { id: 'L1', sortOrder: 1, elevation: 2.8 },
];
const straight = (origin: Vec2, over: Record<string, unknown> = {}) => ({ version: 1, type: 'STRAIGHT', origin, direction: 0, width: 1, riserCount: 14, treadDepth: 0.25, ...over });
const conn = (id: string, a: string, b: string | null, params: unknown): HomePlanConnection =>
  ({ id, kind: 'STAIR', spaceAId: a, spaceBId: b, openingAId: null, openingBId: null, stale: false, params }) as HomePlanConnection;
const input = (connections: HomePlanConnection[], spaces: unknown[]): HomePlanInput => ({ levels, spaces, connections }) as unknown as HomePlanInput;
const hall = sp('a', 'L0', { kind: 'STAIR_HALL' });
const upper = sp('b', 'L1');

describe('stair room eligibility (P3-6k)', () => {
  it('kind STAIR_HALL, a captured stair, or neither', () => {
    expect(stairRoomEligible({ kind: 'STAIR_HALL', room: {} })).toBe(true);
    expect(stairRoomEligible({ kind: 'ROOM', room: { hasCapturedStairs: true } })).toBe(true);
    expect(stairRoomEligible({ kind: 'ROOM', room: {} })).toBe(false);
    expect(stairRoomEligible({ kind: 'CORRIDOR', room: { hasCapturedStairs: false } })).toBe(false);
    expect(stairRoomEligible(undefined)).toBe(false);
  });
  it('hasCapturedStairs resolves the capture key: RoomPlan label and registry key count, a step, a hidden or another object do not', () => {
    expect(hasCapturedStairs([{ category: 'stairs' }])).toBe(true);
    expect(hasCapturedStairs([{ category: 'Structure.Stairs', rawCategory: 'stairs', visible: true }])).toBe(true);
    expect(hasCapturedStairs([{ category: 'structure.step' }])).toBe(false);
    expect(hasCapturedStairs([{ category: 'structure.stairs', visible: false }])).toBe(false);
    expect(hasCapturedStairs([{ category: 'seating.sofa' }, { category: 'unknown' }])).toBe(false);
    expect(hasCapturedStairs([])).toBe(false);
    expect(hasCapturedStairs([{ category: 5 as unknown as string }])).toBe(false);
  });
});

describe('homeStairs: errors (P3-6k)', () => {
  it('STAIR_OVERLAP carries severity error on both stairs', () => {
    const stairs = homeStairs(input([conn('c1', 'a', 'b', straight([1, 1])), conn('c2', 'a', 'b', straight([2, 1.5]))], [hall, upper]));
    for (const s of stairs) expect(s.warnings.find((w) => w.code === 'STAIR_OVERLAP')).toMatchObject({ severity: 'error' });
  });
  it('the lower space of a plain room is an error; a stair hall, a captured stair and an unrestricted upper space are not', () => {
    const codes = (spaces: unknown[]) => homeStairs(input([conn('c1', 'a', 'b', straight([1, 1]))], spaces))[0]!.warnings.map((w) => w.code);
    expect(homeStairs(input([conn('c1', 'a', 'b', straight([1, 1]))], [sp('a', 'L0'), upper]))[0]!.warnings.find((w) => w.code === 'STAIR_ROOM_NOT_ELIGIBLE'))
      .toMatchObject({ severity: 'error', spaceId: 'a', side: 'lower' });
    expect(codes([hall, upper])).not.toContain('STAIR_ROOM_NOT_ELIGIBLE');
    expect(codes([sp('a', 'L0', {}, { hasCapturedStairs: true }), upper])).not.toContain('STAIR_ROOM_NOT_ELIGIBLE');
    expect(codes([hall, sp('b', 'L1', { kind: 'ROOM' })])).not.toContain('STAIR_ROOM_NOT_ELIGIBLE');
  });
});

describe('editor validation (P3-6k)', () => {
  const ctxOf = (spaces: unknown[], connections: HomePlanConnection[]) => input(connections, spaces);
  it('a plain lower room is a STAIR_ROOM_NOT_ELIGIBLE error and Save has no payload; marking it a stair room clears it', () => {
    const plain = ctxOf([sp('a', 'L0'), upper], []);
    const st = createStairEditorState(plain, { lowerSpaceId: 'a', upperSpaceId: 'b' });
    const v = stairEditorValidation(st, plain);
    expect(v.ok).toBe(false);
    expect(v.issues.map((i) => i.code)).toEqual(['STAIR_ROOM_NOT_ELIGIBLE']);
    expect(stairEditorSavePayload(st, plain)).toBeNull();
    const marked = ctxOf([hall, upper], []);
    expect(stairEditorValidation(st, marked).ok).toBe(true);
    expect(stairEditorSavePayload(st, marked)).not.toBeNull();
    const captured = ctxOf([sp('a', 'L0', {}, { hasCapturedStairs: true }), upper], []);
    expect(stairEditorValidation(st, captured).ok).toBe(true);
  });
  it('an overlapping draft is a STAIR_OVERLAP error naming the other stair; moving it away enables Save again', () => {
    const ctx = ctxOf([hall, upper], [conn('c1', 'a', 'b', straight([1, 1]))]);
    let st = createStairEditorState(ctx, { connection: { id: 'c2', spaceAId: 'a', spaceBId: 'b', params: straight([2, 1.5]) } });
    st = stairEditorReducer(st, { type: 'nudge', dx: 0.05, dz: 0 }, ctx); // makes it dirty
    expect(stairEditorValidation(st, ctx).issues.map((i) => i.code)).toEqual(['STAIR_OVERLAP']);
    expect(stairEditorPlacement(st, ctx)).toMatchObject({ overlapsOther: true, overlapOtherId: 'c1' });
    expect(stairEditorSavePayload(st, ctx)).toBeNull();
    const moved = stairEditorReducer(st, { type: 'moveCentreTo', point: [5.5, 2.5] }, ctx); // E22d: well inside the hall (a centre at 6.5 ran the top of the stair through the east wall)
    expect(stairEditorValidation(moved, ctx)).toEqual({ ok: true, issues: [] });
    expect(stairEditorPlacement(moved, ctx)).toMatchObject({ overlapsOther: false, overlapOtherId: null });
    expect(stairEditorSavePayload(moved, ctx)).not.toBeNull();
  });
  it('a stair that stays overlapping an existing stair of another range is fine (stacked end to end)', () => {
    const three = { levels: [...levels, { id: 'L2', sortOrder: 2, elevation: 5.6 }], spaces: [hall, sp('b', 'L1', { kind: 'STAIR_HALL' }), sp('c', 'L2')], connections: [conn('c1', 'a', 'b', straight([1, 1]))] } as unknown as HomePlanInput;
    const st = createStairEditorState(three, { lowerSpaceId: 'b', upperSpaceId: 'c' });
    expect(stairEditorValidation(st, three).ok).toBe(true);
  });
  it('a read-only draft raises no placement errors', () => {
    const ctx = ctxOf([sp('a', 'L0'), upper], []);
    const st = createStairEditorState(ctx, { connection: { id: 'c1', spaceAId: 'a', spaceBId: 'b', params: { version: 9, type: 'STRAIGHT' } } });
    expect(st.readOnly).toBe(true);
    expect(stairEditorValidation(st, ctx).issues.map((i) => i.code)).not.toContain('STAIR_ROOM_NOT_ELIGIBLE');
  });
});

describe('a new stair avoids the existing ones (P3-6k)', () => {
  it('starts beside the existing stair in the same hall when there is room', () => {
    const bigHall = sp('a', 'L0', { kind: 'STAIR_HALL' }, {}, rect(8, 8));
    // the stored stair stands exactly where the fitted pose of a new stair would be (centred across, 0.1 m from the short side)
    const ctx = input([conn('c1', 'a', 'b', straight([0.1, 4]))], [bigHall, sp('b', 'L1', {}, {}, rect(8, 8))]);
    const fitted = fitStair(defaultStairParams('STRAIGHT', 2.8), rect(8, 8), 0, 2.8);
    expect(fitted.origin).toEqual([expect.closeTo(0.1, 6), 4]);
    const st = createStairEditorState(ctx, { lowerSpaceId: 'a', upperSpaceId: 'b' });
    expect(st.draft.origin).not.toEqual(fitted.origin);
    expect(stairEditorPlacement(st, ctx).overlapsOther).toBe(false);
    expect(stairEditorValidation(st, ctx).ok).toBe(true);
    expect(stairFits(st.draft, rect(8, 8), 0, 2.8)).toBe(true);
  });
  it('an 8 x 4 hall with the stored stair in the fitted spot still gives the new stair a free pose', () => {
    const ctx = input([conn('c1', 'a', 'b', straight([0.1, 2]))], [hall, upper]);
    const st = createStairEditorState(ctx, { lowerSpaceId: 'a', upperSpaceId: 'b' });
    expect(stairEditorPlacement(st, ctx).overlapsOther).toBe(false);
    expect(stairEditorValidation(st, ctx).ok).toBe(true);
  });
  it('a tiny hall with the existing stair filling it: no free pose, the draft overlaps and Save is off', () => {
    const tiny = sp('a', 'L0', { kind: 'STAIR_HALL' }, {}, rect(4.6, 1.2));
    const ctx = input([conn('c1', 'a', 'b', straight([0.1, 0.6], { width: 1 }))], [tiny, upper]);
    const st = createStairEditorState(ctx, { lowerSpaceId: 'a', upperSpaceId: 'b' });
    expect(stairEditorPlacement(st, ctx)).toMatchObject({ overlapsOther: true, overlapOtherId: 'c1' });
    expect(stairEditorSavePayload(st, ctx)).toBeNull();
  });
  it('findFreeStairPose: returns the start when free, a fitting free pose otherwise, null when the callback never agrees', () => {
    const poly = rect(8, 8);
    const start = defaultStairParams('STRAIGHT', 2.8, { origin: [0.5, 1] });
    expect(findFreeStairPose(start, poly, 0, 2.8, () => false)).toBe(start);
    const blocked = (p: { origin: [number, number] }) => p.origin[0] < 3;
    const free = findFreeStairPose(start, poly, 0, 2.8, (p) => blocked(p as { origin: [number, number] }));
    expect(free).not.toBeNull();
    expect(stairFits(free!, poly, 0, 2.8)).toBe(true);
    expect(blocked(free as { origin: [number, number] })).toBe(false);
    expect(findFreeStairPose(start, poly, 0, 2.8, () => true)).toBeNull();
    expect(findFreeStairPose(start, [], 0, 2.8, () => false)).toBeNull();
  });
});

describe('defaultStairSpaces (P3-6k)', () => {
  const l3 = [...levels, { id: 'L2', sortOrder: 2, elevation: 5.6 }];
  const home = (spaces: unknown[], connections: HomePlanConnection[] = [], lv = levels) => ({ levels: lv, spaces, connections }) as unknown as HomePlanInput;
  it('starts with the stair hall on the lowest level and a room above', () => {
    expect(defaultStairSpaces(home([sp('r0', 'L0'), hall, upper]))).toEqual({ lowerSpaceId: 'a', upperSpaceId: 'b' });
  });
  it('a room with a captured stair counts; a hall comes first', () => {
    expect(defaultStairSpaces(home([sp('r0', 'L0', {}, { hasCapturedStairs: true }), hall, upper])).lowerSpaceId).toBe('a');
    expect(defaultStairSpaces(home([sp('r0', 'L0', {}, { hasCapturedStairs: true }), sp('r1', 'L0'), upper])).lowerSpaceId).toBe('r0');
  });
  it('no stair room: the first room of the lowest level (the editor then shows the error)', () => {
    expect(defaultStairSpaces(home([sp('r0', 'L0'), upper]))).toEqual({ lowerSpaceId: 'r0', upperSpaceId: 'b' });
  });
  it('prefers a stair room no stair starts in yet', () => {
    const spaces = [hall, sp('h1', 'L1', { kind: 'STAIR_HALL' }), sp('top', 'L2')];
    expect(defaultStairSpaces(home(spaces, [conn('c1', 'a', 'h1', straight([1, 1]))], l3))).toEqual({ lowerSpaceId: 'h1', upperSpaceId: 'top' });
    expect(defaultStairSpaces(home(spaces, [], l3)).lowerSpaceId).toBe('a');
  });
  it('unplaced or invalid rooms are skipped; nothing usable gives nulls', () => {
    expect(defaultStairSpaces(home([sp('a', 'L0', { placed: false }), upper]))).toEqual({ lowerSpaceId: 'b', upperSpaceId: null });
    expect(defaultStairSpaces(home([]))).toEqual({ lowerSpaceId: null, upperSpaceId: null });
  });
});

describe('seedStairParams only targets a stair room (P3-6k)', () => {
  const seedInput = (lower: Record<string, unknown>) => ({ levels, spaces: [sp('a', 'L0', lower.over as Record<string, unknown> | undefined, lower.room as Record<string, unknown> | undefined, rect(4, 2.5)), sp('b', 'L1', {}, {}, rect(4, 2.5))] }) as unknown as Parameters<typeof seedStairParams>[0];
  it('a stair hall and a captured-stairs room seed; a plain room does not', () => {
    expect(seedStairParams(seedInput({ over: { kind: 'STAIR_HALL' } }), { spaceAId: 'a', spaceBId: 'b' })).not.toBeNull();
    expect(seedStairParams(seedInput({ room: { hasCapturedStairs: true } }), { spaceAId: 'a', spaceBId: 'b' })).not.toBeNull();
    expect(seedStairParams(seedInput({}), { spaceAId: 'a', spaceBId: 'b' })).toBeNull();
  });
});
