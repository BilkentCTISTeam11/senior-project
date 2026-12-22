import { describe, expect, it } from 'vitest';
import { precheckAnswerOf } from './precheck-answer';

/** OC-08c: the lenient reader of a pre-check's answer. It drops; it never guesses. */
const GOOD = {
  route: 'SCAN', complexity: 'MEDIUM', reflective: 'PARTS', blockers: [], frontal: true, frontRatio: 1.2, conditions: ['MORE_LIGHT'], photoSlots: ['FRONT'],
};

describe('precheckAnswerOf', () => {
  it('keeps a valid answer as it is', () => {
    expect(precheckAnswerOf(GOOD, 1)).toEqual(GOOD);
  });

  it('is null without a usable route, and for anything that is not an object', () => {
    for (const json of [null, undefined, 'SCAN', 3, [], [GOOD], { ...GOOD, route: 'VIDEO' }, { ...GOOD, route: undefined }, { ...GOOD, route: 7 }]) {
      expect(precheckAnswerOf(json, 1)).toBeNull();
    }
    expect(precheckAnswerOf({ get route(): string { throw new Error('x'); } }, 1)).toBeNull();
  });

  it('reads enums whatever their case, and leaves an unknown complexity or reflectivity unset instead of assuming one', () => {
    expect(precheckAnswerOf({ ...GOOD, route: ' photo ', complexity: 'simple', reflective: 'main_surface' }, 1)).toMatchObject({ route: 'PHOTO', complexity: 'SIMPLE', reflective: 'MAIN_SURFACE' });
    expect(precheckAnswerOf({ ...GOOD, complexity: 'HUGE', reflective: undefined }, 1)).toMatchObject({ complexity: null, reflective: null });
  });

  it('drops unknown and repeated blockers and conditions, and codes only code may give', () => {
    const read = precheckAnswerOf({
      ...GOOD, blockers: ['CHROME', 'TOO_BIG', 'chrome', 'THIN_PARTS', 7, null],
      conditions: ['MORE_LIGHT', 'USE_PHOTO_ROUTE', 'CHECK_SIZE', 'PHOTO_NOT_FRONTAL', 'MORE_LIGHT', 'CLEAR_SURROUNDINGS'],
    }, 1)!;
    expect(read.blockers).toEqual(['CHROME', 'THIN_PARTS']);
    expect(read.conditions).toEqual(['MORE_LIGHT', 'CLEAR_SURROUNDINGS']);
    expect(precheckAnswerOf({ ...GOOD, blockers: 'CHROME', conditions: { 0: 'MORE_LIGHT' } }, 1)).toMatchObject({ blockers: [], conditions: [] });
  });

  it('looks at no more than 50 entries of a list', () => {
    const blockers = [...Array.from({ length: 50 }, () => 'NOPE'), 'CHROME'];
    expect(precheckAnswerOf({ ...GOOD, blockers }, 1)!.blockers).toEqual([]);
  });

  it('keeps a ratio only beside frontal: true and only within 0.05 to 20', () => {
    expect(precheckAnswerOf({ ...GOOD, frontRatio: 0.4567891 }, 1)!.frontRatio).toBe(0.457);
    expect(precheckAnswerOf({ ...GOOD, frontRatio: '2.5' }, 1)!.frontRatio).toBe(2.5);
    for (const frontRatio of [0, -1, 0.049, 20.5, Number.NaN, Number.POSITIVE_INFINITY, 'wide', null, undefined, {}]) {
      expect(precheckAnswerOf({ ...GOOD, frontRatio }, 1)!.frontRatio).toBeNull();
    }
    // Off axis the depth leaks into the apparent width: a ratio beside frontal false is not a reading.
    expect(precheckAnswerOf({ ...GOOD, frontal: false, frontRatio: 1.2 }, 1)).toMatchObject({ frontal: false, frontRatio: null });
    expect(precheckAnswerOf({ ...GOOD, frontal: 'yes', frontRatio: 1.2 }, 1)).toMatchObject({ frontal: null, frontRatio: null });
    expect(precheckAnswerOf({ ...GOOD, frontal: 'true' }, 1)).toMatchObject({ frontal: true, frontRatio: 1.2 });
  });

  it('keeps a ratio only when the first photo is also sorted as FRONT: the two must agree for it to be a reading', () => {
    for (const photoSlots of [['DIAGONAL_LEFT'], ['OTHER'], ['SIDE', 'FRONT'], [], undefined]) {
      expect(precheckAnswerOf({ ...GOOD, photoSlots }, 2)).toMatchObject({ frontal: true, frontRatio: null });
    }
    expect(precheckAnswerOf({ ...GOOD, photoSlots: ['FRONT', 'SIDE'] }, 2)).toMatchObject({ frontal: true, frontRatio: 1.2 });
  });

  it('gives one slot per photo sent: cut, padded with null, unknown and OTHER as null', () => {
    expect(precheckAnswerOf({ ...GOOD, photoSlots: ['FRONT', 'SIDE', 'BACK'] }, 2)!.photoSlots).toEqual(['FRONT', 'SIDE']);
    expect(precheckAnswerOf({ ...GOOD, photoSlots: ['diagonal_left'] }, 2)!.photoSlots).toEqual(['DIAGONAL_LEFT', null]);
    expect(precheckAnswerOf({ ...GOOD, photoSlots: ['OTHER', 'ABOVE'] }, 2)!.photoSlots).toEqual([null, null]);
    expect(precheckAnswerOf({ ...GOOD, photoSlots: 'FRONT' }, 1)!.photoSlots).toEqual([null]);
    expect(precheckAnswerOf({ ...GOOD, photoSlots: ['FRONT'] }, 0)!.photoSlots).toEqual([]);
  });
});
