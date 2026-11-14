import { CAPTURE_PHOTO_SLOTS, type CapturePhotoSlot } from '@keyif/scene-schema';

/**
 * OC-10a (spec D2): what a set of capture evidence is for. The values of the `CaptureEvidencePurpose` enum.
 * - SCAN_FRAMES: photos taken during a scan, kept beside its root asset (OC-05).
 * - PRODUCT_PHOTOS: photos of a product without a scan, one slot each; the photo model is built from them.
 */
export const CAPTURE_EVIDENCE_PURPOSES = ['SCAN_FRAMES', 'PRODUCT_PHOTOS'] as const;
export type CaptureEvidencePurposeName = (typeof CAPTURE_EVIDENCE_PURPOSES)[number];

/**
 * SEAM (part 10): the tier of an asset made by accepting a photo-model version. `AssetTier` gains this value with part 10's
 * migration; until then no row can carry it, and the approve rule keyed on it (`expireForApprovedAsset`) is exercised by
 * tests only. Part 10 replaces this text constant by `AssetTier.TIER3_PHOTO_MODEL` and nothing else changes here.
 */
export const PHOTO_MODEL_ASSET_TIER = 'TIER3_PHOTO_MODEL';

export function isPhotoModelAssetTier(tier: string | null | undefined): boolean {
  return tier === PHOTO_MODEL_ASSET_TIER;
}

const SLOTS: readonly string[] = CAPTURE_PHOTO_SLOTS;
export const isPhotoSlot = (value: unknown): value is CapturePhotoSlot => typeof value === 'string' && SLOTS.includes(value);

/**
 * The `slots` form field of the photo-set routes: the slot of each photo, comma-separated, in the order of the files
 * (`FRONT,DIAGONAL_LEFT,SIDE`). Null unless it names exactly `count` slots of the shared list.
 */
export function parsePhotoSlots(field: unknown, count: number): CapturePhotoSlot[] | null {
  if (typeof field !== 'string') return null;
  const slots = field.split(',').map((slot) => slot.trim());
  return slots.length === count && slots.every(isPhotoSlot) ? slots : null;
}

/** A stored `slots` column as the API reads it: an unknown value (a slot dropped from the list later) becomes null, never an error. */
export function storedPhotoSlots(value: unknown, count: number): (CapturePhotoSlot | null)[] {
  const list = Array.isArray(value) ? value : [];
  return Array.from({ length: count }, (_unused, index) => (isPhotoSlot(list[index]) ? list[index] : null));
}

/**
 * Review M7: a version records the sha256 of every frame it was built from, in order, and a set is append-only, so a later
 * build may use the set only while it still starts with that list. True when `builtFrom` is a prefix of `current`.
 */
export function startsWithFrames(current: readonly string[], builtFrom: readonly string[]): boolean {
  return builtFrom.length <= current.length && builtFrom.every((sha256, index) => current[index] === sha256);
}
