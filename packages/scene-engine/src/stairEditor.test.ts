import { describe, expect, it } from 'vitest';
import type { HomePlanInput } from './homePlan';
import {
  createStairEditorState, stairEditorDirty, stairEditorReadOnly, stairEditorDuplicatePair, stairEditorPlacement, stairEditorReducer,
  stairEditorRise, stairEditorSavePayload, stairEditorStepsSum, stairEditorValidation, stairEditorWarnings, stairEditorCompliance, stairEditorV2View,
  type StairEditorAction, type StairEditorContext, type StairEditorState,
} from './stairEditor';
import { stairFits } from './stairDefaults';
import { stairLayout, stairWarnings } from './stairs';
import { stairCompliance } from './stairCompliance';
import { homeStairs } from './homeStairs';
import { stairRailings } from './stairRailings';
import { StairParamsSchema } from '@keyif/scene-schema';

const room = (w: number, d: number) => ({
  id: 'r', name: 'r', floorPolygon: [[0, 0], [w, 0], [w, d], [0, d]] as [number, number][], openings: [], structureOpenings: [],
  structures: [], invalid: false,
});
const sp = (id: string, levelId: string, w = 3, d = 1.64, over: Record<string, unknown> = {}) => ({
  id, levelId, kind: 'STAIR_HALL', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true, room: room(w, d), ...over,
});
const ctx = (over: Partial<HomePlanInput> = {}): StairEditorContext => ({
  levels: [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }],
  spaces: [sp('a', 'L0'), sp('b', 'L1')] as unknown as HomePlanInput['spaces'],
  connections: [],
  ...over,
});
// A hall long enough for the default 16-riser stair, so tests that are not about the footprint rule stay valid (P3-6n).
const roomy = () => ctx({ spaces: [sp('a', 'L0', 6, 2), sp('b', 'L1', 6, 2)] as unknown as HomePlanInput['spaces'] });
const run = (s: StairEditorState, c: StairEditorContext, ...a: StairEditorAction[]) => a.reduce((st, x) => stairEditorReducer(st, x, c), s);
const fresh = (c = ctx()) => createStairEditorState(c, { lowerSpaceId: 'a', upperSpaceId: 'b' });

describe('createStairEditorState', () => {
  it('new stair: defaults for the rise, fitted in the lower space, dirty, no stored', () => {
    const c = ctx();
    const s = fresh(c);
    expect(s.stored).toBeNull();
    expect(s.draft).toMatchObject({ type: 'STRAIGHT', riserCount: 16, treadDepth: 0.27, width: 0.9 });
    expect(stairEditorRise(s, c)).toEqual({ lowerY: 0, upperY: 2.8, rise: 2.8 });
    expect(stairEditorDirty(s)).toBe(true);
    // 16 risers x 0.27 = 4.05 m does not fit a 3 m hall
    expect(stairEditorPlacement(s, c).fitsLower).toBe(false);
  });
  it('a STAIR row without params opens on defaults and is dirty', () => {
    const c = ctx();
    const s = createStairEditorState(c, { connection: { id: 'c1', spaceAId: 'a', spaceBId: 'b', params: undefined } });
    expect(s.stored!.params).toBeNull();
    expect(s.draft.riserCount).toBe(16);
    expect(stairEditorDirty(s)).toBe(true);
  });
  it('a row with valid params starts on them (no auto fit), not dirty', () => {
    const c = ctx();
    const params = { version: 1, type: 'STRAIGHT', origin: [0.4, 0.5], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.27 };
    const s = createStairEditorState(c, { connection: { id: 'c1', spaceAId: 'a', spaceBId: 'b', params } });
    expect(s.draft.origin).toEqual([0.4, 0.5]);
    expect(stairEditorDirty(s)).toBe(false);
  });
});

describe('read-only for params this reader cannot parse (P3-6e R4)', () => {
  const c = roomy();
  const open = (params: unknown) => createStairEditorState(c, { connection: { id: 'c1', spaceAId: 'a', spaceBId: 'b', params } });
  const v1 = { version: 1, type: 'STRAIGHT', origin: [0.4, 0.5], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.27 };
  it('a newer version opens read-only with NEWER_VERSION; the stored row is kept untouched', () => {
    const params = { ...v1, version: 4, futureField: { a: 1 } };
    const s = open(params);
    expect(s.readOnly).toBe(true);
    expect(run(s, c, { type: 'fit' })).toBe(s);
    expect(stairEditorReadOnly(s)).toEqual({ reason: 'NEWER_VERSION' });
    expect(s.stored!.params).toBe(params);
    expect(stairEditorDirty(s)).toBe(false);
    expect(stairEditorSavePayload(s, c)).toBeNull();
  });
  it('NEWER_VERSION: a plain object with an unknown version, or v1/v2 with keys unknown to v2', () => {
    for (const params of [{ ...v1, version: 4 }, { ...v1, version: 0 }, { ...v1, version: '2' }, { ...v1, futureKey: 1 }, { ...v1, version: 2, futureKey: 1 }]) {
      expect(stairEditorReadOnly(open(params))).toEqual({ reason: 'NEWER_VERSION' });
    }
  });
  it('P3-6h: an unknown key inside railings, railings.inner / outer / newel / guard is NEWER_VERSION (read-only), not INVALID', () => {
    const v2 = { ...v1, version: 2 };
    for (const railings of [
      { futureKey: 1 },
      { inner: { kind: 'NONE', futureKey: 1 } },
      { outer: { kind: 'BALUSTER', style: 'TURNED', futureKey: true } },
      { newel: { at: 'START', futureKey: 1 } },
      { guard: { style: 'TURNED', futureKey: 1 } },
    ]) {
      const s = open({ ...v2, railings });
      expect(stairEditorReadOnly(s)).toEqual({ reason: 'NEWER_VERSION' });
      expect(s.stored!.params).toEqual({ ...v2, railings });
    }
    // the known new keys are editable, and a bad value for a known key is INVALID (not newer)
    for (const railings of [{ outer: { kind: 'BALUSTER', style: 'TURNED' }, guard: { style: 'TURNED' } }, { guard: {} }]) expect(stairEditorReadOnly(open({ ...v2, railings }))).toBeNull();
    expect(stairEditorReadOnly(open({ ...v2, railings: { guard: { style: 'ROUND' } } }))).toEqual({ reason: 'INVALID' });
    expect(stairEditorReadOnly(open({ ...v2, railings: 5 }))).toEqual({ reason: 'INVALID' });
  });
  it('invalid params open read-only with INVALID, not on defaults', () => {
    for (const params of [{ ...v1, width: 9 }, { foo: 1 }, {}, 'x', 5, [], { ...v1, version: undefined }]) {
      const s = open(params);
      expect(stairEditorReadOnly(s)).toEqual({ reason: 'INVALID' });
      expect(s.stored!.params).toEqual(params);
    }
  });
  it('the reducer ignores every edit, including reset and setSpaces', () => {
    const s = open({ ...v1, version: 4 });
    const actions: StairEditorAction[] = [
      { type: 'setWidth', value: 1.2 }, { type: 'setType', value: 'U' }, { type: 'nudge', dx: 1, dz: 0 }, { type: 'reset' },
      { type: 'setSpaces', lowerSpaceId: null, upperSpaceId: null }, { type: 'fit' }, { type: 'flip' },
      { type: 'nudge', dx: 0.5, dz: 0.5 }, { type: 'moveCentreTo', point: [1, 1] }, { type: 'rotate', quarterTurns: 1 },
    ];
    for (const a of actions) expect(stairEditorReducer(s, a, c)).toBe(s);
    const inv = open({ foo: 1 });
    for (const a of actions) expect(stairEditorReducer(inv, a, c)).toBe(inv);
    expect(stairEditorDirty(inv)).toBe(false);
    expect(stairEditorDirty(s)).toBe(false);
  });
  it('replaceWithDefaults leaves read-only for INVALID only, as a dirty draft on defaults', () => {
    const bad = open({ ...v1, width: 9 });
    const r = stairEditorReducer(bad, { type: 'replaceWithDefaults' }, c);
    expect(stairEditorReadOnly(r)).toBeNull();
    expect(r.readOnly).toBeUndefined();
    expect(r.draft).toMatchObject({ version: 1, type: 'STRAIGHT', riserCount: 16 });
    expect(stairEditorDirty(r)).toBe(true);
    expect(stairEditorSavePayload(r, c)).toMatchObject({ spaceAId: 'a', spaceBId: 'b' });
    expect(stairEditorReducer(r, { type: 'setWidth', value: 1.1 }, c).draft.width).toBe(1.1);
    const newer = open({ ...v1, version: 4 });
    expect(stairEditorReducer(newer, { type: 'replaceWithDefaults' }, c)).toBe(newer);
    const editable = open(v1);
    expect(stairEditorReducer(editable, { type: 'replaceWithDefaults' }, c)).toBe(editable);
  });
  it('null / missing params still get defaults and are editable; valid v1 and v2 params are editable', () => {
    expect(stairEditorReadOnly(open(null))).toBeNull();
    expect(stairEditorReadOnly(open(undefined))).toBeNull();
    expect(stairEditorReadOnly(open(v1))).toBeNull();
    const v2 = open({ ...v1, version: 2, railings: { edgeHeight: 1.2 } });
    expect(stairEditorReadOnly(v2)).toBeNull();
    expect(v2.draft.railings).toEqual({ edgeHeight: 1.2 });
    expect(run(v2, c, { type: 'setWidth', value: 1 }).draft.width).toBe(1);
    expect(stairEditorReadOnly(fresh(c))).toBeNull();
  });
});

describe('v2 fields in the reducer (P3-6e)', () => {
  const c = ctx();
  const base = { origin: [0.4, 0.5], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.27 };
  const railings = { outer: { kind: 'BALUSTER' as const }, edgeHeight: 1.2 };
  const open = (params: unknown) => createStairEditorState(c, { connection: { id: 'c1', spaceAId: 'a', spaceBId: 'b', params } });
  it('U with a COLUMN well switched to L carries no well but keeps railings (version 2)', () => {
    const u = open({ ...base, version: 2, type: 'U', turn: 'LEFT', flightSplit: 8, flightGap: 0.3, well: { mode: 'COLUMN', column: { shape: 'ROUND', size: 0.2 } }, railings });
    const l = run(u, c, { type: 'setType', value: 'L' });
    expect(l.draft.type).toBe('L');
    expect(l.draft.well).toBeUndefined();
    expect(l.draft.railings).toEqual(railings);
    expect(l.draft.version).toBe(2);
    expect(stairEditorValidation(l, c).issues.filter((i) => i.code === 'SCHEMA')).toEqual([]);
    expect(run(l, c, { type: 'setType', value: 'STRAIGHT' }).draft.railings).toEqual(railings);
  });
  it('L with winders switched to U keeps landing (and a 0.20 gap) and stays valid', () => {
    const l = open({ ...base, version: 2, type: 'L', turn: 'RIGHT', flightSplit: 8, landing: { kind: 'WINDERS', winderCount: 4 } });
    const u = run(l, c, { type: 'setType', value: 'U' });
    expect(u.draft.landing).toEqual({ kind: 'WINDERS', winderCount: 4 });
    expect(u.draft.flightGap).toBeGreaterThanOrEqual(0.2);
    expect(u.draft.version).toBe(2);
    expect(stairEditorValidation(u, c).issues.filter((i) => i.code === 'SCHEMA')).toEqual([]);
    expect(run(u, c, { type: 'setType', value: 'STRAIGHT' }).draft.landing).toBeUndefined();
  });
  it('a v1 draft stays v1 without v2 fields; edits keep a v2 draft at version 2', () => {
    const v1 = open({ ...base, version: 1, type: 'STRAIGHT' });
    expect(run(v1, c, { type: 'setWidth', value: 1 }).draft.version).toBe(1);
    expect(run(v1, c, { type: 'setType', value: 'L' }).draft.version).toBe(1);
    const v2 = open({ ...base, version: 2, type: 'STRAIGHT', railings });
    for (const a of [{ type: 'setWidth', value: 1 }, { type: 'nudge', dx: 0.1, dz: 0 }, { type: 'rotate', quarterTurns: 1 }, { type: 'setRiserCount', value: 14 }] as StairEditorAction[]) {
      const r = run(v2, c, a);
      expect(r.draft.version).toBe(2);
      expect(r.draft.railings).toEqual(railings);
    }
  });
  it('a v1 draft that gains a v2 field becomes version 2 (setSpaces re-default keeps them too)', () => {
    const fresh2 = { ...fresh(c), draft: { ...fresh(c).draft, railings } };
    expect(run(fresh2, c, { type: 'setWidth', value: 1 }).draft.version).toBe(2);
    const s = run(fresh2, c, { type: 'setSpaces', lowerSpaceId: 'a', upperSpaceId: 'b' });
    expect(s.draft.railings).toEqual(railings);
    expect(s.draft.version).toBe(2);
  });
});

describe('reducer: dirty and undo to stored', () => {
  const params = { version: 1, type: 'STRAIGHT', origin: [0.1, 1], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.27 };
  const c = roomy();
  const stored = () => createStairEditorState(c, { connection: { id: 'c1', spaceAId: 'a', spaceBId: 'b', params } });
  it('changing a value and back is not dirty; nudge back is not dirty', () => {
    const s = run(stored(), c, { type: 'setWidth', value: 1 });
    expect(stairEditorDirty(s)).toBe(true);
    expect(stairEditorDirty(run(s, c, { type: 'setWidth', value: 0.9 }))).toBe(false);
    const n = run(stored(), c, { type: 'nudge', dx: 0.1, dz: 0 }, { type: 'nudge', dx: -0.1, dz: 0 });
    expect(n.draft.origin[0]).toBeCloseTo(0.1, 12);
  });
  it('changing the spaces is dirty; reset restores the stored row', () => {
    const s = run(stored(), c, { type: 'setType', value: 'U' }, { type: 'setWidth', value: 2 });
    expect(stairEditorDirty(s)).toBe(true);
    const r = run(s, c, { type: 'reset' });
    expect(r.draft).toEqual(stored().draft);
    expect(stairEditorDirty(r)).toBe(false);
    expect(stairEditorDirty({ ...stored(), upperSpaceId: 'x' })).toBe(true);
  });
  it('save payload only when dirty and valid', () => {
    expect(stairEditorSavePayload(stored(), c)).toBeNull();
    const p = stairEditorSavePayload(run(stored(), c, { type: 'setWidth', value: 1 }), c);
    expect(p).toMatchObject({ spaceAId: 'a', spaceBId: 'b' });
    expect(p!.params.width).toBe(1);
  });
});

describe('reducer: type switches', () => {
  const c = ctx();
  it('STRAIGHT -> U adds L/U fields keeping width and risers, then fits; U -> STRAIGHT removes them', () => {
    const s0 = run(fresh(c), c, { type: 'setWidth', value: 0.75 }, { type: 'setRiserCount', value: 14 });
    const u = run(s0, c, { type: 'setType', value: 'U' });
    expect(u.draft).toMatchObject({ type: 'U', width: 0.75, riserCount: 14, flightSplit: 7, turn: 'LEFT', landingDepth: 0.75 });
    expect(stairEditorPlacement(u, c).fitsLower).toBe(true);
    const back = run(u, c, { type: 'setType', value: 'STRAIGHT' });
    expect('turn' in back.draft || 'flightSplit' in back.draft || 'landingDepth' in back.draft).toBe(false);
    expect(back.draft.riserCount).toBe(14);
  });
  it('switching to L drops steps', () => {
    const s = run(fresh(c), c, { type: 'toggleSteps', value: true }, { type: 'setType', value: 'L' });
    expect(s.draft.steps).toBeUndefined();
    expect(s.draft.riserCount).toBe(16);
  });
  it('same type is a no-op', () => {
    const s = fresh(c);
    expect(run(s, c, { type: 'setType', value: 'STRAIGHT' })).toBe(s);
  });
});

describe('reducer: clamps', () => {
  const c = ctx();
  it('steppers clamp to schema limits', () => {
    let s = fresh(c);
    expect(run(s, c, { type: 'setWidth', value: 0.1 }).draft.width).toBe(0.5);
    expect(run(s, c, { type: 'setWidth', value: 9 }).draft.width).toBe(3);
    expect(run(s, c, { type: 'setRiserCount', value: 1 }).draft.riserCount).toBe(2);
    expect(run(s, c, { type: 'setRiserCount', value: 99 }).draft.riserCount).toBe(40);
    expect(run(s, c, { type: 'setTreadDepth', value: 0.9 }).draft.treadDepth).toBe(0.5);
    expect(run(s, c, { type: 'setTreadDepth', value: 0.01 }).draft.treadDepth).toBe(0.15);
    expect(run(s, c, { type: 'setWidth', value: NaN })).toEqual(s);
    s = run(s, c, { type: 'setType', value: 'L' });
    expect(run(s, c, { type: 'setFlightSplit', value: 99 }).draft.flightSplit).toBe(15);
    expect(run(s, c, { type: 'setFlightSplit', value: 0 }).draft.flightSplit).toBe(1);
    expect(run(s, c, { type: 'setLandingDepth', value: 9 }).draft.landingDepth).toBe(3);
    expect(run(s, c, { type: 'setRiserCount', value: 4 }).draft.flightSplit).toBe(3); // 8 re-clamped to n-1
    expect(run(s, c, { type: 'setTurn', value: 'RIGHT' }).draft.turn).toBe('RIGHT');
  });
  it('L/U fields on a STRAIGHT stair are ignored', () => {
    const s = fresh(c);
    expect(run(s, c, { type: 'setFlightSplit', value: 3 })).toBe(s);
    expect(run(s, c, { type: 'setTurn', value: 'RIGHT' })).toBe(s);
    expect(run(s, c, { type: 'flip' }).draft).toEqual(s.draft);
  });
});

describe('reducer: steps', () => {
  const c = roomy();
  it('toggle on: uniform rows, last without going; sum matches the rise', () => {
    const s = run(fresh(c), c, { type: 'toggleSteps', value: true });
    expect(s.draft.steps).toHaveLength(16);
    expect(s.draft.steps![0]).toEqual({ rise: 0.175, going: 0.27 });
    expect(s.draft.steps![15]).toEqual({ rise: 0.175 });
    const sum = stairEditorStepsSum(s, c)!;
    expect(sum.sum).toBeCloseTo(2.8, 9);
    expect(stairEditorValidation(s, c).ok).toBe(true);
  });
  it('toggle off keeps the count and mean going; only STRAIGHT', () => {
    let s = run(fresh(c), c, { type: 'toggleSteps', value: true }, { type: 'editStep', index: 0, patch: { going: 0.3 } }, { type: 'removeStep', index: 3 });
    s = run(s, c, { type: 'toggleSteps', value: false });
    expect(s.draft.steps).toBeUndefined();
    expect(s.draft.riserCount).toBe(15);
    const u = run(fresh(c), c, { type: 'setType', value: 'U' });
    expect(run(u, c, { type: 'toggleSteps', value: true })).toBe(u);
  });
  it('add/remove/edit: max 40, min 1, last going optional and the previous last gets one', () => {
    let s = run(fresh(c), c, { type: 'setRiserCount', value: 3 }, { type: 'toggleSteps', value: true });
    s = run(s, c, { type: 'addStep' });
    expect(s.draft.steps).toHaveLength(4);
    expect(s.draft.steps![2]!.going).toBe(0.27);
    expect(s.draft.steps![3]!.going).toBeUndefined();
    expect(stairEditorValidation(s, c).ok).toBe(true);
    for (let i = 0; i < 50; i++) s = run(s, c, { type: 'addStep' });
    expect(s.draft.steps).toHaveLength(40);
    for (let i = 0; i < 50; i++) s = run(s, c, { type: 'removeStep', index: 0 });
    expect(s.draft.steps).toHaveLength(1);
    expect(run(s, c, { type: 'removeStep', index: 9 })).toBe(s);
  });
  it('edit clamps and only the last going may be cleared', () => {
    let s = run(fresh(c), c, { type: 'setRiserCount', value: 3 }, { type: 'toggleSteps', value: true });
    s = run(s, c, { type: 'editStep', index: 0, patch: { rise: 1, going: 0.01, flatAfter: 99 } });
    expect(s.draft.steps![0]).toEqual({ rise: 0.4, going: 0.15, flatAfter: 10 });
    s = run(s, c, { type: 'editStep', index: 0, patch: { going: null, flatAfter: null } });
    expect(s.draft.steps![0]).toEqual({ rise: 0.4, going: 0.15 }); // going kept, flat removed
    s = run(s, c, { type: 'editStep', index: 2, patch: { going: 0.3 } });
    s = run(s, c, { type: 'editStep', index: 2, patch: { going: null } });
    expect(s.draft.steps![2]!.going).toBeUndefined();
    expect(run(s, c, { type: 'editStep', index: 7, patch: { rise: 0.2 } })).toBe(s);
  });
  it('riser count, tread depth are inert while steps are on', () => {
    const s = run(fresh(c), c, { type: 'toggleSteps', value: true });
    expect(run(s, c, { type: 'setRiserCount', value: 5 })).toBe(s);
    expect(run(s, c, { type: 'setTreadDepth', value: 0.3 })).toBe(s);
  });
  it('uneven sum shows in the steps sum and as RISER_COUNT warning', () => {
    const s = run(fresh(c), c, { type: 'toggleSteps', value: true }, { type: 'editStep', index: 0, patch: { rise: 0.4 } });
    expect(stairEditorStepsSum(s, c)!.sum).toBeGreaterThan(3);
    expect(stairEditorWarnings(s, c).map((w) => w.code)).toContain('RISER_COUNT');
  });
});

describe('reducer: placement', () => {
  const c = ctx();
  it('fit places and reports fits; nudge/rotate/flip/moveCentreTo keep consistency', () => {
    const base = run(fresh(c), c, { type: 'setWidth', value: 0.75 }, { type: 'setRiserCount', value: 14 }, { type: 'setType', value: 'U' });
    const poly = [[0, 0], [3, 0], [3, 1.64], [0, 1.64]] as [number, number][];
    expect(stairFits(base.draft, poly, 0, 2.8)).toBe(true);
    const moved = run(base, c, { type: 'nudge', dx: 0, dz: 1 });
    expect(stairEditorPlacement(moved, c).fitsLower).toBe(false);
    expect(stairEditorPlacement(run(moved, c, { type: 'fit' }), c).fitsLower).toBe(true);
    const rot = run(base, c, { type: 'rotate', quarterTurns: 1 });
    expect(rot.draft.direction).not.toBe(base.draft.direction);
    const flipped = run(base, c, { type: 'flip' });
    expect(flipped.draft.turn).toBe('RIGHT');
    const mc = run(base, c, { type: 'moveCentreTo', point: [2, 1] });
    expect(mc.draft.origin).not.toEqual(base.draft.origin);
  });
  it('fit is one undo and preserves nested dimensions', () => {
    const room = ctx({ spaces: [sp('a', 'L0', 8, 6), sp('b', 'L1', 8, 6)] as unknown as HomePlanInput['spaces'] });
    const original = run(fresh(room), room, { type: 'setWidth', value: 0.75 }, { type: 'setRiserCount', value: 14 }, { type: 'setType', value: 'U' }, { type: 'nudge', dx: 1, dz: 1 });
    original.draft = { ...original.draft, version: 2, steps: Array.from({ length: 14 }, () => ({ rise: 0.2, going: 0.2 })), landing: { kind: 'WINDERS', winderCount: 3 }, railings: { edgeHeight: 1.2 } };
    const fitted = run(original, room, { type: 'fit' });
    expect(fitted.fitFailed).toBeUndefined();
    expect(fitted.draft.origin).not.toEqual(original.draft.origin);
    const { origin: _o, direction: _d, ...before } = original.draft;
    const { origin: _fo, direction: _fd, ...after } = fitted.draft;
    expect(after).toEqual(before);
    expect(run(fitted, room, { type: 'undo' }).draft).toEqual(original.draft);
    expect(run(fitted, room, { type: 'fit' }).history).toEqual(fitted.history);
  });
  it('top edge outside the upper polygon is reported', () => {
    // upper room only 1 m x 1 m: the top edge of a stair fitted in the 3 m hall lies outside
    const c2 = ctx({ spaces: [sp('a', 'L0'), sp('b', 'L1', 1, 1)] as unknown as HomePlanInput['spaces'] });
    const s = run(createStairEditorState(c2, { lowerSpaceId: 'a', upperSpaceId: 'b' }), c2, { type: 'setRiserCount', value: 10 });
    const s2 = run(s, c2, { type: 'fit' });
    expect(stairEditorPlacement(s2, c2).topEdgeInUpper).toBe(false);
    expect(stairEditorPlacement(fresh(c), c).topEdgeInUpper).not.toBeNull();
  });
  it('fit without a polygon is a no-op', () => {
    const s = createStairEditorState(c, { lowerSpaceId: null, upperSpaceId: null });
    expect(run(s, c, { type: 'fit' })).toMatchObject({ draft: s.draft, fitFailed: true });
    expect(stairEditorPlacement(s, c).fitsLower).toBeNull();
  });
  it('setSpaces on a new stair re-defaults the riser count for the new rise and refits', () => {
    const c3 = ctx({
      levels: [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }, { id: 'L2', sortOrder: 2, elevation: 5.6 }],
      spaces: [sp('a', 'L0'), sp('b', 'L1'), sp('c', 'L2')] as unknown as HomePlanInput['spaces'],
    });
    const s = createStairEditorState(c3, { lowerSpaceId: 'a', upperSpaceId: 'b' });
    const s2 = run(s, c3, { type: 'setSpaces', lowerSpaceId: 'a', upperSpaceId: 'c' });
    expect(s2.draft.riserCount).toBe(32);
    expect(s2.upperSpaceId).toBe('c');
  });
  it('setSpaces on a stored stair keeps the params', () => {
    const params = { version: 1, type: 'STRAIGHT', origin: [0.1, 1], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.27 };
    const s = createStairEditorState(c, { connection: { id: 'c1', spaceAId: 'a', spaceBId: 'b', params } });
    const s2 = run(s, c, { type: 'setSpaces', lowerSpaceId: 'a', upperSpaceId: 'a' });
    expect(s2.draft).toEqual(s.draft);
  });
});

describe('selectors', () => {
  const c = ctx();
  it('validation: schema issues carry a path', () => {
    const s = fresh(c);
    const bad = { ...s, draft: { ...s.draft, width: 9, steps: [{ rise: 0.2 }, { rise: 0.2 }] } };
    const v = stairEditorValidation(bad, c);
    expect(v.ok).toBe(false);
    const paths = v.issues.filter((i) => i.code === 'SCHEMA').map((i) => i.path.join('.'));
    expect(paths).toContain('width');
    expect(paths).toContain('steps.0.going');
    const badL = { ...s, draft: { ...s.draft, type: 'L' as const } };
    expect(stairEditorValidation(badL, c).issues.map((i) => i.path.join('.'))).toEqual(expect.arrayContaining(['turn', 'flightSplit']));
  });
  it('validation: missing spaces and wrong floor order', () => {
    const none = createStairEditorState(c, {});
    expect(stairEditorValidation(none, c).issues.map((i) => i.code)).toContain('SPACES_MISSING');
    const flipped = { ...fresh(c), lowerSpaceId: 'b', upperSpaceId: 'a' };
    expect(stairEditorValidation(flipped, c).issues.map((i) => i.code)).toContain('FLOOR_HEIGHT');
    expect(stairEditorWarnings(createStairEditorState(c, {}), c)).toEqual([]);
  });
  it('validation: 40 risers with a riser above 0.25 m is an error, 39 is not', () => {
    const tall = ctx({
      levels: [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 10.4 }],
    });
    const s = fresh(tall);
    expect(s.draft.riserCount).toBe(40); // 10.4 / 0.175 = 59 -> clamped
    const v = stairEditorValidation(s, tall);
    expect(v.issues.find((i) => i.code === 'RISER_LIMIT')).toMatchObject({ path: ['riserCount'] });
    expect(stairEditorSavePayload(s, tall)).toBeNull();
    const ok = ctx();
    expect(stairEditorValidation(run(fresh(ok), ok, { type: 'setRiserCount', value: 40 }), ok).issues.map((i) => i.code)).not.toContain('RISER_LIMIT');
  });
  it('warnings come from stairWarnings (high riser)', () => {
    const s = run(fresh(c), c, { type: 'setRiserCount', value: 10 });
    expect(stairEditorWarnings(s, c).map((w) => w.code)).toContain('RISER_HIGH');
  });
  it('duplicate pair: another STAIR row, either order; the edited row itself does not count', () => {
    const conn = (id: string, a: string, b: string, kind = 'STAIR') => ({ id, spaceAId: a, spaceBId: b, openingAId: null, openingBId: null, stale: false, kind });
    const withDup = ctx({ connections: [conn('c9', 'a', 'b')] });
    expect(stairEditorDuplicatePair(fresh(withDup), withDup)).toBe(true);
    const rev = ctx({ connections: [conn('c9', 'b', 'a')] });
    expect(stairEditorDuplicatePair(fresh(rev), rev)).toBe(true);
    const self = ctx({ connections: [conn('c1', 'a', 'b')] });
    expect(stairEditorDuplicatePair(createStairEditorState(self, { connection: { id: 'c1', spaceAId: 'a', spaceBId: 'b' } }), self)).toBe(false);
    const door = ctx({ connections: [conn('c2', 'a', 'b', 'DOOR')] });
    expect(stairEditorDuplicatePair(fresh(door), door)).toBe(false);
    expect(stairEditorDuplicatePair(fresh(c), c)).toBe(false);
  });
  it('rotated and offset spaces use home-frame polygons and heights', () => {
    const c4 = ctx({
      spaces: [sp('a', 'L0', 3, 1.64, { x: 10, z: 5 }), sp('b', 'L1', 3, 1.64, { x: 10, z: 5, elevation: 0.2 })] as unknown as HomePlanInput['spaces'],
    });
    const s = run(createStairEditorState(c4, { lowerSpaceId: 'a', upperSpaceId: 'b' }), c4, { type: 'setWidth', value: 0.75 }, { type: 'setRiserCount', value: 14 }, { type: 'setType', value: 'U' });
    expect(stairEditorRise(s, c4)!.rise).toBeCloseTo(3.0, 9);
    expect(s.draft.origin[0]).toBeGreaterThan(9);
    expect(stairEditorPlacement(s, c4).fitsLower).toBe(true);
  });
});

describe('review follow-ups', () => {
  const c = ctx();
  it('dirty tolerates float noise: nudge +/- and four quarter turns', () => {
    const params = { version: 1, type: 'U', origin: [0.3, 0.2], direction: 0.3, width: 0.75, riserCount: 14, treadDepth: 0.27, turn: 'LEFT', flightSplit: 7, landingDepth: 0.75, flightGap: 0.1 };
    const s = createStairEditorState(c, { connection: { id: 'c1', spaceAId: 'a', spaceBId: 'b', params } });
    expect(stairEditorDirty(run(s, c, { type: 'nudge', dx: 0.1, dz: 0.3 }, { type: 'nudge', dx: -0.1, dz: -0.3 }))).toBe(false);
    expect(stairEditorDirty(run(s, c, { type: 'rotate', quarterTurns: 1 }, { type: 'rotate', quarterTurns: 1 }, { type: 'rotate', quarterTurns: 1 }, { type: 'rotate', quarterTurns: 1 }))).toBe(false);
    expect(stairEditorDirty(run(s, c, { type: 'nudge', dx: 0.01, dz: 0 }))).toBe(true);
  });
  it('riserCount follows the step rows through toggle, add and remove', () => {
    let s = run(fresh(c), c, { type: 'toggleSteps', value: true });
    expect(s.draft.riserCount).toBe(16);
    s = run(s, c, { type: 'addStep' });
    expect(s.draft.riserCount).toBe(17);
    s = run(s, c, { type: 'removeStep', index: 0 }, { type: 'removeStep', index: 0 });
    expect(s.draft.riserCount).toBe(15);
    for (let i = 0; i < 20; i++) s = run(s, c, { type: 'removeStep', index: 0 });
    expect(s.draft.steps).toHaveLength(1);
    expect(s.draft.riserCount).toBe(2);
  });
  it('toggleSteps with 2 risers over 4 m clamps the rises and shows the sum difference', () => {
    const tall = ctx({ levels: [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 4 }] });
    const s = run(fresh(tall), tall, { type: 'setRiserCount', value: 2 }, { type: 'toggleSteps', value: true });
    expect(s.draft.steps!.map((x) => x.rise)).toEqual([0.4, 0.4]);
    const sum = stairEditorStepsSum(s, tall)!;
    expect(sum.sum).toBeCloseTo(0.8, 9);
    expect(sum.rise).toBeCloseTo(4, 9);
    expect(stairEditorWarnings(s, tall).map((w) => w.code)).toContain('RISER_COUNT');
  });
  it('setSpaces keeps riserCount and steps while the riser stays <= 0.25 m, else re-defaults', () => {
    const c3 = ctx({
      levels: [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }, { id: 'L2', sortOrder: 2, elevation: 3.0 }, { id: 'L3', sortOrder: 3, elevation: 6 }],
      spaces: [sp('a', 'L0'), sp('b', 'L1'), sp('c', 'L2'), sp('d', 'L3')] as unknown as HomePlanInput['spaces'],
    });
    let s = createStairEditorState(c3, { lowerSpaceId: 'a', upperSpaceId: 'b' });
    s = run(s, c3, { type: 'setRiserCount', value: 12 });
    const kept = run(s, c3, { type: 'setSpaces', lowerSpaceId: 'a', upperSpaceId: 'c' }); // 3.0 / 12 = 0.25
    expect(kept.draft.riserCount).toBe(12);
    const redo = run(s, c3, { type: 'setSpaces', lowerSpaceId: 'a', upperSpaceId: 'd' }); // 6 / 12 = 0.5
    expect(redo.draft.riserCount).toBe(34);
    const withSteps = run(s, c3, { type: 'toggleSteps', value: true }, { type: 'setSpaces', lowerSpaceId: 'a', upperSpaceId: 'd' });
    expect(withSteps.draft.steps).toHaveLength(12);
  });
  it('flatAfter is rejected on the last step', () => {
    const s = run(fresh(c), c, { type: 'setRiserCount', value: 3 }, { type: 'toggleSteps', value: true }, { type: 'editStep', index: 2, patch: { flatAfter: 1 } });
    expect(s.draft.steps![2]!.flatAfter).toBeUndefined();
  });
});

describe('P3-6e v2 actions', () => {
  const c = ctx();
  const valid = (s: StairEditorState) => expect(StairParamsSchema.safeParse(s.draft).success).toBe(true);
  const stepAll = (s: StairEditorState, ...a: StairEditorAction[]) => a.reduce((st, x) => { const n = stairEditorReducer(st, x, c); valid(n); return n; }, s);
  const u = () => stepAll(fresh(c), { type: 'setType', value: 'U' });
  const uGap = (g: number) => stepAll(u(), { type: 'setFlightGap', value: g });

  it('setLanding: winders on L/U bump to v2; STRAIGHT ignored', () => {
    const st = fresh(c);
    expect(run(st, c, { type: 'setLanding', kind: 'WINDERS' })).toBe(st);
    const l = stepAll(st, { type: 'setType', value: 'L' }, { type: 'setLanding', kind: 'WINDERS' });
    expect(l.draft.version).toBe(2);
    expect(l.draft.landing?.kind).toBe('WINDERS');
    expect(stairEditorV2View(l).landing.kind).toBe('WINDERS');
  });
  it('winders on U with a small gap raise flightGap to 0.30; a larger gap is kept', () => {
    expect(u().draft.flightGap).toBe(0.1);
    expect(stepAll(u(), { type: 'setLanding', kind: 'WINDERS' }).draft.flightGap).toBe(0.3);
    expect(stepAll(uGap(0.25), { type: 'setLanding', kind: 'WINDERS' }).draft.flightGap).toBe(0.25);
    // the gap cannot drop below 0.20 while winders are on
    expect(stepAll(uGap(0.25), { type: 'setLanding', kind: 'WINDERS' }, { type: 'setFlightGap', value: 0 }).draft.flightGap).toBe(0.2);
  });
  it('winder count and inner radius clamp, round and ignore STRAIGHT', () => {
    const st = fresh(c);
    expect(run(st, c, { type: 'setWinderCount', value: 3 })).toBe(st);
    expect(run(st, c, { type: 'setInnerRadius', value: 0.2 })).toBe(st);
    const l = stepAll(st, { type: 'setType', value: 'L' }, { type: 'setWinderCount', value: 9.4 }, { type: 'setInnerRadius', value: 0.12345 });
    expect(l.draft.landing).toMatchObject({ winderCount: 4, innerRadius: 0.123 });
    const l2 = stepAll(l, { type: 'setWinderCount', value: 0 }, { type: 'setInnerRadius', value: 5 });
    expect(l2.draft.landing).toMatchObject({ winderCount: 2, innerRadius: 0.4 });
    expect(stepAll(l2, { type: 'setInnerRadius', value: NaN }).draft.landing!.innerRadius).toBe(0.4);
  });
  it('setFlightGap clamps and rounds; ignored on STRAIGHT', () => {
    const st = fresh(c);
    expect(run(st, c, { type: 'setFlightGap', value: 0.3 })).toBe(st);
    expect(uGap(0.1234).draft.flightGap).toBe(0.123);
    expect(uGap(9).draft.flightGap).toBe(0.5);
    expect(uGap(-1).draft.flightGap).toBe(0);
  });
  it('well mode transitions on U: defaults, replace, OPEN removes', () => {
    const col = stepAll(uGap(0.3), { type: 'setWellMode', mode: 'COLUMN' });
    expect(col.draft.well).toEqual({ mode: 'COLUMN', column: { shape: 'SQUARE', size: 0.2 } });
    expect(col.draft.version).toBe(2);
    const inf = stepAll(col, { type: 'setWellMode', mode: 'INFILL' });
    expect(inf.draft.well).toEqual({ mode: 'INFILL', infill: { kind: 'LOW_WALL', height: 0.9, handrailOnTop: true } });
    const open = stepAll(inf, { type: 'setWellMode', mode: 'OPEN' });
    expect(open.draft.well).toBeUndefined();
    expect(stairEditorV2View(open).well).toEqual({ mode: 'OPEN' });
  });
  it('column default is clamped below the gap; too small a gap refuses a column', () => {
    expect(stepAll(uGap(0.15), { type: 'setWellMode', mode: 'COLUMN' }).draft.well!.column!.size).toBe(0.149);
    const tiny = uGap(0.1);
    expect(run(tiny, c, { type: 'setWellMode', mode: 'COLUMN' })).toBe(tiny);
    expect(stepAll(tiny, { type: 'setWellMode', mode: 'INFILL' }).draft.well!.mode).toBe('INFILL');
  });
  it('well needs a U with a gap; ignored otherwise', () => {
    const st = fresh(c);
    expect(run(st, c, { type: 'setWellMode', mode: 'INFILL' })).toBe(st);
    const l = stepAll(st, { type: 'setType', value: 'L' });
    expect(run(l, c, { type: 'setWellMode', mode: 'INFILL' })).toBe(l);
    const nogap = uGap(0);
    expect(run(nogap, c, { type: 'setWellMode', mode: 'INFILL' })).toBe(nogap);
  });
  it('setColumn clamps the size below the flight gap and only works in COLUMN mode', () => {
    const col = stepAll(uGap(0.3), { type: 'setWellMode', mode: 'COLUMN' });
    expect(stepAll(col, { type: 'setColumn', size: 0.9 }).draft.well!.column!.size).toBe(0.299);
    expect(stepAll(col, { type: 'setColumn', size: 0.01 }).draft.well!.column!.size).toBe(0.1);
    expect(stepAll(col, { type: 'setColumn', shape: 'ROUND' }).draft.well!.column).toEqual({ shape: 'ROUND', size: 0.2 });
    const open = stepAll(col, { type: 'setWellMode', mode: 'OPEN' });
    expect(run(open, c, { type: 'setColumn', size: 0.2 })).toBe(open);
  });
  it('shrinking the gap shrinks the column; a gap of 0 or <= 0.10 drops the well', () => {
    const col = stepAll(uGap(0.4), { type: 'setWellMode', mode: 'COLUMN' }, { type: 'setColumn', size: 0.35 });
    expect(stepAll(col, { type: 'setFlightGap', value: 0.2 }).draft.well!.column!.size).toBe(0.199);
    expect(stepAll(col, { type: 'setFlightGap', value: 0.1 }).draft.well).toEqual({ mode: 'OPEN' });
    expect(stepAll(col, { type: 'setFlightGap', value: 0 }).draft.well).toBeUndefined();
  });
  it('setInfill: kind, height clamp, handrail; FULL drops the height', () => {
    const inf = stepAll(uGap(0.3), { type: 'setWellMode', mode: 'INFILL' });
    expect(stepAll(inf, { type: 'setInfill', height: 5 }).draft.well!.infill).toMatchObject({ kind: 'LOW_WALL', height: 1.2 });
    expect(stepAll(inf, { type: 'setInfill', height: 0.1 }).draft.well!.infill!.height).toBe(0.3);
    expect(stepAll(inf, { type: 'setInfill', handrailOnTop: false }).draft.well!.infill!.handrailOnTop).toBe(false);
    const full = stepAll(inf, { type: 'setInfill', kind: 'FULL' });
    expect(full.draft.well!.infill).toEqual({ kind: 'FULL', handrailOnTop: true });
    expect(stepAll(full, { type: 'setInfill', kind: 'LOW_WALL' }).draft.well!.infill!.height).toBe(0.9);
    const open = stepAll(inf, { type: 'setWellMode', mode: 'OPEN' });
    expect(run(open, c, { type: 'setInfill', kind: 'FULL' })).toBe(open);
  });
  it('railing sides, edge height, wall handrail, newel and guard clamp and stay valid', () => {
    const s = stepAll(
      fresh(c),
      { type: 'setRailingSide', side: 'inner', kind: 'BALUSTER' },
      { type: 'setRailingSide', side: 'outer', kind: 'GLASS', height: 2, spacing: 0.01 },
      { type: 'setEdgeHeight', value: 0.5 },
      { type: 'setWallHandrail', value: 'BOTH' },
      { type: 'setNewel', at: 'START_TURNS' },
      { type: 'setNewel', finial: 'BALL' },
      { type: 'setStairwellGuard', value: false },
    );
    expect(s.draft.version).toBe(2);
    expect(s.draft.railings).toEqual({
      inner: { kind: 'BALUSTER', height: 0.9, spacing: 0.12 },
      outer: { kind: 'GLASS', height: 1.3, spacing: 0.08 },
      edgeHeight: 1.1, wallHandrail: 'BOTH', newel: { at: 'START_TURNS', finial: 'BALL' }, stairwellGuard: false,
    });
    expect(stepAll(s, { type: 'setRailingSide', side: 'inner', height: 1.0004 }).draft.railings!.inner!.height).toBe(1);
    expect(stepAll(s, { type: 'setEdgeHeight', value: 9 }).draft.railings!.edgeHeight).toBe(1.3);
    const v = stairEditorV2View(s);
    expect(v.railings.newel).toEqual({ at: 'START_TURNS', finial: 'BALL' });
  });
  it('type change keeps railings and well rules (STRAIGHT drops winders)', () => {
    const w = stepAll(uGap(0.3), { type: 'setLanding', kind: 'WINDERS' }, { type: 'setWellMode', mode: 'COLUMN' }, { type: 'setRailingSide', side: 'inner', kind: 'BAR' });
    const st = stepAll(w, { type: 'setType', value: 'STRAIGHT' });
    expect(st.draft.landing).toBeUndefined();
    expect(st.draft.well).toBeUndefined();
    expect(st.draft.railings!.inner!.kind).toBe('BAR');
  });
  it('v2 actions are no-ops (same state) when read-only', () => {
    const newer = createStairEditorState(c, { connection: { id: 'c1', spaceAId: 'a', spaceBId: 'b', params: { version: 4, type: 'U' } } });
    const acts: StairEditorAction[] = [
      { type: 'setLanding', kind: 'WINDERS' }, { type: 'setWinderCount', value: 3 }, { type: 'setInnerRadius', value: 0.2 }, { type: 'setFlightGap', value: 0.3 },
      { type: 'setWellMode', mode: 'COLUMN' }, { type: 'setColumn', size: 0.2 }, { type: 'setInfill', kind: 'FULL' },
      { type: 'setRailingSide', side: 'inner', kind: 'BAR' }, { type: 'setEdgeHeight', value: 1.2 }, { type: 'setWallHandrail', value: 'LEFT' },
      { type: 'setNewel', at: 'START' }, { type: 'setStairwellGuard', value: false },
    ];
    for (const a of acts) expect(stairEditorReducer(newer, a, c)).toBe(newer);
    expect(stairEditorCompliance(newer, c)).toEqual([]);
  });
  it('stairEditorCompliance returns the 11 items and honours hasLift', () => {
    const s = fresh(c);
    const items = stairEditorCompliance(s, c);
    expect(items).toHaveLength(11);
    const noRise = createStairEditorState(c, {});
    expect(stairEditorCompliance(noRise, c)).toEqual([]);
    const lift = stairEditorCompliance(s, c, { hasLift: true, dwelling: false });
    expect(lift).toHaveLength(11);
    expect(lift.find((i) => i.code === 'RISER_MAX')!.limit).toBe(0.18);
  });
  it('stairEditorV2View of a v1 draft fills defaults without changing the draft', () => {
    const s = fresh(c);
    const v = stairEditorV2View(s);
    expect(v.landing).toMatchObject({ kind: 'LANDING', innerRadius: 0.15 });
    expect(v.landing.winderCount).toBeGreaterThanOrEqual(2);
    expect(v.railings.edgeHeight).toBe(1.1);
    expect(s.draft.version).toBe(1);
  });
});

describe('P3-6f f1 radial stairs (editor, fit, neutral engine)', () => {
  const big = ctx({ spaces: [sp('a', 'L0', 4, 4), sp('b', 'L1', 4, 4)] as unknown as HomePlanInput['spaces'] });
  const railings = { outer: { kind: 'BALUSTER' as const, height: 0.95 } };
  const valid = (st: StairEditorState) => StairParamsSchema.safeParse(st.draft).success;

  it('setType to a radial type resets wallHandrail and maps turn newels to START', () => {
    const s0 = run(fresh(big), big, { type: 'setType', value: 'U' }, { type: 'setWallHandrail', value: 'LEFT' }, { type: 'setNewel', at: 'START_TURNS' });
    const sp = run(s0, big, { type: 'setType', value: 'SPIRAL' });
    expect(sp.draft.railings).toMatchObject({ wallHandrail: 'NONE', newel: { at: 'START' } });
    expect(valid(sp)).toBe(true);
  });

  it('setType switches linear <-> radial with defaults and keeps only the railings', () => {
    const s0 = run(fresh(big), big, { type: 'setRailingSide', side: 'outer', kind: 'BALUSTER', height: 0.95 }, { type: 'setLanding', kind: 'LANDING' });
    const sp1 = run(s0, big, { type: 'setType', value: 'SPIRAL' });
    expect(sp1.draft).toMatchObject({ version: 3, type: 'SPIRAL', radial: { outerRadius: 0.8, innerRadius: 0.06, totalAngle: 360, rotation: 'CCW' } });
    expect(sp1.draft.railings?.outer?.kind).toBe('BALUSTER');
    expect(sp1.draft.landing).toBeUndefined();
    expect(sp1.draft.turn).toBeUndefined();
    expect(valid(sp1)).toBe(true);
    const he = run(sp1, big, { type: 'setType', value: 'HELICAL' });
    expect(he.draft).toMatchObject({ version: 3, type: 'HELICAL', radial: { outerRadius: 1, innerRadius: 0.3, totalAngle: 270 } });
    expect(valid(he)).toBe(true);
    const back = run(he, big, { type: 'setType', value: 'U' });
    expect(back.draft.radial).toBeUndefined();
    expect(back.draft.version).toBe(2); // railings carried
    expect(back.draft.railings).toEqual(he.draft.railings);
    expect(valid(back)).toBe(true);
    const plain = run(fresh(big), big, { type: 'setType', value: 'HELICAL' }, { type: 'setType', value: 'L' });
    expect(plain.draft.version).toBe(1);
    expect(valid(plain)).toBe(true);
    expect(railings.outer.kind).toBe('BALUSTER');
  });

  it('setRadial clamps, keeps the walkway and re-derives width / treadDepth', () => {
    let s = run(fresh(big), big, { type: 'setType', value: 'SPIRAL' });
    s = run(s, big, { type: 'setRadial', outerRadius: 9, innerRadius: 0.5, totalAngle: 1000, rotation: 'CW' });
    expect(s.draft.radial).toEqual({ outerRadius: 1.5, innerRadius: 0.15, totalAngle: 450, rotation: 'CW' });
    expect(valid(s)).toBe(true);
    s = run(s, big, { type: 'setRadial', totalAngle: 10, outerRadius: 0 });
    expect(s.draft.radial).toMatchObject({ outerRadius: 0.6, totalAngle: 90 });
    expect(valid(s)).toBe(true);
    s = run(s, big, { type: 'setRiserCount', value: 20 });
    expect(s.draft.riserCount).toBe(20);
    expect(valid(s)).toBe(true);
    // helical: an inner edit gives way to the outer radius; an outer edit raises it
    let h = run(fresh(big), big, { type: 'setType', value: 'HELICAL' }, { type: 'setRadial', outerRadius: 0.7 });
    h = run(h, big, { type: 'setRadial', innerRadius: 0.9 });
    expect(h.draft.radial!.outerRadius).toBeCloseTo(0.75, 9); // 0.7 - 0.3 < 0.45 raised the outer radius
    expect(h.draft.radial!.innerRadius).toBeCloseTo(0.3, 9); // inner 0.9 gave way to outer 0.75 - 0.45
    h = run(h, big, { type: 'setRadial', innerRadius: 1, outerRadius: 0.7 });
    expect(valid(h)).toBe(true);
    expect(h.draft.radial!.outerRadius - h.draft.radial!.innerRadius).toBeGreaterThanOrEqual(0.45 - 1e-9);
    const nan = run(h, big, { type: 'setRadial', outerRadius: NaN, totalAngle: Infinity });
    expect(valid(nan)).toBe(true);
    // inert linear actions do nothing
    for (const a of [{ type: 'setWidth', value: 2 }, { type: 'setTreadDepth', value: 0.4 }, { type: 'setTurn', value: 'RIGHT' }, { type: 'setFlightSplit', value: 3 }, { type: 'setLanding', kind: 'WINDERS' }, { type: 'setFlightGap', value: 0.2 }, { type: 'toggleSteps', value: true }] as StairEditorAction[])
      expect(run(h, big, a).draft).toEqual(h.draft);
    // setRadial on a linear stair does nothing
    const lin = fresh(big);
    expect(run(lin, big, { type: 'setRadial', outerRadius: 1 })).toBe(lin);
  });

  it('rotate = start angle +-15 deg, flip toggles CW/CCW, nudge moves the centre, fit centres the disc', () => {
    let s = run(fresh(big), big, { type: 'setType', value: 'SPIRAL' });
    expect(s.draft.origin[0]).toBeCloseTo(2, 6); // centred in the 4 x 4 lower space
    expect(s.draft.origin[1]).toBeCloseTo(2, 6);
    expect(stairEditorPlacement(s, big).fitsLower).toBe(true);
    // The direction is kept within one turn, so the difference can be off by a full turn.
    const turned = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));
    const d0 = s.draft.direction;
    s = run(s, big, { type: 'rotate', quarterTurns: 1 });
    expect(turned(s.draft.direction - d0)).toBeCloseTo(Math.PI / 12, 9);
    s = run(s, big, { type: 'rotate', quarterTurns: -2 });
    expect(turned(s.draft.direction - d0)).toBeCloseTo(-Math.PI / 12, 9);
    expect(s.draft.origin).toEqual([s.draft.origin[0], s.draft.origin[1]]);
    s = run(s, big, { type: 'flip' });
    expect(s.draft.radial!.rotation).toBe('CW');
    s = run(s, big, { type: 'flip' });
    expect(s.draft.radial!.rotation).toBe('CCW');
    s = run(s, big, { type: 'nudge', dx: 0.5, dz: -0.25 });
    expect(s.draft.origin[0]).toBeCloseTo(2.5, 6);
    expect(s.draft.origin[1]).toBeCloseTo(1.75, 6);
    s = run(s, big, { type: 'moveCentreTo', point: [1, 1] });
    expect(s.draft.origin).toEqual([1, 1]);
    expect(stairEditorPlacement(s, big).fitsLower).toBe(true); // r 0.8 around (1,1) is inside the 4 x 4 room
    s = run(s, big, { type: 'moveCentreTo', point: [0.3, 0.3] });
    expect(stairEditorPlacement(s, big).fitsLower).toBe(false);
  });

  it('fit places the disc in a small room and reports a disc that does not fit', () => {
    const small = ctx({ spaces: [sp('a', 'L0', 1.2, 1.2), sp('b', 'L1', 3, 3)] as unknown as HomePlanInput['spaces'] });
    const s = run(fresh(small), small, { type: 'setType', value: 'SPIRAL' }, { type: 'fit' });
    expect(stairEditorPlacement(s, small).fitsLower).toBe(false); // diameter 1.6 > 1.2
    const roomy = run(s, big, { type: 'fit' });
    expect(stairEditorPlacement(roomy, big).fitsLower).toBe(true);
    expect(stairFits(roomy.draft, [[0, 0], [4, 0], [4, 4], [0, 4]], 0, 2.8)).toBe(true);
  });

  it('opens a stored v3 stair editable; v4 stays NEWER_VERSION', () => {
    const made = run(fresh(big), big, { type: 'setType', value: 'HELICAL' });
    const params = JSON.parse(JSON.stringify(made.draft));
    const s = createStairEditorState(big, { connection: { id: 'c1', spaceAId: 'a', spaceBId: 'b', params } });
    expect(s.readOnly).toBeUndefined();
    expect(stairEditorDirty(s)).toBe(false);
    const n = createStairEditorState(big, { connection: { id: 'c1', spaceAId: 'a', spaceBId: 'b', params: { ...params, version: 4 } } });
    expect(stairEditorReadOnly(n)).toEqual({ reason: 'NEWER_VERSION' });
    const bad = createStairEditorState(big, { connection: { id: 'c1', spaceAId: 'a', spaceBId: 'b', params: { ...params, version: 2 } } });
    expect(stairEditorReadOnly(bad)).toEqual({ reason: 'INVALID' });
  });

  it('radial params never throw in any consumer and give neutral results', () => {
    for (const type of ['SPIRAL', 'HELICAL'] as const) {
      let s = run(fresh(big), big, { type: 'setType', value: type }, { type: 'setRailingSide', side: 'outer', kind: 'GLASS' });
      expect(valid(s)).toBe(true);
      const actions: StairEditorAction[] = [
        { type: 'fit' }, { type: 'nudge', dx: 1, dz: 1 }, { type: 'rotate', quarterTurns: 3 }, { type: 'flip' }, { type: 'setSpaces', lowerSpaceId: 'a', upperSpaceId: 'b' },
        { type: 'applyPreset', id: 'straight-simple' }, { type: 'undo' }, { type: 'setWellMode', mode: 'COLUMN' }, { type: 'addStep' }, { type: 'reset' },
      ];
      for (const a of actions) s = stairEditorReducer(s, a, big);
      s = run(fresh(big), big, { type: 'setType', value: type });
      expect(() => {
        stairEditorValidation(s, big);
        stairEditorWarnings(s, big);
        stairEditorCompliance(s, big);
        stairEditorV2View(s);
        stairEditorPlacement(s, big);
        stairEditorSavePayload(s, big);
        stairLayout(s.draft, 0, 2.8);
        stairLayout(s.draft, 0, 0);
        stairWarnings(s.draft, 0, 2.8);
        stairWarnings(s.draft, 0, 0);
        stairCompliance(s.draft, 0, 2.8);
      }).not.toThrow();
      expect(stairLayout(s.draft, 0, 2.8)).toMatchObject({ flights: [], landings: [] });
      expect(stairLayout(s.draft, 0, 2.8).radial).not.toBeNull();
      expect(stairWarnings(s.draft, 0, 2.8).every((w) => w.code !== 'RISE_INVALID')).toBe(true);
      expect(stairWarnings(s.draft, 0, 0)).toEqual([{ code: 'RISE_INVALID', value: 0 }]);
      expect(stairEditorSavePayload(s, big)).not.toBeNull();
      const hs = homeStairs({ ...big, connections: [{ id: 'c', kind: 'STAIR', spaceAId: 'a', spaceBId: 'b', stale: false, params: s.draft }] } as never);
      expect(hs).toHaveLength(1);
      expect(stairRailings({ layout: stairLayout(s.draft, 0, 2.8), params: s.draft, lowerY: 0, upperY: 2.8, well: null, stairwell: [], upperWalls: [] })).toBeNull();
    }
  });
});
