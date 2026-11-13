import { describe, expect, it } from 'vitest';
import type { RoomStructure, Vec2 } from '@keyif/scene-schema';
import type { HomePlanInput } from './homePlan';
import { createStairEditorState, stairEditorReducer, stairEditorSavePayload, stairEditorSolid, stairEditorValidation } from './stairEditor';

const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const space = (id: string, levelId: string, structures: RoomStructure[] = [], polygon = rect(8, 4)) => ({
  id, levelId, kind: 'STAIR_HALL', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id, name: id, floorPolygon: polygon, openings: [], structureOpenings: [], structures, invalid: false, ceilingHeight: 2.6 },
});
const levels = [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }];
const ctxOf = (structures: RoomStructure[], polygon = rect(8, 4)) => ({ levels, spaces: [space('a', 'L0', structures, polygon), space('b', 'L1', [], polygon)], connections: [] }) as unknown as HomePlanInput;
const column = (x: number, z: number): RoomStructure => ({ id: 'col', kind: 'COLUMN', shape: 'RECT', x, z, width: 0.4, depth: 0.4, rotationY: 0 } as RoomStructure);

describe('stair editor solid conflicts (E22d D2)', () => {
  it('a column or an interior wall through the stair is an error naming it, and Save has no payload', () => {
    const free = ctxOf([]);
    const st = createStairEditorState(free, { lowerSpaceId: 'a', upperSpaceId: 'b' });
    expect(stairEditorValidation(st, free)).toEqual({ ok: true, issues: [] });
    const bad = ctxOf([column(st.draft.origin[0] + 1.2, st.draft.origin[1])]);
    const v = stairEditorValidation(st, bad);
    expect(v.ok).toBe(false);
    expect(v.issues[0]).toMatchObject({ code: 'STAIR_SOLID_CONFLICT', conflict: { spaceId: 'a', obstacleId: 'col', obstaclePart: 'column' } });
    expect(stairEditorSavePayload({ ...st, stored: null }, bad)).toBeNull();
  });
  it('an unreadable room next to the stair is a blocking STAIR_GEOMETRY_UNRESOLVED, never silent success', () => {
    const ctx = ctxOf([]);
    const st = createStairEditorState(ctx, { lowerSpaceId: 'a', upperSpaceId: 'b' });
    const broken = { ...ctx, spaces: [...ctx.spaces, { ...space('x', 'L0'), room: { ...space('x', 'L0').room, ceilingHeight: undefined } }] } as unknown as HomePlanInput;
    expect(stairEditorValidation(st, broken).issues.map((i) => i.code)).toEqual(['STAIR_GEOMETRY_UNRESOLVED']);
  });
  it('a context without room heights is not evaluated (plan-only contexts keep working)', () => {
    const ctx = ctxOf([]);
    const plain = { ...ctx, spaces: ctx.spaces.map((s) => ({ ...s, room: { ...s.room, ceilingHeight: undefined } })) } as unknown as HomePlanInput;
    const st = createStairEditorState(plain, { lowerSpaceId: 'a', upperSpaceId: 'b' });
    expect(stairEditorSolid(st, plain)).toBeNull();
  });
  it('Fit refuses poses that run into a column, keeps the draft when none is left and says why', () => {
    // a hall only 1 m wide with a column in its middle: the 0.9 m stair cannot pass it anywhere
    const narrow = rect(8, 1.2);
    const ctx = ctxOf([column(4, 0.6)], narrow);
    const st = createStairEditorState(ctx, { lowerSpaceId: 'a', upperSpaceId: 'b' });
    const after = stairEditorReducer(st, { type: 'fit' }, ctx);
    // Fit now also shrinks (split, tread, width): a variant that clears the column may be seated, and then it must be conflict free;
    // otherwise the draft is kept and the reason says why.
    if (after.fitFailed) {
      expect(after.fitBlockedBySolid).toBe(true);
      expect(after.draft).toEqual(st.draft);
    } else {
      expect(after.draft).not.toEqual(st.draft);
      expect(stairEditorValidation(after, ctx).issues.map((i) => i.code)).not.toContain('STAIR_SOLID_CONFLICT');
    }
  });
  it('Fit seats a stair on a side wall and the result is conflict free', () => {
    const ctx = ctxOf([]);
    let st = createStairEditorState(ctx, { lowerSpaceId: 'a', upperSpaceId: 'b' });
    st = stairEditorReducer(st, { type: 'moveCentreTo', point: [3, 2.2] }, ctx);
    const fitted = stairEditorReducer(st, { type: 'fit' }, ctx);
    expect(fitted.fitFailed).toBeUndefined();
    expect(stairEditorSolid(fitted, ctx)?.status).toBe('CLEAR');
    expect(stairEditorValidation(fitted, ctx).ok).toBe(true);
  });
});
