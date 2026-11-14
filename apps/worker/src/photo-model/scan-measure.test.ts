import { describe, expect, it } from 'vitest';
import { boundsOf, chooseYaw, cleanSliceHeights, clusters2d, compareSize, convexHull, DEFAULT_SLICE_TOP, extrapolatedFeet, floorFeet, footprintRectangle, measureScan, rotateYaw, section, SIZE_THRESHOLDS, sliceHeightsTo, slices, SYMMETRY_TRUSTED, type Vec3 } from './scan-measure.js';

/** A thin square tube (4 long faces, 8 triangles) from `a` to `b`, `r` metres from its axis: a scanned leg. */
function bar(a: Vec3, b: Vec3, r = 0.006): number[] {
  const corners = (p: Vec3): Vec3[] => [[p[0] - r, p[1], p[2] - r], [p[0] + r, p[1], p[2] - r], [p[0] + r, p[1], p[2] + r], [p[0] - r, p[1], p[2] + r]];
  const [lo, hi] = [corners(a), corners(b)];
  const out: number[] = [];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    out.push(...lo[i]!, ...lo[j]!, ...hi[j]!, ...lo[i]!, ...hi[j]!, ...hi[i]!);
  }
  return out;
}

/** A flat square slab at height y, half side h, centred on (cx, cz): a seat, wide, not a bar. */
const slab = (y: number, h: number, cx = 0, cz = 0): number[] => [
  cx - h, y, cz - h, cx + h, y, cz - h, cx + h, y, cz + h,
  cx - h, y, cz - h, cx + h, y, cz + h, cx - h, y, cz + h,
];

/**
 * A tripod stool: one back leg on the centre line, two front legs, a seat slab at 0.4 m and a tall back post at the
 * back (so its top is at the back, as a hoop chair's). Front is +Z.
 */
const tripod = (): Float32Array =>
  new Float32Array([
    ...bar([0, 0, -0.25], [0, 0.4, -0.1]),
    ...bar([-0.28, 0, 0.3], [-0.15, 0.4, 0.15]),
    ...bar([0.28, 0, 0.3], [0.15, 0.4, 0.15]),
    ...slab(0.4, 0.2),
    ...bar([0, 0.4, -0.1], [0, 0.8, -0.3]),
  ]);

describe('OC-11 scan measurement', () => {
  it('finds a cluster per foot and drops lone points as noise', () => {
    const groups = clusters2d([[0, 0], [0.005, 0.004], [0.01, 0], [0.5, 0.5], [0.505, 0.5], [0.51, 0.505], [2, 2]], 0.02, 2);
    expect(groups).toHaveLength(2);
    expect(groups[0]!.centre[0]).toBeCloseTo(0.005, 3);
    expect(groups[1]!.centre[1]).toBeCloseTo(0.5017, 3);
  });

  it('cuts a long thin triangle where it crosses a level', () => {
    const points = section(new Float32Array([0, 0, 0, 0.01, 0, 0, 0, 1, 0]), 0.5);
    expect(points).toHaveLength(2);
    const xs = points.map(([x]) => x).sort((a, b) => a - b);
    expect(xs[0]).toBeCloseTo(0, 6);
    expect(xs[1]).toBeCloseTo(0.005, 6);
  });

  it('finds the three feet of a tripod and traces its legs in the slices', () => {
    const tris = tripod();
    const feet = floorFeet(tris);
    expect(feet).toHaveLength(3);
    const at = (x: number, z: number) => feet.some((f) => Math.hypot(f.centre[0] - x, f.centre[1] - z) < 0.01);
    expect(at(0, -0.25) && at(-0.28, 0.3) && at(0.28, 0.3)).toBe(true);
    const [low] = slices(tris, [0.2]);
    // Halfway up, each leg is halfway between its foot and the seat.
    expect(low!.clusters).toHaveLength(3);
    expect(low!.clusters.some((c) => Math.hypot(c.centre[0] - 0, c.centre[1] - -0.175) < 0.01)).toBe(true);
    expect(low!.clusters.some((c) => Math.hypot(c.centre[0] - 0.215, c.centre[1] - 0.225) < 0.01)).toBe(true);
  });

  it('carries a leg whose tip the scan lost down to the floor', () => {
    // The right front leg of the tripod without its lowest 3 cm.
    const tris = new Float32Array([...bar([0, 0, -0.25], [0, 0.4, -0.1]), ...bar([0.28 - 0.13 * 0.075, 0.03, 0.3 - 0.15 * 0.075], [0.15, 0.4, 0.15])]);
    const feet = floorFeet(tris);
    expect(feet).toHaveLength(1);
    const [s40, s80] = slices(tris, [0.04, 0.08]);
    const lost = extrapolatedFeet(feet, s40!, s80!);
    expect(lost).toHaveLength(1);
    expect(lost[0]!.centre[0]).toBeCloseTo(0.28, 2);
    expect(lost[0]!.centre[1]).toBeCloseTo(0.3, 2);
  });

  it('turns a scan about the up axis until it is symmetric with its top at the back', () => {
    const tris = tripod();
    for (const deg of [0, 35, 120, 250]) {
      const turned = rotateYaw(tris, (deg * Math.PI) / 180);
      const choice = chooseYaw(turned, { stepDeg: 1, cell: 0.02 });
      // Turning back by the chosen yaw undoes the turn (to a degree, modulo a whole turn).
      const residual = ((((choice.yaw * 180) / Math.PI + deg) % 360) + 360) % 360;
      expect(Math.min(residual, 360 - residual)).toBeLessThanOrEqual(2);
      expect(choice.topZ).toBeLessThan(0);
    }
  });

  it('reports feet and slices in the blueprint\'s millimetres, centred in the declared box', () => {
    const turned = rotateYaw(tripod(), (40 * Math.PI) / 180);
    const { measure, aligned } = measureScan(turned, { width: 0.6, depth: 0.7, height: 0.8 }, { sliceStep: 0.1, sliceTop: 0.3 });
    const { min, max } = boundsOf(aligned);
    expect(min[1]).toBeCloseTo(0, 6);
    expect((min[0] + max[0]) / 2).toBeCloseTo(0, 6);
    expect(measure.feet).toHaveLength(3);
    // The back foot is on the centre line (x = 300 mm), near the back; the front feet are 280 mm either side.
    const back = measure.feet.find((f) => f.z < 200)!;
    expect(Math.abs(back.x - 300)).toBeLessThanOrEqual(8);
    const fronts = measure.feet.filter((f) => f !== back).map((f) => f.x).sort((a, b) => a - b);
    expect(Math.abs(fronts[0]! - 20)).toBeLessThanOrEqual(10);
    expect(Math.abs(fronts[1]! - 580)).toBeLessThanOrEqual(10);
    expect(measure.slices.map((s) => s.y)).toEqual([100, 200, 300]);
    expect(measure.slices.every((s) => s.clusters.length === 3)).toBe(true);
    expect(measure.slices[0]!.clusters[0]!.id).toBe('S100.1');
  });
});

const rad = (deg: number) => (deg * Math.PI) / 180;

/** A closed box of width (x) × height (y) × depth (z) metres standing on the floor, centred: 12 triangles. */
function box(width: number, height: number, depth: number): Float32Array {
  const [w, d] = [width / 2, depth / 2];
  const c: Vec3[] = [[-w, 0, -d], [w, 0, -d], [w, 0, d], [-w, 0, d], [-w, height, -d], [w, height, -d], [w, height, d], [-w, height, d]];
  const faces = [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  return new Float32Array(faces.flatMap(([a, b, e, f]) => [...c[a!]!, ...c[b!]!, ...c[e!]!, ...c[a!]!, ...c[e!]!, ...c[f!]!]));
}

/** A table: four straight legs 50 mm in from the corners of a 1.2 × 0.6 m top at 0.72 m. Symmetric left-right and front-back. */
const table = (): Float32Array =>
  new Float32Array([
    ...[[-0.55, -0.25], [0.55, -0.25], [0.55, 0.25], [-0.55, 0.25]].flatMap(([x, z]) => bar([x!, 0, z!], [x!, 0.72, z!])),
    ...box(1.2, 0.03, 0.6).map((value, i) => (i % 3 === 1 ? value + 0.72 : value)),
  ]);

/** The tripod with a lump of small triangles melted onto its right side only (a fixed pseudo-random spray). */
function meltedTripod(): Float32Array {
  let seed = 7;
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const lump: number[] = [];
  for (let i = 0; i < 400; i++) {
    const [x, y, z] = [0.04 + next() * 0.3, 0.05 + next() * 0.6, -0.3 + next() * 0.6];
    lump.push(x, y, z, x + 0.01, y, z, x, y + 0.01, z + 0.01);
  }
  return new Float32Array([...tripod(), ...lump]);
}

describe('OC-10a part 3a: size without naming an axis', () => {
  it('finds the hull of a floor plan and ignores what lies inside it', () => {
    const hull = convexHull([[0, 0], [1, 0], [1, 1], [0, 1], [0.5, 0.5], [0.2, 0.9], [1, 0]]);
    expect(hull).toHaveLength(4);
    expect(hull.map(([x, z]) => `${x},${z}`).sort()).toEqual(['0,0', '0,1', '1,0', '1,1']);
  });

  it('measures the same footprint rectangle and height however the box is turned', () => {
    const declared = { width: 1.2, depth: 0.5, height: 0.75 };
    for (const deg of [0, 17, 45, 73, 90, 131.5, 200, 289]) {
      const turned = rotateYaw(box(1.2, 0.75, 0.5), rad(deg));
      const rectangle = footprintRectangle(turned);
      expect(rectangle.long).toBeCloseTo(1.2, 5);
      expect(rectangle.short).toBeCloseTo(0.5, 5);
      const { min, max } = boundsOf(turned);
      const size = compareSize({ long: rectangle.long, short: rectangle.short, height: max[1] - min[1] }, declared);
      expect(size.verdict).toBe('MATCH');
      expect(size.ratio).toEqual({ long: 1, short: 1, height: 1 });
      expect(size.worst).toBe(1);
    }
    // What the review describes: at 17° the per-axis extents of the same box are 8 % and 66 % off the declared ones.
    const { min, max } = boundsOf(rotateYaw(box(1.2, 0.75, 0.5), rad(17)));
    expect((max[0] - min[0]) / 1.2).toBeGreaterThan(1.07);
    expect((max[2] - min[2]) / 0.5).toBeGreaterThan(1.6);
  });

  it('reports the direction of the long side, and a single point or a line without failing', () => {
    expect((footprintRectangle(rotateYaw(box(1.2, 0.75, 0.5), rad(-30))).angle * 180) / Math.PI).toBeCloseTo(30, 3);
    expect(footprintRectangle(new Float32Array([1, 0, 2]))).toEqual({ long: 0, short: 0, angle: 0 });
    const line = footprintRectangle(new Float32Array([0, 0, 0, 3, 0, 4]));
    expect(line.long).toBeCloseTo(5, 6);
    expect(line.short).toBeCloseTo(0, 6);
    expect(footprintRectangle(new Float32Array([]))).toEqual({ long: 0, short: 0, angle: 0 });
  });

  it('compares width and depth entered the other way round as equal', () => {
    const scan = { long: 1.2, short: 0.5, height: 0.75 };
    const a = compareSize(scan, { width: 1.2, depth: 0.5, height: 0.75 });
    const b = compareSize(scan, { width: 0.5, depth: 1.2, height: 0.75 });
    expect(b).toEqual(a);
    expect(b.verdict).toBe('MATCH');
    // The whole reading: a box that is 0.5 wide and 1.2 deep, declared as 1.2 wide and 0.5 deep, at any turn.
    for (const deg of [0, 90, 33]) {
      const { measure } = measureScan(rotateYaw(box(0.5, 0.75, 1.2), rad(deg)), { width: 1.2, depth: 0.5, height: 0.75 }, { sliceHeights: [] });
      expect(measure.size.verdict).toBe('MATCH');
      expect(measure.footprint.long).toBe(1200);
      expect(measure.footprint.short).toBe(500);
    }
  });

  it('gives the verdict at the stated thresholds: beyond 1.35 asks, beyond 1.15 is recorded', () => {
    expect(SIZE_THRESHOLDS).toEqual({ record: 1.15, ask: 1.35 });
    const declared = { width: 1, depth: 0.5, height: 2 };
    const verdict = (long: number, short: number, height: number) => compareSize({ long, short, height }, declared).verdict;
    expect(verdict(1, 0.5, 2)).toBe('MATCH');
    expect(verdict(1.1, 0.5, 2)).toBe('MATCH');
    expect(verdict(1.15, 0.5, 2)).toBe('MATCH');
    expect(verdict(1.16, 0.5, 2)).toBe('RECORDED');
    expect(verdict(1.35, 0.5, 2)).toBe('RECORDED');
    expect(verdict(1.36, 0.5, 2)).toBe('MISMATCH');
    // A scan that is smaller counts the same as one that is larger, on any of the three dimensions.
    expect(verdict(1, 0.5 / 1.2, 2)).toBe('RECORDED');
    expect(verdict(1, 0.5, 2 / 1.4)).toBe('MISMATCH');
    expect(verdict(1, 0.5, 2 * 1.4)).toBe('MISMATCH');
    const worst = compareSize({ long: 1.05, short: 0.5, height: 2 / 1.4 }, declared);
    expect(worst.worstDimension).toBe('height');
    expect(worst.worst).toBeCloseTo(1.4, 3);
    expect(worst.ratio.height).toBeCloseTo(0.714, 3);
    expect(worst.scan).toEqual({ long: 1050, short: 500, height: 1429 });
    expect(worst.declared).toEqual({ long: 1000, short: 500, height: 2000 });
    // Thresholds are the caller's to change once they are calibrated.
    expect(compareSize({ long: 1.2, short: 0.5, height: 2 }, declared, { record: 1.05, ask: 1.1 }).verdict).toBe('MISMATCH');
  });
});

describe('OC-10a part 3a: when the turn is trusted', () => {
  it('trusts the turn of a symmetric scan and not that of a melted one', () => {
    const declared = { width: 0.6, depth: 0.7, height: 0.8 };
    const clean = measureScan(rotateYaw(tripod(), rad(40)), declared).measure;
    expect(clean.alignment.symmetry).toBeGreaterThanOrEqual(0.9);
    expect(clean.alignment.trusted).toBe(true);
    expect(clean.alignment.symmetryThreshold).toBe(SYMMETRY_TRUSTED);
    const melted = measureScan(rotateYaw(meltedTripod(), rad(40)), declared).measure;
    expect(melted.alignment.symmetry).toBeLessThan(SYMMETRY_TRUSTED);
    expect(melted.alignment.trusted).toBe(false);
    // The melted scan's size is still compared: that part needs no turn.
    expect(melted.size.verdict).toBeDefined();
    expect(melted.footprint.long).toBeGreaterThan(0);
    // The threshold is the caller's to move; a given yaw is judged by the same rule.
    expect(measureScan(rotateYaw(meltedTripod(), rad(40)), declared, { symmetryThreshold: 0.01 }).measure.alignment.trusted).toBe(true);
    const given = measureScan(tripod(), declared, { yawDeg: 0 }).measure.alignment;
    expect(given.trusted).toBe(true);
    expect(given.quarterTurn).toBeUndefined();
    expect(measureScan(tripod(), declared, { yawDeg: 37 }).measure.alignment.trusted).toBe(false);
  });

  it('does not leave a product with two mirror planes a quarter turn off: the declared width and depth choose', () => {
    for (const deg of [0, 30, 90, 205]) {
      const turned = rotateYaw(table(), rad(deg));
      const wide = measureScan(turned, { width: 1.2, depth: 0.6, height: 0.75 }).measure;
      expect(wide.alignment.quarterTurn).toBe('by-declared-size');
      expect(wide.alignment.trusted).toBe(true);
      expect(Math.abs(wide.scanSize.x - 1200)).toBeLessThanOrEqual(25);
      expect(Math.abs(wide.scanSize.z - 600)).toBeLessThanOrEqual(25);
      const deep = measureScan(turned, { width: 0.6, depth: 1.2, height: 0.75 }).measure;
      expect(Math.abs(deep.scanSize.x - 600)).toBeLessThanOrEqual(25);
      expect(deep.size).toEqual(wide.size);
    }
    // A square declared footprint cannot choose; a single mirror plane needs no choice.
    expect(measureScan(table(), { width: 1, depth: 1, height: 0.75 }).measure.alignment.quarterTurn).toBe('undecided');
    expect(measureScan(tripod(), { width: 0.6, depth: 0.7, height: 0.8 }).measure.alignment.quarterTurn).toBe('single-plane');
    expect(chooseYaw(table()).quarterTurn).toBeUndefined();
  });
});

describe('OC-10a part 3a: feet and slices for any product', () => {
  it('finds the four feet of a table, in the blueprint\'s millimetres at any turn', () => {
    expect(floorFeet(table())).toHaveLength(4);
    const { measure } = measureScan(rotateYaw(table(), rad(30)), { width: 1.2, depth: 0.6, height: 0.75 }, { sliceHeights: [0.2, 0.4, 0.6] });
    expect(measure.feet).toHaveLength(4);
    for (const [x, z] of [[50, 50], [1150, 50], [1150, 550], [50, 550]]) {
      expect(measure.feet.some((foot) => Math.hypot(foot.x - x!, foot.z - z!) <= 15 && foot.y === 0)).toBe(true);
    }
    expect(measure.feet.some((foot) => foot.extrapolated)).toBe(false);
    // Straight legs: every slice shows the same four places.
    expect(measure.slices.map((slice) => slice.clusters.length)).toEqual([4, 4, 4]);
  });

  it('cuts slices at the heights it is given, to the millimetre, ascending, once each', () => {
    const { measure } = measureScan(tripod(), { width: 0.6, depth: 0.7, height: 0.8 }, { sliceHeights: [0.3, 0.1, 0.1004, 0.25], sliceTop: 0.9 });
    expect(measure.slices.map((slice) => slice.y)).toEqual([100, 250, 300]);
    expect(measure.slices.every((slice) => slice.clusters.length === 3)).toBe(true);
    expect(measure.slices[1]!.clusters[0]!.id).toBe('S250.1');
    expect(measureScan(tripod(), { width: 0.6, depth: 0.7, height: 0.8 }, { sliceHeights: [] }).measure.slices).toEqual([]);
    expect(cleanSliceHeights([0.2, 0.1])).toEqual([0.1, 0.2]);
    expect(() => cleanSliceHeights([0.1, 0])).toThrow();
    expect(() => cleanSliceHeights([Number.NaN])).toThrow();
    expect(() => cleanSliceHeights(Array.from({ length: 65 }, (_, i) => 0.01 * (i + 1)))).toThrow();
  });

  it('derives the heights from where the draft\'s lowest part that is not frame begins, 0.44 m without one', () => {
    expect(DEFAULT_SLICE_TOP).toBe(0.44);
    expect(sliceHeightsTo()).toEqual([0.04, 0.08, 0.12, 0.16, 0.2, 0.24, 0.28, 0.32, 0.36, 0.4, 0.44]);
    expect(sliceHeightsTo(0.2)).toEqual([0.04, 0.08, 0.12, 0.16, 0.2]);
    expect(sliceHeightsTo(0.71)).toHaveLength(17);
    expect(sliceHeightsTo(0.03)).toEqual([]);
    expect(sliceHeightsTo(0)).toEqual([]);
    // A tall underside does not make hundreds of cuts.
    const tall = sliceHeightsTo(3, 0.01);
    expect(tall.length).toBeLessThanOrEqual(64);
    expect(tall.at(-1)).toBe(3);
    expect(() => sliceHeightsTo(Number.NaN)).toThrow();
    // Without a list the reading is the one the spike has always had.
    expect(measureScan(tripod(), { width: 0.6, depth: 0.7, height: 0.8 }).measure.slices.map((slice) => slice.y)).toEqual([40, 80, 120, 160, 200, 240, 280, 320, 360, 400, 440]);
  });
});
