import { describe, expect, it } from 'vitest';
import { boundsOf, chooseYaw, clusters2d, extrapolatedFeet, floorFeet, measureScan, rotateYaw, section, slices, type Vec3 } from './scan-measure.js';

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
