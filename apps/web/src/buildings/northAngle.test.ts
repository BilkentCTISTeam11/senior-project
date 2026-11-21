import { expect, it } from 'vitest';
import { degToRad, radToDeg } from './footprint';
import { northArrowDirection, northToDegrees, parseNorthDegrees } from './northAngle';

it('shows the stored radians as degrees in [0, 360) with one decimal; null is an empty field', () => {
  expect(northToDegrees(null)).toBe('');
  expect(northToDegrees(0)).toBe('0');
  expect(northToDegrees(degToRad(30))).toBe('30');
  expect(northToDegrees(degToRad(12.34))).toBe('12.3');
  expect(northToDegrees(-Math.PI / 2)).toBe('270'); // a value set elsewhere, below zero
  expect(northToDegrees(2 * Math.PI + degToRad(45))).toBe('45'); // beyond one turn
  expect(northToDegrees(degToRad(359.96))).toBe('0'); // rounds up to 360, which is 0
});

it('parses typed degrees: empty clears, "," and "." decimals, 0 to 359.9 only', () => {
  expect(parseNorthDegrees('')).toEqual({ kind: 'empty' });
  expect(parseNorthDegrees('   ')).toEqual({ kind: 'empty' });
  expect(parseNorthDegrees('45')).toEqual({ kind: 'ok', degrees: 45, radians: degToRad(45) });
  expect(parseNorthDegrees(' 90,5 ')).toEqual({ kind: 'ok', degrees: 90.5, radians: degToRad(90.5) });
  expect(parseNorthDegrees('0')).toMatchObject({ kind: 'ok', radians: 0 });
  expect(parseNorthDegrees('359.9')).toMatchObject({ kind: 'ok', degrees: 359.9 });
  for (const bad of ['360', '359.95', '-1', '-0.1', 'abc', '1e2', '0x10', 'Infinity', '1,2,3']) expect(parseNorthDegrees(bad), bad).toEqual({ kind: 'invalid' });
});

it('converts both ways: degrees to radians for the API and back for the field', () => {
  for (const deg of [0, 0.1, 1, 30, 90, 179.9, 180, 270, 359.9]) {
    const parsed = parseNorthDegrees(String(deg));
    expect(parsed.kind).toBe('ok');
    if (parsed.kind !== 'ok') continue;
    expect(parsed.radians).toBeCloseTo((deg * Math.PI) / 180, 12);
    expect(radToDeg(parsed.radians)).toBeCloseTo(deg, 9);
    expect(northToDegrees(parsed.radians)).toBe(String(deg));
  }
});

it('arrow direction on the plan (x right, z down): 0 degrees is up (-z), 90 counter-clockwise is left (-x)', () => {
  const near = (v: [number, number], x: number, z: number) => { expect(v[0]).toBeCloseTo(x, 9); expect(v[1]).toBeCloseTo(z, 9); };
  near(northArrowDirection(0), 0, -1);
  near(northArrowDirection(Math.PI / 2), -1, 0);
  near(northArrowDirection(Math.PI), 0, 1);
  near(northArrowDirection(-Math.PI / 2), 1, 0);
});
