import { describe, expect, it } from 'vitest';
import { deltaE2000, hexToLab, safeHexToLab } from './colour.js';

describe('colour', () => {
  it('converts sRGB to CIELAB like the reference', () => {
    const [l, a, b] = hexToLab('#ffffff');
    expect(l).toBeCloseTo(100, 3);
    expect(Math.abs(a)).toBeLessThan(0.01);
    expect(Math.abs(b)).toBeLessThan(0.01);
    const red = hexToLab('#ff0000');
    expect(red[0]).toBeCloseTo(53.24, 1);
    expect(red[1]).toBeCloseTo(80.09, 1);
    expect(red[2]).toBeCloseTo(67.2, 1);
  });

  // Sharma, Wu, Dalal 2005, table 1: pairs 1, 2, 5, 11, 17 and 20 (the published CIEDE2000 test data).
  it.each([
    [[50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
    [[50, 3.1571, -77.2803], [50, 0, -82.7485], 2.8615],
    [[50, 2.5, 0], [50, 0, -2.5], 4.3065],
    [[50, -1, 2], [50, 0, 0], 2.3669],
    [[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
    [[2.0776, 0.0795, -1.135], [0.9033, -0.0636, -0.5514], 0.9082],
  ] as const)('matches the published CIEDE2000 pair %#', (x, y, expected) => {
    expect(deltaE2000(x, y)).toBeCloseTo(expected, 3);
  });

  it('is zero for equal colours and rejects bad hex', () => {
    expect(deltaE2000(hexToLab('#336699'), hexToLab('#336699'))).toBe(0);
    expect(safeHexToLab('nope')).toBeNull();
    expect(safeHexToLab(undefined)).toBeNull();
  });
});
