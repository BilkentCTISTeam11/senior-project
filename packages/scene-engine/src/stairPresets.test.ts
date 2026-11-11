import { describe, expect, it } from 'vitest';
import { StairParamsSchema, type Vec2 } from '@keyif/scene-schema';
import { homeDollhouse, homeDollhouseRooms, homeDollhouseStairs, type DollhouseInput, type DollhouseSpace } from './homeDollhouse';
import { createStairEditorState, stairEditorCanUndo, stairEditorReducer, stairEditorValidation, STAIR_EDITOR_HISTORY_MAX, stairSpacePolygon, stairEditorRise, type StairEditorAction, type StairEditorState } from './stairEditor';
import { stairFits } from './stairDefaults';
import { stairFocus } from './stairFocus';
import { STAIR_PRESETS, type StairPresetId } from './stairPresets';
import { stairLayout } from './stairs';

const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
function space(id: string, levelId: string, w = 5, d = 3.5, over: Partial<DollhouseSpace> = {}): DollhouseSpace {
  return {
    id, levelId, kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
    room: { id: `r-${id}`, name: id, floorPolygon: rect(w, d), ceilingHeight: 2.6, openings: [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false, hasCapturedStairs: true },
    ...over,
  };
}
const base = (over: Partial<DollhouseInput> = {}): DollhouseInput => ({
  levels: [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }],
  spaces: [space('a', 'L0'), space('b', 'L1')],
  connections: [],
  ...over,
});
const run = (s: StairEditorState, c: DollhouseInput, ...a: StairEditorAction[]) => a.reduce((st, x) => stairEditorReducer(st, x, c), s);
const fresh = (c = base()) => createStairEditorState(c, { lowerSpaceId: 'a', upperSpaceId: 'b' });
const withStair = (c: DollhouseInput, params: unknown): DollhouseInput => ({
  ...c,
  connections: [{ id: 'st', kind: 'STAIR', spaceAId: 'a', spaceBId: 'b', openingAId: null, openingBId: null, stale: false, params }],
});

describe('homeDollhouse rooms/stairs split (P3-6g R3)', () => {
  it('homeDollhouse is the composition of the two halves', () => {
    const st = fresh();
    const input = withStair(base(), st.draft);
    expect(homeDollhouse(input)).toEqual(homeDollhouseStairs(input, homeDollhouseRooms(input)));
    expect(homeDollhouse(input).stairs).toHaveLength(1);
  });

  it('the rooms half has no stairs and uncut floors, and is not mutated by the stairs half', () => {
    const st = run(fresh(), base(), { type: 'applyPreset', id: 'u-winders-lowwall' });
    const input = withStair(base(), st.draft);
    const r = homeDollhouseRooms(input);
    const floorBefore = r.rooms[1]!.parts.floor;
    const out = homeDollhouseStairs(input, r);
    expect(r.rooms[1]!.parts.floor).toBe(floorBefore);
    expect(r.rooms[1]!.parts.floorHoleSides).toBeUndefined();
    expect(out.rooms[1]!.parts.floorHoleSides).toBeDefined();
    expect(out.rooms[1]!.parts.floor).not.toBe(floorBefore);
    // Rooms the stairwell does not touch keep their object.
    expect(out.rooms[0]).toBe(r.rooms[0]);
  });

  it('a stairs-only recompute changes only stair meshes and cut floors when params change', () => {
    const c0 = base();
    const r = homeDollhouseRooms(c0);
    const s1 = fresh(c0);
    const s2 = run(s1, c0, { type: 'setWidth', value: 1.3 });
    const a = homeDollhouseStairs(withStair(c0, s1.draft), r);
    const b = homeDollhouseStairs(withStair(c0, s2.draft), r);
    expect(b.stairs[0]!.mesh.positions).not.toEqual(a.stairs[0]!.mesh.positions);
    expect(b.rooms[0]).toBe(a.rooms[0]);
    expect(b.rooms[0]).toBe(r.rooms[0]);
    expect(b.rooms[1]!.parts.walls).toBe(r.rooms[1]!.parts.walls);
  });
});

describe('stairFocus (P3-6g R2)', () => {
  it('is unchanged by param edits and changed when the spaces change', () => {
    const c = base({ spaces: [space('a', 'L0'), space('b', 'L1'), space('c', 'L1', 9, 6, { x: 8, z: 2 })] });
    const pair = { spaceAId: 'a', spaceBId: 'b' };
    const f0 = stairFocus(c, pair)!;
    expect(f0.radius).toBeGreaterThanOrEqual(2.5);
    const st = run(fresh(c), c, { type: 'setWidth', value: 2 }, { type: 'applyPreset', id: 'u-winders-lowwall' }, { type: 'rotate', quarterTurns: 1 });
    expect(stairFocus(c, { spaceAId: st.lowerSpaceId, spaceBId: st.upperSpaceId })).toEqual(f0);
    const f1 = stairFocus(c, { spaceAId: 'a', spaceBId: 'c' })!;
    expect(f1).not.toEqual(f0);
    expect(stairFocus(c, { spaceAId: 'zz', spaceBId: 'b' })).toBeNull();
    expect(stairFocus(c, { spaceAId: 'a', spaceBId: null })).not.toBeNull();
  });
});

const ENABLED = STAIR_PRESETS.filter((p) => p.enabled).map((p) => p.id);

describe('stair presets (P3-6g G3 / R6)', () => {
  it('spiral-pole is enabled and carries the spec params, then undo restores', () => {
    const c = base();
    const s0 = fresh(c);
    const s = run(s0, c, { type: 'applyPreset', id: 'spiral-pole' });
    expect(s.draft).toMatchObject({
      version: 3, type: 'SPIRAL',
      radial: { outerRadius: 0.8, innerRadius: 0.06, totalAngle: 360, rotation: 'CCW' },
      railings: { outer: { kind: 'BALUSTER' }, newel: { at: 'START', finial: 'BALL' } },
    });
    expect(run(s, c, { type: 'undo' }).draft).toEqual(s0.draft);
  });

  for (const id of ENABLED) {
    it(`${id}: schema-valid, keeps spaces/width, fits the lower space, layout builds`, () => {
      const c = base();
      const s0 = run(fresh(c), c, { type: 'setWidth', value: 1.1 });
      const s = run(s0, c, { type: 'applyPreset', id });
      expect(StairParamsSchema.safeParse(s.draft).success).toBe(true);
      expect(stairEditorValidation(s, c).ok).toBe(true);
      expect(s.lowerSpaceId).toBe('a');
      expect(s.upperSpaceId).toBe('b');
      if (s.draft.type !== 'SPIRAL') expect(s.draft.width).toBe(1.1); // radial width is derived
      const rise = stairEditorRise(s, c)!;
      expect(rise.rise / s.draft.riserCount).toBeLessThanOrEqual(0.25 + 1e-9);
      expect(stairFits(s.draft, stairSpacePolygon(c, 'a')!, rise.lowerY, rise.upperY)).toBe(true);
      expect(stairLayout(s.draft, rise.lowerY, rise.upperY).footprint.length).toBeGreaterThan(2);
      const d = homeDollhouse(withStair(c, s.draft));
      expect(d.stairs).toHaveLength(1);
    });
  }

  it('u-winders-lowwall carries the spec params; wallHandrail follows wallSide', () => {
    const c = base();
    const s0 = fresh(c);
    const s = run(s0, c, { type: 'applyPreset', id: 'u-winders-lowwall' });
    expect(s.draft).toMatchObject({
      version: 2, type: 'U', flightGap: 0.3,
      landing: { kind: 'WINDERS', winderCount: 2 },
      well: { mode: 'INFILL', infill: { kind: 'LOW_WALL', height: 0.9, handrailOnTop: true } },
      railings: { outer: { kind: 'BALUSTER', height: 0.9 }, newel: { at: 'START_TURNS', finial: 'BALL' }, stairwellGuard: true },
    });
    // P3-6h: no wallSide, so no wallHandrail (auto-wall applies).
    expect(s.draft.railings?.wallHandrail).toBeUndefined();
    expect(s.draft.wallSide).toBeUndefined();
    const walled = { ...s0, draft: { ...s0.draft, wallSide: 'LEFT' as const } };
    expect(run(walled, c, { type: 'applyPreset', id: 'l-landing-glass' }).draft.railings?.wallHandrail).toBe('LEFT');
  });

  it('ours-1-2: u-winders-lowwall variant with auto-wall (no wall fields), TURNED guard and a ball newel at the start', () => {
    const c = base();
    const s0 = run(fresh(c), c, { type: 'setRiserCount', value: 16 });
    const s = run(s0, c, { type: 'applyPreset', id: 'ours-1-2' });
    expect(StairParamsSchema.safeParse(s.draft).success).toBe(true);
    expect(s.draft).toMatchObject({
      version: 2, type: 'U', flightGap: 0.3, riserCount: 16,
      landing: { kind: 'WINDERS', winderCount: 2 },
      well: { mode: 'INFILL', infill: { kind: 'LOW_WALL', height: 0.9, handrailOnTop: true } },
      railings: { inner: { kind: 'NONE' }, newel: { at: 'START', finial: 'BALL' }, stairwellGuard: true, guard: { style: 'TURNED' } },
    });
    expect(s.draft.railings).not.toHaveProperty('wallHandrail');
    expect(s.draft.railings).not.toHaveProperty('outer');
    expect(s.draft.wallSide).toBeUndefined();
    // the user's origin, direction (kept through the fit) and winder count survive
    const own = { ...s0, draft: { ...s0.draft, landing: { kind: 'WINDERS' as const, winderCount: 4 } } };
    expect(run(own, c, { type: 'applyPreset', id: 'ours-1-2' }).draft.landing).toMatchObject({ kind: 'WINDERS', winderCount: 4 });
    expect(run(own, c, { type: 'applyPreset', id: 'u-winders-lowwall' }).draft.landing).toMatchObject({ kind: 'WINDERS', winderCount: 4 });
  });

  it('ours-2-3: open well, TURNED baluster inner rail, auto-wall outer, TURNED guard, ball newel at the start', () => {
    const c = base();
    const s = run(fresh(c), c, { type: 'applyPreset', id: 'ours-2-3' });
    expect(StairParamsSchema.safeParse(s.draft).success).toBe(true);
    expect(s.draft).toMatchObject({
      version: 2, type: 'U',
      well: { mode: 'OPEN' },
      railings: { inner: { kind: 'BALUSTER', style: 'TURNED' }, newel: { at: 'START', finial: 'BALL' }, guard: { style: 'TURNED' } },
    });
    expect(s.draft.railings).not.toHaveProperty('wallHandrail');
    expect(s.draft.railings).not.toHaveProperty('outer');
    expect(s.draft.wallSide).toBeUndefined();
    const own = { ...s, draft: { ...s.draft, landing: { kind: 'WINDERS' as const, winderCount: 3 } } };
    expect(run(own, c, { type: 'applyPreset', id: 'ours-2-3' }).draft.landing).toMatchObject({ kind: 'WINDERS', winderCount: 3 });
  });

  it('presets omit wallHandrail while wallSide is unset and copy an explicit wallSide', () => {
    const c = base();
    for (const id of ['l-landing-glass', 'u-landing-balusters', 'u-winders-lowwall', 'ours-1-2', 'ours-2-3'] as const) {
      const s0 = fresh(c);
      const plain = run(s0, c, { type: 'applyPreset', id }).draft;
      expect(plain.railings).not.toHaveProperty('wallHandrail');
      expect(plain.wallSide).toBeUndefined();
      const walled = run({ ...s0, draft: { ...s0.draft, wallSide: 'RIGHT' as const } }, c, { type: 'applyPreset', id }).draft;
      expect(walled.wallSide).toBe('RIGHT');
      if (id !== 'ours-1-2' && id !== 'ours-2-3') expect(walled.railings?.wallHandrail).toBe('RIGHT');
    }
  });

  it('keeps the current riser count while valid, re-derives it when not', () => {
    const c = base();
    const s = run(fresh(c), c, { type: 'setRiserCount', value: 14 }, { type: 'applyPreset', id: 'l-landing-glass' });
    expect(s.draft.riserCount).toBe(14);
    const bad = run(fresh(c), c, { type: 'setRiserCount', value: 40 }, { type: 'applyPreset', id: 'straight-simple' });
    expect(bad.draft.riserCount).toBe(16);
  });

  it('read-only state ignores presets and undo', () => {
    const c = base();
    const ro = createStairEditorState(c, { connection: { id: 'x', spaceAId: 'a', spaceBId: 'b', params: { version: 9 } } });
    expect(ro.readOnly).toBe(true);
    expect(stairEditorReducer(ro, { type: 'applyPreset', id: 'straight-simple' }, c)).toBe(ro);
    expect(stairEditorReducer(ro, { type: 'undo' }, c)).toBe(ro);
    expect(stairEditorCanUndo(ro)).toBe(false);
  });
});

describe('undo history (P3-6g R6)', () => {
  it('undo restores the exact previous draft; empty undo is a no-op', () => {
    const c = base();
    const s0 = fresh(c);
    expect(stairEditorCanUndo(s0)).toBe(false);
    expect(stairEditorReducer(s0, { type: 'undo' }, c)).toBe(s0);
    const s1 = run(s0, c, { type: 'setWidth', value: 1.2 });
    const s2 = run(s1, c, { type: 'applyPreset', id: 'u-landing-balusters' });
    expect(stairEditorCanUndo(s2)).toBe(true);
    const s3 = run(s2, c, { type: 'undo' });
    expect(s3.draft).toEqual(s1.draft);
    expect(stairEditorCanUndo(s3)).toBe(false);
    expect(s3.lowerSpaceId).toBe('a');
  });

  it('plain edits are not in history; undo returns to the pre-preset draft', () => {
    const c = base();
    const s1 = run(fresh(c), c, { type: 'applyPreset', id: 'l-landing-glass' });
    const s2 = run(s1, c, { type: 'setWidth', value: 1.4 }, { type: 'nudge', dx: 0.1, dz: 0 });
    expect(s2.history).toHaveLength(1);
    expect(run(s2, c, { type: 'undo' }).draft).toEqual(fresh(c).draft);
  });

  it('is capped at 10 and drops the oldest', () => {
    const c = base();
    const ids: StairPresetId[] = ['straight-simple', 'l-landing-glass', 'u-landing-balusters', 'u-winders-lowwall'];
    let s = fresh(c);
    const drafts = [s.draft];
    for (let i = 0; i < 13; i++) {
      s = run(s, c, { type: 'applyPreset', id: ids[i % 4]! });
      drafts.push(s.draft);
    }
    expect(s.history).toHaveLength(STAIR_EDITOR_HISTORY_MAX);
    for (let i = 0; i < 10; i++) s = run(s, c, { type: 'undo' });
    expect(stairEditorCanUndo(s)).toBe(false);
    expect(s.draft).toEqual(drafts[3]); // 13 applications, 10 kept: the oldest reachable draft is the one before application 4
  });
});

describe('preset order independence (P3-6h review: ours-2-3 after kept winders)', () => {
  const c = base();
  // E22d: presets keep the pose and do not re-seat, so a preset can legitimately push a stair into a wall; solid conflicts are
  // covered by stairSolidCheck/stairEditorSolid tests, this chain test is about params parsing and the other validation rules.
  const issues = (s: StairEditorState) => stairEditorValidation(s, c).issues.filter((i) => i.code !== 'STAIR_SOLID_CONFLICT');
  const ok = (s: StairEditorState) => {
    expect(StairParamsSchema.safeParse(s.draft).success).toBe(true);
    expect(issues(s)).toEqual([]);
  };
  it('u-winders-lowwall then ours-2-3 keeps the winders with a valid well gap', () => {
    const s = run(fresh(c), c, { type: 'applyPreset', id: 'u-winders-lowwall' }, { type: 'applyPreset', id: 'ours-2-3' });
    expect(s.draft.landing?.kind).toBe('WINDERS');
    expect(s.draft.flightGap).toBeGreaterThanOrEqual(0.3 - 1e-9);
    ok(s);
  });
  it('a wider user gap is kept by ours-2-3 with winders', () => {
    let s = run(fresh(c), c, { type: 'applyPreset', id: 'u-winders-lowwall' }, { type: 'setFlightGap', value: 0.4 } as StairEditorAction);
    s = run(s, c, { type: 'applyPreset', id: 'ours-2-3' });
    expect(s.draft.flightGap).toBeCloseTo(0.4, 9);
    ok(s);
  });
  it('every enabled preset after every other enabled preset parses and validates', () => {
    const ids = STAIR_PRESETS.filter((p) => p.enabled).map((p) => p.id);
    for (const first of ids) for (const second of ids) {
      const s = run(fresh(c), c, { type: 'applyPreset', id: first }, { type: 'applyPreset', id: second });
      expect(StairParamsSchema.safeParse(s.draft).success, `${first} > ${second}`).toBe(true);
      expect(issues(s), `${first} > ${second}`).toEqual([]);
    }
  });
});
