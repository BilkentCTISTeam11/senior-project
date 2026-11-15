/**
 * OC-09 D6: reading the vendor's `aiReview` of a version. Pure functions in a file of their own, so that the page's
 * cards and the list's polling share one reading of it.
 */

/**
 * The vendor's `aiReview`, rebuilt from the fields a vendor may see. Anything else is null. `held` (OC-11 A): the score
 * gate holds this scan back from the team (`hold.reason` LOW_SCORE); any other value of `hold` is not a hold.
 */
export type VendorAiReview = { status: 'PENDING' } | { status: 'DONE'; advice: unknown; band: unknown; held: boolean };
export function vendorAiReviewOf(value: unknown): VendorAiReview | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const review = value as Record<string, unknown>;
  if (review.status === 'PENDING') return { status: 'PENDING' };
  if (review.status !== 'DONE') return null;
  const hold = review.hold !== null && typeof review.hold === 'object' ? (review.hold as Record<string, unknown>) : null;
  return { status: 'DONE', advice: review.advice, band: review.band, held: hold?.reason === 'LOW_SCORE' };
}

/** OC-11 A: whether a version's `aiReview` says the score gate holds it. */
export const aiReviewHeld = (value: unknown): boolean => {
  const review = vendorAiReviewOf(value);
  return review?.status === 'DONE' && review.held;
};

/**
 * OC-09 D6: how long "tips are being prepared" is believed, from the version's `createdAt`: a root waits up to 20
 * minutes for its repair child before it is judged, plus the call. After it the page says only that the tips are not
 * ready (a row can wait for budget until the next month, start late after an admin's re-judge, or never run) and keeps
 * looking at a slow pace.
 *
 * The age is the browser's clock against the server's `createdAt`: a wrong clock moves the bound, never the tips.
 */
export const AI_REVIEW_PENDING_BOUND_MS = 30 * 60_000;
/** While a version is this young its tips are looked for every `AI_REVIEW_FAST_POLL_MS`. */
export const AI_REVIEW_FAST_FOR_MS = 2 * 60_000;
export const AI_REVIEW_FAST_POLL_MS = 10_000;
export const AI_REVIEW_SLOW_POLL_MS = 30_000;
/** After the bound: still looked for, rarely, so that tips which come late do appear without a reload. */
export const AI_REVIEW_LATE_POLL_MS = 5 * 60_000;

/** The age of a version whose review is PENDING, or null when its review is not. An unreadable date counts as old. */
export function aiReviewPendingAge(asset: { aiReview?: unknown; createdAt: string }, now: number): number | null {
  if (vendorAiReviewOf(asset.aiReview)?.status !== 'PENDING') return null;
  const age = now - new Date(asset.createdAt).getTime();
  return Number.isFinite(age) ? Math.max(0, age) : Number.POSITIVE_INFINITY;
}

/**
 * How often tips are looked for, from the youngest version that waits for them: every 10 s in its first two minutes,
 * every 30 s until the bound, every 5 minutes after it; never when no review is PENDING. It depends on the versions
 * alone, not on when a page was opened, so every page and every product gets the same answer.
 */
export function aiReviewPollInterval(assets: readonly { aiReview?: unknown; createdAt: string }[], now: number): number | false {
  const ages = assets.map((asset) => aiReviewPendingAge(asset, now)).filter((age): age is number => age !== null);
  if (ages.length === 0) return false;
  const youngest = Math.min(...ages);
  return youngest < AI_REVIEW_FAST_FOR_MS ? AI_REVIEW_FAST_POLL_MS : youngest < AI_REVIEW_PENDING_BOUND_MS ? AI_REVIEW_SLOW_POLL_MS : AI_REVIEW_LATE_POLL_MS;
}
