import { describe, expect, it } from 'vitest';
import { isRecessDepthInRange, parseMetres } from './parseMetres';

describe('parseMetres', () => {
  it.each([['0.2', 0.2], ['0,2', 0.2], ['1', 1], ['1,50', 1.5], [' 0.35 ', 0.35], ['0', 0], ['00.5', 0.5]])('reads %j as %s', (text, value) => {
    expect(parseMetres(text)).toBe(value);
  });
  it.each(['', ' ', '0x1', '0X1F', '1e-1', '1E2', '1_0', '-0.2', '+0.2', '.5', '5.', '1.5.1', '1,5,2', '1 5', 'abc', 'Infinity', 'NaN', '٣'])('rejects %j', (text) => {
    expect(parseMetres(text)).toBeNaN();
  });
});

describe('isRecessDepthInRange', () => {
  it('admits 0.005..1.5 and nothing else', () => {
    for (const v of [0.005, 0.2, 1.5]) expect(isRecessDepthInRange(v)).toBe(true);
    for (const v of [0, 0.004, 1.5000001, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(isRecessDepthInRange(v)).toBe(false);
  });
});
