import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { roofHeightAt } from './envelopeRoof';
import { buildWingedRoof, rectify } from './envelopeWings';
import type { Rectified } from './envelopeWings';

/**
 * The winged roof's rectified plan: ACCEPT / REFUSE is decided on the MEAN-snapped plan (the rule from before the eave fix); an accepted plan is built
 * on the plan pushed out so the scanned ring is inside it, unless a line moves more than 0.15 m beyond its mean line (then the mean plan, `plan: 'MEAN'`).
 */
const TAN = Math.tan((30 * Math.PI) / 180);
const OK = 'ok';
const rotate = (ring: readonly Vec2[], th: number, dx: number, dz: number): Vec2[] => ring.map(([x, z]) => [x * Math.cos(th) - z * Math.sin(th) + dx, x * Math.sin(th) + z * Math.cos(th) + dz] as Vec2);
const POSES = [0, 0.37, 1.9, 4.4].map((th, i) => ({ th, dx: 3.1 * i - 2, dz: -7.7 + 4 * i }));
const roof = (patch: Vec2[], hip = false) => buildWingedRoof({ polygon: [patch], eave: 3, tan: TAN, overhang: 0.4, hip, ridgeShort: false });
const dense = (ring: readonly Vec2[], per = 24): Vec2[] => ring.flatMap((p, i) => { const q = ring[(i + 1) % ring.length]!; return Array.from({ length: per }, (_, k) => [p[0] + ((q[0] - p[0]) * k) / per, p[1] + ((q[1] - p[1]) * k) / per] as Vec2); });
const distToRing = (p: Vec2, ring: readonly Vec2[]): number => {
  let best = Infinity;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length]!, dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz;
    const k = l2 === 0 ? 0 : Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2));
    best = Math.min(best, Math.hypot(p[0] - a[0] - k * dx, p[1] - a[1] - k * dz));
  });
  return best;
};
/** Worst dip under the eave over the patch (m), and the rectified plan (`rectify`'s local frame). */
function measure(patch: Vec2[], hip = false) {
  const r = roof(patch, hip);
  let dip = 0;
  if (r.ok) for (const p of dense(patch)) dip = Math.max(dip, 3 - (roofHeightAt(r.cells, p) ?? -Infinity));
  const rf = rectify(patch) as Rectified;
  // how far the plan the roof is built over lies from the mean-snapped plan (every vertex of the one against the ring of the other)
  const away = Math.max(...rf.poly.map((p) => distToRing(p, rf.meanPoly)), ...rf.meanPoly.map((p) => distToRing(p, rf.poly)));
  return { r, dip, away, rf };
}

describe('winged plan: accept / refuse stays the mean-snapped rule', () => {
  // [shape, what the mean-snapped rule decided before the eave fix]; found by sweeping seeded skewed rectangles, L and T plans (every wall a few degrees off)
  const cases: [string, Vec2[], 'ok' | 'NOT_RECTILINEAR'][] = [
    ['6 m rectangle skewed, accepted', [[-0.074, -0.153], [5.867, -0.265], [6.334, 3.734], [0.161, 4.18]], OK],
    ['6 m rectangle skewed, refused', [[0.164, 0.316], [6.319, 0.238], [6.419, 3.676], [0.168, 4.193]], 'NOT_RECTILINEAR'],
    ['10 m rectangle skewed, accepted', [[-0.205, -0.266], [9.643, -0.079], [9.797, 5.935], [-0.19, 5.96]], OK],
    ['10 m rectangle skewed, refused', [[-0.222, 0.379], [10.079, -0.007], [9.707, 5.941], [-0.289, 5.552]], 'NOT_RECTILINEAR'],
    ['L with a 10 m wall, accepted', [[0.034, -0.343], [10.072, 0.359], [9.895, 2.69], [3.614, 2.602], [3.557, 6.448], [-0.105, 6.012]], OK],
    ['L with a 10 m wall, refused', [[0.31, -0.391], [10.05, -0.272], [10.245, 3.011], [3.986, 3.108], [3.931, 5.727], [-0.048, 5.711]], 'NOT_RECTILINEAR'],
    ['T with a 10 m wall, accepted', [[0.021, -0.398], [10.297, -0.378], [10.376, 2.556], [6.056, 2.936], [6.291, 6.409], [4.375, 6.448], [4.353, 3.367], [-0.137, 3.421]], OK],
  ];
  for (const [name, ring, want] of cases) {
    it(`${name}, in 4 rotated poses`, () => {
      for (const m of POSES) {
        const r = roof(rotate(ring, m.th, m.dx, m.dz));
        expect(r.ok ? OK : (r as { refusal: string }).refusal, `at ${m.th}`).toBe(want);
      }
    });
  }
  it('an L whose 10 m wall is 3 to 3.9 degrees off is refused, as before the eave fix', () => {
    for (const deg of [3, 3.3, 3.6, 3.9]) {
      const t = Math.tan((deg * Math.PI) / 180);
      for (const ring of [
        [[0, 0], [10, 10 * t], [10, 3], [4, 3], [4, 6], [0, 6]],
        [[0, 0], [10, 10 * t], [10, 3], [6, 3], [6, 6], [4, 6], [4, 3], [0, 3]],
      ] as Vec2[][]) for (const m of POSES) expect(roof(rotate(ring, m.th, m.dx, m.dz)).ok, `${deg} deg at ${m.th}`).toBe(false);
    }
  });
});

describe('winged plan: the push is capped at 0.15 m beyond the mean line', () => {
  // an L whose 10 m wall is about 2 degrees off the grid (the other walls nearly on it)
  const L2: Vec2[] = [[0, 0.02], [10, 0.3], [10.01, 3.0], [4, 3.0], [4.02, 6], [0, 6]];
  for (const hip of [false, true]) {
    it(`a 2-degree L (${hip ? 'hip' : 'gable'}) uses the pushed plan: no point under the eave, no line more than 0.15 m beyond its mean line`, () => {
      for (const m of POSES) {
        const { r, dip, away } = measure(rotate(L2, m.th, m.dx, m.dz), hip);
        expect(r.ok).toBe(true);
        if (!r.ok) continue;
        expect(r.plan, `at ${m.th}`).toBe('PUSHED');
        expect(dip, `dip at ${m.th}`).toBeLessThan(1e-3);
        expect(away, `plan vs mean plan at ${m.th}`).toBeLessThanOrEqual(0.15 + 1e-9);
        expect(away, `the push is real at ${m.th}`).toBeGreaterThan(0.01);
      }
    });
  }
  // an accepted L whose push would be over the cap (a wall corner more than 0.15 m off the mean line): the mean plan, the small dip accepted
  const OVER: Vec2[] = [[-0.158, -0.097], [9.846, 0.099], [9.797, 2.752], [3.97, 3.058], [3.794, 6.246], [-0.012, 5.952]];
  it('over the cap the mean plan is used (recorded as plan MEAN); the dip stays small', () => {
    for (const m of POSES) {
      const { r, dip, away } = measure(rotate(OVER, m.th, m.dx, m.dz));
      expect(r.ok).toBe(true);
      if (!r.ok) continue;
      expect(r.plan, `at ${m.th}`).toBe('MEAN');
      expect(away, `at ${m.th}`).toBe(0);
      expect(dip, `the small dip is accepted at ${m.th}`).toBeGreaterThan(1e-3);
      expect(dip, `dip at ${m.th}`).toBeLessThanOrEqual(0.1);
    }
  });
});
