import { createUnitPlacementHistory, placementToHome, unitPivot, unitTurn, type MultiPoly2 } from '@keyif/scene-engine';
import { describe, expect, it } from 'vitest';
import {
  clearKey,
  createLayoutState,
  draftClear,
  draftPose,
  effectivePose,
  layoutCanRedo,
  layoutCanUndo,
  layoutCommit,
  layoutItems,
  layoutRedo,
  layoutUndo,
  layoutView,
  clientToPlan,
  planScale,
  unitOutlinesByLevel,
  dropLayoutUnits,
  startPose,
  syncLayout,
  type LayoutUnit,
} from './layoutDraft';

/** R3-7: the pure draft / history / start pose of the building layout mode (docs/tasks/mobile/P3-8a-building-model.md, Rev 3). */

const at = '2026-11-01T00:00:00.000Z';
const later = '2026-11-02T00:00:00.000Z';
const rect = (w: number, d: number): MultiPoly2 => [[[[0, 0], [w, 0], [w, d], [0, d]]]];
const unit = (homeId: string, placement: LayoutUnit['placement'], over: Partial<LayoutUnit> = {}): LayoutUnit => ({
  homeId, placement, updatedAt: at, removed: false, mappings: [{ homeLevelId: `hl-${homeId}`, buildingLevelId: 'l0' }], ...over,
});
const P = (x: number, z: number, rotationY = 0) => ({ x, z, rotationY });
const A = unit('A', { bx: 0, bz: 0, bRotationY: 0 });
const B = unit('B', { bx: 14, bz: 0, bRotationY: 0.5 });
const C = unit('C', null);
const units = [A, B, C];

describe('effective pose', () => {
  it('is the stored placement without a draft, the draft pose with one, and null once cleared', () => {
    expect(effectivePose(A, {})).toEqual(P(0, 0));
    expect(effectivePose(C, {})).toBeNull();
    expect(effectivePose(A, { A: P(3, 4, 1) })).toEqual(P(3, 4, 1));
    expect(effectivePose(C, { C: P(1, 1) })).toEqual(P(1, 1));
    expect(effectivePose(A, draftClear({}, A))).toBeNull();
  });

  it('draftClear on a stored-unplaced unit only removes its draft entry (nothing to clear on the server)', () => {
    expect(draftClear({ C: P(1, 1) }, C)).toEqual({});
    expect(draftClear({ A: P(1, 1) }, A)).toEqual({ [clearKey('A')]: P(0, 0) });
  });

  it('draftPose after a clear places the unit again and drops the clear key', () => {
    const cleared = draftClear({}, A);
    expect(draftPose(cleared, 'A', P(5, 5))).toEqual({ A: P(5, 5) });
  });
});

describe('the batch body (changed units only)', () => {
  const bases = { A: later, B: later };
  it('is empty for an empty draft and for a draft that equals the stored poses', () => {
    expect(layoutItems(units, {}, {})).toEqual([]);
    expect(layoutItems(units, { A: P(0, 0, 0) }, bases)).toEqual([]);
    expect(layoutItems(units, { A: P(0, 0, 2 * Math.PI) }, bases)).toEqual([]); // a full turn is no move
  });

  it('carries a moved unit with its base, a cleared unit as null, a newly placed unit with its pose, and skips the untouched one', () => {
    const draft = { A: P(1, 2, 0.3), [clearKey('B')]: P(0, 0), C: P(7, 8, 0) };
    expect(layoutItems(units, draft, { ...bases, C: later })).toEqual([
      { homeId: 'A', baseUpdatedAt: later, placement: { bx: 1, bz: 2, bRotationY: 0.3 } },
      { homeId: 'B', baseUpdatedAt: later, placement: null },
      { homeId: 'C', baseUpdatedAt: later, placement: { bx: 7, bz: 8, bRotationY: 0 } },
    ]);
  });

  it('falls back to the unit updatedAt when no base was recorded and normalises the rotation to (-pi, pi]', () => {
    const items = layoutItems(units, { A: P(1, 1, (5 * Math.PI) / 2) }, {});
    expect(items).toHaveLength(1);
    expect(items[0]!.baseUpdatedAt).toBe(at);
    expect(items[0]!.placement!.bRotationY).toBeCloseTo(Math.PI / 2, 9);
  });

  it('never lists a removed unit', () => {
    expect(layoutItems([unit('R', { bx: 0, bz: 0, bRotationY: 0 }, { removed: true })], { R: P(5, 5) }, {})).toEqual([]);
  });
});

describe('history: one step per gesture, with redo', () => {
  const t0 = 1_000_000;
  it('undo and redo walk the commits one at a time and a new commit clears the redo stack', () => {
    let s = createLayoutState(units);
    s = layoutCommit(s, units, { A: P(1, 0) }, { at: t0 }); // gesture 1
    s = layoutCommit(s, units, { A: P(1, 0), B: P(20, 0, 0.5) }, { at: t0 + 5000 }); // gesture 2
    expect(layoutCanUndo(s)).toBe(true);
    s = layoutUndo(s, units);
    expect(s.history.present).toEqual({ A: P(1, 0) });
    expect(layoutCanRedo(s)).toBe(true);
    s = layoutUndo(s, units);
    expect(s.history.present).toEqual({});
    expect(layoutCanUndo(s)).toBe(false);
    s = layoutRedo(s, units);
    expect(s.history.present).toEqual({ A: P(1, 0) });
    s = layoutRedo(s, units);
    expect(s.history.present).toEqual({ A: P(1, 0), B: P(20, 0, 0.5) });
    expect(layoutCanRedo(s)).toBe(false);
    s = layoutUndo(s, units);
    s = layoutCommit(s, units, { A: P(9, 9) }, { at: t0 + 9000 });
    expect(layoutCanRedo(s)).toBe(false);
  });

  it('nudges within 500 ms are one step, a later nudge a second one; a no-op commit is no step', () => {
    let s = createLayoutState(units);
    s = layoutCommit(s, units, { A: P(0.01, 0) }, { at: t0, nudge: true });
    s = layoutCommit(s, units, { A: P(0.02, 0) }, { at: t0 + 200, nudge: true });
    expect(s.history.past).toHaveLength(1);
    s = layoutCommit(s, units, { A: P(0.03, 0) }, { at: t0 + 2000, nudge: true });
    expect(s.history.past).toHaveLength(2);
    const same = layoutCommit(s, units, { A: P(0.03, 0) }, { at: t0 + 3000 });
    expect(same).toBe(s);
  });

  it('records the base updatedAt of a unit when it first gets a draft entry and forgets it when the entry goes', () => {
    let s = createLayoutState(units);
    s = layoutCommit(s, units, { A: P(1, 0) }, { at: t0 });
    expect(s.bases).toEqual({ A: at });
    const newer = [{ ...A, updatedAt: later }, B, C];
    s = syncLayout(s, newer); // the server moved on while the draft is open: the draft keeps its old base
    expect(s.bases).toEqual({ A: at });
    s = layoutUndo(s, newer);
    expect(s.bases).toEqual({});
  });

  it('syncLayout drops the entries of units that are gone or removed and refreshes the history base', () => {
    let s = createLayoutState(units);
    s = layoutCommit(s, units, { A: P(1, 0), B: P(2, 0) }, { at: t0 });
    const next = [A, { ...B, removed: true }];
    s = syncLayout(s, next);
    expect(Object.keys(s.history.present)).toEqual(['A']);
    expect(s.history.base?.find((b) => b.id === 'A')?.placed).toBe(true);
  });

  it('dropLayoutUnits removes the named units (pose and clear keys) and keeps the others, with a fresh history', () => {
    let s = createLayoutState(units);
    s = layoutCommit(s, units, { A: P(1, 0), [clearKey('B')]: P(0, 0), C: P(3, 3) }, { at: t0 });
    s = dropLayoutUnits(s, units, ['B', 'C']);
    expect(s.history.present).toEqual({ A: P(1, 0) });
    expect(s.history.past).toEqual([]);
    expect(s.bases).toEqual({ A: at });
  });

  it('is built on the engine history of the placement triple (the same base semantics)', () => {
    const h = createUnitPlacementHistory(units.map((u) => ({ id: u.homeId, placement: u.placement })));
    expect(createLayoutState(units).history.base).toEqual(h.base);
  });
});

describe('start pose of a newly placed unit (Rev 3 decision 15)', () => {
  const rot = -Math.PI / 6; // what `defaultUnitRotation` gives a home scanned 30 degrees off axis
  const placed = (outline: MultiPoly2, pose: { x: number; z: number; rotationY: number }) => ({ outline, pose });
  const bboxOf = (outline: MultiPoly2, pose: { x: number; z: number; rotationY: number }) => {
    const pts = outline.flatMap((poly) => poly[0]!.map((p) => placementToHome(pose, p)));
    return { minX: Math.min(...pts.map((p) => p[0])), maxX: Math.max(...pts.map((p) => p[0])), minZ: Math.min(...pts.map((p) => p[1])), maxZ: Math.max(...pts.map((p) => p[1])) };
  };

  it('on an empty level the home origin goes to the building origin, turned by the given rotation', () => {
    expect(startPose(rect(6, 4), rot, [])).toEqual({ x: 0, z: 0, rotationY: rot });
  });

  it('puts the unit 2 m to the right of the level footprints (its left edge at their right edge + 2 m, tops aligned) with the given rotation', () => {
    const others = [placed(rect(10, 8), P(0, 0)), placed(rect(10, 8), P(14, 3))];
    const outline = rect(6, 4);
    const pose = startPose(outline, rot, others);
    expect(pose.rotationY).toBe(rot);
    const box = bboxOf(outline, pose);
    expect(box.minX).toBeCloseTo(24 + 2, 2);
    expect(box.minZ).toBeCloseTo(0, 2); // the others' top is z = 0
  });

  it('works for a rotation of 0 and for an L-shape (the bounding box of the placed outline decides)', () => {
    const l: MultiPoly2 = [[[[0, 0], [6, 0], [6, 2], [2, 2], [2, 6], [0, 6]]]];
    const pose = startPose(l, 0, [placed(rect(4, 4), P(-1, -2))]);
    const box = bboxOf(l, pose);
    expect(box.minX).toBeCloseTo(3 + 2, 2);
    expect(box.minZ).toBeCloseTo(-2, 2);
  });

  it('is rounded to a millimetre', () => {
    const pose = startPose(rect(6, 4), 0.3, [placed(rect(10, 8), P(0, 0))]);
    expect(Math.round(pose.x * 1000) / 1000).toBe(pose.x);
    expect(Math.round(pose.z * 1000) / 1000).toBe(pose.z);
  });
});

describe('the engine pieces the layout relies on', () => {
  it('turning about the pivot keeps the pivot where it was', () => {
    const outline = rect(10, 8);
    const pose = P(14, 3, 0.2);
    const turned = unitTurn(pose, outline, Math.PI / 2);
    const pivot = unitPivot(outline);
    const before = placementToHome(pose, pivot), after = placementToHome(turned, pivot);
    expect(after[0]).toBeCloseTo(before[0], 9);
    expect(after[1]).toBeCloseTo(before[1], 9);
    expect(turned.rotationY).toBeCloseTo(0.2 + Math.PI / 2, 9);
  });
});

describe('the view and the pointer map', () => {
  const rectBox = { left: 10, top: 20, width: 800, height: 600 };
  it('a view fits the placed units plus a margin and is never tiny; an empty level has a default view', () => {
    const v = layoutView([{ outline: rect(10, 8), pose: P(0, 0) }, { outline: rect(10, 8), pose: P(14, 0) }]);
    expect(v.width).toBeCloseTo(24 + 8, 6);
    expect(v.height).toBeCloseTo(8 + 8, 6);
    expect(v.minX).toBeCloseTo(-4, 6);
    expect(layoutView([]).width).toBeGreaterThan(10);
    expect(layoutView([{ outline: rect(1, 1), pose: P(0, 0) }]).width).toBe(12);
  });

  it('clientToPlan inverts the xMidYMid meet projection (letterboxed in both directions)', () => {
    const wide = { minX: 0, minZ: 0, width: 40, height: 10 }; // width-limited: scale 20 px/m, bars above and below
    const s = planScale(rectBox, wide);
    expect(s).toBe(20);
    // the view's top-left corner is at (left, top + (600 - 200) / 2)
    expect(clientToPlan(rectBox, wide, 10, 20 + 200)).toEqual([0, 0]);
    const p = clientToPlan(rectBox, wide, 10 + 400, 20 + 300)!;
    expect(p[0]).toBeCloseTo(20, 9);
    expect(p[1]).toBeCloseTo(5, 9);
    const tall = { minX: -5, minZ: -5, width: 10, height: 30 }; // height-limited: scale 20, bars left and right
    const q = clientToPlan(rectBox, tall, 10 + 400, 20 + 300)!;
    expect(q[0]).toBeCloseTo(0, 9);
    expect(q[1]).toBeCloseTo(10, 9);
    expect(clientToPlan({ ...rectBox, width: 0 }, tall, 1, 1)).toBeNull();
  });
});

describe('the outline of a unit that is not placed yet', () => {
  const space = (levelId: string, polygon: [number, number][], over: Record<string, unknown> = {}) => ({
    levelId, placed: true, kind: 'ROOM', roomType: null as string | null, x: 0, z: 0, rotationY: 0, room: { floorPolygon: polygon }, ...over,
  });
  const home = {
    spaces: [
      space('hl0', [[0, 0], [5, 0], [5, 4], [0, 4]]),
      space('hl0', [[5.2, 0], [8, 0], [8, 4], [5.2, 4]]), // a 0.2 m gap: the closing fills it
      space('hl0', [[20, 0], [25, 0], [25, 4], [20, 4]], { kind: 'OUTDOOR' }), // outdoor: left out
      space('hl0', [[30, 0], [35, 0], [35, 4], [30, 4]], { placed: false }), // unplaced: left out
      space('hl1', [[0, 0], [3, 0], [3, 3], [0, 3]]),
    ],
  };
  it('closes the gaps per building level and leaves outdoor and unplaced spaces out', () => {
    const out = unitOutlinesByLevel(home, [{ homeLevelId: 'hl0', buildingLevelId: 'l0' }, { homeLevelId: 'hl1', buildingLevelId: 'l1' }]);
    const l0 = out.get('l0')!;
    expect(l0).toHaveLength(1); // one closed polygon, not two rooms
    const xs = l0[0]![0]!.map((p) => p[0]);
    expect(Math.min(...xs)).toBeCloseTo(0, 6);
    expect(Math.max(...xs)).toBeCloseTo(8, 6);
    expect(out.get('l1')).toHaveLength(1);
  });

  it('two home levels mapped to one building level are one outline; a level without rooms has no entry', () => {
    const out = unitOutlinesByLevel(home, [{ homeLevelId: 'hl0', buildingLevelId: 'l0' }, { homeLevelId: 'hl1', buildingLevelId: 'l0' }, { homeLevelId: 'hlX', buildingLevelId: 'l9' }]);
    expect(out.has('l9')).toBe(false);
    expect(out.get('l0')!.length).toBeGreaterThanOrEqual(1);
  });
});
