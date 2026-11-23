import { type GenView, rankGenViews } from './gen-chain.js';
import type { GenChainConfig } from './gen-config.js';
import type { FalBillingReason } from './fal-errors.js';

/**
 * RS-04 (PR-3): per-room cost metrics, in the observation style of PR-1 (`object_crops.gen_meta_observed`): counts only, no ids, no values
 * that identify a room, an object or a user. The worker job that runs the session logs `roomMetricsEvent(...)` once per room.
 *
 * Every object's PR-2 baseline (what the eager per-object chain would have spent) falls in exactly ONE bucket, by its final state:
 *   baselineCalls = calledBaselineCalls + dedupeSavedCalls + cacheSavedCalls + deferredCalls
 *  - called: the object was a representative whose chain ran (its own SAM 3D call(s));
 *  - dedupe: a member that took the representative's model (or its failure) without a call of its own;
 *  - cache: the cluster was resolved by a cached model the user CHOSE, before any call (an offer alone saves nothing);
 *  - deferred: still a preview (on demand, never edited or placed). Deferred is a saving only while it stays deferred.
 * `sam3dCalls` counts every call actually made (failed calls and re-calls after a QA detach included); it can differ from
 * `calledBaselineCalls` because the baseline is an estimate (`expectedCalls`).
 */
export const SAM3D_USD_PER_CALL = 0.02; // fal catalogue price of fal-ai/sam-3/3d-objects (Company OS docs/ROOMSCAN_BENCH.md)

/** PR-2's call count for one object if it ran eagerly on its own (same rules as `runGenChain`; the measured source is approximated). */
export function expectedCalls(views: readonly GenView[], chain: GenChainConfig): number {
  const ranked = rankGenViews(views);
  if (!ranked.length) return 0;
  if (chain.align === 'legacy') return 1;
  const masked = ranked.filter((v) => v.mask);
  if (!masked.length) return 1;
  const n = chain.views === 'auto' ? (masked.some((v) => v.depth) ? 4 : 1) : chain.views;
  return Math.min(ranked.length, n);
}

export interface RoomScanMetrics {
  objects: number;
  clusters: number;
  /** Objects that share a cluster with at least one other object. */
  dedupedObjects: number;
  /** Members that left their cluster: QA residual too high on the copy, or split by the user. */
  detachedByQa: number;
  splitByUser: number;
  sam3dCalls: number;
  baselineCalls: number;
  calledBaselineCalls: number;
  dedupeSavedCalls: number;
  cacheSavedCalls: number;
  deferredCalls: number;
  /** Clusters shown a cache offer / clusters resolved by a cached model the user chose. */
  cacheOffers: number;
  cacheAccepted: number;
  onDemandTriggers: number;
  /** Previews shown, by kind; re-previews after a detach or a split count again, so the sum can exceed `objects`. */
  previews: { box: number; mesh: number };
  previewFallbacks: number;
  outcomes: { preview: number; sam3d: number; copy: number; cache: number; sf3d: number; hull: number; box: number };
  /**
   * RS-05 (PR-4). `models`: objects showing an SF3D model now (background/initial previews + fallbacks): the per-room SF3D count.
   * `background`: previews upgraded from the box in the background. `skipped`: SF3D attempts that kept the box, by reason.
   */
  sf3d: { models: number; background: number; skipped: { busy: number; unavailable: number; failed: number } };
  /** RS-05: objects whose SAM 3D generation failed and fell back (to SF3D, else hull/box), by reason; counts only. */
  fallbacks: { objects: number; toSf3d: number; toHull: number; toBox: number; reasons: Record<FalBillingReason | 'GENERATOR_FAILED' | 'QA_REJECTED', number> };
  /** RS-05: fal calls that failed for balance/quota/access; calls NOT made because the latch was shut; the latch's reason (alert). */
  fal: { failedCalls: number; blockedCalls: number; billingReason: FalBillingReason | null };
  costUsd: number;
  baselineCostUsd: number;
  savedUsd: number;
}

export const usd = (calls: number) => Math.round(calls * SAM3D_USD_PER_CALL * 10_000) / 10_000;

/** The log line. Never throws: a broken metrics object logs a failure event instead (the room's job must not fail on metrics). */
export function roomMetricsEvent(m: () => RoomScanMetrics): Record<string, unknown> {
  try {
    return { event: 'roomscan.room_metrics', mode: 'observe', ...m() };
  } catch {
    return { event: 'roomscan.room_metrics_failed' };
  }
}
