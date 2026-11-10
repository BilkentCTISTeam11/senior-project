import { describe, expect, it } from 'vitest';
import { formatTyped, parseTyped, resolveTyped, roundToStep } from './typedValue';

describe('parseTyped', () => {
  it.each([['12,5', 12.5], ['12.5', 12.5], [' 90 ', 90], ['+7', 7], ['-3', -3], ['.5', 0.5], [',5', 0.5], ['7.', 7], ['0', 0]])('reads %j as %p', (text, value) => {
    expect(parseTyped(text)).toBe(value);
  });
  it.each([[''], ['   '], ['abc'], ['1,2,3'], ['1.2.3'], ['1.234,5'], ['1e3'], ['Infinity'], ['NaN'], ['12 cm'], ['-'], [',']])('rejects %j', (text) => {
    expect(parseTyped(text)).toBeNull();
  });
});

describe('roundToStep', () => {
  it('rounds to the step without float noise', () => {
    expect(roundToStep(17.3, 0.5)).toBe(17.5);
    expect(roundToStep(92, 5)).toBe(90);
    expect(roundToStep(0.3, 0.1)).toBe(0.3);
    expect(roundToStep(18.2, 1)).toBe(18);
    expect(roundToStep(100, 90)).toBe(90);
    expect(roundToStep(7, 0)).toBe(7);
  });
});

describe('resolveTyped', () => {
  const width = { min: 50, max: 300, step: 5 };
  it('rounds to the step and keeps a value inside the range without a limit', () => {
    expect(resolveTyped('95,5', width)).toEqual({ ok: true, value: 95 });
    expect(resolveTyped('92', width)).toEqual({ ok: true, value: 90 });
    expect(resolveTyped('50', width)).toEqual({ ok: true, value: 50 });
  });
  it('clamps to the limits and says which one applied', () => {
    expect(resolveTyped('20', width)).toEqual({ ok: true, value: 50, limit: 'min' });
    expect(resolveTyped('-4', width)).toEqual({ ok: true, value: 50, limit: 'min' });
    expect(resolveTyped('400', width)).toEqual({ ok: true, value: 300, limit: 'max' });
  });
  it('rounds before the clamp: a value that rounds onto the limit is not clamped', () => {
    expect(resolveTyped('51', width)).toEqual({ ok: true, value: 50 });
    expect(resolveTyped('48', width)).toEqual({ ok: true, value: 50 });
  });
  it('an empty or unparsable entry is not applied', () => {
    expect(resolveTyped('', width)).toEqual({ ok: false });
    expect(resolveTyped('abc', width)).toEqual({ ok: false });
  });
});

describe('formatTyped', () => {
  it('uses the language separator and drops noise', () => {
    expect(formatTyped(90.00000000000001, true)).toBe('90');
    expect(formatTyped(17.5, true)).toBe('17,5');
    expect(formatTyped(17.5, false)).toBe('17.5');
  });
});
