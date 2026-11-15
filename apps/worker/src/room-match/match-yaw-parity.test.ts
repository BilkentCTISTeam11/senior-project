import { candidateOrientation, frontVeto, matchYawClass, matcherDims, MATCH_BOUNDS_AGREEMENT, MATCH_EXACT_MAX_M, MATCH_EXACT_MAX_REL, MATCH_FIT_ABS, MATCH_FIT_TOL, MATCH_WALL_PREFIXES } from '@keyif/scene-engine';
import { describe, expect, it } from 'vitest';
import { BOUNDS_AGREEMENT, boundsAgree } from './catalogue.js';
import { COMPAT, WALL_PREFIXES } from './core/objects.js';
import { FIT_ABS, FIT_TOL, fits, memberSize, sizeEval, swapAllowed, type AxisMask } from './core/score.js';
import { toCaptureKey, type AnchorType } from '@keyif/scene-schema';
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

// M9-7b review A1: the worker leaves an unmeasured axis (a detector box's default depth, a clamped size) out of `fits`, the size error and the w/d choice;
// the editor's veto bar, size read-back and orientation read-back must leave the same axis out.
describe('matchYaw behaviour against the worker predicates, WITH axis masks', () => {
  const sizes = [0.4, 0.55, 0.6, 0.62, 0.66, 0.7, 0.75, 0.9];
  const maskedH: AxisMask = [true, false, true];

  it('frontVeto uses the worker\'s MASKED fits bar when w and d are measured (only h is masked)', () => {
    for (const bw of sizes) for (const bd of sizes) for (const pw of sizes) for (const pd of sizes) {
      const box = { width: bw, depth: bd, height: 1.8 };
      const product = { width: pw, height: 0.2, depth: pd }; // an unmeasured height 1.6 m off must not matter
      const loose = fits([bw, 1.8, bd], [pw, 0.2, pd], maskedH);
      expect(frontVeto({ tier: 'AUTO', autoBasis: 'size', autoLoose: true }, 'FRONTED', 'swapped', box, product, maskedH), `${bw}x${bd} vs ${pw}x${pd}`).toBe(!loose);
    }
  });

  it('a fronted box with an unmeasured width or depth is never vetoed (no swap evidence)', () => {
    for (const mask of [[true, true, false], [false, true, true], [false, true, false]] as AxisMask[]) {
      for (const bw of sizes) for (const pw of sizes) {
        const box = { width: bw, depth: 0.5, height: 1.8 };
        const product = { width: pw, height: 1.8, depth: 1.5 };
        expect(frontVeto({ tier: 'AUTO', autoBasis: 'size', autoLoose: true }, 'FRONTED', 'swapped', box, product, mask)).toBe(false);
      }
    }
  });

  it('a masked entry can never be exact on the worker side, so only `autoLoose` is reachable (the invariant the web relies on)', () => {
    const top = { score: 1, fits: true, components: { category: 1 }, sizeDeltaCm: { w: 0, d: 0, h: 0 } };
    for (const mask of [[true, true, false], [false, true, true], [true, false, true], [false, false, false]] as AxisMask[]) {
      expect(passesSizeAuto([0.6, 1.8, 0.5], top, undefined, false, true, mask)).toBe(false);
    }
  });

  // A2 (review MEDIUM): the web reads the worker's orientation back from `box + sizeDeltaCm`; it must agree with what `sizeEval` chose, masks included.
  it('candidateOrientation reads back what sizeEval chose (swappedRaw), for every mask', () => {
    const masks: Array<AxisMask | undefined> = [undefined, [true, true, false], [true, false, true], [false, true, true], [true, true, true]];
    const dims = [0.3, 0.45, 0.6, 0.9, 1.2];
    let checked = 0;
    for (const mask of masks) for (const bw of dims) for (const bd of dims) for (const pw of dims) for (const pd of dims) {
      if (Math.abs(pw - pd) < 0.01) continue; // a (near-)square product has no orientation: both read back, 'unknown'
      const box: [number, number, number] = [bw, 0.9, bd];
      const prod: [number, number, number] = [pw, 0.9, pd];
      const ev = sizeEval([box], prod, true, undefined, [mask]);
      const ms = memberSize(box, ev, mask);
      const product = { width: pw, height: 0.9, depth: pd };
      const got = candidateOrientation({ width: bw, depth: bd }, ms.deltaCm, product, mask);
      expect(got, `${mask ?? 'full'} ${bw}x${bd} vs ${pw}x${pd}`).toBe(ev.swappedRaw ? 'swapped' : 'direct');
      // Without the mask the read-back is arithmetic on the delta and agrees as well (the mask only widens what is compared).
      expect(candidateOrientation({ width: bw, depth: bd }, ms.deltaCm, product)).toBe(ev.swappedRaw ? 'swapped' : 'direct');
      checked++;
    }
    expect(checked).toBeGreaterThan(500);
  });

  it('with width and depth both unmeasured the read-back is always unknown (the worker had no evidence either)', () => {
    const mask: AxisMask = [false, true, false];
    expect(candidateOrientation({ width: 0.5, depth: 0.5 }, { w: 10, d: -20 }, { width: 0.6, height: 1, depth: 0.3 }, mask)).toBe('unknown');
  });
});

// M9-7a S5: the matcher scores a product turned 90 degrees only when the editor places it turned, i.e. when it is FRONT-LESS. Both sides decide it with
// `matchFrontless` (scene-engine); this walks every (capture key, catalogue slug) pair of the matcher's COMPAT table, with a flat, a normal and a tall
// product and a floor and a ceiling box, and fails when the worker's swap decision and the editor's class ever disagree.
describe('S5: the worker swaps exactly the products the editor calls front-less', () => {
  it('every COMPAT pair, both anchors, three heights', () => {
    let pairs = 0;
    for (const [rawKey, slugs] of [...Object.entries(COMPAT), ['appliances.refrigerator', [['buzdolabi', 1]]], ['lighting.spotlight', [['spot', 1]]], ['decor.vase', [['vazo-obje', 1]]], ['decor.basket', [['kutu-sepet', 1]]], ['lighting.floor_lamp', [['lambader', 1]]], ['seating.stool', [['tabure', 1]]]] as Array<[string, ReadonlyArray<readonly [string, number]>]>) {
      const key = toCaptureKey(rawKey);
      for (const [slug] of slugs) for (const boxAnchor of ['FLOOR', 'CEILING'] as AnchorType[]) for (const height of [0.02, 0.45, 2]) {
        const wallType = WALL_PREFIXES.some((p) => key.startsWith(p));
        const worker = swapAllowed({ category: key, wallType, ceiling: boxAnchor === 'CEILING' }, { slug, dims: [0.6, height, 0.9] });
        const editor = matchYawClass(
          { id: 'b', category: key, width: 0.6, depth: 0.9, height, position: { x: 1, z: 1 }, rotationY: 0, anchor: wallType && boxAnchor === 'FLOOR' ? 'WALL' : boxAnchor },
          { id: 'p', anchorType: 'FLOOR', categorySlug: slug, width: 0.6, depth: 0.9, height },
        );
        // A wall-type key is never swapped by the worker, and the editor's class for it is WALL (a wall box) or FRONTED (a ceiling-anchored hood), never FRONTLESS.
        expect(worker, `${key} / ${slug} / ${boxAnchor} / h ${height}`).toBe(editor === 'FRONTLESS');
        pairs++;
      }
    }
    expect(pairs).toBeGreaterThan(150);
    // The owner's front-less slugs (review L1) are swappable on the worker side.
    for (const slug of ['tabure', 'lambader', 'vazo-obje', 'kutu-sepet']) expect(swapAllowed({ category: 'decor.vase', wallType: false }, { slug, dims: [0.4, 0.5, 0.4] }), slug).toBe(true);
  });
  it('the offline reference policy swaps every non-wall product (the golden replay)', () => {
    expect(swapAllowed({ category: 'seating.chair', wallType: false }, { slug: 'sandalye', dims: [0.5, 0.9, 0.5] }, 'all')).toBe(true);
    expect(swapAllowed({ category: 'seating.chair', wallType: false }, { slug: 'sandalye', dims: [0.5, 0.9, 0.5] })).toBe(false);
    expect(swapAllowed({ category: 'decor.mirror', wallType: true }, { slug: 'ayna', dims: [0.5, 0.9, 0.05] }, 'all')).toBe(false);
  });
});
