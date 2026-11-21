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

/**
 * P3-2f7c: what a released drag on the editor's handle does: `close` past min(140 pt, 30 % of the sheet), or a fast
 * flick (> 900 pt/s) past 30 pt; else the sheet springs `back`. Runs on the UI thread.
 */
export function sheetDragOutcome({ translationY, velocityY, sheetHeight }: { translationY: number; velocityY: number; sheetHeight: number }): 'close' | 'back' {
  'worklet';
  // Before the sheet's first layout (height 0) the 140 pt distance applies.
  const threshold = sheetHeight > 0 ? Math.min(140, 0.3 * sheetHeight) : 140;
  return translationY > threshold || (velocityY > 900 && translationY > 30) ? 'close' : 'back';
}

/**
 * P3-2f7c (F13): whether the editor's draft differs from `initial`, the snapshot taken once when the editor opened.
 * Split mode always counts as a change.
 */
export function openingEditorDirty(
  draft: Pick<CapturedOpening, 'wallIndex' | 'type' | 'kind' | 'width' | 'offset' | 'height' | 'sillHeight' | 'swing'>,
  initial: Pick<CapturedOpening, 'wallIndex' | 'type' | 'kind' | 'width' | 'offset' | 'height' | 'sillHeight' | 'swing'>,
  splitMode: boolean,
): boolean {
  if (splitMode) return true;
  return !(Object.is(draft.wallIndex, initial.wallIndex) && draft.type === initial.type && draft.kind === initial.kind
    && Object.is(draft.width, initial.width) && Object.is(draft.offset, initial.offset) && Object.is(draft.height, initial.height)
    && Object.is(draft.sillHeight ?? 0, initial.sillHeight ?? 0) && (draft.swing ?? 'NONE') === (initial.swing ?? 'NONE'));
}
