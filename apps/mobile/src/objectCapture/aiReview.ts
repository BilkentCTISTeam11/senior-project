import { captureAdviceListOf, captureReviewBandOf, type CaptureAdvice, type CaptureReviewBand } from '@keyif/scene-schema';

/**
 * What the phone keeps of a vendor's `aiReview` (OC-08 vendor projection; OC-00 plan rule 12): its state, the advice
 * entries this build knows and the three-step band when the server sends one. Nothing else a response holds (a score, a
 * flaw, a note, a model name) is read, so nothing else can be shown. Null for absent, null or any other shape.
 */
export type VendorAiReview = { status: 'PENDING' } | { status: 'DONE'; advice: CaptureAdvice[]; adviceSent: number; band: CaptureReviewBand | null; held: boolean };

export function vendorAiReviewOf(value: unknown): VendorAiReview | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const review = value as { status?: unknown; advice?: unknown; band?: unknown; hold?: unknown };
  if (review.status === 'PENDING') return { status: 'PENDING' };
  if (review.status !== 'DONE') return null;
  const hold = review.hold && typeof review.hold === 'object' && !Array.isArray(review.hold) ? review.hold as { reason?: unknown } : null;
  return {
    status: 'DONE',
    advice: captureAdviceListOf(review.advice),
    // "No tips" is said only when the server sent none; entries this build cannot show are not "none".
    adviceSent: Array.isArray(review.advice) ? review.advice.length : 0,
    band: captureReviewBandOf(review.band),
    // OC-11 A: the score gate holds this scan back from the team (only the LOW_SCORE reason; nothing else of a hold is read).
    held: hold?.reason === 'LOW_SCORE',
  };
}

/**
 * OC-07 07e: the advice entries of the closed-side flag (`repairReview.closedSide.advice`, `SIDE_NOT_SHOT`) that this
 * build knows. Nothing else of the flag or of `repairReview` is read. [] for absent or any other shape.
 */
export function closedSideAdviceOf(repairReview: unknown): CaptureAdvice[] {
  const object = (value: unknown): Record<string, unknown> | null =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  return captureAdviceListOf(object(object(repairReview)?.closedSide)?.advice);
}

/** OC-11 A: the score gate holds this scan (it goes to no one in the team; the vendor is asked to shoot again). */
export const aiReviewHeld = (value: unknown): boolean => {
  const review = vendorAiReviewOf(value);
  return review?.status === 'DONE' && review.held;
};

/** OC-06 06c-4: the status screen keeps polling past ADMIN_REVIEW while the tips are still coming. */
export const aiReviewPending = (value: unknown): boolean => vendorAiReviewOf(value)?.status === 'PENDING';
