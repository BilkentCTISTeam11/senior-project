import { CAPTURE_PHOTO_SLOTS, type CapturePhotoSlot } from '@keyif/scene-schema';
import { AssetTier } from '../generated/prisma/client';

/**
 * OC-10a (spec D2): what a set of capture evidence is for. The values of the `CaptureEvidencePurpose` enum.
 * - SCAN_FRAMES: photos taken during a scan, kept beside its root asset (OC-05).
 * - PRODUCT_PHOTOS: photos of a product without a scan, one slot each; the photo model is built from them.
 */
export const CAPTURE_EVIDENCE_PURPOSES = ['SCAN_FRAMES', 'PRODUCT_PHOTOS'] as const;
export type CaptureEvidencePurposeName = (typeof CAPTURE_EVIDENCE_PURPOSES)[number];

/**
 * OC-10a part 10: the tier of an asset made by accepting a photo-model version (migration
 * `20261116120000_asset_tier_photo_model`). What the review of part 2a left to part 10:
 *  - approval expires the set the model was BUILT FROM: `expireForApprovedAsset` takes the version's `evidenceId` (the
 *    admin approve finds it through `runOfAcceptedAsset`).
 *  - a repair child of a photo model would have to carry this tier too, or its approval would skip that rule. No such child
 *    can exist: the worker creates repair children only for a root `TIER3_VENDOR_SCAN` (`pipeline.ts` `scanCheckpoint` and
 *    `partialScanChild`, `db.ts` `createRepairChild`), and a worker test pins it for this tier.
 */
export const PHOTO_MODEL_ASSET_TIER = AssetTier.TIER3_PHOTO_MODEL;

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
 * The front photo of a set: the FIRST photo by number whose slot is FRONT (a set may hold several; repeats of a slot are
 * allowed). Photo numbers never move and appending only adds behind, so this stays the same photo for the set's life. Null
 * when no photo is a front view (a stored slot the list no longer knows reads as null).
 */
export function frontPhotoIndex(slots: readonly (CapturePhotoSlot | null)[]): number | null {
  const index = slots.indexOf('FRONT');
  return index < 0 ? null : index;
}

/**
 * Review M7: a version records the sha256 of every frame it was built from, in order, and a set is append-only, so a later
 * build may use the set only while it still starts with that list. True when `builtFrom` is a prefix of `current`.
 */
export function startsWithFrames(current: readonly string[], builtFrom: readonly string[]): boolean {
  return builtFrom.length <= current.length && builtFrom.every((sha256, index) => current[index] === sha256);
}
