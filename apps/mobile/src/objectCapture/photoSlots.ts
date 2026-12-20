import { CAPTURE_PHOTO_SLOTS, missingPhotoSlots, type CapturePhotoSlot } from '@keyif/scene-schema';

/**
 * OC-15 P2 §5 with §14 B1 and item 10 (docs/tasks/capture/OC-15-p2-capture-to-model-spec.md): the review grid's choice of
 * stills and their views, pure. Every uploaded photo needs one known slot (the server answers 400 PHOTO_SLOTS_INVALID
 * otherwise), so a tile is selected exactly when it has a slot: "Kullanma" is `slot: null`.
 *
 * Preselection: stills at or above the sharpness floor; the sharpest of each known face (front, left, right, back, top), then
 * the `three_quarter` stills, then the sharpest rest; each gets its hint in that order, a still without a hint is not
 * selected, at most 12 are. Hints (only hints; the vendor changes them):
 * - face front → FRONT;
 * - target three_quarter → DIAGONAL_RIGHT when the still's azimuth is positive (+90 is the right of a person standing in
 *   front of the product, facing it: coverage.ts), else DIAGONAL_LEFT (the opening asks −45);
 * - the first left or right face → SIDE; a second side → CLOSEUP;
 * - back → BACK; top and close-ups → CLOSEUP;
 * - anything else (no face, `unknown`, `bottom`, a plain view) → no hint.
 * The shape of a still is local on purpose: the screen adapts the native listing to it.
 */
export type PhotoStill = {
  index: number;
  uri: string;
  /** The manifest's label (`manifestWithLabels`); absent or `unknown` when nobody knows. */
  face?: string;
  target: string;
  sharpness: number;
  /** Quarter turns to make the still upright (the grid rotates its thumbnail by these). */
  turns: number;
  /** Degrees in the product frame; absent or null when unknown. */
  azimuth?: number | null;
  role?: string;
};
export type PhotoChoice = { index: number; slot: CapturePhotoSlot | null };

export const PHOTO_UPLOAD_MIN = 3;
export const PHOTO_UPLOAD_MAX = 12;
/**
 * OC-28: the first index of a photo picked from the library. Native still indices stay below 40
 * (`PRODUCT_CAPTURE_MAX_FRAMES`), so a library tile never collides with a still and is sent after the stills.
 */
export const LIBRARY_INDEX_BASE = 1000;
export const isLibraryIndex = (index: number): boolean => index >= LIBRARY_INDEX_BASE;

const KNOWN_FACES = ['front', 'left', 'right', 'back', 'top'] as const;
const CLOSEUP_TARGETS: readonly string[] = ['closeup_joint', 'closeup_foot', 'closeup_detail'];

const isCloseUp = (still: PhotoStill) => still.role === 'closeup' || CLOSEUP_TARGETS.includes(still.target);
const bySharpness = (a: PhotoStill, b: PhotoStill) => b.sharpness - a.sharpness || a.index - b.index;

/** The diagonal a three-quarter still shows, from its azimuth's sign. */
export function diagonalSlot(azimuth: number | null | undefined): CapturePhotoSlot {
  return typeof azimuth === 'number' && Number.isFinite(azimuth) && azimuth > 0 ? 'DIAGONAL_RIGHT' : 'DIAGONAL_LEFT';
}

/** The stills in preselection order (no cap, no hint yet): faces, then three-quarters, then the sharpest rest. */
function preselectionOrder(stills: readonly PhotoStill[], minSharpness: number): PhotoStill[] {
  const candidates = stills.filter((still) => Number.isFinite(still.sharpness) && still.sharpness >= minSharpness).sort(bySharpness);
  const order: PhotoStill[] = [];
  const taken = new Set<number>();
  const take = (still: PhotoStill | undefined) => { if (still && !taken.has(still.index)) { taken.add(still.index); order.push(still); } };
  for (const face of KNOWN_FACES) take(candidates.find((still) => still.face === face));
  for (const still of candidates) if (still.target === 'three_quarter') take(still);
  for (const still of candidates) take(still);
  return order;
}

/** The hints of stills taken in this order ("first of left/right" depends on it). */
export function photoSlotHints(ordered: readonly PhotoStill[]): Map<number, CapturePhotoSlot | null> {
  const hints = new Map<number, CapturePhotoSlot | null>();
  let side = false;
  for (const still of ordered) {
    let slot: CapturePhotoSlot | null = null;
    if (still.face === 'front') slot = 'FRONT';
    else if (still.target === 'three_quarter') slot = diagonalSlot(still.azimuth);
    else if (still.face === 'left' || still.face === 'right') { slot = side ? 'CLOSEUP' : 'SIDE'; side = true; }
    else if (still.face === 'back') slot = 'BACK';
    else if (still.face === 'top' || isCloseUp(still)) slot = 'CLOSEUP';
    hints.set(still.index, slot);
  }
  return hints;
}

/**
 * The grid's first state: one choice per still, in the stills' order; at most 12 carry a slot (selected), every other is
 * "Kullanma". `minSharpness` is the counting floor the screen passes (guidance.ts MIN_SHARPNESS).
 */
export function initialPhotoChoices(stills: readonly PhotoStill[], minSharpness: number): PhotoChoice[] {
  const hints = photoSlotHints(preselectionOrder(stills, minSharpness));
  const chosen = new Set<number>();
  for (const [index, slot] of hints) {
    if (chosen.size >= PHOTO_UPLOAD_MAX) break;
    if (slot) chosen.add(index);
  }
  return stills.map((still) => ({ index: still.index, slot: chosen.has(still.index) ? hints.get(still.index) ?? null : null }));
}

/** The vendor picked a chip for a tile: a slot selects it, null ("Kullanma") unselects it. Unknown slots read as null. */
export function choosePhotoSlot(choices: readonly PhotoChoice[], index: number, slot: CapturePhotoSlot | null): PhotoChoice[] {
  const known = slot !== null && (CAPTURE_PHOTO_SLOTS as readonly string[]).includes(slot) ? slot : null;
  return choices.map((choice) => (choice.index === index ? { index, slot: known } : choice));
}

/** The selected photos in upload order (by still index), each with its slot. */
export function selectedPhotos(choices: readonly PhotoChoice[]): { index: number; slot: CapturePhotoSlot }[] {
  return choices.flatMap((choice) => (choice.slot ? [{ index: choice.index, slot: choice.slot }] : [])).sort((a, b) => a.index - b.index);
}

export type PhotoUploadState = { count: number; missing: CapturePhotoSlot[][]; canUpload: boolean };

/** What one upload needs: `min`..`max` selected photos and, with `views`, every required group. */
export type PhotoUploadRules = { min: number; max: number; views: boolean };
/** A new or replacing set (the photo-set POST): 3–12 photos with every required view. */
export const SET_UPLOAD_RULES: PhotoUploadRules = { min: PHOTO_UPLOAD_MIN, max: PHOTO_UPLOAD_MAX, views: true };
/** OC-28 §8.3: an append to a set of `stored` photos (`…/photos`): 1 to 12 − stored, the set already has the views. */
export const appendUploadRules = (stored: number): PhotoUploadRules => ({ min: 1, max: Math.max(0, PHOTO_UPLOAD_MAX - stored), views: false });

/** "Yükle" is enabled with 3–12 selected photos (each has a slot by construction) and no required group missing. */
export function photoUploadState(choices: readonly PhotoChoice[], rules: PhotoUploadRules = SET_UPLOAD_RULES): PhotoUploadState {
  const selected = selectedPhotos(choices);
  const missing = rules.views ? missingPhotoSlots(selected.map((photo) => photo.slot)) : [];
  const count = selected.length;
  return { count, missing, canUpload: count >= rules.min && count <= rules.max && missing.length === 0 };
}

export const canUploadPhotos = (choices: readonly PhotoChoice[]): boolean => photoUploadState(choices).canUpload;

/** The multipart `slots` field: the selected slots, comma-separated, in the order the files are sent. */
export function photoSlotsField(photos: readonly { slot: CapturePhotoSlot }[]): string {
  return photos.map((photo) => photo.slot).join(',');
}
