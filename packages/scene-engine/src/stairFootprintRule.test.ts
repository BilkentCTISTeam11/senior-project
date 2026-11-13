import { describe, expect, it } from 'vitest';
import type { RoomStructure, Vec2 } from '@keyif/scene-schema';
import type { HomePlanInput } from './homePlan';
import {
  createStairEditorState, stairEditorOnlySolidConflicts, stairEditorSavePayload, stairEditorSolidConflictList, stairEditorValidation,
  stairFootprintChanged, stairFootprintOutsideRoom, stairSpacePolygon,
} from './stairEditor';

const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const space = (id: string, levelId: string, over: Record<string, unknown> = {}, polygon = rect(6, 2), structures: RoomStructure[] = []) => ({
  id, levelId, kind: 'STAIR_HALL', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id, name: `room ${id}`, floorPolygon: polygon, openings: [], structureOpenings: [], structures, invalid: false, ceilingHeight: 2.6 }, ...over,
});
const levels = [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }];
// Hall `a` is x 0..6; the living room `liv` is x 8..14 (same level, never the lower space of a stair).
const ctxOf = (structures: RoomStructure[] = []) => ({
  levels,
  spaces: [space('a', 'L0', {}, rect(6, 2), structures), space('liv', 'L0', { kind: 'ROOM', x: 8 }, rect(6, 4)), space('b', 'L1', {}, rect(14, 4))],
  connections: [],
}) as unknown as HomePlanInput;
const params = (origin: Vec2) => ({ version: 1, type: 'STRAIGHT', origin, direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.27 });
const open = (c: HomePlanInput, origin: Vec2) =>
  createStairEditorState(c, { connection: { id: 'c1', spaceAId: 'a', spaceBId: 'b', params: params(origin) } } as never);
const codes = (s: ReturnType<typeof open>, c: HomePlanInput) => stairEditorValidation(s, c).issues.map((i) => i.code);
const withDraft = (s: ReturnType<typeof open>, p: Record<string, unknown>) => ({ ...s, draft: { ...s.draft, ...p } }) as typeof s;

describe('STAIR_FOOTPRINT_OUTSIDE_ROOM (P3-6n)', () => {
  const c = ctxOf();
  it('a new stair inside its room is fine; dragged into the living room it is blocked and has no save payload', () => {
    const inside = createStairEditorState(c, { lowerSpaceId: 'a', upperSpaceId: 'b' });
    expect(codes(inside, c)).not.toContain('STAIR_FOOTPRINT_OUTSIDE_ROOM');
    const dragged = withDraft(inside, { origin: [8.5, 1] });
    expect(codes(dragged, c)).toContain('STAIR_FOOTPRINT_OUTSIDE_ROOM');
    expect(stairEditorSavePayload({ ...dragged, stored: null }, c)).toBeNull();
  });
  it('the pure helper follows stairFits and treats an unknown polygon as not outside', () => {
    const poly = stairSpacePolygon(c, 'a')!;
    const p = params([0.1, 1]) as never;
    expect(stairFootprintOutsideRoom(p, poly, 0, 2.8)).toBe(false);
    expect(stairFootprintOutsideRoom(params([8.5, 1]) as never, poly, 0, 2.8)).toBe(true);
    expect(stairFootprintOutsideRoom(p, [], 0, 2.8)).toBe(false);
  });
  it('stairFootprintChanged ignores differences below 1 mm and sees a moved or wider stair', () => {
    const a = params([0.1, 1]) as never;
    expect(stairFootprintChanged(a, params([0.1004, 1]) as never, 0, 2.8)).toBe(false);
    expect(stairFootprintChanged(a, params([0.102, 1]) as never, 0, 2.8)).toBe(true);
    expect(stairFootprintChanged(a, { ...(a as object), width: 1 } as never, 0, 2.8)).toBe(true);
  });
  it('a legacy stair already outside is not blocked for a railing-only change, but moving it is blocked until it is inside', () => {
    const legacy = open(c, [8.5, 1]);
    expect(codes(legacy, c)).toEqual([]);
    const railing = withDraft(legacy, { version: 2, railings: { inner: { kind: 'NONE', height: 0.9, spacing: 0.13 }, outer: { kind: 'NONE', height: 0.9, spacing: 0.12 }, wallHandrail: 'LEFT', stairwellGuard: false } });
    expect(codes(railing, c)).toEqual([]);
    expect(stairEditorSavePayload(railing, c)).not.toBeNull();
    const moved = withDraft(legacy, { origin: [8.7, 1] });
    expect(codes(moved, c)).toContain('STAIR_FOOTPRINT_OUTSIDE_ROOM');
    expect(stairEditorSavePayload(moved, c)).toBeNull();
    const inside = withDraft(legacy, { origin: [0.1, 1] });
    expect(codes(inside, c)).toEqual([]);
    expect(stairEditorSavePayload(inside, c)).not.toBeNull();
  });
  it('changing the lower space of a stored stair re-applies the rule', () => {
    const legacy = open(c, [8.5, 1]);
    expect(codes({ ...legacy, lowerSpaceId: 'liv' }, c)).not.toContain('STAIR_FOOTPRINT_OUTSIDE_ROOM');
    expect(codes({ ...legacy, lowerSpaceId: 'a', stored: { ...legacy.stored!, lowerSpaceId: 'liv' } }, c)).toContain('STAIR_FOOTPRINT_OUTSIDE_ROOM');
  });
});

describe('only solid conflicts (P3-6n)', () => {
  const column = (x: number, z: number): RoomStructure => ({ id: 'col', kind: 'COLUMN', shape: 'RECT', x, z, width: 0.4, depth: 0.4, rotationY: 0 } as RoomStructure);
  const hit = () => ctxOf([column(1.5, 1)]);
  const fresh = (c: HomePlanInput) => createStairEditorState(c, { lowerSpaceId: 'a', upperSpaceId: 'b' });
  it('true when the column is the only problem; the list names room and part; Save needs the acknowledgement', () => {
    const c = hit();
    const s = withDraft(fresh(ctxOf()), { origin: [0.1, 1] });
    expect(codes(s, c)).toEqual(['STAIR_SOLID_CONFLICT']);
    expect(stairEditorOnlySolidConflicts(s, c)).toBe(true);
    expect(stairEditorSolidConflictList(s, c)).toEqual([{ room: 'room a', part: 'column' }]);
    expect(stairEditorSavePayload({ ...s, stored: null }, c)).toBeNull();
    expect(stairEditorSavePayload({ ...s, stored: null }, c, { acknowledgeConflicts: true })).toMatchObject({ acknowledgeConflicts: true, spaceAId: 'a', spaceBId: 'b' });
  });
  it('false without conflicts and when another blocking issue comes with the conflict', () => {
    const clear = withDraft(fresh(ctxOf()), { origin: [0.1, 1] });
    expect(stairEditorOnlySolidConflicts(clear, ctxOf())).toBe(false);
    expect(stairEditorSolidConflictList(clear, ctxOf())).toEqual([]);
    const c = hit();
    const outside = withDraft(clear, { origin: [8.5, 1] });
    expect(stairEditorOnlySolidConflicts(outside, c)).toBe(false);
    expect(stairEditorSavePayload({ ...outside, stored: null }, c, { acknowledgeConflicts: true })).toBeNull();
    const notStairRoom = { ...c, spaces: c.spaces.map((x) => (x.id === 'a' ? { ...x, kind: 'ROOM' } : x)) } as HomePlanInput;
    const s = withDraft(fresh(ctxOf()), { origin: [0.1, 1] });
    expect(stairEditorOnlySolidConflicts(s, notStairRoom)).toBe(false);
  });
});
