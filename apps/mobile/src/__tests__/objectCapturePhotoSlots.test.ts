import {
  canUploadPhotos, choosePhotoSlot, diagonalSlot, initialPhotoChoices, photoSlotHints, photoSlotsField, photoUploadState, selectedPhotos,
  type PhotoChoice, type PhotoStill,
} from '../objectCapture/photoSlots';

// OC-15 P2 §5 with §14 B1 and item 10: preselection, slot hints and the "Yükle" rule.

const FLOOR = 100;
let next = 0;
const still = (over: Partial<PhotoStill>): PhotoStill => {
  const index = over.index ?? next++;
  return { index, uri: `file:///c/${String(index).padStart(3, '0')}.jpg`, target: 'manual', sharpness: 200, turns: 1, role: 'view', ...over };
};
const slotOf = (choices: PhotoChoice[], index: number) => choices.find((choice) => choice.index === index)?.slot;

beforeEach(() => { next = 0; });

describe('slot hints', () => {
  it('maps faces and targets in the spec order', () => {
    const hints = photoSlotHints([
      still({ index: 0, face: 'front' }),
      still({ index: 1, face: 'left' }),
      still({ index: 2, face: 'right' }),
      still({ index: 3, face: 'back' }),
      still({ index: 4, face: 'top' }),
      still({ index: 5, target: 'three_quarter', azimuth: 45 }),
      still({ index: 6, target: 'three_quarter', azimuth: -45 }),
      still({ index: 7, target: 'three_quarter' }),
      still({ index: 8, target: 'closeup_joint', role: 'closeup' }),
      still({ index: 9, face: 'unknown' }),
      still({ index: 10, face: 'bottom' }),
      still({ index: 11 }),
      still({ index: 12, face: 'front', target: 'three_quarter', azimuth: 30 }),
    ]);
    expect([...hints.values()]).toEqual([
      'FRONT', 'SIDE', 'CLOSEUP', 'BACK', 'CLOSEUP', 'DIAGONAL_RIGHT', 'DIAGONAL_LEFT', 'DIAGONAL_LEFT', 'CLOSEUP', null, null, null, 'FRONT',
    ]);
  });

  it('diagonal side from the azimuth sign (+90 is the viewer\'s right), else left', () => {
    expect(diagonalSlot(10)).toBe('DIAGONAL_RIGHT');
    expect(diagonalSlot(-10)).toBe('DIAGONAL_LEFT');
    expect(diagonalSlot(0)).toBe('DIAGONAL_LEFT');
    expect(diagonalSlot(null)).toBe('DIAGONAL_LEFT');
    expect(diagonalSlot(undefined)).toBe('DIAGONAL_LEFT');
    expect(diagonalSlot(Number.NaN)).toBe('DIAGONAL_LEFT');
  });
});

describe('preselection', () => {
  it('takes the sharpest per known face, then three-quarters, then the sharpest rest; blurred stills never', () => {
    const stills = [
      still({ index: 0, face: 'front', sharpness: 150 }),
      still({ index: 1, face: 'front', sharpness: 300 }),
      still({ index: 2, face: 'left', sharpness: 250 }),
      still({ index: 3, face: 'right', sharpness: 260 }),
      still({ index: 4, target: 'three_quarter', azimuth: -40, sharpness: 120 }),
      still({ index: 5, face: 'back', sharpness: 50 }),
    ];
    const choices = initialPhotoChoices(stills, FLOOR);
    expect(choices.map((choice) => choice.index)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(slotOf(choices, 1)).toBe('FRONT');
    expect(slotOf(choices, 0)).toBe('FRONT'); // a repeat in the "rest" pass: allowed
    expect(slotOf(choices, 2)).toBe('SIDE');
    expect(slotOf(choices, 3)).toBe('CLOSEUP'); // the second side
    expect(slotOf(choices, 4)).toBe('DIAGONAL_LEFT');
    expect(slotOf(choices, 5)).toBeNull(); // under the floor
    expect(canUploadPhotos(choices)).toBe(true);
  });

  it('no face known (usual on live): nothing selected, Yükle disabled (B1)', () => {
    const choices = initialPhotoChoices(Array.from({ length: 20 }, () => still({ face: 'unknown' })), FLOOR);
    expect(selectedPhotos(choices)).toEqual([]);
    expect(photoUploadState(choices)).toEqual({ count: 0, missing: [['FRONT'], ['DIAGONAL_LEFT', 'DIAGONAL_RIGHT'], ['SIDE']], canUpload: false });
  });

  it('caps the selection at 12', () => {
    const stills = Array.from({ length: 20 }, (_unused, index) => still({ index, face: 'front', sharpness: 200 + index }));
    const choices = initialPhotoChoices(stills, FLOOR);
    expect(selectedPhotos(choices)).toHaveLength(12);
    // The 12 sharpest.
    expect(selectedPhotos(choices).map((photo) => photo.index)).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  });

  it('a still without a hint never takes a place of the 12', () => {
    const stills = [
      ...Array.from({ length: 15 }, (_unused, index) => still({ index, sharpness: 900 })),
      still({ index: 20, face: 'front', sharpness: 150 }),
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
    expect(photoSlotsField(Array.from({ length: 12 }, () => ({ slot: 'DIAGONAL_RIGHT' as const }))).length).toBeLessThan(256);
  });
});
