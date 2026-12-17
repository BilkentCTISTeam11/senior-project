import { describe, expect, it } from 'vitest';
import { boundsOf, chooseYaw, cleanSliceHeights, clusters2d, compareSize, convexHull, DEFAULT_SLICE_TOP, dropStrays, extrapolatedFeet, finiteTriangles, floorContacts, floorFeet, footprintRectangle, measureScan, mirrorShare, rotateYaw, section, SIZE_THRESHOLDS, sliceHeightsTo, slices, SYMMETRY_TRUSTED, type Vec3 } from './scan-measure.js';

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

// ---------------------------------------------------------------------------------------------------------------
// Review of part 3a (914da18c): the cases its tests did not cover.

/**
 * The surface of a box as a fine mesh: every face cut into squares of about `step` metres, two triangles each, with
 * shared corners. Centred on x and z, standing on y = `y0`. `faces` leaves some out (`bottom`, `top`).
 */
function meshBox(width: number, height: number, depth: number, step: number, at: { x?: number; y?: number; z?: number } = {}, skip: readonly string[] = []): number[] {
  const out: number[] = [];
  const [x0, y0, z0] = [(at.x ?? 0) - width / 2, at.y ?? 0, (at.z ?? 0) - depth / 2];
  const face = (name: string, origin: Vec3, u: Vec3, v: Vec3) => {
    if (skip.includes(name)) return;
    const [nu, nv] = [Math.max(1, Math.round(Math.hypot(...u) / step)), Math.max(1, Math.round(Math.hypot(...v) / step))];
    const at2 = (i: number, j: number): Vec3 => [origin[0] + (u[0] * i) / nu + (v[0] * j) / nv, origin[1] + (u[1] * i) / nu + (v[1] * j) / nv, origin[2] + (u[2] * i) / nu + (v[2] * j) / nv];
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) out.push(...at2(i, j), ...at2(i + 1, j), ...at2(i + 1, j + 1), ...at2(i, j), ...at2(i + 1, j + 1), ...at2(i, j + 1));
  };
  face('bottom', [x0, y0, z0], [width, 0, 0], [0, 0, depth]);
  face('top', [x0, y0 + height, z0], [width, 0, 0], [0, 0, depth]);
  face('back', [x0, y0, z0], [width, 0, 0], [0, height, 0]);
  face('front', [x0, y0, z0 + depth], [width, 0, 0], [0, height, 0]);
  face('left', [x0, y0, z0], [0, 0, depth], [0, height, 0]);
  face('right', [x0 + width, y0, z0], [0, 0, depth], [0, height, 0]);
  return out;
}

/** A 1.6 × 0.45 × 0.8 m sideboard whose right half the scan melted: it sags, the same front and back. */
function damagedSideboard(): Float32Array {
  const mesh = meshBox(1.6, 0.8, 0.45, 0.04);
  for (let i = 0; i < mesh.length; i += 3) if (mesh[i]! > 0.02) mesh[i + 1] = mesh[i + 1]! * (1 - 0.45 * Math.min(1, mesh[i]! / 0.4));
  return new Float32Array(mesh);
}

/** A desk, finely meshed: four legs, a level top and a modesty panel under it at the back. Its front is not its back. */
const desk = (): Float32Array =>
  new Float32Array([
    ...[[-0.55, -0.25], [0.55, -0.25], [0.55, 0.25], [-0.55, 0.25]].flatMap(([x, z]) => bar([x!, 0, z!], [x!, 0.72, z!])),
    ...meshBox(1.2, 0.03, 0.6, 0.02, { y: 0.72 }),
    ...meshBox(1.0, 0.4, 0.02, 0.02, { y: 0.3, z: -0.24 }),
  ]);

/** A prism over a right triangle with legs `a` (x) and `b` (z), `height` tall, closed. */
function wedge(a: number, b: number, height: number): Float32Array {
  const c: Vec3[] = [[0, 0, 0], [a, 0, 0], [0, 0, b], [0, height, 0], [a, height, 0], [0, height, b]];
  const tri = (i: number, j: number, k: number) => [...c[i]!, ...c[j]!, ...c[k]!];
  return new Float32Array([...tri(0, 1, 2), ...tri(3, 4, 5), ...tri(0, 1, 4), ...tri(0, 4, 3), ...tri(1, 2, 5), ...tri(1, 5, 4), ...tri(2, 0, 3), ...tri(2, 3, 5)]);
}

describe('review B1: a two-plane product with one damaged side', () => {
  const declared = { width: 1.6, depth: 0.45, height: 0.8 };

  it('is the shape the review describes: most symmetric a quarter turn off', () => {
    const blind = chooseYaw(damagedSideboard());
    const { min, max } = boundsOf(rotateYaw(damagedSideboard(), blind.yaw));
    expect(max[0] - min[0]).toBeCloseTo(0.45, 2);
    expect(blind.symmetry).toBeGreaterThan(blind.crossSymmetry + 0.05);
  });

  it('is never trusted a quarter turn off: the declared size turns it back, or the turn is not trusted', () => {
    for (const deg of [0, 25, 90, 140]) {
      const { measure } = measureScan(rotateYaw(damagedSideboard(), rad(deg)), declared, { sliceHeights: [] });
      expect(measure.size.verdict).toBe('MATCH');
      if (measure.alignment.trusted) {
        expect(Math.abs(measure.scanSize.x - 1600)).toBeLessThanOrEqual(30);
        expect(Math.abs(measure.scanSize.z - 450)).toBeLessThanOrEqual(30);
        expect(measure.alignment.quarterTurn).toBe('by-declared-size');
      } else {
        expect(measure.landmarksUsable).toBe(false);
        expect(measure.landmarksBlockedBy).toContain('YAW_UNTRUSTED');
      }
    }
  });

  it('takes the quarter-turned one when it fits clearly better and is itself symmetric enough', () => {
    const { measure } = measureScan(damagedSideboard(), declared, { sliceHeights: [], symmetryThreshold: 0.3 });
    expect(measure.alignment.quarterTurn).toBe('by-declared-size');
    expect(measure.alignment.trusted).toBe(true);
    expect(Math.abs(measure.scanSize.x - 1600)).toBeLessThanOrEqual(30);
    // The share reported is the taken turn's, not the better one's a quarter away.
    expect(measure.alignment.symmetry).toBeLessThan(measure.alignment.frontBackSymmetry);
  });

  it('does not trust a turn whose width and depth contradict the declared ones while the rectangle agrees', () => {
    // The true turn's share is under this threshold, so the quarter turn stays; it must not be trusted.
    const { measure } = measureScan(damagedSideboard(), declared, { sliceHeights: [], symmetryThreshold: 0.9 });
    expect(Math.abs(measure.scanSize.x - 450)).toBeLessThanOrEqual(30);
    expect(measure.alignment.symmetry).toBeGreaterThanOrEqual(0.9);
    expect(measure.alignment.quarterTurn).toBe('contradicts-declared-size');
    expect(measure.alignment.trusted).toBe(false);
    expect(measure.landmarksUsable).toBe(false);
    // A given yaw is held to the same.
    const given = measureScan(damagedSideboard(), declared, { sliceHeights: [], yawDeg: 90 }).measure;
    expect(given.alignment.quarterTurn).toBe('contradicts-declared-size');
    expect(given.alignment.trusted).toBe(false);
  });
});

describe('review M1: front and back', () => {
  it('does not call landmarks usable when the top is level and the front differs from the back', () => {
    const declared = { width: 1.2, depth: 0.6, height: 0.75 };
    const readings = [0, 180].map((deg) => measureScan(rotateYaw(desk(), rad(deg)), declared, { sliceHeights: [] }).measure);
    for (const measure of readings) {
      expect(measure.alignment.trusted).toBe(true);
      expect(measure.alignment.facing).toBe('undecided');
      expect(measure.alignment.frontBackSymmetry).toBeLessThan(measure.alignment.symmetry - 0.05);
      expect(measure.landmarksUsable).toBe(false);
      expect(measure.landmarksBlockedBy).toEqual(['FACING_UNDECIDED']);
    }
    // Why it matters: where the top's centre lies is rounding, so which way round the desk comes out is chance.
    expect(readings.every((measure) => Math.abs(measure.alignment.topZmm) < 20)).toBe(true);
  });

  it('calls a product that is the same front and back symmetric, and one with a tall back top-at-back', () => {
    const level = measureScan(rotateYaw(table(), rad(30)), { width: 1.2, depth: 0.6, height: 0.75 }, { sliceHeights: [] }).measure;
    expect(level.alignment.facing).toBe('symmetric');
    expect(level.landmarksUsable).toBe(true);
    expect(level.landmarksBlockedBy).toEqual([]);
    for (const deg of [0, 180, 77]) {
      const seat = measureScan(rotateYaw(tripod(), rad(deg)), { width: 0.6, depth: 0.7, height: 0.8 }, { sliceHeights: [] }).measure;
      expect(seat.alignment.facing).toBe('top-at-back');
      expect(seat.alignment.topZmm).toBeLessThan(-20);
      expect(seat.landmarksUsable).toBe(true);
    }
  });
});

describe('review M2: a footprint with several smallest rectangles', () => {
  it('reads a triangular footprint the same at every turn, as the rectangle nearest the declared sides', () => {
    for (const deg of [0, 10, 45, 100, 200, 315]) {
      const turned = rotateYaw(wedge(0.5, 0.5, 0.7), rad(deg));
      const square = measureScan(turned, { width: 0.5, depth: 0.5, height: 0.7 }, { sliceHeights: [] }).measure;
      expect(square.size.verdict).toBe('MATCH');
      expect(square.footprint).toMatchObject({ long: 500, short: 500 });
      const oblong = measureScan(turned, { width: 0.354, depth: 0.707, height: 0.7 }, { sliceHeights: [] }).measure;
      expect(oblong.size.verdict).toBe('MATCH');
      expect(oblong.footprint).toMatchObject({ long: 707, short: 354 });
      // Without a declared size: the one nearest a square, again whatever the turn.
      const bare = footprintRectangle(turned);
      expect(bare.long).toBeCloseTo(0.5, 4);
      expect(bare.short).toBeCloseTo(0.5, 4);
    }
  });
});

describe('review M3: sizes and corners that are not numbers', () => {
  const scan = { long: 1, short: 0.5, height: 2 };

  it('refuses a declared size that is not three positive numbers instead of matching it', () => {
    const bad: unknown[] = [Number.NaN, undefined, null, 0, -1, Infinity, '1'];
    for (const value of bad) {
      for (const key of ['width', 'depth', 'height'] as const) {
        const declared = { width: 1, depth: 0.5, height: 2, [key]: value } as { width: number; depth: number; height: number };
        expect(() => compareSize(scan, declared)).toThrow('declared');
        expect(() => measureScan(box(1, 2, 0.5), declared)).toThrow('declared');
      }
    }
    expect(() => compareSize({ long: Number.NaN, short: 0.5, height: 2 }, { width: 1, depth: 0.5, height: 2 })).toThrow('scan');
    expect(() => compareSize(scan, { width: 1, depth: 0.5, height: 2 }, { record: Number.NaN, ask: 1.35 })).toThrow('thresholds');
  });

  it('leaves out a triangle with a corner that is not finite; the rest reads as it would without it', () => {
    const declared = { width: 1, depth: 0.5, height: 2 };
    const clean = measureScan(box(1, 2, 0.5), declared, { sliceHeights: [] }).measure;
    for (const value of [Number.NaN, Infinity, -Infinity]) {
      const dirty = new Float32Array([...box(1, 2, 0.5), 0, 0, 0, value, 0.1, 0, 0, 0.1, 0.1]);
      expect(finiteTriangles(dirty)).toHaveLength(12 * 9);
      const measure = measureScan(dirty, declared, { sliceHeights: [] }).measure;
      expect(measure.footprint).toEqual(clean.footprint);
      expect(measure.size).toEqual(clean.size);
      expect(measure.footprint.long).toBe(1000);
    }
    const whole = box(1, 2, 0.5);
    expect(finiteTriangles(whole)).toBe(whole);
    expect(() => measureScan(new Float32Array([0, 0, 0, Number.NaN, 0, 0, 0, 1, 0]), declared)).toThrow('no triangle');
    expect(() => measureScan(new Float32Array([]), declared)).toThrow('no triangle');
  });
});

describe('review M4: feet are what stands on the floor, not corners', () => {
  it('reads a box standing on its bottom, with or without a bottom face, as one base and no feet', () => {
    for (const skip of [[], ['bottom']]) {
      const wardrobe = new Float32Array(meshBox(0.9, 2, 0.5, 2, {}, skip));
      const contacts = floorContacts(wardrobe);
      expect(contacts.feet).toHaveLength(0);
      expect(contacts.bases).toHaveLength(1);
      expect(contacts.bases[0]!.size[0]).toBeCloseTo(0.9, 2);
      expect(contacts.bases[0]!.size[1]).toBeCloseTo(0.5, 2);
      expect(contacts.bases[0]!.centre[0]).toBeCloseTo(0, 2);
      const { measure } = measureScan(rotateYaw(wardrobe, rad(20)), { width: 0.9, depth: 0.5, height: 2 }, { sliceHeights: [0.04, 0.08] });
      expect(measure.feet).toEqual([]);
      expect(measure.bases).toHaveLength(1);
      expect(measure.bases[0]).toMatchObject({ id: 'B1', y: 0 });
      expect(Math.abs(measure.bases[0]!.x - 450)).toBeLessThanOrEqual(5);
      expect(Math.abs(measure.bases[0]!.sizeX - 900)).toBeLessThanOrEqual(15);
    }
  });

  it('reads a coarse square leg as one foot, not one per corner', () => {
    const legs = [[-0.5, -0.2], [0.5, -0.2], [0.5, 0.2], [-0.5, 0.2]];
    // 60 mm square legs of eight triangles each, open at both ends, and the same with closed ends.
    const open = new Float32Array([...legs.flatMap(([x, z]) => bar([x!, 0, z!], [x!, 0.7, z!], 0.03)), ...box(1.2, 0.03, 0.6).map((value, i) => (i % 3 === 1 ? value + 0.7 : value))]);
    const closed = new Float32Array([...legs.flatMap(([x, z]) => meshBox(0.06, 0.7, 0.06, 1, { x: x!, z: z! })), ...box(1.2, 0.03, 0.6).map((value, i) => (i % 3 === 1 ? value + 0.7 : value))]);
    for (const mesh of [open, closed]) {
      const contacts = floorContacts(mesh);
      expect(contacts.bases).toHaveLength(0);
      expect(contacts.feet).toHaveLength(4);
      for (const [x, z] of legs) expect(contacts.feet.some((foot) => Math.hypot(foot.centre[0] - x!, foot.centre[1] - z!) < 0.005)).toBe(true);
      // The same higher up: a slice through a coarse leg is one cluster at the leg's centre.
      const [mid] = slices(mesh, [0.35]);
      expect(mid!.clusters).toHaveLength(4);
      expect(mid!.clusters.every((cluster) => Math.abs(cluster.size[0] - 0.06) < 0.002)).toBe(true);
    }
  });

  it('reads a finely meshed solid base as one base, and a crumb beside dense legs as nothing', () => {
    const pedestal = floorContacts(new Float32Array(meshBox(0.5, 0.4, 0.5, 0.01)));
    expect(pedestal.feet).toHaveLength(0);
    expect(pedestal.bases).toHaveLength(1);
    const corners = [[-0.3, -0.3], [0.3, -0.3], [0.3, 0.3], [-0.3, 0.3]];
    const crumb = [0, 0, 0, 0.004, 0, 0, 0, 0.004, 0.004, 0, 0, 0, 0.004, 0.004, 0, 0, 0, 0.004];
    const stool = new Float32Array([...corners.flatMap(([x, z]) => meshBox(0.04, 0.5, 0.04, 0.004, { x: x!, z: z! })), ...meshBox(0.7, 0.03, 0.7, 0.05, { y: 0.5 }), ...crumb]);
    expect(floorContacts(new Float32Array(crumb)).feet).toHaveLength(1);
    const contacts = floorContacts(stool);
    expect(contacts.feet).toHaveLength(4);
    expect(contacts.feet.every((foot) => Math.hypot(foot.centre[0], foot.centre[1]) > 0.3)).toBe(true);
  });
});

describe('review M5: feet carried down from the slices', () => {
  /** Four legs splayed 200 mm outward over 450 mm of height. */
  const splayed = (): Float32Array =>
    new Float32Array([
      ...[[-1, -1], [1, -1], [1, 1], [-1, 1]].flatMap(([sx, sz]) => bar([0.3 * sx!, 0, 0.3 * sz!], [0.1 * sx!, 0.45, 0.1 * sz!])),
      ...box(0.3, 0.03, 0.3).map((value, i) => (i % 3 === 1 ? value + 0.45 : value)),
    ]);

  it('invents no foot from slice heights far above the floor', () => {
    const { measure } = measureScan(splayed(), { width: 0.6, depth: 0.6, height: 0.48 }, { sliceHeights: [0.3, 0.4] });
    expect(measure.feet).toHaveLength(4);
    expect(measure.feet.some((foot) => foot.extrapolated)).toBe(false);
  });

  it('does not carry a leg down onto a foot that is already where the line lands', () => {
    const mesh = splayed();
    const feet = floorFeet(mesh);
    const [low, next] = slices(mesh, [0.2, 0.3]);
    // From 0.2 m each leg's cluster is 89 mm from its foot (beyond `near`), and its line lands on that foot.
    expect(extrapolatedFeet(feet, low!, next!, { maxLow: 1 })).toEqual([]);
    expect(extrapolatedFeet(feet, low!, next!)).toEqual([]);
    // Without the feet the lines are followed, when the caller allows that height, and only then.
    expect(extrapolatedFeet([], low!, next!, { maxLow: 1 })).toHaveLength(4);
    expect(extrapolatedFeet([], low!, next!)).toEqual([]);
    // A base under the landing point is a contact too.
    expect(extrapolatedFeet([], low!, next!, { maxLow: 1, bases: [{ centre: [0, 0], size: [0.7, 0.7], count: 9 }] })).toEqual([]);
  });
});

describe('review M6: trusted is the turn; usable is the landmarks', () => {
  it('does not call the landmarks of a scan at the wrong scale usable, though its turn is trusted', () => {
    const small = new Float32Array(Array.from(rotateYaw(tripod(), rad(40)), (value) => value * 0.4));
    const { measure } = measureScan(small, { width: 0.56, depth: 0.6, height: 0.8 });
    expect(measure.alignment.trusted).toBe(true);
    expect(measure.alignment.facing).toBe('top-at-back');
    expect(measure.size.verdict).toBe('MISMATCH');
    expect(measure.size.worst).toBeCloseTo(2.5, 1);
    expect(measure.landmarksUsable).toBe(false);
    expect(measure.landmarksBlockedBy).toEqual(['SIZE_MISMATCH']);
    // Every reason is listed.
    const melted = measureScan(meltedTripod(), { width: 0.56, depth: 0.6, height: 2 }).measure;
    expect(melted.landmarksBlockedBy).toEqual(expect.arrayContaining(['YAW_UNTRUSTED', 'SIZE_MISMATCH']));
    expect(measureScan(tripod(), { width: 0.56, depth: 0.6, height: 0.8 }).measure).toMatchObject({ landmarksUsable: true, landmarksBlockedBy: [] });
  });
});

describe('review, minor findings', () => {
  it('decides on the numbers it prints', () => {
    // 1.3504 prints as 1.35, which is not beyond 1.35.
    const size = compareSize({ long: 1.3504, short: 0.5, height: 2 }, { width: 1, depth: 0.5, height: 2 });
    expect(size.worst).toBe(1.35);
    expect(size.verdict).toBe('RECORDED');
    expect(compareSize({ long: 1.1504, short: 0.5, height: 2 }, { width: 1, depth: 0.5, height: 2 }).verdict).toBe('MATCH');
    // A threshold equal to the printed share is reached.
    const declared = { width: 0.6, depth: 0.7, height: 0.8 };
    const printed = measureScan(meltedTripod(), declared, { yawDeg: 0 }).measure.alignment.symmetry;
    expect(measureScan(meltedTripod(), declared, { yawDeg: 0, symmetryThreshold: printed }).measure.alignment.trusted).toBe(true);
  });

  it('prints a direction of 0 up to 180 degrees, never 180', () => {
    const { measure } = measureScan(rotateYaw(box(1.2, 0.75, 0.5), rad(0.02)), { width: 1.2, depth: 0.5, height: 0.75 }, { sliceHeights: [] });
    expect(measure.footprint.angleDeg).toBe(0);
  });

  it('reports where the top lies when the yaw is given, as a number', () => {
    const { alignment } = measureScan(tripod(), { width: 0.6, depth: 0.7, height: 0.8 }, { yawDeg: 0 }).measure;
    expect(Number.isFinite(alignment.topZmm)).toBe(true);
    expect(alignment.topZmm).toBeLessThan(-20);
    expect(alignment.facing).toBe('top-at-back');
    expect(JSON.parse(JSON.stringify(alignment)).topZmm).toBe(alignment.topZmm);
  });

  it('puts a point and its mirror image into mirrored voxels, also on a voxel boundary', () => {
    // Half a voxel and one and a half voxels either side of the plane, exact in binary.
    const points = new Float32Array([-0.75, 0, 0, -0.25, 0, 0, 0.25, 0, 0, 0.75, 0, 0]);
    expect(mirrorShare(points, 0.5)).toBe(1);
    expect(mirrorShare(new Float32Array([-0.75, 0, 0, 0.25, 0, 0, 0.75, 0, 0, 1.25, 0, 0]), 0.5)).toBeLessThan(1);
  });

  it('takes slice heights up to 3 m, and counts them after removing repeats', () => {
    expect(() => cleanSliceHeights([0.1, 3.5])).toThrow('3 m');
    expect(() => cleanSliceHeights([0.0004])).toThrow();
    expect(cleanSliceHeights([0.1, 3])).toEqual([0.1, 3]);
    const repeated = Array.from({ length: 200 }, (_, i) => 0.01 * ((i % 50) + 1));
    expect(cleanSliceHeights(repeated)).toHaveLength(50);
    expect(() => sliceHeightsTo(4)).toThrow('3 m');
  });

  it('leaves out a stray piece far from the product, and keeps a piece that is merely loose', () => {
    const declared = { width: 1.2, depth: 0.5, height: 0.75 };
    const stray = [1.5, 0.3, 0, 1.52, 0.3, 0, 1.5, 0.32, 0.02];
    const withStray = new Float32Array([...box(1.2, 0.75, 0.5), ...stray]);
    // What it would do to the size: 0.9 m beyond the box's side makes the long side 2.1 m.
    expect(footprintRectangle(withStray).long).toBeGreaterThan(2);
    const { measure } = measureScan(withStray, declared, { sliceHeights: [] });
    expect(measure.size.verdict).toBe('MATCH');
    expect(measure.footprint).toMatchObject({ long: 1200, short: 500 });
    expect(measure.stray).toEqual({ triangles: 1, pieces: 1 });
    expect(measureScan(withStray, declared, { sliceHeights: [], strayGap: Infinity }).measure.size.verdict).toBe('MISMATCH');
    // The table's legs and top share no corner: five pieces, all within reach of each other, all kept.
    expect(dropStrays(table()).dropped).toEqual({ triangles: 0, pieces: 0 });
    expect(measureScan(table(), { width: 1.2, depth: 0.6, height: 0.75 }).measure.stray).toEqual({ triangles: 0, pieces: 0 });
    // A stray high above does not make the product taller either.
    const above = new Float32Array([...box(1.2, 0.75, 0.5), 0, 1.6, 0, 0.02, 1.6, 0, 0, 1.62, 0.02]);
    expect(measureScan(above, declared, { sliceHeights: [] }).measure.size.scan.height).toBe(750);
  });

  it('measures a million corners in a few seconds', () => {
    const big = new Float32Array(meshBox(1.2, 0.75, 0.5, 0.0045));
    expect(big.length / 3).toBeGreaterThan(1_000_000);
    const started = Date.now();
    const { measure } = measureScan(rotateYaw(big, rad(20)), { width: 1.2, depth: 0.5, height: 0.75 });
    expect(Date.now() - started).toBeLessThan(8000);
    expect(measure.footprint).toMatchObject({ long: 1200, short: 500 });
    expect(measure.size.verdict).toBe('MATCH');
  }, 30_000);
});

