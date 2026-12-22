import {
  CAPTURE_COMPLEXITIES, CAPTURE_PRECHECK_PHOTO_SLOTS, CAPTURE_PRECHECK_CONDITION_CODES, CAPTURE_REFLECTIVE, CAPTURE_ROUTES, CAPTURE_SCAN_BLOCKERS,
  type CaptureComplexity, type CapturePhotoSlot, type CapturePrecheckConditionCode, type CaptureReflective, type CaptureRoute, type CaptureScanBlocker,
} from '@keyif/scene-schema';

/** OC-08c: what is kept of a pre-check's answer: what the model read from the photos, and nothing derived from it. */
export interface StoredPrecheck {
  /** The model's own route. The proposal a vendor gets is derived (`precheckRoute`). */
  route: CaptureRoute;
  /** Null when the answer had no usable value: nothing is assumed in its place. */
  complexity: CaptureComplexity | null;
  reflective: CaptureReflective | null;
  blockers: CaptureScanBlocker[];
  /** Whether the first photo is a straight view of the front; null when the answer did not say. */
  frontal: boolean | null;
  /**
   * Width over height of the front face, 0.05 to 20; null unless the first photo is frontal and its slot is FRONT (the two
   * must agree for the number to be a reading), or when the value is not usable.
   */
  frontRatio: number | null;
  conditions: CapturePrecheckConditionCode[];
  /** One entry per photo sent, in order: its slot, or null when it fits none or the answer named none. */
  photoSlots: (CapturePhotoSlot | null)[];
}

/** The ratio of a front face that can be real furniture: between 1:20 and 20:1. Anything else is not a reading. */
export const PRECHECK_RATIO_MIN = 0.05;
export const PRECHECK_RATIO_MAX = 20;
/** A hostile answer may hold an array of any length; no more than this many entries of one are looked at. */
const MAX_SCANNED = 50;

function oneOf<T extends string>(list: readonly T[], value: unknown): T | null {
  if (typeof value !== 'string' || value.length > 64) return null;
  const wanted = value.trim().toLowerCase();
  return list.find((item) => item.toLowerCase() === wanted) ?? null;
}

function eachOf<T extends string>(list: readonly T[], value: unknown): T[] {
  const found: T[] = [];
  for (const item of Array.isArray(value) ? value.slice(0, MAX_SCANNED) : []) {
    const known = oneOf(list, item);
    if (known && !found.includes(known)) found.push(known);
  }
  return found;
}

function ratio(value: unknown): number | null {
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
  return Number.isFinite(number) && number >= PRECHECK_RATIO_MIN && number <= PRECHECK_RATIO_MAX ? Math.round(number * 1000) / 1000 : null;
}

const truth = (value: unknown): boolean | null =>
  typeof value === 'boolean' ? value : value === 'true' ? true : value === 'false' ? false : null;

/**
 * Reads a pre-check's answer leniently, as `judgeAnswerOf` does: a strict reader would throw away a paid answer because of
 * one odd value. It never throws. It returns null only when `json` is not an object or has no usable `route` (the one thing a
 * pre-check is asked for); everything else is repaired by dropping, never by guessing:
 *
 *  - an unknown complexity or reflectivity becomes null (nothing is assumed);
 *  - unknown or repeated blockers and conditions are dropped;
 *  - `frontal` that is not a boolean becomes null; a ratio outside 0.05 to 20 becomes null; a ratio is kept only when
 *    `frontal` is true and the first photo's slot is FRONT, because off axis the depth leaks into the apparent width;
 *  - `photoSlots` is cut or padded with null to the `photoCount` photos that were sent; an unknown slot is null.
 */
export function precheckAnswerOf(json: unknown, photoCount: number): StoredPrecheck | null {
  try {
    if (typeof json !== 'object' || json === null || Array.isArray(json)) return null;
    const answer = json as Record<string, unknown>;
    const route = oneOf(CAPTURE_ROUTES, answer.route);
    if (!route) return null;
    const frontal = truth(answer.frontal);
    const given = Array.isArray(answer.photoSlots) ? answer.photoSlots : [];
    const photoSlots = Array.from({ length: Math.max(0, photoCount) }, (_, index) => oneOf(CAPTURE_PRECHECK_PHOTO_SLOTS, given[index]));
    return {
      route,
      complexity: oneOf(CAPTURE_COMPLEXITIES, answer.complexity),
      reflective: oneOf(CAPTURE_REFLECTIVE, answer.reflective),
      blockers: eachOf(CAPTURE_SCAN_BLOCKERS, answer.blockers),
      frontal,
      frontRatio: frontal === true && photoSlots[0] === 'FRONT' ? ratio(answer.frontRatio) : null,
      conditions: eachOf(CAPTURE_PRECHECK_CONDITION_CODES, answer.conditions),
      photoSlots,
    };
  } catch {
    // A getter that throws, a proxy: whatever it was, it is not an answer.
    return null;
  }
}
