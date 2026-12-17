import { describe, expect, it } from 'vitest';
import { AI_CAPTURE_IMAGE_DATA_CHARS } from '../ai/ai.types';
import { PHOTO_MODEL_CALL_LIMITS } from './call-limits';
import { CALL_MAX_IMAGE_DATA_CHARS, CALL_MAX_IMAGES, CALL_OTHER_IMAGES_MAX, pickCallImages, type CallImageTask, type CallPhoto } from './image-budget';

const SLOTS = ['FRONT', 'DIAGONAL_LEFT', 'DIAGONAL_RIGHT', 'SIDE', 'BACK', 'CLOSEUP'];
const photos = (count: number, bytes: number, slot = (index: number) => SLOTS[index % SLOTS.length]!): CallPhoto[] =>
  Array.from({ length: count }, (_unused, index) => ({ index, slot: slot(index), bytes }));

describe('pickCallImages (OC-10a D9, review M9)', () => {
  it('has a row for every paid task and reads the client\'s own limits', () => {
    expect(Object.keys(CALL_OTHER_IMAGES_MAX).sort()).toEqual(Object.keys(PHOTO_MODEL_CALL_LIMITS).sort());
    expect(CALL_MAX_IMAGE_DATA_CHARS).toBe(AI_CAPTURE_IMAGE_DATA_CHARS);
    expect(CALL_MAX_IMAGES).toBe(20);
  });

  it('at the maximum of every task: never more than 20 images, photos first and whole', () => {
    for (const task of Object.keys(CALL_OTHER_IMAGES_MAX) as CallImageTask[]) {
      // More than a set can hold and more other images than any task has: the largest request that can be asked for.
      const pick = pickCallImages({ task, photos: photos(30, 200_000), otherBytes: Array.from({ length: 30 }, () => 100_000) });
      expect(pick.photos).toEqual(Array.from({ length: 12 }, (_unused, index) => index));
      expect(pick.others).toBe(CALL_OTHER_IMAGES_MAX[task]);
      expect(pick.images).toBe(12 + CALL_OTHER_IMAGES_MAX[task]);
      expect(pick.images).toBeLessThanOrEqual(CALL_MAX_IMAGES);
      expect(pick.fits).toBe(true);
    }
    // D9's table: 12, 18 and 15.
    const most = (task: CallImageTask) => pickCallImages({ task, photos: photos(12, 1), otherBytes: Array.from({ length: 9 }, () => 1) }).images;
    expect([most('draft'), most('repair'), most('fix'), most('revise'), most('frame'), most('frameFix')]).toEqual([12, 12, 12, 18, 15, 15]);
  });

  it('a draft, its repair and the fix carry photos only', () => {
    for (const task of ['draft', 'repair', 'fix'] as const) expect(pickCallImages({ task, photos: photos(5, 1000), otherBytes: [1, 2, 3] })).toMatchObject({ others: 0, images: 5 });
  });

  it('over 12 MiB: unreferred close-ups go first, last first; a photo keeps its number', () => {
    // 12 photos of 1 MB are 12 x 1 333 336 base64 characters: nine fit under 12 MiB, ten do not.
    const set = photos(12, 1_000_000, (index) => (index >= 6 ? 'CLOSEUP' : SLOTS[index]!));
    const pick = pickCallImages({ task: 'draft', photos: set });
    expect(pick.fits).toBe(true);
    expect(pick.dropped).toEqual([9, 10, 11]);
    expect(pick.photos).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(pick.dataChars).toBeLessThanOrEqual(CALL_MAX_IMAGE_DATA_CHARS);
    // A close-up a correction point marks stays; the next unreferred one goes instead.
    expect(pickCallImages({ task: 'revise', photos: set, referredPhotos: [11, 10] }).dropped).toEqual([7, 8, 9]);
  });

  it('when dropping close-ups is not enough it says so, and keeps every other photo: the caller picks again at 1024 px', () => {
    const set = photos(12, 1_400_000, (index) => (index === 11 ? 'CLOSEUP' : 'SIDE'));
    const large = pickCallImages({ task: 'draft', photos: set });
    expect(large).toMatchObject({ fits: false, dropped: [11] });
    expect(large.photos).toHaveLength(11);
    // The same set at the smaller edge: every photo is back, and it fits.
    const small = pickCallImages({ task: 'draft', photos: set.map((photo) => ({ ...photo, bytes: 600_000 })) });
    expect(small).toMatchObject({ fits: true, dropped: [] });
    expect(small.photos).toHaveLength(12);
  });

  it('is a pure function of its input: the same sizes give the same pick', () => {
    const input = { task: 'revise' as const, photos: photos(12, 900_000), otherBytes: [300_000, 200_000] };
    expect(pickCallImages(input)).toEqual(pickCallImages(structuredClone(input)));
  });
});
