import { describe, expect, it } from 'vitest';
import { familyOf, isAutoPopulation, type AutoPopulationFields } from './room-match-population';

const row = (over: Partial<AutoPopulationFields> = {}): AutoPopulationFields => ({ matcherVersion: 'v1', rank: 1, basis: 'photo', appearanceScored: true, fits: true, approximate: false, tier: 'CHOOSE', matchOnly: false, score: 0.8, ...over });

describe('familyOf', () => {
  it('is the first dotted segment, lower-cased; odd input is unknown', () => {
    expect(familyOf('seating.chair')).toBe('seating');
    expect(familyOf('Tables.Side')).toBe('tables');
    expect(familyOf('')).toBe('unknown');
    expect(familyOf('../x')).toBe('unknown');
  });
});

describe('isAutoPopulation', () => {
  it('accepts exactly what AUTO could place', () => {
    expect(isAutoPopulation(row(), 'v1')).toBe(true);
    expect(isAutoPopulation(row({ tier: 'AUTO' }), 'v1')).toBe(true);
  });
  it.each([
    ['another version', { matcherVersion: 'v0' }], ['rank 2', { rank: 2 }], ['size basis', { basis: 'size' }], ['no own appearance', { appearanceScored: false }], ['does not fit', { fits: false }],
    ['approximate', { approximate: true }], ['GENERIC tier', { tier: 'GENERIC' }], ['match-only', { matchOnly: true }], ['NaN score', { score: Number.NaN }],
  ])('refuses %s', (_name, over) => {
    expect(isAutoPopulation(row(over as Partial<AutoPopulationFields>), 'v1')).toBe(false);
  });
});
