import { kindAllowed, type OpeningCaptureConfidence } from '@keyif/scene-schema';
import { hintThresholds } from './hintThresholds';
import type { CapturedOpening } from './openingEdits';

type ReviewOpening = Pick<CapturedOpening, 'type' | 'wallIndex' | 'width' | 'offset' | 'kind' | 'captureConfidence'>;
export type OpeningReviewReason =
  | { code: 'WIDE' }
  | { code: 'CONFIDENCE'; level: Exclude<OpeningCaptureConfidence, 'high'> }
  /** `neighbours` are the indices of the openings next to it on the same wall. */
  | { code: 'ADJACENT'; neighbours: number[] };

// Float slack for widths and gaps computed from decimal offsets (e.g. 1.3 - 1.0).
const EPSILON = 1e-9;

/**
 * P3-2f §4: why the review asks about each opening first; an empty list means nothing to check. An explicit `kind`
 * allowed for the type means "checked" and clears every reason. Confidence comes from `confidences[i]` (the single-room review's
 * `meta.openings`) or else the opening's stored `captureConfidence`. The rule never blocks saving.
 */
export function openingReviewReasons(
  openings: readonly ReviewOpening[], confidences?: readonly (OpeningCaptureConfidence | undefined)[],
): OpeningReviewReason[][] {
  return openings.map((opening, index) => {
    if (isChecked(opening)) return [];
    const reasons: OpeningReviewReason[] = [];
    if (opening.width >= hintThresholds.wideOpeningReviewMinWidth - EPSILON) reasons.push({ code: 'WIDE' });
    const level = confidences?.[index] ?? opening.captureConfidence;
    if (level === 'medium' || level === 'low') reasons.push({ code: 'CONFIDENCE', level });
    const neighbours = adjacentOpenings(openings, index);
    if (neighbours.length) reasons.push({ code: 'ADJACENT', neighbours });
    return reasons;
  });
}

/**
 * The openings next to opening `index` on the same wall, with an edge gap ≤ 0.30 m, whether checked or not: the
 * `ADJACENT` reason and the editor's merge buttons (P3-2f §5.3).
 */
export function adjacentOpenings(openings: readonly Pick<CapturedOpening, 'wallIndex' | 'offset' | 'width'>[], index: number): number[] {
  const opening = openings[index];
  if (!opening) return [];
  return openings.flatMap((other, otherIndex) => otherIndex !== index && other.wallIndex === opening.wallIndex
    && Math.max(other.offset - (opening.offset + opening.width), opening.offset - (other.offset + other.width))
      <= hintThresholds.adjacentOpeningMaxGap + EPSILON ? [otherIndex] : []);
}

/** "Checked" means an explicit kind that fits the type; a mismatched kind is ignored, as at read time. */
export function isChecked(opening: Pick<CapturedOpening, 'type' | 'kind'>): boolean {
  return !!opening.kind && kindAllowed(opening.kind, opening.type);
}

/** The "to check" order: low confidence first, then the widest first; ties keep the list order. */
export function openingsToCheck(openings: readonly Pick<CapturedOpening, 'width'>[], reasons: readonly OpeningReviewReason[][]): number[] {
  const low = (index: number) => reasons[index]!.some((reason) => reason.code === 'CONFIDENCE' && reason.level === 'low');
  return reasons.flatMap((list, index) => list.length ? [index] : [])
    .sort((a, b) => Number(low(b)) - Number(low(a)) || openings[b]!.width - openings[a]!.width || a - b);
}

/**
 * P3-2f6a: the wall the review plan draws selected: the selected opening's wall, else the add flow's wall (its new
 * opening, or the picked wall without room), else the level wall (single-room review only).
 */
export function reviewSelectedWall({ selectedOpening, adding, levelWall }: {
  selectedOpening?: Pick<CapturedOpening, 'wallIndex'> | null;
  adding?: { opening?: Pick<CapturedOpening, 'wallIndex'>; noRoomWall?: number } | null;
  levelWall?: number | null;
}): number | undefined {
  if (selectedOpening) return selectedOpening.wallIndex;
  const addWall = adding?.opening?.wallIndex ?? adding?.noRoomWall;
  if (addWall !== undefined) return addWall;
  return levelWall ?? undefined;
}
