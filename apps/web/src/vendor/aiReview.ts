/**
 * OC-09 D6: reading the vendor's `aiReview` of a version. Pure functions in a file of their own, so that the page's
 * cards and the list's polling share one reading of it.
 */

/** The vendor's `aiReview`, rebuilt from the three fields a vendor may see. Anything else is null. */
export type VendorAiReview = { status: 'PENDING' } | { status: 'DONE'; advice: unknown; band: unknown };
export function vendorAiReviewOf(value: unknown): VendorAiReview | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const review = value as Record<string, unknown>;
  if (review.status === 'PENDING') return { status: 'PENDING' };
  return review.status === 'DONE' ? { status: 'DONE', advice: review.advice, band: review.band } : null;
}

/**
 * OC-09 D6: how long "tips are being prepared" is believed, from the version's `createdAt`: a root waits up to 20
 * minutes for its repair child before it is judged, plus the call. After it the page stops polling for tips and says
 * that they are not ready yet (a row can wait for budget until the next month).
 */
export const AI_REVIEW_PENDING_BOUND_MS = 30 * 60_000;

/** True while this version's tips can still be expected soon: its review is PENDING and it is younger than the bound. */
export function aiReviewAwaited(asset: { aiReview?: unknown; createdAt: string }, now: number): boolean {
  if (vendorAiReviewOf(asset.aiReview)?.status !== 'PENDING') return false;
  const age = now - new Date(asset.createdAt).getTime();
  // An unreadable date counts as old: nothing polls for ever.
  return Number.isFinite(age) && age < AI_REVIEW_PENDING_BOUND_MS;
}
