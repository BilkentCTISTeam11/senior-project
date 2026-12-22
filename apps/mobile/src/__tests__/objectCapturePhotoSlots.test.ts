import {
  canUploadPhotos, choosePhotoSlot, initialPhotoChoices, photoSlotsField, photoUploadState, selectedPhotos,
  type PhotoChoice, type PhotoStill,
} from '../objectCapture/photoSlots';

// OC-15 P2 §5 with §14 B1 and item 10: preselection, slot hints and the "Yükle" rule.

const FLOOR = 100;
let next = 0;
const still = (over: Partial<PhotoStill>): PhotoStill => {
  const index = over.index ?? next++;
  return { index, uri: `file:///c/${String(index).padStart(3, '0')}.jpg`, target: 'manual', sharpness: 200, turns: 1, ...over };
};
const slotOf = (choices: PhotoChoice[], index: number) => choices.find((choice) => choice.index === index)?.slot;

beforeEach(() => { next = 0; });

describe('preselection', () => {
  it('takes the sharpest of each view first, then the rest; blurred stills and those without a view never', () => {
    const stills = [
      still({ index: 0, view: 'FRONT', sharpness: 150 }), still({ index: 1, view: 'FRONT', sharpness: 300 }), still({ index: 2, view: 'SIDE_LEFT', sharpness: 250 }),
      still({ index: 3, view: 'SIDE_RIGHT', sharpness: 260 }), still({ index: 4, view: 'DIAGONAL_LEFT', sharpness: 120 }), still({ index: 5, view: 'BACK', sharpness: 50 }),
      still({ index: 6, view: null, sharpness: 900 }),
    ];
    const choices = initialPhotoChoices(stills, FLOOR);
    expect(choices.map((choice) => choice.slot)).toEqual(['FRONT', 'FRONT', 'SIDE_LEFT', 'SIDE_RIGHT', 'DIAGONAL_LEFT', null, null]);
    expect(canUploadPhotos(choices)).toBe(true);
    // Twelve sharp fronts do not push out the one side.
    const many = [...Array.from({ length: 14 }, (_u, index) => still({ index, view: 'FRONT', sharpness: 500 })), still({ index: 20, view: 'TOP', sharpness: 110 })];
    expect(slotOf(initialPhotoChoices(many, FLOOR), 20)).toBe('TOP');
  });

  it('no view known: nothing selected, Yükle disabled (B1)', () => {
    const choices = initialPhotoChoices(Array.from({ length: 20 }, () => still({})), FLOOR);
    expect(selectedPhotos(choices)).toEqual([]);
    expect(photoUploadState(choices)).toEqual({ count: 0, missing: [['FRONT'], ['DIAGONAL_LEFT', 'DIAGONAL_RIGHT'], ['SIDE', 'SIDE_LEFT', 'SIDE_RIGHT']], canUpload: false });
  });

  it('caps the selection at 12', () => {
    const stills = Array.from({ length: 20 }, (_unused, index) => still({ index, view: 'FRONT', sharpness: 200 + index }));
    const choices = initialPhotoChoices(stills, FLOOR);
    expect(selectedPhotos(choices)).toHaveLength(12);
    // The 12 sharpest.
    expect(selectedPhotos(choices).map((photo) => photo.index)).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  });

  it('a still without a view never takes a place of the 12', () => {
    const stills = [
      ...Array.from({ length: 15 }, (_unused, index) => still({ index, sharpness: 900 })),
      still({ index: 20, view: 'FRONT', sharpness: 150 }),
    ];
    expect(selectedPhotos(initialPhotoChoices(stills, FLOOR))).toEqual([{ index: 20, slot: 'FRONT' }]);
  });
});

describe('the Yükle rule (B1)', () => {
  const base = (): PhotoChoice[] => [0, 1, 2, 3, 4].map((index) => ({ index, slot: null }));

  it('needs 3–12 selected and every required group', () => {
    let choices = base();
    choices = choosePhotoSlot(choices, 0, 'FRONT');
    choices = choosePhotoSlot(choices, 1, 'SIDE');
    expect(photoUploadState(choices)).toEqual({ count: 2, missing: [['DIAGONAL_LEFT', 'DIAGONAL_RIGHT']], canUpload: false });
    choices = choosePhotoSlot(choices, 2, 'CLOSEUP');
    expect(photoUploadState(choices).canUpload).toBe(false);
    choices = choosePhotoSlot(choices, 3, 'DIAGONAL_RIGHT');
    expect(photoUploadState(choices)).toEqual({ count: 4, missing: [], canUpload: true });
    choices = choosePhotoSlot(choices, 0, null); // Kullanma
    expect(photoUploadState(choices).missing).toEqual([['FRONT']]);
    expect(canUploadPhotos(choices)).toBe(false);
  });

  it('either side of today or the one side of an older set satisfies the server', () => {
    for (const side of ['SIDE', 'SIDE_LEFT', 'SIDE_RIGHT'] as const) {
      expect(canUploadPhotos([{ index: 0, slot: 'FRONT' }, { index: 1, slot: 'DIAGONAL_RIGHT' }, { index: 2, slot: side }])).toBe(true);
    }
    expect(canUploadPhotos([{ index: 0, slot: 'FRONT' }, { index: 1, slot: 'BACK_DIAGONAL_RIGHT' }, { index: 2, slot: 'SIDE_LEFT' }])).toBe(false);
  });

  it('three is enough; repeats are allowed', () => {
    const choices: PhotoChoice[] = [{ index: 0, slot: 'FRONT' }, { index: 1, slot: 'DIAGONAL_LEFT' }, { index: 2, slot: 'SIDE' }, { index: 3, slot: 'FRONT' }];
    expect(canUploadPhotos(choices.slice(0, 3))).toBe(true);
    expect(canUploadPhotos(choices)).toBe(true);
  });

  it('more than 12 selected is refused', () => {
    const choices: PhotoChoice[] = Array.from({ length: 13 }, (_unused, index) => ({ index, slot: index === 0 ? 'FRONT' : index === 1 ? 'SIDE' : 'DIAGONAL_LEFT' }));
    expect(photoUploadState(choices)).toMatchObject({ count: 13, canUpload: false });
    expect(canUploadPhotos(choices.slice(0, 12))).toBe(true);
  });

  it('a selected tile always has a known slot', () => {
    const choices = choosePhotoSlot(base(), 0, 'NOPE' as never);
    expect(choices[0]).toEqual({ index: 0, slot: null });
    expect(selectedPhotos(choices)).toEqual([]);
  });
});

describe('slots field', () => {
  it('in still-index order, matching the file order', () => {
    const photos = selectedPhotos([{ index: 7, slot: 'SIDE' }, { index: 2, slot: 'FRONT' }, { index: 4, slot: null }, { index: 5, slot: 'DIAGONAL_LEFT' }]);
    expect(photos.map((photo) => photo.index)).toEqual([2, 5, 7]);
    expect(photoSlotsField(photos)).toBe('FRONT,DIAGONAL_LEFT,SIDE');
  });

  it('12 of the longest slot fit the server\'s 256-byte field', () => {
    expect(photoSlotsField(Array.from({ length: 12 }, () => ({ slot: 'BACK_DIAGONAL_RIGHT' as const }))).length).toBeLessThan(256);
  });
});
