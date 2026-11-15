import { frontVeto, matcherDims, MATCH_BOUNDS_AGREEMENT, MATCH_EXACT_MAX_M, MATCH_EXACT_MAX_REL, MATCH_FIT_ABS, MATCH_FIT_TOL, MATCH_WALL_PREFIXES } from '@keyif/scene-engine';
import { describe, expect, it } from 'vitest';
import { BOUNDS_AGREEMENT, boundsAgree } from './catalogue.js';
import { WALL_PREFIXES } from './core/objects.js';
import { FIT_ABS, FIT_TOL, fits } from './core/score.js';
import { passesSizeAuto, SIZE_AUTO_MAX_DELTA_M, SIZE_AUTO_MAX_REL } from './core/size-auto.js';

// M9-7a spec 7.1 T27: `scene-engine/src/matchYaw.ts` mirrors six matcher constants (the editor reads the matcher's size decision back from the
// proposal). The scene engine cannot import the worker, so this file, which imports both, fails the build when either side changes alone.
describe('matchYaw mirrors of the matcher constants (T27)', () => {
  it('wall-type prefixes', () => expect([...MATCH_WALL_PREFIXES]).toEqual([...WALL_PREFIXES]));
  it('fit tolerances and the absolute floor', () => {
    expect([...MATCH_FIT_TOL]).toEqual([...FIT_TOL]);
    expect(MATCH_FIT_ABS).toBe(FIT_ABS);
  });
  it('the exact size-AUTO bar', () => {
    expect(MATCH_EXACT_MAX_M).toBe(SIZE_AUTO_MAX_DELTA_M);
    expect(MATCH_EXACT_MAX_REL).toBe(SIZE_AUTO_MAX_REL);
  });
  it('the bounds agreement', () => expect(MATCH_BOUNDS_AGREEMENT).toBe(BOUNDS_AGREEMENT));
});

// The behaviour, not only the numbers: the editor's veto bars and size source agree with the worker's own predicates on a grid of sizes.
describe('matchYaw behaviour against the worker predicates', () => {
  const sizes = [0.4, 0.55, 0.6, 0.62, 0.66, 0.7, 0.75, 0.9];
  it('frontVeto uses the worker\'s fits bar and exact size-AUTO bar', () => {
    for (const bw of sizes) for (const bd of sizes) for (const pw of sizes) for (const pd of sizes) {
      const box = { width: bw, depth: bd, height: 1.8 };
      const product = { width: pw, height: 1.8, depth: pd };
      const direct = { w: Math.round((pw - bw) * 1000) / 10, d: Math.round((pd - bd) * 1000) / 10, h: 0 };
      const exact = passesSizeAuto([bw, 1.8, bd], { score: 1, fits: true, components: { category: 1 }, sizeDeltaCm: direct }, undefined, false, true);
      expect(frontVeto({ tier: 'AUTO', autoBasis: 'size' }, 'FRONTED', 'swapped', box, product), `exact ${bw}x${bd} vs ${pw}x${pd}`).toBe(!exact);
      const loose = fits([bw, 1.8, bd], [pw, 1.8, pd]);
      expect(frontVeto({ tier: 'AUTO', autoBasis: 'size', autoLoose: true }, 'FRONTED', 'swapped', box, product), `fits ${bw}x${bd} vs ${pw}x${pd}`).toBe(!loose);
    }
  });
  it('matcherDims takes the worker\'s dims: declared unless measured bounds disagree', () => {
    const cases: Array<[number[], Array<number | null>]> = [
      [[0.6, 0.7, 0.7], [0.61, 0.69, 0.69]],
      [[0.6, 0.7, 0.7], [0.5, 0.7, 0.7]],
      [[0.6, 0.7, 0.7], [null, 0.7, 0.7]],
      [[0.6, 0.7, 0.7], [0.5, 0, 0.7]],
      [[1.9, 0.8, 0.9], [2.28, 0.8, 0.9]],
    ];
    for (const [declared, bounds] of cases) {
      const measured = bounds.every((b) => b !== null && Number.isFinite(b) && b > 0);
      const workerDims = !boundsAgree(declared, bounds) && measured ? bounds.map(Number) : declared;
      const got = matcherDims({ width: declared[0]!, height: declared[1]!, depth: declared[2]!, asset: { glbUrl: 'x.glb', boundsWidth: bounds[0]!, boundsHeight: bounds[1]!, boundsDepth: bounds[2]! } });
      expect([got.width, got.height, got.depth]).toEqual(workerDims);
    }
  });
});
