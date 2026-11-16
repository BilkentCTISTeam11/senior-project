import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { corpusHomes, movedHome } from './__fixtures__/homeCorpus';
import { lcg } from './__fixtures__/homeOracles';
import { buildEnvelope } from './envelopeFacade';
import { buildRoofs, resolveRoofSettings, roofHeightAt, roofPatches } from './envelopeRoof';
import { buildWingedRoof } from './envelopeWings';
import { multiArea, differenceMulti, offsetMulti } from './offsetRing';
import type { MultiPoly2, Poly2 } from './offsetRing';

/**
 * Review 2, section 6 (left open): a winged gable / hip roof on a notched plan was up to ~2-3 cm under its eave over the patch it covers.
 * Cause: the wings are built over the RECTIFIED plan (every edge snapped to one grid line at the mean of its end points), so where the scanned
 * edge is a degree or two off the grid one end of it lies OUTSIDE the snapped plan, in the overhang zone, where the roof falls away to the drip
 * edge (distance x tan below the eave). The spec says the roof is never below the eave over the patch (only the overhang drops).
 */
const TOL = 1e-3;
const TAN = Math.tan((30 * Math.PI) / 180);

/** Dense samples of every ring of a patch: its vertices and `per` points per edge. */
function ringSamples(polygon: Poly2, per = 24): Vec2[] {
  const out: Vec2[] = [];
  for (const ring of polygon) {
    ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length]!;
      for (let k = 0; k < per; k++) out.push([p[0] + ((q[0] - p[0]) * k) / per, p[1] + ((q[1] - p[1]) * k) / per]);
    });
  }
  return out;
}
const rotate = (ring: readonly Vec2[], theta: number, dx = 0, dz = 0): Vec2[] => ring.map(([x, z]) => [x * Math.cos(theta) - z * Math.sin(theta) + dx, x * Math.sin(theta) + z * Math.cos(theta) + dz] as Vec2);

describe('a winged roof is never below its eave over the patch', () => {
  // L and T plans whose edges are NOT on one grid: every wall is a degree or two off, one corner is out by 3 to 4 cm
  const SKEW_L: Vec2[] = [[0, 0], [10, 0.18], [10.05, 3.1], [4.02, 3.0], [3.95, 6.1], [0.03, 6]];
  const SKEW_T: Vec2[] = [[0, 0], [10, -0.17], [10.06, 3.0], [6.03, 3.05], [5.96, 6.1], [3.97, 6.0], [4.02, 3.07], [0.02, 2.96]];
  const angles = Array.from({ length: 24 }, (_, k) => (k * Math.PI) / 12 + 0.037);

  for (const [name, ring] of [['L', SKEW_L], ['T', SKEW_T]] as const) {
    for (const hip of [false, true]) {
      it(`${name} plan off the grid, ${hip ? 'hip' : 'gable'}: every point of the patch is at or above the eave, in 24 rotated poses`, () => {
        for (const th of angles) {
          const patch = rotate(ring, th, 3.1, -7.7);
          const r = buildWingedRoof({ polygon: [patch], eave: 3, tan: TAN, overhang: 0.4, hip, ridgeShort: false });
          expect(r.ok, `built at ${th}`).toBe(true);
          if (!r.ok) continue;
          let worst = 0;
          for (const p of ringSamples([patch])) {
            const h = roofHeightAt(r.cells, p);
            expect(h, `the roof covers the patch at ${p} (${th})`).not.toBeNull();
            worst = Math.max(worst, 3 - h!);
          }
          expect(worst, `under the eave at ${th}`).toBeLessThan(TOL);
          // the footprint covers the patch (nothing of it sticks out of the roof) and stays close to the patch grown by the overhang
          const sticks = multiArea(differenceMulti([[patch]], r.grown));
          expect(sticks, `patch outside the footprint at ${th}`).toBeLessThan(1e-3);
          const want = multiArea(offsetMulti([[patch]], 0.4));
          expect(multiArea(r.grown) / want, `footprint vs patch grown by the overhang at ${th}`).toBeGreaterThan(0.99);
          expect(multiArea(r.grown) / want, `footprint vs patch grown by the overhang at ${th}`).toBeLessThan(1.06);
        }
      });
    }
  }

  const corpus = corpusHomes().filter((h) => h.id === 'a-evim' || h.id === 'b-evim-merged');
  for (const [hi, home] of corpus.entries()) {
    it(`${home.id} (a scanned notched plan): GABLE and HIP over 24 seeded poses never go under the eave over any patch`, () => {
      const rnd = lcg(4000 + hi);
      const poses = [{ theta: 0, dx: 0, dz: 0 }, ...Array.from({ length: 24 }, (_, k) => ({ theta: k < 4 ? (k * Math.PI) / 2 : rnd() * Math.PI * 2, dx: (rnd() - 0.5) * 100, dz: (rnd() - 0.5) * 100 }))];
      let winged = 0;
      for (const m of poses) {
        const env = buildEnvelope(movedHome(home.input, m), { wallThickness: 0.3 });
        for (const type of ['GABLE', 'HIP'] as const) {
          const ext = { v: 1, roof: { type, scope: 'ALL', pitchDeg: 30, overhang: 0.4 } } as never;
          const patches = roofPatches(env, resolveRoofSettings(ext));
          for (const r of buildRoofs(env, ext)) {
            if (r.type === 'FLAT' || r.type === 'TERRACE') continue;
            if (r.wings) winged++;
            const patch = patches.find((p) => p.id === r.patchId)!;
            for (const p of ringSamples(patch.polygon)) {
              const h = roofHeightAt(r.cells, p);
              expect(h, `${type} ${r.patchId} covers ${p} at ${JSON.stringify(m)}`).not.toBeNull();
              expect(r.eaveY - h!, `${type} ${r.patchId} under the eave at ${p} (${JSON.stringify(m)})`).toBeLessThan(TOL);
            }
            expect(multiArea(differenceMulti([patch.polygon] as MultiPoly2, r.grown)), `${r.patchId} footprint covers the patch`).toBeLessThan(1e-3);
          }
        }
      }
      expect(winged, 'the corpus home really goes through the winged path').toBeGreaterThan(20);
    });
  }
});
