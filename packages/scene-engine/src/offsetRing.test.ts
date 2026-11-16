import { describe, expect, it } from 'vitest';
import { perfBudget } from './testing/perfBudget';
import type { Vec2 } from '@keyif/scene-schema';
import { signedArea } from './polygon';
import {
  closeRings,
  convexHull,
  closeWithGaps,
  differenceMulti,
  dropSmallHoles,
  multiArea,
  offsetMulti,
  offsetRing,
  simplifyRing,
  unionMulti,
  type MultiPoly2,
} from './offsetRing';

const rect = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const cw = (r: Vec2[]): Vec2[] => r.slice().reverse();
const lShape: Vec2[] = [[0, 0], [6, 0], [6, 3], [3, 3], [3, 5], [0, 5]];

describe('offsetRing', () => {
  it('grows a rectangle by its mitred offset, whichever way it is wound', () => {
    for (const ring of [rect(0, 0, 4, 3), cw(rect(0, 0, 4, 3))]) {
      const out = offsetRing(ring, 0.1);
      expect(out).toHaveLength(1);
      expect(multiArea(out)).toBeCloseTo(4.2 * 3.2, 9);
      expect(signedArea(out[0]![0]!)).toBeGreaterThan(0);
    }
  });

  it('shrinks a rectangle and an L-shape in both orientations', () => {
    for (const ring of [rect(0, 0, 4, 3), cw(rect(0, 0, 4, 3))]) {
      expect(multiArea(offsetRing(ring, -0.1))).toBeCloseTo(3.8 * 2.8, 9);
    }
    // L-shape (area 24, perimeter 22, 5 convex corners, 1 reflex): grow = A + P d + (convex - reflex) d2, shrink = A - P d + (convex - reflex) d2.
    expect(multiArea(offsetRing(lShape, 0.1))).toBeCloseTo(24 + 0.1 * 22 + 4 * 0.01, 6);
    expect(multiArea(offsetRing(cw(lShape), -0.1))).toBeCloseTo(24 - 0.1 * 22 + 4 * 0.01, 6);
  });

  it('returns a copy at zero distance', () => {
    const out = offsetRing(lShape, 0);
    expect(multiArea(out)).toBeCloseTo(multiArea([[lShape]]), 9);
  });

  it('cleans a notch narrower than twice the distance (no inverted loop, notch closed into a hole or filled)', () => {
    // A 4 x 3 block with a slot 0.1 wide and 1 deep cut from the top: a growth of 0.2 must close it entirely.
    const slot: Vec2[] = [[0, 0], [4, 0], [4, 3], [2.05, 3], [2.05, 2], [1.95, 2], [1.95, 3], [0, 3]];
    const out = offsetRing(slot, 0.2);
    expect(out).toHaveLength(1);
    // The slot is filled (its 0.1 x 1 area) except nothing remains uncovered: area >= block grown 0.2 minus the open mouth.
    expect(multiArea(out)).toBeGreaterThan(4.4 * 3.2 - 0.5);
    expect(out[0]!.slice(1).every((h) => Math.abs(signedArea(h)) < 0.05)).toBe(true);
  });

  it('splits a dumbbell whose neck is thinner than twice the shrink, instead of filling the inverted neck', () => {
    const dumbbell: Vec2[] = [[0, 0], [3, 0], [3, 1.4], [4, 1.4], [4, 0], [7, 0], [7, 3], [4, 3], [4, 1.6], [3, 1.6], [3, 3], [0, 3]];
    const out = offsetRing(dumbbell, -0.2);
    expect(out).toHaveLength(2);
    const [a, b] = out.map((p) => multiArea([p]));
    expect(a!).toBeCloseTo(2.6 * 2.6, 6);
    expect(b!).toBeCloseTo(2.6 * 2.6, 6);
  });

  it('removes the ring when the shrink exceeds its half width', () => {
    expect(offsetRing(rect(0, 0, 1, 1), -0.6)).toEqual([]);
  });

  it('keeps holes: a grown region shrinks its hole and a shrunk one enlarges it', () => {
    const donut: MultiPoly2 = [[rect(0, 0, 10, 10), cw(rect(4, 4, 6, 6))]];
    expect(multiArea(offsetMulti(donut, 0.5))).toBeCloseTo(11 * 11 - 1 * 1, 6);
    expect(multiArea(offsetMulti(donut, -0.5))).toBeCloseTo(9 * 9 - 3 * 3, 6);
  });
});

describe('closeRings', () => {
  it('fills a 0.2 m gap between two rooms and leaves the far outline alone', () => {
    const two: MultiPoly2 = [[rect(0, 0, 4, 3)], [rect(4.2, 0, 8, 3)]];
    const closed = closeRings(two, 0.15);
    expect(closed).toHaveLength(1);
    expect(multiArea(closed)).toBeCloseTo(8 * 3, 6);
  });

  it('keeps wings 0.5 m apart separate with 0.15 but joins them with 0.3', () => {
    const wings: MultiPoly2 = [[rect(0, 0, 4, 3)], [rect(4.5, 0, 8, 3)]];
    expect(closeRings(wings, 0.15)).toHaveLength(2);
    expect(closeRings(wings, 0.3)).toHaveLength(1);
  });

  it('does not round the convex corners of the L-shape (closing returns the shape)', () => {
    const closed = closeRings([[lShape]], 0.15);
    expect(multiArea(closed)).toBeCloseTo(multiArea([[lShape]]), 6);
  });
});

describe('closeWithGaps', () => {
  it('reports the filled strip between two rooms as the gap, shared edges on the closed boundary only at the ends', () => {
    const two: MultiPoly2 = [[rect(0, 0, 4, 3)], [rect(4.2, 0, 8, 3)]];
    const r = closeWithGaps(two, 0.15);
    expect(multiArea(r.closed)).toBeCloseTo(24, 6);
    expect(r.gaps).toHaveLength(1);
    expect(multiArea(r.gaps)).toBeCloseTo(0.2 * 3, 6);
  });

  it('keeps a courtyard of 3 m2 as a hole and fills a 1 m2 shaft', () => {
    const ring = (hole: Vec2[]): MultiPoly2 => [[rect(0, 0, 10, 10), cw(hole)]];
    const courtyard = closeWithGaps(ring(rect(4, 4, 6, 5.5)), 0.15);
    expect(courtyard.closed[0]!.length).toBe(2);
    expect(courtyard.gaps).toHaveLength(0);
    const shaft = closeWithGaps(ring(rect(4, 4, 5, 5)), 0.15);
    expect(shaft.closed[0]!.length).toBe(1);
    expect(multiArea(shaft.gaps)).toBeCloseTo(1, 6);
  });

  it('contains its input', () => {
    const r = closeWithGaps([[lShape], [rect(6.1, 0, 9, 2)]], 0.15);
    expect(multiArea(differenceMulti(r.outline, r.closed))).toBeCloseTo(0, 6);
  });
});

describe('helpers', () => {
  it('dropSmallHoles keeps big holes and outers', () => {
    const mp: MultiPoly2 = [[rect(0, 0, 10, 10), cw(rect(1, 1, 2, 2)), cw(rect(4, 4, 7, 7))]];
    expect(dropSmallHoles(mp, 2)[0]!).toHaveLength(2);
  });

  it('unionMulti and differenceMulti of empty inputs', () => {
    expect(unionMulti([])).toEqual([]);
    expect(differenceMulti([], [[rect(0, 0, 1, 1)]])).toEqual([]);
    expect(multiArea(differenceMulti([[rect(0, 0, 2, 2)]]))).toBeCloseTo(4, 9);
  });
});

describe('single-part union', () => {
  it('cleans a self-intersecting bow-tie instead of returning it as it is', () => {
    const bowtie: Vec2[] = [[0, 0], [2, 2], [2, 0], [0, 2]];
    const out = unionMulti([[[bowtie]]]);
    expect(out).toHaveLength(2);
    expect(multiArea(out)).toBeCloseTo(2, 9); // two triangles of area 1; the even-odd area would not say so
  });

  it('drops the collinear vertices a union leaves at mitred corners (a grown rectangle has four)', () => {
    expect(offsetRing(rect(0, 0, 4, 3), 0.1)[0]![0]).toHaveLength(4);
  });
});

describe('simplifyRing and convexHull', () => {
  const circle = (r: number, n: number): Vec2[] => Array.from({ length: n }, (_, i) => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)] as Vec2);

  it('leaves rings up to the vertex limit alone and thins bigger ones within the tolerance', () => {
    const small = circle(2, 100);
    expect(simplifyRing(small)).toEqual(small);
    const big = circle(2, 600);
    const out = simplifyRing(big, 0.02);
    expect(out.length).toBeLessThan(big.length / 3);
    expect(out.length).toBeGreaterThanOrEqual(3);
    expect(Math.abs(multiArea([[out]]) - Math.PI * 4)).toBeLessThan(0.2);
    // Every input vertex is within the tolerance of the result ring.
    const dist = (p: Vec2, a: Vec2, b: Vec2) => {
      const dx = b[0] - a[0], dz = b[1] - a[1];
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / (dx * dx + dz * dz)));
      return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dz);
    };
    for (const p of big) expect(Math.min(...out.map((a, i) => dist(p, a, out[(i + 1) % out.length]!)))).toBeLessThanOrEqual(0.02 + 1e-9);
  });

  it('offsets a 600-gon in a fraction of a second', () => {
    const t0 = performance.now();
    const grown = offsetMulti([[circle(5, 600)]], 3);
    const shrunk = offsetMulti(grown, -3);
    expect(performance.now() - t0).toBeLessThan(perfBudget(2000));
    expect(multiArea(grown)).toBeGreaterThan(Math.PI * 7.9 * 7.9);
    expect(multiArea(grown)).toBeLessThan(Math.PI * 8.1 * 8.1);
    expect(multiArea(shrunk)).toBeCloseTo(Math.PI * 25, 0);
  });

  it('builds the counter-clockwise hull of a point cloud', () => {
    const hull = convexHull([[0, 0], [4, 0], [4, 3], [0, 3], [2, 1], [1, 2], [2, 0], [0, 1.5]]);
    expect(hull).toHaveLength(4);
    expect(signedArea(hull)).toBeCloseTo(12, 9);
    expect(convexHull([[0, 0], [1, 1]])).toHaveLength(2);
  });
});
