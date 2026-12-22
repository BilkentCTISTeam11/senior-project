import { useCallback, useRef } from 'react';
import type { AssetDetail } from './products.api';

/**
 * OC-09 W5b: when the admin detail refetches by itself. Only while a judgement is expected soon, with a back-off and a
 * stop, so an open tab never polls for ever: every 5 s in the first minute after the page opened (or "judge again" was
 * pressed), every 15 s until the fifth minute, then not at all ("Refresh" stays).
 *
 * Polling is safe for the page because every signed link is held by identity (`lib/heldLink.ts`): a refetch reloads
 * neither the 3D model nor a render.
 */
export const REVIEW_POLL_FAST_MS = 5_000;
export const REVIEW_POLL_SLOW_MS = 15_000;
export const REVIEW_POLL_FAST_FOR_MS = 60_000;
export const REVIEW_POLL_STOP_AFTER_MS = 5 * 60_000;

/** `aiReviewInfo` reasons that end within minutes. The others (a day's cap, a month's budget, a switch, a hold) do not. */
const SOON = ['ENROLMENT', 'REPAIR_CHILD', 'QUEUED', 'RETRY'];

/** True while a judgement of this version can be expected within minutes, from the row and from what the API says of it. */
export function judgementExpectedSoon(asset: Pick<AssetDetail, 'aiReview' | 'aiReviewInfo'> | undefined): boolean {
  if (!asset) return false;
  const review = asset.aiReview ?? null;
  const info = asset.aiReviewInfo ?? null;
  // The API says none will come as things stand (a waiting row that will not run, a failed one, a decided version).
  if (info?.state === 'NONE') return false;
  if (info?.state === 'EXPECTED') return SOON.includes(info.reason);
  // An API without `aiReviewInfo`: a row that is being judged now.
  return review?.status === 'PENDING' && review.waiting === null;
}

/** The refetch interval of the detail: 5 s, then 15 s, then off; off at once when no judgement is expected soon. */
export function assetReviewPollInterval(asset: Pick<AssetDetail, 'aiReview' | 'aiReviewInfo'> | undefined, now: number, since: number): number | false {
  if (!judgementExpectedSoon(asset)) return false;
  const elapsed = now - since;
  if (!(elapsed >= 0) || elapsed >= REVIEW_POLL_STOP_AFTER_MS) return false;
  return elapsed < REVIEW_POLL_FAST_FOR_MS ? REVIEW_POLL_FAST_MS : REVIEW_POLL_SLOW_MS;
}

/**
 * The polling window of one detail page: `interval` is what `useAssetDetail` asks after every response, `restart`
 * opens a new window (after "judge again"). The window starts when the page first has an answer for this version, and
 * anew for another version.
 */
export function useAssetReviewPolling(id: string | undefined): { interval: (asset: AssetDetail | undefined) => number | false; restart: () => void } {
  const window = useRef<{ id: string | undefined; since: number } | null>(null);
  const interval = useCallback(
    (asset: AssetDetail | undefined) => {
      const held = window.current;
      const open = held && held.id === id ? held : { id, since: Date.now() };
      window.current = open;
      return assetReviewPollInterval(asset, Date.now(), open.since);
    },
    [id],
  );
  const restart = useCallback(() => {
    window.current = { id, since: Date.now() };
  }, [id]);
  return { interval, restart };
}
