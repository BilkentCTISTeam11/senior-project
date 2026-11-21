import { describe, expect, it } from 'vitest';
import { rotateY, type Vec2 } from '@keyif/scene-schema';
import type { MultiPoly2 } from './offsetRing';
import {
  createPlacementHistory,
  placementCommit,
  placementToHome,
  placementUndo,
  type PlacementDraft,
  type PlacementPose,
} from './placementDraft';
import { PLACEMENT_SNAP_RELEASE } from './placementSnap';
import {
  UNIT_GRID_TOLERANCE,
  UNIT_OVERLAP_MARK_MIN_AREA,
  UNIT_PARTY_BAND,
  createUnitPlacementHistory,
  gridSnapRotation,
  snapUnit,
  unitGridOffset,
  unitOverlapMarks,
  unitPivot,
  unitPlacementBase,
  unitPlacementOf,
  unitPoseOf,
  unitSnapSpaces,
  unitTurn,
  type UnitSnapOptions,
  type UnitSnapUnit,
} from './unitSnap';

/**
 * R3-2 (docs/tasks/mobile/P3-8a-building-model.md, Rev 3): the unit drag maths. A unit's outline is in its HOME frame (the footprints
 * endpoint's `outline`); its pose `(x, z, rotationY)` is `(bx, bz, bRotationY)` and maps home -> building like `placementToHome`.
 */

const deg = (d: number) => (d * Math.PI) / 180;
const R = 0.1;
const rectRing = (w: number, d: number, ox = 0, oz = 0): Vec2[] => [[ox, oz], [ox + w, oz], [ox + w, oz + d], [ox, oz + d]];
const poly = (...rings: Vec2[][]): MultiPoly2 => [rings];
const rect = (w: number, d: number): MultiPoly2 => poly(rectRing(w, d));
const P = (x: number, z: number, rotationY = 0): PlacementPose => ({ x, z, rotationY });
const unit = (id: string, outline: MultiPoly2, pose: PlacementPose | null): UnitSnapUnit => ({ id, outline, pose });
/** Rotates a ring about the home origin by the plan angle `w` (atan2(dz, dx) sense): its walls then run at `w`. */
const turnedRing = (ring: Vec2[], w: number): Vec2[] => ring.map(([x, z]) => [x * Math.cos(w) - z * Math.sin(w), x * Math.sin(w) + z * Math.cos(w)] as Vec2);

interface Drag {
  outline: MultiPoly2;
  start: PlacementPose;
  pose: PlacementPose;
  others: UnitSnapUnit[];
  options?: Partial<UnitSnapOptions>;
}
const drag = (d: Drag) => snapUnit({ id: 'B', outline: d.outline, start: d.start, pose: d.pose, others: d.others }, { radius: R, ...d.options });

/** A: 10 x 8 at the origin (right wall at x = 10); B (dragged) is 10 x 8 too, its left wall at pose.x. */
const A = unit('A', rect(10, 8), P(0, 0));
const B_OUTLINE = rect(10, 8);

describe('party band constants', () => {
  it('are the spec numbers: 0.15 - 0.40 m, default 0.20 m, 3 degree grid', () => {
    expect(UNIT_PARTY_BAND).toMatchObject({ flagMax: 0.15, max: 0.4, gapTarget: 0.2 });
    expect(UNIT_GRID_TOLERANCE).toBeCloseTo(deg(3), 12);
    expect(UNIT_OVERLAP_MARK_MIN_AREA).toBe(0.05);
  });
});

describe('snap threshold table (rev 3, R3-2): gap between two facing walls, start gap -> raw gap -> gap after the snap', () => {
  // [start d, raw d, expected d, kind of the drawn line ('parallel' = the pair is engaged but the gap stays free; null = no pair), engaged pair?]
  const rows: [number, number, number, 'hold' | 'gap' | 'parallel' | null, boolean][] = [
    // held 0.20 while sliding (start inside the band, within the 0.10 radius)
    [0.2, 0.2, 0.2, 'hold', true],
    [0.2, 0.27, 0.2, 'hold', true],
    [0.2, 0.12, 0.2, 'hold', true],
    [0.2, 0.29, 0.2, 'hold', true],
    [0.2, 0.31, 0.31, 'parallel', true], // more than a radius from the held gap: free
    [0.4, 0.45, 0.4, 'hold', true], // the band's upper edge is inclusive
    [0.15, 0.2, 0.15, 'hold', true], // and so is the lower edge
    // started outside the band: below 0.15 goes to 0.20 (within a radius of the 0.15 edge)
    [0.5, 0.14, 0.2, 'gap', true],
    [0.5, 0.1, 0.2, 'gap', true],
    [0.5, 0.06, 0.2, 'gap', true],
    [0.14, 0.14, 0.2, 'gap', true],
    [0.2, 0.08, 0.2, 'gap', true], // started inside the band but too far from the held gap: the gap snap takes it
    // free
    [0.5, 0.04, 0.04, 'parallel', true], // deeper than one radius under the edge: no distance snap
    [0.5, 0.16, 0.16, 'parallel', true], // inside the band, nothing held: accepted as it is
    [0.5, 0.3, 0.3, 'parallel', true],
    [0.5, 0.45, 0.45, 'parallel', true], // above 0.40: free (still a candidate pair for the parallel turn)
    [0.45, 0.2, 0.2, 'parallel', true], // started above the band: nothing to hold
    [0.5, 0.52, 0.52, null, false], // beyond max + radius: no pair at all
    [0.5, -0.2, -0.2, 'parallel', true], // overlapping: free (the overlap is a warning, never a snap)
  ];
  it.each(rows)('start %s, raw %s -> %s (%s)', (d0, d, expected, kind, engaged) => {
    const r = drag({ outline: B_OUTLINE, start: P(10 + d0, 0), pose: P(10 + d, 0), others: [A] });
    expect(r.pose.x - 10).toBeCloseTo(expected, 9);
    expect(r.pose.z).toBeCloseTo(0, 9);
    expect(r.pose.rotationY).toBeCloseTo(0, 9);
    expect(r.snaps[0]?.kind ?? null).toBe(engaged ? kind : null);
    expect(r.state.place !== null && r.state.place.pairKey !== null).toBe(engaged);
    expect(r.snapped).toBe(Math.abs(expected - d) > 1e-9);
    if (engaged) expect(r.snaps[0]!.homeId).toBe('A');
  });
});

describe('two rectangular units', () => {
  it('snap wall to wall at 0.20 m, along x and along z, on either side', () => {
    const right = drag({ outline: B_OUTLINE, start: P(11, 3), pose: P(10.13, 3), others: [A] });
    expect(right.pose.x - 10).toBeCloseTo(0.2, 9);
    const below = drag({ outline: B_OUTLINE, start: P(0, 8.9), pose: P(0, 8.12), others: [A] });
    expect(below.pose.z - 8).toBeCloseTo(0.2, 9);
    const left = drag({ outline: B_OUTLINE, start: P(-11, 0), pose: P(-10.13, 0), others: [A] });
    // B's right wall is at pose.x + 10; A's left wall at x = 0
    expect(0 - (left.pose.x + 10)).toBeCloseTo(0.2, 9);
    const above = drag({ outline: B_OUTLINE, start: P(0, -9), pose: P(0, -8.13), others: [A] });
    expect(0 - (above.pose.z + 8)).toBeCloseTo(0.2, 9);
  });

  it('become parallel within the 3 degree tolerance (about the unit pivot), and stay free beyond it', () => {
    const raw = P(10.13, 1, deg(2.9));
    const r = drag({ outline: B_OUTLINE, start: P(10.6, 1, deg(2.9)), pose: raw, others: [A] });
    expect(r.pose.rotationY).toBeCloseTo(0, 9);
    expect(r.snaps.map((s) => s.kind)).toEqual(['parallel']);
    const pivot = unitPivot(B_OUTLINE);
    // x moved by the gap part only: the pivot keeps its z
    expect(placementToHome(r.pose, pivot)[1]).toBeCloseTo(placementToHome(raw, pivot)[1], 9);
    const out = drag({ outline: B_OUTLINE, start: P(10.13, 1, deg(3.2)), pose: P(10.13, 1, deg(3.2)), others: [A] });
    expect(out.pose.rotationY).toBeCloseTo(deg(3.2), 12);
    expect(out.snapped).toBe(false);
  });

  it('do not snap beyond the band, nor when snapping is off', () => {
    for (const x of [10.55, 11, 14]) {
      const r = drag({ outline: B_OUTLINE, start: P(x, 0), pose: P(x, 0), others: [A] });
      expect(r.pose).toEqual(P(x, 0));
      expect(r.snaps).toEqual([]);
      expect(r.snapped).toBe(false);
    }
    const off = drag({ outline: B_OUTLINE, start: P(10.5, 0), pose: P(10.12, 0.3, deg(1)), others: [A], options: { enabled: false } });
    expect(off.pose).toEqual(P(10.12, 0.3, deg(1)));
    expect(off.snapped).toBe(false);
  });

  it('a pair needs a real facing stretch: corner-to-corner neighbours are no snap', () => {
    const r = drag({ outline: B_OUTLINE, start: P(10.5, 8.5), pose: P(10.12, 8.5), others: [A] });
    expect(r.snaps).toEqual([]);
    expect(r.snapped).toBe(false);
  });
});

describe('a rotated unit', () => {
  it('two units both turned 30 degrees: parallel and 0.20 m apart in their common frame', () => {
    const theta = deg(30);
    const a = unit('A', rect(10, 8), P(5, 5, theta));
    const rel = (x: number, z: number): Vec2 => { const [dx, dz] = rotateY([x, z], theta); return [5 + dx, 5 + dz]; };
    const [bx, bz] = rel(10.08, 0.5);
    const [sx, sz] = rel(10.6, 0.5);
    const raw = P(bx, bz, theta + deg(0.5));
    const r = drag({ outline: B_OUTLINE, start: P(sx, sz, theta + deg(0.5)), pose: raw, others: [a] });
    expect(r.pose.rotationY).toBeCloseTo(theta, 9);
    const [lx, lz] = rotateY([r.pose.x - 5, r.pose.z - 5], -theta);
    expect(lx - 10).toBeCloseTo(0.2, 9);
    expect(Number.isFinite(lz)).toBe(true);
    expect(r.snaps.map((s) => s.kind).sort()).toEqual(['gap']);
  });

  it('a neighbour at 20 degrees pulls a unit at 22 degrees parallel (the wall pair wins over the 90 degree grid)', () => {
    const a = unit('A', rect(10, 8), P(0, 0, deg(20)));
    const rel = rotateY([10.14, 0], deg(20));
    const raw = P(rel[0], rel[1], deg(22));
    const r = drag({ outline: B_OUTLINE, start: raw, pose: raw, others: [a] });
    expect(r.pose.rotationY).toBeCloseTo(deg(20), 9);
    expect(r.gridSnapped).toBe(false);
  });
});

describe('90 degree grid', () => {
  const r16 = deg(16);
  /** A unit whose home walls run at 16 degrees: its walls are square to the building grid at bRotationY = +16 degrees. */
  const skew = poly(turnedRing(rectRing(10, 8), r16));

  it('unitGridOffset finds the dominant wall direction of the outline', () => {
    expect(unitGridOffset(skew)).toBeCloseTo(r16, 9);
    expect(unitGridOffset(rect(10, 8))).toBeCloseTo(0, 12);
    expect(unitGridOffset(poly(turnedRing(rectRing(6, 3), deg(-30))))).toBeCloseTo(deg(-30), 9);
    expect(unitGridOffset(poly(turnedRing(rectRing(6, 3), deg(50))))).toBeCloseTo(deg(-40), 9); // quarter-turn folded into (-45, 45]
    expect(unitGridOffset([])).toBe(0);
  });

  it('gridSnapRotation: table', () => {
    const cases: [number, number, number, boolean][] = [
      // rotationY, offset, expected, snapped
      [deg(1.5), 0, 0, true],
      [deg(-2.9), 0, 0, true],
      [deg(3.2), 0, deg(3.2), false],
      [deg(88.5), 0, deg(90), true],
      [deg(-91), 0, deg(-90), true],
      [deg(179), 0, deg(180), true],
      [deg(17.5), r16, r16, true],
      [deg(20), r16, deg(20), false],
      [deg(104), r16, deg(106), true],
      [deg(45), 0, deg(45), false],
    ];
    for (const [rot, offset, expected, snapped] of cases) {
      const r = gridSnapRotation(rot, offset);
      expect(r.rotationY).toBeCloseTo(expected, 9);
      expect(r.snapped).toBe(snapped);
    }
    // a wider tolerance (hysteresis) and a custom one
    expect(gridSnapRotation(deg(4.2), 0, deg(4.5)).snapped).toBe(true);
    expect(gridSnapRotation(deg(4.2), 0).snapped).toBe(false);
  });

  it('snapUnit turns a unit with no wall pair to the grid, about its pivot', () => {
    const raw = P(30, 20, deg(17.5));
    const r = drag({ outline: skew, start: raw, pose: raw, others: [A] });
    expect(r.pose.rotationY).toBeCloseTo(r16, 9);
    expect(r.gridSnapped).toBe(true);
    expect(r.snapped).toBe(true);
    expect(r.state.grid).toBe(true);
    const pivot = unitPivot(skew);
    const before = placementToHome(raw, pivot), after = placementToHome(r.pose, pivot);
    expect(after[0]).toBeCloseTo(before[0], 9);
    expect(after[1]).toBeCloseTo(before[1], 9);
    // beyond 3 degrees nothing happens
    const far = drag({ outline: skew, start: P(30, 20, deg(20.5)), pose: P(30, 20, deg(20.5)), others: [A] });
    expect(far.gridSnapped).toBe(false);
    expect(far.pose.rotationY).toBeCloseTo(deg(20.5), 12);
  });

  it('works on a level with no other unit (the first unit placed)', () => {
    const raw = P(3, 4, deg(17.5));
    const r = drag({ outline: skew, start: raw, pose: raw, others: [] });
    expect(r.pose.rotationY).toBeCloseTo(r16, 9);
    expect(r.gridSnapped).toBe(true);
    expect(r.snaps).toEqual([]);
    const exact = P(3, 4, 0);
    const same = drag({ outline: rect(10, 8), start: exact, pose: exact, others: [] });
    expect(same.pose).toBe(exact);
    expect(same.snapped).toBe(false);
  });

  it('keeps the grid until 1.5 tolerances away (hysteresis) and can be switched off', () => {
    const first = drag({ outline: skew, start: P(30, 20, deg(17)), pose: P(30, 20, deg(17)), others: [A] });
    expect(first.state.grid).toBe(true);
    const raw = P(30, 20, r16 + deg(4));
    const held = drag({ outline: skew, start: raw, pose: raw, others: [A], options: { previous: first.state } });
    expect(held.pose.rotationY).toBeCloseTo(r16, 9);
    expect(deg(4)).toBeLessThan(UNIT_GRID_TOLERANCE * PLACEMENT_SNAP_RELEASE);
    expect(drag({ outline: skew, start: raw, pose: raw, others: [A] }).gridSnapped).toBe(false);
    const off = drag({ outline: skew, start: raw, pose: P(30, 20, deg(17)), others: [A], options: { grid: false } });
    expect(off.pose.rotationY).toBeCloseTo(deg(17), 12);
  });

  it('after the grid turn a wall pair can engage that the raw pose was too far from (second pass)', () => {
    // A is turned 2.5 degrees; B is axis aligned and raw at -1 degree: 3.5 degrees from A's walls (no pair), 1 degree from the grid
    const theta = deg(2.5);
    const a = unit('A', rect(10, 8), P(0, 0, theta));
    const [bx, bz] = rotateY([10.12, 0.5], theta);
    const raw = P(bx, bz, deg(-1));
    const far = P(20, 0, deg(-1));
    const noGrid = drag({ outline: B_OUTLINE, start: far, pose: raw, others: [a], options: { grid: false } });
    expect(noGrid.pose.rotationY).toBeCloseTo(deg(-1), 12);
    expect(noGrid.snaps).toEqual([]);
    const r = drag({ outline: B_OUTLINE, start: far, pose: raw, others: [a] });
    // grid (0 degrees), then the pair with A (2.5 degrees): the pair decides
    expect(r.pose.rotationY).toBeCloseTo(theta, 9);
    expect(r.snaps.map((s) => s.kind)).toEqual(['parallel']);
    expect(r.gridSnapped).toBe(false);
    expect(r.state.grid).toBe(false);
    expect(r.state.place?.pairKey).not.toBeNull();
  });
});

describe('L-shaped and multi-polygon units', () => {
  // L: 10 x 10 with the top-right 5 x 5 cut away; the lower arm's right wall is at x = 10 for z in [5, 10]
  const L: MultiPoly2 = poly([[0, 0], [5, 0], [5, 5], [10, 5], [10, 10], [0, 10]]);

  it('an L-shaped neighbour: the dragged rectangle snaps to the inner and the outer wall it faces', () => {
    const l = unit('L', L, P(0, 0));
    // faces the lower arm's right wall (x = 10, z 5..10)
    const r = drag({ outline: rect(4, 4), start: P(10.6, 5.5), pose: P(10.12, 5.5), others: [l] });
    expect(r.pose.x - 10).toBeCloseTo(0.2, 9);
    // faces the upper arm's right wall (x = 5, z 0..5)
    const r2 = drag({ outline: rect(4, 4), start: P(5.6, 0.2), pose: P(5.12, 0.2), others: [l] });
    expect(r2.pose.x - 5).toBeCloseTo(0.2, 9);
  });

  it('a dragged L-shaped unit snaps with its own long wall', () => {
    const rectUnit = unit('R', rect(6, 12), P(0, 0));
    // L's left wall (x = 0, length 10) faces R's right wall at x = 6
    const r = drag({ outline: L, start: P(6.6, 1), pose: P(6.13, 1), others: [rectUnit] });
    expect(r.pose.x - 6).toBeCloseTo(0.2, 9);
  });

  it('a hole is no snap target: a neighbour inside a courtyard snaps to nothing', () => {
    const court = poly(rectRing(20, 20), rectRing(8, 8, 6, 6).reverse()); // outer + a hole (clockwise)
    const c = unit('C', court, P(0, 0));
    // a 3 x 3 unit 0.12 from the hole's right wall (x = 14): inside the courtyard
    const r = drag({ outline: rect(3, 3), start: P(11, 8), pose: P(10.88, 8), others: [c] });
    expect(r.snapped).toBe(false);
    expect(r.snaps).toEqual([]);
    // the outer wall still snaps: x = 20 is the right wall
    const out = drag({ outline: rect(3, 3), start: P(20.6, 8), pose: P(20.12, 8), others: [c] });
    expect(out.pose.x - 20).toBeCloseTo(0.2, 9);
  });

  it('a multi-polygon unit with a hole: the polygon that faces the neighbour snaps, and the turn is about the UNIT pivot', () => {
    // two separate pieces 20 m apart; the right piece has a hole
    const multi: MultiPoly2 = [[rectRing(4, 4)], [rectRing(4, 4, 20, 0), rectRing(1, 1, 21.5, 1.5).reverse()]];
    const pivot = unitPivot(multi);
    expect(pivot[0]).toBeGreaterThan(10); // between the pieces, towards the heavier (holed) one only slightly
    expect(pivot[0]).toBeLessThan(14);
    const n = unit('N', rect(8, 8), P(0, 0));
    // the multi unit sits to the right of N: its LEFT piece (x 0..4) faces N's right wall (x = 8)
    const raw = P(8.05, 1, deg(2)); // 0.09 m from N after the turn (the turn about the far pivot moves the wall by 4 cm)
    const r = drag({ outline: multi, start: P(8.6, 1, deg(2)), pose: raw, others: [n] });
    expect(r.pose.rotationY).toBeCloseTo(0, 9);
    expect(r.pose.x - 8).toBeCloseTo(0.2, 9);
    // the turn only changed the pivot by the gap shift along x: the pivot keeps its z (a turn about the left piece's centroid would not)
    expect(placementToHome(r.pose, pivot)[1]).toBeCloseTo(placementToHome(raw, pivot)[1], 9);
    expect(r.snaps.every((s) => s.homeId === 'N')).toBe(true);
  });

  it('with two dragged pieces the one with the longer shared stretch is used', () => {
    const multi: MultiPoly2 = [[rectRing(4, 2)], [rectRing(4, 8, 0, 4)]];
    // N spans x -8.13..-0.13 (right wall at x = -0.13), z 0..20: both pieces face it, the second shares 8 m, the first 2 m
    const n = unit('N', rect(8, 20), P(-8.13, 0));
    const r = drag({ outline: multi, start: P(0.4, 0), pose: P(-0.01, 0), others: [n] });
    expect(r.state.ring).toBe(1);
    expect(r.pose.x + 0.13).toBeCloseTo(0.2, 9);
    expect(Math.hypot(r.snaps[0]!.b[0] - r.snaps[0]!.a[0], r.snaps[0]!.b[1] - r.snaps[0]!.a[1])).toBeCloseTo(8, 9);
  });
});

describe('hysteresis', () => {
  it('a gap snap is kept down to 1.5 radii (0.15 m under the edge) and released below, a fresh drag has no memory', () => {
    const first = drag({ outline: B_OUTLINE, start: P(10.5, 0), pose: P(10.1, 0), others: [A] });
    expect(first.state.place?.distance).toBe('gap');
    const held = drag({ outline: B_OUTLINE, start: P(10.5, 0), pose: P(10.02, 0), others: [A], options: { previous: first.state } });
    expect(held.pose.x - 10).toBeCloseTo(0.2, 9);
    const fresh = drag({ outline: B_OUTLINE, start: P(10.5, 0), pose: P(10.02, 0), others: [A] });
    expect(fresh.pose.x - 10).toBeCloseTo(0.02, 9);
    const released = drag({ outline: B_OUTLINE, start: P(10.5, 0), pose: P(9.9, 0), others: [A], options: { previous: first.state } });
    expect(released.pose.x - 10).toBeCloseTo(-0.1, 9);
  });

  it('a parallel turn is kept to 4.5 degrees once engaged', () => {
    const first = drag({ outline: B_OUTLINE, start: P(10.2, 0, deg(2)), pose: P(10.2, 0, deg(2)), others: [A] });
    expect(first.state.place?.pairKey).not.toBeNull();
    const held = drag({ outline: B_OUTLINE, start: P(10.2, 0, deg(2)), pose: P(10.2, 0, deg(4)), others: [A], options: { previous: first.state } });
    expect(held.pose.rotationY).toBeCloseTo(0, 9);
    const fresh = drag({ outline: B_OUTLINE, start: P(10.2, 0, deg(2)), pose: P(10.2, 0, deg(4)), others: [A] });
    expect(fresh.pose.rotationY).toBeCloseTo(deg(4), 12);
  });
});

describe('result convention and what is left out', () => {
  it('returns a plain (x, z, rotationY) pose = (bx, bz, bRotationY), no doors, and the snap line in the building frame', () => {
    const r = drag({ outline: B_OUTLINE, start: P(10.5, 0), pose: P(10.12, 0), others: [A] });
    expect(Object.keys(r.pose).sort()).toEqual(['rotationY', 'x', 'z']);
    expect(unitPlacementOf(r.pose)).toEqual({ bx: r.pose.x, bz: r.pose.z, bRotationY: r.pose.rotationY });
    expect(unitPoseOf({ bx: 1, bz: 2, bRotationY: 3 })).toEqual({ x: 1, z: 2, rotationY: 3 });
    expect('doors' in r).toBe(false);
    const line = r.snaps[0]!;
    expect(line.kind).toBe('gap');
    // the drawn stretch lies on the dragged unit's left wall (building x = pose.x), inside the shared z range 0..8
    expect(line.a[0]).toBeCloseTo(r.pose.x, 9);
    expect(line.b[0]).toBeCloseTo(r.pose.x, 9);
    expect(Math.min(line.a[1], line.b[1])).toBeGreaterThanOrEqual(-1e-9);
    expect(Math.max(line.a[1], line.b[1])).toBeLessThanOrEqual(8 + 1e-9);
    expect(r.snaps.every((s) => s.kind !== ('door' as string))).toBe(true);
  });

  it('skips unplaced neighbours, itself, degenerate outlines and non-finite poses without throwing', () => {
    const others = [unit('U', rect(10, 8), null), unit('B', rect(10, 8), P(10.2, 0)), unit('D', poly([[0, 0], [1, 1]]), P(10, 0)), unit('E', [], P(10, 0))];
    const r = drag({ outline: B_OUTLINE, start: P(10.5, 0), pose: P(10.12, 0), others });
    expect(r.snapped).toBe(false);
    const nan = drag({ outline: B_OUTLINE, start: P(10.5, 0), pose: P(Number.NaN, 0), others: [A] });
    expect(nan.snapped).toBe(false);
    const empty = drag({ outline: [], start: P(10.5, 0), pose: P(10.12, 0), others: [A] });
    expect(empty.snapped).toBe(false);
    expect(drag({ outline: B_OUTLINE, start: P(10.5, 0), pose: P(10.12, 0), others: [] }).snapped).toBe(false);
  });

  it('an extra fixed outline (an exterior limit, P3-9) is just another unit at the identity pose', () => {
    const fixed = unit('EXT', rect(10, 8), P(0, 0));
    const r = drag({ outline: B_OUTLINE, start: P(10.5, 0), pose: P(10.1, 0), others: [fixed] });
    expect(r.snaps[0]!.homeId).toBe('EXT');
  });

  it('prefilters far neighbours by bounding box: the answer is the same with or without them', () => {
    const crowd: UnitSnapUnit[] = [];
    for (let i = 0; i < 20; i++) crowd.push(unit(`F${i}`, rect(10, 8), P(100 + i * 12, 100)));
    const a = drag({ outline: B_OUTLINE, start: P(10.5, 0), pose: P(10.1, 0), others: [A] });
    const b = drag({ outline: B_OUTLINE, start: P(10.5, 0), pose: P(10.1, 0), others: [...crowd, A] });
    expect(b).toEqual(a);
  });
});

describe('unitSnapSpaces', () => {
  it('gives one door-less pseudo-space per OUTER ring, with the unit pose; holes and unplaced units give none that count', () => {
    const multi: MultiPoly2 = [[rectRing(4, 4)], [rectRing(4, 4, 20, 0), rectRing(1, 1, 21.5, 1.5).reverse()]];
    const spaces = unitSnapSpaces([unit('M', multi, P(3, 4, 0.5)), unit('X', rect(2, 2), null)]);
    expect(spaces.map((s) => [s.id, s.placed])).toEqual([['M#0', true], ['M#1', true], ['X#0', false]]);
    for (const s of spaces) {
      expect(s.room.openings).toEqual([]);
      expect(s.room.structureOpenings).toEqual([]);
      expect(s.room.structures).toEqual([]);
      expect(s.room.invalid).toBe(false);
    }
    expect(spaces[0]).toMatchObject({ x: 3, z: 4, rotationY: 0.5 });
    expect(spaces[1]!.room.floorPolygon).toHaveLength(4);
  });
});

describe('unitPivot and unitTurn', () => {
  it('is the area centroid of the multi-polygon (holes subtract)', () => {
    expect(unitPivot(rect(10, 8))).toEqual([5, 4]);
    const [lx, lz] = unitPivot(poly([[0, 0], [5, 0], [5, 5], [10, 5], [10, 10], [0, 10]]));
    // L of 10 x 10 minus a 5 x 5 corner: (100 * (5, 5) - 25 * (7.5, 2.5)) / 75
    expect(lx).toBeCloseTo((500 - 187.5) / 75, 9);
    expect(lz).toBeCloseTo((500 - 62.5) / 75, 9);
    const holed = unitPivot(poly(rectRing(10, 10), rectRing(2, 2, 6, 1).reverse()));
    expect(holed[0]).toBeCloseTo((100 * 5 - 4 * 7) / 96, 9);
    expect(holed[1]).toBeCloseTo((100 * 5 - 4 * 2) / 96, 9);
    const two = unitPivot([[rectRing(2, 2)], [rectRing(2, 2, 10, 0)]]);
    expect(two[0]).toBeCloseTo(6, 9);
  });

  it('falls back to the vertex mean for a degenerate outline and to the origin for none', () => {
    expect(unitPivot(poly([[0, 0], [2, 0], [4, 0]]))[0]).toBeCloseTo(2, 9);
    expect(unitPivot([])).toEqual([0, 0]);
  });

  it('unitTurn keeps the pivot where it is and adds the angle', () => {
    const start = P(7, 3, deg(10));
    const turned = unitTurn(start, rect(10, 8), deg(90));
    expect(turned.rotationY).toBeCloseTo(deg(100), 12);
    const pivot = unitPivot(rect(10, 8));
    const a = placementToHome(start, pivot), b = placementToHome(turned, pivot);
    expect(b[0]).toBeCloseTo(a[0], 9);
    expect(b[1]).toBeCloseTo(a[1], 9);
  });
});

describe('unitOverlapMarks (a placement warning, never an area deduction)', () => {
  const unitsOf = (...us: UnitSnapUnit[]) => us;

  it('marks a real overlap with its area and polygon in the building frame', () => {
    const marks = unitOverlapMarks(unitsOf(unit('A', rect(10, 8), P(0, 0)), unit('B', rect(10, 8), P(9, 2))));
    expect(marks).toHaveLength(1);
    expect(marks[0]!.a).toBe('A');
    expect(marks[0]!.b).toBe('B');
    expect(marks[0]!.area).toBeCloseTo(1 * 6, 9);
    expect(marks[0]!.approximate).toBe(false);
    const xs = marks[0]!.polygons.flatMap((p) => p[0]!.map((v) => v[0]));
    expect(Math.min(...xs)).toBeCloseTo(9, 9);
    expect(Math.max(...xs)).toBeCloseTo(10, 9);
  });

  it('is silent for a sliver under 0.05 m2, a party wall gap, a touch, and a unit inside the other one\'s hole', () => {
    const base = unit('A', rect(10, 8), P(0, 0));
    // 0.04 m2: 0.005 m x 8 m
    expect(unitOverlapMarks([base, unit('B', rect(10, 8), P(9.995, 0))])).toEqual([]);
    expect(unitOverlapMarks([base, unit('B', rect(10, 8), P(10.2, 0))])).toEqual([]);
    expect(unitOverlapMarks([base, unit('B', rect(10, 8), P(10, 0))])).toEqual([]);
    const court = unit('C', poly(rectRing(20, 20), rectRing(8, 8, 6, 6).reverse()), P(0, 0));
    expect(unitOverlapMarks([court, unit('B', rect(3, 3), P(8, 8))])).toEqual([]);
    // 0.06 m2 is a mark
    expect(unitOverlapMarks([base, unit('B', rect(10, 8), P(9.9925, 0))])).toHaveLength(1);
    // a custom threshold
    expect(unitOverlapMarks([base, unit('B', rect(10, 8), P(9.995, 0))], { minArea: 0.01 })).toHaveLength(1);
  });

  it('is symmetric and deterministic: the order of the input does not change a bit', () => {
    const us = unitsOf(
      unit('c', rect(10, 8), P(18, 0)),
      unit('a', rect(10, 8), P(0, 0)),
      unit('b', poly([[0, 0], [8, 0], [8, 4], [4, 4], [4, 8], [0, 8]]), P(8, 3, deg(7))),
      unit('d', rect(4, 4), P(-5, -5)),
      unit('u', rect(3, 3), null),
    );
    const forward = unitOverlapMarks(us);
    const backward = unitOverlapMarks([...us].reverse());
    const shuffled = unitOverlapMarks([us[2]!, us[4]!, us[0]!, us[3]!, us[1]!]);
    expect(forward.length).toBeGreaterThan(0);
    expect(backward).toEqual(forward);
    expect(shuffled).toEqual(forward);
    expect(unitOverlapMarks(us)).toEqual(forward);
    for (const m of forward) expect(m.a < m.b).toBe(true);
    expect([...forward].sort((p, q) => (p.a < q.a ? -1 : p.a > q.a ? 1 : p.b < q.b ? -1 : 1))).toEqual(forward);
    // both partners see the same mark
    expect(unitOverlapMarks(us, { involving: 'a' }).map((m) => `${m.a}${m.b}`)).toEqual(forward.filter((m) => m.a === 'a' || m.b === 'a').map((m) => `${m.a}${m.b}`));
    expect(unitOverlapMarks(us, { involving: 'b' }).map((m) => `${m.a}${m.b}`)).toEqual(forward.filter((m) => m.a === 'b' || m.b === 'b').map((m) => `${m.a}${m.b}`));
  });

  it('handles a rotated unit (area of two turned squares) and never mutates its input', () => {
    const us = unitsOf(unit('A', rect(10, 10), P(0, 0)), unit('B', rect(10, 10), P(5, 5, deg(45))));
    const snapshot = JSON.stringify(us);
    const marks = unitOverlapMarks(us);
    expect(JSON.stringify(us)).toBe(snapshot);
    // B's own origin corner at (5, 5), its square turned 45 degrees: the overlap is the triangle / region inside A's corner
    expect(marks).toHaveLength(1);
    expect(marks[0]!.area).toBeGreaterThan(0);
    expect(marks[0]!.area).toBeLessThan(100);
  });

  it('is not an area deduction: nothing in the result subtracts, and the marks leave the outlines alone', () => {
    const us = unitsOf(unit('A', rect(10, 8), P(0, 0)), unit('B', rect(10, 8), P(9, 2)));
    const [mark] = unitOverlapMarks(us);
    expect(Object.keys(mark!).sort()).toEqual(['a', 'approximate', 'area', 'b', 'polygons']);
    expect(us[0]!.outline).toEqual(rect(10, 8));
    expect(us[1]!.outline).toEqual(rect(10, 8));
  });
});

describe('undo restores the (bx, bz, bRotationY) triple exactly', () => {
  const units = [
    { id: 'A', placement: { bx: 0.123456789012345, bz: -4.5, bRotationY: 0.1 } },
    { id: 'B', placement: { bx: 11.7, bz: 3.3, bRotationY: -0.3333333333333333 } },
    { id: 'C', placement: null },
  ];

  it('maps the stored placements to history bases (null = not placed)', () => {
    const base = unitPlacementBase(units);
    expect(base).toEqual([
      { id: 'A', placed: true, x: 0.123456789012345, z: -4.5, rotationY: 0.1 },
      { id: 'B', placed: true, x: 11.7, z: 3.3, rotationY: -0.3333333333333333 },
      { id: 'C', placed: false, x: 0, z: 0, rotationY: 0 },
    ]);
  });

  it('a drag commit is one step and undo gives the empty draft, so the stored triple is untouched bit for bit', () => {
    const history0 = createUnitPlacementHistory(units);
    const r = drag({ outline: B_OUTLINE, start: P(11.7, 3.3, -0.3333333333333333), pose: P(10.13, 3.3, deg(1)), others: [A] });
    const draft1: PlacementDraft = { B: r.pose };
    const history1 = placementCommit(history0, draft1, { at: 1000 });
    expect(history1.present.B).toBe(r.pose);
    expect(history1.past).toHaveLength(1);
    const undone = placementUndo(history1);
    expect(undone.present).toEqual({});
    // the pose a viewer shows is the stored triple: no draft entry means the stored values, byte for byte
    const stored = units.find((u) => u.id === 'B')!.placement!;
    expect(unitPlacementOf(unitPoseOf(stored))).toEqual(stored);
    expect(Object.is(unitPlacementOf(unitPoseOf(stored)).bRotationY, stored.bRotationY)).toBe(true);
  });

  it('a second drag then undo restores the FIRST draft pose exactly, and undoing a nudge session restores the pre-nudge pose', () => {
    let h = createUnitPlacementHistory(units);
    const p1 = P(10.123456789, 3.3000000000000003, 0.1);
    const p2 = P(10.4, 3.7, 0.1 + 1e-9);
    h = placementCommit(h, { B: p1 }, { at: 0 });
    h = placementCommit(h, { B: p2 }, { at: 5000 });
    const back = placementUndo(h);
    expect(back.present.B!.x).toBe(p1.x);
    expect(back.present.B!.z).toBe(p1.z);
    expect(back.present.B!.rotationY).toBe(p1.rotationY);
    expect(unitPlacementOf(back.present.B!)).toEqual({ bx: p1.x, bz: p1.z, bRotationY: p1.rotationY });
    // nudges inside the coalescing window share one step
    let n = createPlacementHistory({}, unitPlacementBase(units));
    n = placementCommit(n, { A: P(0.2234567890123, -4.5, 0.1) }, { at: 0, nudge: true });
    n = placementCommit(n, { A: P(0.3234567890123, -4.5, 0.1) }, { at: 100, nudge: true });
    expect(n.past).toHaveLength(1);
    expect(placementUndo(n).present).toEqual({});
  });

  it('a draft entry equal to the stored triple is no step (the placed unit did not move)', () => {
    const h0 = createUnitPlacementHistory(units);
    const same = placementCommit(h0, { A: unitPoseOf(units[0]!.placement!) }, { at: 0 });
    expect(same).toBe(h0);
  });
});

describe('compute budget (50 units x 64 vertices, soft: 8 ms per move on a laptop, 3x allowance)', () => {
  const ring64 = (w: number, d: number): Vec2[] => {
    // a rectangle with every edge cut into 16 pieces: 64 vertices
    const out: Vec2[] = [];
    const corners: Vec2[] = [[0, 0], [w, 0], [w, d], [0, d]];
    for (let c = 0; c < 4; c++) {
      const a = corners[c]!, b = corners[(c + 1) % 4]!;
      for (let k = 0; k < 16; k++) out.push([a[0] + ((b[0] - a[0]) * k) / 16, a[1] + ((b[1] - a[1]) * k) / 16]);
    }
    return out;
  };
  it('runs a move among 50 units in a few milliseconds', () => {
    const scale = Number(process.env.PERF_BUDGET_SCALE);
    const allowance = Number.isFinite(scale) && scale >= 1 ? scale : 1;
    const outline = poly(ring64(10, 8));
    const others: UnitSnapUnit[] = [];
    for (let i = 0; i < 49; i++) others.push(unit(`U${i}`, outline, P((i % 7) * 10.2, Math.floor(i / 7) * 8.2)));
    const times: number[] = [];
    for (let i = 0; i < 40; i++) {
      // the dragged unit hovers over the grid, so the neighbours that pass the bounding box prefilter are several
      const raw = P(5.1 + (i % 5) * 10.2 + 0.07, 4.1 + (i % 3) * 8.2 + 0.05, deg(1));
      const t0 = performance.now();
      snapUnit({ id: 'DRAG', outline, start: raw, pose: raw, others }, { radius: R });
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)]!;
    const worst = times[times.length - 1]!;
    process.stderr.write(`unitSnap bench: 50 units x 64 vertices, median ${median.toFixed(3)} ms, worst ${worst.toFixed(3)} ms\n`);
    expect(median).toBeLessThan(8 * 3 * allowance);
  });
});
