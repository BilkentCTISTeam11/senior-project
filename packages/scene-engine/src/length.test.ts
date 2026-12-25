import { describe, expect, it } from 'vitest';
import { formatLength, MAX_LENGTH_M, mmOf, parseLength, roundToMm, type LengthUnit } from './length';

/** docs/tasks/pro/PRO-V2-14-mm-input.md section 5. */
const metres = (text: string, unit: LengthUnit) => {
  const r = parseLength(text, unit);
  return r.ok ? r.metres : r.reason;
};

describe('mmOf, roundToMm', () => {
  it('gives the same number for the same millimetre, without a float remainder', () => {
    expect(roundToMm(3.8499999999999996)).toBe(3.85);
    expect(roundToMm(1.2 + 2.65)).toBe(3.85);
    expect(mmOf(3.8554)).toBe(3855);
    expect(Object.is(mmOf(-0.0001), 0)).toBe(true);
    expect(Object.is(roundToMm(-0.0001), 0)).toBe(true);
    for (let mm = 0; mm <= 30_000; mm++) if (mmOf(mm / 1000) !== mm || roundToMm(mm / 1000) !== mm / 1000) throw new Error(String(mm));
  });
});

describe('parseLength', () => {
  it.each<[string, LengthUnit, number]>([
    ['3850', 'mm', 3.85],
    [' 3850 ', 'mm', 3.85],
    ['0', 'mm', 0],
    ['0385', 'cm', 3.85],
    ['385', 'cm', 3.85],
    ['385.5', 'cm', 3.855],
    ['385,5', 'cm', 3.855],
    ['385,', 'cm', 3.85], // half typed
    // A unit behind the number counts, not the unit of the field.
    ['385 cm', 'mm', 3.85],
    ['385,5cm', 'mm', 3.855],
    ['3,85 m', 'mm', 3.85],
    ['3.850 m', 'mm', 3.85],
    ['3.850 M', 'cm', 3.85],
    ['3850 mm', 'cm', 3.85],
    ['4m', 'cm', 4],
  ])('%j in a %s field is %d m', (text, unit, expected) => {
    expect(metres(text, unit)).toBe(expected);
  });

  it.each<[string, LengthUnit, string]>([
    ['', 'mm', 'EMPTY'],
    ['  ', 'cm', 'EMPTY'],
    // The point separates thousands in Turkish: never guessed.
    ['3.850', 'mm', 'SEPARATOR_IN_MM'],
    ['3,850', 'mm', 'SEPARATOR_IN_MM'],
    ['3850.0', 'mm', 'SEPARATOR_IN_MM'],
    ['3.850 mm', 'cm', 'SEPARATOR_IN_MM'],
    ['1.234.567', 'mm', 'SEPARATOR_IN_MM'],
    // Finer than a millimetre: refused, not rounded.
    ['385.55', 'cm', 'TOO_PRECISE'],
    ['385,50', 'cm', 'TOO_PRECISE'],
    ['3.850', 'cm', 'TOO_PRECISE'],
    ['3,8505 m', 'mm', 'TOO_PRECISE'],
    ['3.850,5', 'cm', 'NOT_A_NUMBER'],
    ['-3850', 'mm', 'NOT_A_NUMBER'],
    ['+3850', 'mm', 'NOT_A_NUMBER'],
    ['3e3', 'mm', 'NOT_A_NUMBER'],
    ['0x10', 'mm', 'NOT_A_NUMBER'],
    ['Infinity', 'mm', 'NOT_A_NUMBER'],
    ['.5', 'cm', 'NOT_A_NUMBER'],
    [',', 'mm', 'NOT_A_NUMBER'],
    ['cm', 'cm', 'NOT_A_NUMBER'],
    ['38 50', 'mm', 'NOT_A_NUMBER'],
    ['12 inch', 'mm', 'NOT_A_NUMBER'],
    ['٣٨٥٠', 'mm', 'NOT_A_NUMBER'],
    ['1000001', 'mm', 'TOO_LARGE'],
    ['100000,1', 'cm', 'TOO_LARGE'],
    ['1000,001 m', 'mm', 'TOO_LARGE'],
    ['9007199254740991', 'mm', 'TOO_LARGE'],
    ['9'.repeat(400), 'mm', 'TOO_LARGE'],
  ])('%j in a %s field is refused: %s', (text, unit, reason) => {
    expect(metres(text, unit)).toBe(reason);
  });

  it('takes up to 1000 m, as wide as a room may be', () => {
    for (const [text, unit] of [['1000000', 'mm'], ['100000', 'cm'], ['1000 m', 'mm']] as const) expect(metres(text, unit)).toBe(MAX_LENGTH_M);
  });

  it('answers a very long text at once', () => {
    const start = performance.now();
    expect(metres(`${'1'.repeat(200_000)} x`, 'cm')).toBe('NOT_A_NUMBER');
    expect(metres(`${' '.repeat(200_000)}x`, 'cm')).toBe('NOT_A_NUMBER');
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe('formatLength', () => {
  it.each<[number, LengthUnit, string, string]>([
    [3.85, 'mm', 'tr', '3850'],
    [3.8554, 'mm', 'en', '3855'],
    [12, 'mm', 'tr', '12000'],
    [3.85, 'cm', 'tr', '385'],
    [3.855, 'cm', 'tr', '385,5'],
    [3.855, 'cm', 'tr-TR', '385,5'],
    [3.855, 'cm', 'en', '385.5'],
    [0, 'cm', 'en', '0'],
    [-0.0001, 'cm', 'en', '0'],
    [-0.055, 'cm', 'en', '-5.5'], // a place can be left of the corner
  ])('%d m in %s, %s: %s', (value, unit, locale, text) => {
    expect(formatLength(value, unit, locale)).toBe(text);
  });

  it('is read back as the same millimetre, in both units and languages', () => {
    for (let i = 0; i <= 31_000; i++) {
      const value = i * 0.000977;
      for (const unit of ['mm', 'cm'] as const)
        for (const locale of ['tr', 'en']) if (metres(formatLength(value, unit, locale), unit) !== roundToMm(value)) throw new Error(`${value} ${unit} ${locale}`);
    }
  });
});
