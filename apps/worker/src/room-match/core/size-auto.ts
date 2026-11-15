import type { Dims } from './group.js';
import type { AxisMask } from './score.js';

/**
 * Size-based AUTO (owner decision 2026-11-15; behind ROOM_MATCH_SIZE_AUTO, default off). Until the PHOTO pass is calibrated, an entry that is both
 * exact in size and unambiguous may be placed without a tap. The rule is deliberately narrow: every threshold below is a named constant, and a product that is
 * not in the exact class of the scanned object, does not fit at scale 1, is a data-inconsistent catalogue entry (size taken from the GLB), or has a rival that
 * scores almost as well is never AUTO. The caller (proposal.ts) adds the structural conditions (a plain `replace` entry of the size basis, not "yaklasik", not
 * match-only, not a merged curtain run, not in an R1/R2 conflict, no approved PHOTO table for the family).
 *
 * Not enforceable today: "object confidence not LOW". The room document does not carry a per-object confidence (RoomPlan's level is kept on openings only, the
 * detector's score is not stored), so there is nothing to test; it needs a `confidence` field on the captured object first.
 */
/** Every axis of the product (as placed, in the orientation the score chose) is within this many metres of the scanned box. */
export const SIZE_AUTO_MAX_DELTA_M = 0.03;
/** ... and within this fraction of the scanned size (the stricter of the two bars decides). */
export const SIZE_AUTO_MAX_REL = 0.05;
/** The rank-2 candidate must score at least this much lower than rank 1 (score units 0..1: about a 12 cm size difference in size-only scoring), or be absent. */
export const SIZE_AUTO_RANK2_MARGIN = 0.08;
/** `components.category`: 1 = the catalogue slug of the scanned object's own class; a sibling class under the same root scores less and is never AUTO. */
export const SIZE_AUTO_MIN_CATEGORY = 1;

export interface SizeAutoCandidate {
  score: number;
  fits: boolean;
  components: { category: number };
  sizeDeltaCm: { w: number; d: number; h: number };
}

/**
 * M9-7b (owner Q7 (a), confirmed as Q9 (a)): in mode `fits` a DETECTOR entry whose depth (or height, for a flat key) was not measured may still be AUTO,
 * marked `autoLoose`: the unmeasured axis is left out of `fits`. Off, such an entry is never AUTO, which would also remove the detector AUTO placements
 * of today. One switch for the whole matcher; LOW-quality entries are never AUTO either way.
 */
export const DETECTOR_MASKED_FITS_AUTO = true;

/** The params block of a run (the ambiguous flag is added by the engine when ROOM_MATCH_SIZE_AUTO_AMBIGUOUS is on). */
export const SIZE_AUTO_PARAMS = {
  maxDeltaM: SIZE_AUTO_MAX_DELTA_M, maxRel: SIZE_AUTO_MAX_REL, rank2Margin: SIZE_AUTO_RANK2_MARGIN, minCategory: SIZE_AUTO_MIN_CATEGORY,
} as const;

/** Mode `fits`: the structural part of the rule without any axis tolerance or margin: fits at scale 1, the exact class, not GLB-sized. */
export function passesSizeAutoFits(top: SizeAutoCandidate, topDimsFromGlb = false): boolean {
  return !topDimsFromGlb && top.fits && top.components.category >= SIZE_AUTO_MIN_CATEGORY;
}

/** The largest axis difference of a candidate, in cm (absolute), over the MEASURED axes only (an unmeasured default depth is not a difference). */
export function maxAxisDeltaCm(c: SizeAutoCandidate, mask?: AxisMask): number {
  return Math.max(mask && !mask[0] ? 0 : Math.abs(c.sizeDeltaCm.w), mask && !mask[1] ? 0 : Math.abs(c.sizeDeltaCm.h), mask && !mask[2] ? 0 : Math.abs(c.sizeDeltaCm.d));
}

/** True when `top` (rank 1) is exact in size and clearly ahead of `second` (rank 2, if any). `scanned` is [w, h, d] in metres; `topDimsFromGlb`: the product's size was taken from its GLB. */
export function passesSizeAuto(scanned: Dims, top: SizeAutoCandidate, second: SizeAutoCandidate | undefined, topDimsFromGlb = false, allowAmbiguous = false, mask?: AxisMask): boolean {
  if (topDimsFromGlb) return false;
  // Exact needs all three axes measured (M9-7b): an entry with a masked axis is never exact, so in mode `fits` it is `autoLoose` and in the other modes never AUTO.
  if (mask && mask.some((measured) => !measured)) return false;
  if (!top.fits || !(top.components.category >= SIZE_AUTO_MIN_CATEGORY)) return false;
  const eps = 1e-9;
  const axes: Array<[number, number]> = [[top.sizeDeltaCm.w, scanned[0]], [top.sizeDeltaCm.h, scanned[1]], [top.sizeDeltaCm.d, scanned[2]]];
  for (const [deltaCm, scannedM] of axes) {
    if (!Number.isFinite(deltaCm) || !(scannedM > 0)) return false;
    const delta = Math.abs(deltaCm) / 100;
    if (delta > SIZE_AUTO_MAX_DELTA_M + eps || delta > SIZE_AUTO_MAX_REL * scannedM + eps) return false;
  }
  return allowAmbiguous || !sizeAutoAmbiguous(top, second);
}

/**
 * True when a rank-2 candidate scores within the margin of rank 1: other products of the same size exist. By default such an entry is not AUTO; with
 * ROOM_MATCH_SIZE_AUTO_AMBIGUOUS (owner decision 2026-11-15, until PHOTO similarity is available) it is placed anyway and marked `autoAmbiguous`.
 */
export function sizeAutoAmbiguous(top: SizeAutoCandidate, second: SizeAutoCandidate | undefined): boolean {
  return second !== undefined && top.score - second.score < SIZE_AUTO_RANK2_MARGIN - 1e-9;
}
