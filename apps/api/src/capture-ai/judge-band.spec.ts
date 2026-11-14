import { CAPTURE_REVIEW_BANDS } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { judgeBand, judgeBandLimitsOf } from './judge-band';

/** OC-08 08b-2, owner decision 2: a three-step band derived in code from the score; off until its limits are set. */
describe('judgeBandLimitsOf', () => {
  it('empty, blank or unset means no band', () => {
    for (const raw of ['', '   ', undefined, null]) expect(judgeBandLimitsOf(raw)).toBeNull();
  });
  it('reads "reshootBelow,goodFrom"', () => {
    expect(judgeBandLimitsOf('45,70')).toEqual({ reshootBelow: 45, goodFrom: 70 });
    expect(judgeBandLimitsOf(' 30 , 100 ')).toEqual({ reshootBelow: 30, goodFrom: 100 });
  });
  it('refuses anything that could not give three bands, or is not two whole numbers', () => {
    for (const raw of ['70,45', '50,50', '0,70', '45,101', '45', '45,70,90', '45;70', '4.5,70', '-1,70', 'a,b', '1e1,70']) expect(judgeBandLimitsOf(raw)).toBe('INVALID');
  });
});

describe('judgeBand', () => {
  const limits = { reshootBelow: 45, goodFrom: 70 };
  it('is null while no limits are set, whatever the score', () => {
    for (const score of [0, 50, 100]) {
      expect(judgeBand(score, null)).toBeNull();
      expect(judgeBand(score, undefined)).toBeNull();
    }
  });
  it('is null without a usable score', () => {
    for (const score of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) expect(judgeBand(score, limits)).toBeNull();
  });
  it('splits 0 to 100 at the two limits: below the first RESHOOT, from the second GOOD', () => {
    expect(judgeBand(0, limits)).toBe('RESHOOT');
    expect(judgeBand(44, limits)).toBe('RESHOOT');
    expect(judgeBand(45, limits)).toBe('NEEDS_WORK');
    expect(judgeBand(69, limits)).toBe('NEEDS_WORK');
    expect(judgeBand(70, limits)).toBe('GOOD');
    expect(judgeBand(100, limits)).toBe('GOOD');
  });
  it('gives every score exactly one of the shared list\'s three bands, never falling as the score rises', () => {
    let last = 0;
    const seen = new Set<string>();
    for (let score = 0; score <= 100; score++) {
      const band = judgeBand(score, limits)!;
      const rank = CAPTURE_REVIEW_BANDS.indexOf(band);
      expect(rank).toBeGreaterThanOrEqual(last);
      last = rank;
      seen.add(band);
    }
    expect([...seen]).toEqual([...CAPTURE_REVIEW_BANDS]);
  });
  it('the instrument\'s cases (OC-08-results.md) land in the order the owner saw them, with example limits', () => {
    // ghosted wardrobe 18-25, sofa with holes 55-60, repaired wardrobe 66-70, nightstand 71-72
    expect([18, 25].map((score) => judgeBand(score, limits))).toEqual(['RESHOOT', 'RESHOOT']);
    expect([55, 60, 66].map((score) => judgeBand(score, limits))).toEqual(['NEEDS_WORK', 'NEEDS_WORK', 'NEEDS_WORK']);
    expect([71, 72].map((score) => judgeBand(score, limits))).toEqual(['GOOD', 'GOOD']);
  });
});
