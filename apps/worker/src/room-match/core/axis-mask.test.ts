import { describe, expect, it } from 'vitest';
import { fits, memberSize, rankGroup, sizeEval, type AxisMask, type Product } from './score.js';
import { groupItems } from './group.js';
import { passesSizeAuto } from './size-auto.js';
import { axisMaskFor } from './objects.js';

const MEASURED_WH: AxisMask = [true, true, false];

describe('axis mask (M9-7b)', () => {
  it('fits ignores a masked axis and still checks the others', () => {
    expect(fits([0.9, 0.3, 0.25], [0.9, 0.3, 0.2])).toBe(false); // a default depth 5 cm off
    expect(fits([0.9, 0.3, 0.25], [0.9, 0.3, 0.2], MEASURED_WH)).toBe(true);
    expect(fits([0.9, 0.3, 0.25], [1.2, 0.3, 0.2], MEASURED_WH)).toBe(false);
  });

  it('the size error drops the masked axis and renormalises: a wrong default depth costs nothing', () => {
    const exact = sizeEval([[0.9, 0.3, 0.25]], [0.9, 0.3, 0.6], false, undefined, [MEASURED_WH]);
    expect(exact.rawErr).toBe(0);
    expect(exact.rawScore).toBe(1);
    expect(sizeEval([[0.9, 0.3, 0.25]], [0.9, 0.3, 0.6], false).rawErr).toBeGreaterThan(0.1);
    // Renormalised: only w (weight 1) and h (0.6) share the mean.
    const off = sizeEval([[1, 0.5, 0.25]], [0.8, 0.5, 0.6], false, undefined, [MEASURED_WH]);
    expect(off.rawErr).toBeCloseTo((1 * (0.2 / 1) + 0.6 * 0) / 1.6, 9);
  });

  it('a masked depth does not decide the w/d orientation: the measured width does', () => {
    // Box 0.45 wide with a default depth of 0.5; product 0.5 wide and 0.2 deep.
    const box: [number, number, number] = [0.45, 0.9, 0.5];
    const product: [number, number, number] = [0.5, 0.9, 0.2];
    expect(sizeEval([box], product).swappedRaw).toBe(true); // the default depth pulls it round
    const masked = sizeEval([box], product, true, undefined, [MEASURED_WH]);
    expect(masked.swappedRaw).toBe(false);
    expect(masked.rawP).toEqual(product);
  });

  it('sizeDeltaCm keeps all three axes (M9-7a infers the orientation from it)', () => {
    const ev = sizeEval([[0.9, 0.3, 0.25]], [0.9, 0.3, 0.2], false, undefined, [MEASURED_WH]);
    expect(memberSize([0.9, 0.3, 0.25], ev, MEASURED_WH).deltaCm).toEqual({ w: 0, d: -5, h: 0 });
    expect(memberSize([0.9, 0.3, 0.25], ev).deltaCm).toEqual({ w: 0, d: -5, h: 0 });
    expect(memberSize([0.9, 0.3, 0.25], ev, MEASURED_WH).rawScore).toBe(1);
  });

  it('a group of mixed masks scores each member with its own mask; the group mean is unchanged', () => {
    const members: [number, number, number][] = [[0.9, 0.3, 0.25], [0.9, 0.3, 0.25]];
    const mixed = sizeEval(members, [0.9, 0.3, 0.2], false, undefined, [MEASURED_WH, undefined]);
    const a = sizeEval([members[0]!], [0.9, 0.3, 0.2], false, undefined, [MEASURED_WH]);
    const b = sizeEval([members[1]!], [0.9, 0.3, 0.2], false);
    expect(mixed.rawErr).toBeCloseTo((a.rawErr + b.rawErr) / 2, 12);
    expect(mixed.fitsRaw).toBe(false);
  });

  it('every axis masked: the box says nothing about its size (error 0, fits)', () => {
    const ev = sizeEval([[0.5, 0.5, 0.5]], [2, 2, 2], false, undefined, [[false, false, false]]);
    expect(ev.rawErr).toBe(0);
    expect(ev.fitsRaw).toBe(true);
  });

  it('rankGroup passes the masks on, so a clamped width does not pick the smallest product', () => {
    const products: Product[] = [
      { productId: 'small', slug: 'klima', familyId: null, dims: [0.5, 0.35, 0.2], anchor: 'WALL', boundsOk: true },
      { productId: 'mid', slug: 'klima', familyId: null, dims: [0.9, 0.3, 0.25], anchor: 'WALL', boundsOk: true },
    ];
    const ctx = { category: 'climate.air_conditioner', memberDims: [[0.5, 0.3, 0.25]] as [number, number, number][], compat: { klima: 1 }, wallType: true, hasMemberPhoto: false, colourLab: null };
    const opts = { productColours: new Map(), appSims: {}, top: 3 };
    expect(rankGroup(ctx, products, opts).top[0]!.productId).toBe('small'); // the clamped 0.5 m width decides
    const masked = rankGroup({ ...ctx, memberMasks: [[false, true, false]] }, products, opts);
    expect(masked.top[0]!.productId).toBe('mid'); // only the measured height does
  });

  it('passesSizeAuto never calls a masked entry exact', () => {
    const top = { score: 0.9, fits: true, components: { category: 1 }, sizeDeltaCm: { w: 0, h: 0, d: 0 } };
    expect(passesSizeAuto([1, 1, 1], top, undefined)).toBe(true);
    expect(passesSizeAuto([1, 1, 1], top, undefined, false, false, [true, true, true])).toBe(true);
    expect(passesSizeAuto([1, 1, 1], top, undefined, false, false, MEASURED_WH)).toBe(false);
    expect(passesSizeAuto([1, 1, 1], top, undefined, false, true, MEASURED_WH)).toBe(false);
  });

  it('axisMaskFor: only DETECTOR boxes; depth is out for an upright key, height for a flat one; clamps are out', () => {
    expect(axisMaskFor('ROOMPLAN', 'seating.sofa')).toBeUndefined();
    expect(axisMaskFor('MANUAL', 'decor.plant')).toBeUndefined();
    expect(axisMaskFor('DETECTOR', 'decor.plant')).toEqual([true, true, false]);
    expect(axisMaskFor('DETECTOR', 'textiles.rug')).toEqual([true, false, true]);
    const hint = (reasons: string[]) => ({ hintQuality: 'LOW' as const, reasons: reasons as never });
    expect(axisMaskFor('DETECTOR', 'climate.air_conditioner', hint(['CLAMPED_W', 'CLAMPED_H']))).toEqual([false, false, false]);
    expect(axisMaskFor('DETECTOR', 'textiles.rug', hint(['CLAMPED_W', 'CLAMPED_D']))).toEqual([false, false, false]);
    expect(axisMaskFor('DETECTOR', 'decor.plant', hint(['LIFTED_TO_LEVEL']))).toEqual([true, true, false]);
  });

  it('a solo item never links, whatever its size (LOW boxes and curtain runs)', () => {
    const item = (id: string, solo?: boolean) => ({ id, category: 'decor.plant', dims: [0.5, 1, 0.5] as const, ...(solo ? { solo } : {}) });
    expect(groupItems([item('a'), item('b')]).map((g) => g.members)).toEqual([['a', 'b']]);
    expect(groupItems([item('a'), item('b', true)]).map((g) => g.members)).toEqual([['a'], ['b']]);
    expect(groupItems([item('a', true), item('b', true)]).map((g) => g.members)).toEqual([['a'], ['b']]);
  });
});
