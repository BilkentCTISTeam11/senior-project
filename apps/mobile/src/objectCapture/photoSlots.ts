import { CAPTURE_PHOTO_SLOTS, missingPhotoSlots, type CapturePhotoSlot } from '@keyif/scene-schema';

/**
 * OC-15 P2 §5 with §14 B1 (docs/tasks/capture/OC-15-p2-capture-to-model-spec.md): the review grid's choice of stills and
 * their views, pure. Every uploaded photo needs one known slot (the server answers 400 PHOTO_SLOTS_INVALID otherwise), so a
 * tile is selected exactly when it has a slot: "Kullanma" is `slot: null`.
 *
 * Preselection (OC-40): the stills at or above the sharpness floor that have a view (views.ts: what the capture or the
 * vendor knows, never a guess); the sharpest of each view first, then the rest by sharpness, at most 12. A still without a
 * view is not selected: the vendor names it. Every view is only a hint; the vendor changes any of them.
 * The shape of a still is local on purpose: the screen adapts the native listing to it.
 */
export type PhotoStill = {
  index: number;
  uri: string;
  /** The view the still shows; null or absent when nobody knows. */
  view?: CapturePhotoSlot | null;
  target: string;
  sharpness: number;
  /** Quarter turns to make the still upright (the grid rotates its thumbnail by these). */
  turns: number;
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

/**
 * The grid's first state: one choice per still, in the stills' order; at most 12 carry a slot (selected), every other is
 * "Kullanma". `minSharpness` is the counting floor the screen passes (guidance.ts `sharpnessFloor`).
 */
export function initialPhotoChoices(stills: readonly PhotoStill[], minSharpness: number): PhotoChoice[] {
  const candidates = stills.filter((still) => still.view && Number.isFinite(still.sharpness) && still.sharpness >= minSharpness)
    .sort((a, b) => b.sharpness - a.sharpness || a.index - b.index);
  const first = candidates.filter((still, i) => candidates.findIndex((other) => other.view === still.view) === i);
  const chosen = new Set([...first, ...candidates.filter((still) => !first.includes(still))].slice(0, PHOTO_UPLOAD_MAX).map((still) => still.index));
  return stills.map((still) => ({ index: still.index, slot: chosen.has(still.index) ? still.view ?? null : null }));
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
