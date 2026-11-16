import { describe, expect, it } from 'vitest';
import { type ColorHex } from '@keyif/scene-schema';
import { ciede2000, deltaE2000, hexToLab, nearestPaintProduct, type Lab, type PaintCandidate } from './paintMatch';

/** Sharma, Wu, Dalal (2005), Table 1: L1 a1 b1, L2 a2 b2, expected deltaE00. */
const SHARMA: ReadonlyArray<readonly [number, number, number, number, number, number, number]> = [
  [50, 2.6772, -79.7751, 50, 0, -82.7485, 2.0425],
  [50, 3.1571, -77.2803, 50, 0, -82.7485, 2.8615],
  [50, 2.8361, -74.02, 50, 0, -82.7485, 3.4412],
  [50, -1.3802, -84.2814, 50, 0, -82.7485, 1],
  [50, -1.1848, -84.8006, 50, 0, -82.7485, 1],
  [50, -0.9009, -85.5211, 50, 0, -82.7485, 1],
  [50, 0, 0, 50, -1, 2, 2.3669],
  [50, -1, 2, 50, 0, 0, 2.3669],
  [50, 2.49, -0.001, 50, -2.49, 0.0009, 7.1792],
  [50, 2.49, -0.001, 50, -2.49, 0.001, 7.1792],
  [50, 2.49, -0.001, 50, -2.49, 0.0011, 7.2195],
  [50, 2.49, -0.001, 50, -2.49, 0.0012, 7.2195],
  [50, -0.001, 2.49, 50, 0.0009, -2.49, 4.8045],
  [50, -0.001, 2.49, 50, 0.001, -2.49, 4.8045],
  [50, -0.001, 2.49, 50, 0.0011, -2.49, 4.7461],
  [50, 2.5, 0, 50, 0, -2.5, 4.3065],
  [50, 2.5, 0, 73, 25, -18, 27.1492],
  [50, 2.5, 0, 61, -5, 29, 22.8977],
  [50, 2.5, 0, 56, -27, -3, 31.903],
  [50, 2.5, 0, 58, 24, 15, 19.4535],
  [50, 2.5, 0, 50, 3.1736, 0.5854, 1],
  [50, 2.5, 0, 50, 3.2972, 0, 1],
  [50, 2.5, 0, 50, 1.8634, 0.5757, 1],
  [50, 2.5, 0, 50, 3.2592, 0.335, 1],
  [60.2574, -34.0099, 36.2677, 60.4626, -34.1751, 39.4387, 1.2644],
  [63.0109, -31.0961, -5.8663, 62.8187, -29.7946, -4.0864, 1.263],
  [61.2901, 3.7196, -5.3901, 61.4292, 2.248, -4.962, 1.8731],
  [35.0831, -44.1164, 3.7933, 35.0232, -40.0716, 1.5901, 1.8645],
  [22.7233, 20.0904, -46.694, 23.0331, 14.973, -42.5619, 2.0373],
  [36.4612, 47.858, 18.3852, 36.2715, 50.5065, 21.2231, 1.4146],
  [90.8027, -2.0831, 1.441, 91.1528, -1.6435, 0.0447, 1.4441],
  [90.9257, -0.5406, -0.9208, 88.6381, -0.8985, -0.7239, 1.5381],
  [6.7747, -0.2908, -2.4247, 5.8714, -0.0985, -2.2286, 0.6377],
  [2.0776, 0.0795, -1.135, 0.9033, -0.0636, -0.5514, 0.9082],
];

describe('ciede2000 (Sharma, Wu, Dalal 2005 test data)', () => {
  it('has all 34 pairs', () => expect(SHARMA).toHaveLength(34));
  it.each(SHARMA.map((row, i) => [i + 1, row] as const))('pair %i matches to 1e-4, in both directions', (_n, [L1, a1, b1, L2, a2, b2, expected]) => {
    const one: Lab = { L: L1, a: a1, b: b1 };
    const two: Lab = { L: L2, a: a2, b: b2 };
    expect(ciede2000(one, two)).toBeCloseTo(expected, 4);
    expect(ciede2000(two, one)).toBeCloseTo(expected, 4);
  });
});

describe('hexToLab and deltaE2000 edges', () => {
  it('white, black and the grey axis', () => {
    const white = hexToLab('#ffffff');
    expect(white.L).toBeCloseTo(100, 2);
    expect(Math.abs(white.a)).toBeLessThan(0.01);
    expect(Math.abs(white.b)).toBeLessThan(0.01);
    expect(hexToLab('#000000').L).toBeCloseTo(0, 6);
    for (const grey of ['#202020', '#808080', '#d0d0d0'] as const) {
      const lab = hexToLab(grey);
      expect(Math.abs(lab.a)).toBeLessThan(0.02);
      expect(Math.abs(lab.b)).toBeLessThan(0.02);
    }
    expect(hexToLab('#808080').L).toBeCloseTo(53.585, 2);
  });
  it('is zero for identical colours, symmetric and large for black versus white', () => {
    expect(deltaE2000('#336699', '#336699')).toBe(0);
    expect(deltaE2000('#336699', '#996633')).toBeCloseTo(deltaE2000('#996633', '#336699'), 10);
    expect(deltaE2000('#000000', '#ffffff')).toBeCloseTo(100, 0);
  });
  it('grey axis distance grows with lightness difference', () => {
    expect(deltaE2000('#808080', '#838383')).toBeLessThan(deltaE2000('#808080', '#888888'));
  });
});

const paint = (productId: string, paintHex: string, extra: Partial<PaintCandidate> = {}): PaintCandidate => ({
  productId,
  paintHex: paintHex as ColorHex,
  priceUnit: 'LITRE',
  targets: ['WALL', 'CEILING'],
  ...extra,
});

describe('nearestPaintProduct', () => {
  it('empty catalogue gives null', () => expect(nearestPaintProduct('#336699', 'WALL', [])).toBeNull());
  it('none within 12 gives null', () => expect(nearestPaintProduct('#336699', 'WALL', [paint('a', '#cc3333')])).toBeNull());
  it('picks the nearest and reports tier EXACT, CLOSE and FAR', () => {
    const exact = nearestPaintProduct('#336699', 'WALL', [paint('far', '#cc3333'), paint('hit', '#336699')]);
    expect(exact).toMatchObject({ productId: 'hit', deltaE: 0, tier: 'EXACT', paintHex: '#336699' });
    const close = nearestPaintProduct('#336699', 'WALL', [paint('a', '#3a6a9c')]);
    expect(close?.tier).toBe('CLOSE');
    expect(close!.deltaE).toBeGreaterThan(1);
    expect(close!.deltaE).toBeLessThanOrEqual(5);
    const far = nearestPaintProduct('#336699', 'WALL', [paint('a', '#4a72a8')]);
    expect(far?.tier).toBe('FAR');
    expect(far!.deltaE).toBeGreaterThan(5);
    expect(far!.deltaE).toBeLessThanOrEqual(12);
  });
  it('breaks a tie by productId ascending, whatever the input order', () => {
    const a = paint('b-2', '#336699');
    const b = paint('a-1', '#336699');
    expect(nearestPaintProduct('#336699', 'WALL', [a, b])?.productId).toBe('a-1');
    expect(nearestPaintProduct('#336699', 'WALL', [b, a])?.productId).toBe('a-1');
  });
  it('keeps only LITRE paints that declare the surface', () => {
    const tile = paint('tile', '#336699', { priceUnit: 'M2' });
    const wallOnly = paint('wall-only', '#336699', { targets: ['WALL'] });
    expect(nearestPaintProduct('#336699', 'WALL', [tile])).toBeNull();
    expect(nearestPaintProduct('#336699', 'FLOOR', [wallOnly, tile])).toBeNull();
    expect(nearestPaintProduct('#336699', 'WALL', [tile, wallOnly])?.productId).toBe('wall-only');
    expect(nearestPaintProduct('#336699', 'FLOOR', [paint('floor', '#336699', { targets: ['FLOOR'] })])?.productId).toBe('floor');
  });
  it('carries the variant and honours a tighter maxDeltaE', () => {
    expect(nearestPaintProduct('#336699', 'WALL', [paint('a', '#3a6a9c', { variantId: 'v1' })])?.variantId).toBe('v1');
    expect(nearestPaintProduct('#336699', 'WALL', [paint('a', '#3a6a9c')], { maxDeltaE: 0.5 })).toBeNull();
  });
  it('does not mutate the catalogue and is deterministic', () => {
    const catalog = Object.freeze([Object.freeze(paint('a', '#3a6a9c'))]);
    expect(nearestPaintProduct('#336699', 'WALL', catalog)).toEqual(nearestPaintProduct('#336699', 'WALL', catalog));
  });
});
