import { isProcessingAsset, isScanId, type ScanAsset } from './model';

export const assetPollInterval = 3_000;
export const assetPollLimit = 10 * 60_000;
/**
 * OC-11 slice 2b (OC-00 rule 33, RQ6 default): while the server says the shown model is being refined, the status screen
 * keeps checking up to 25 minutes from its start (the run's 20-minute deadline plus 5). Any other scan: `assetPollLimit`.
 */
export const assetPollLimitRefining = 25 * 60_000;

/** The codes of the worker's structured reason, or null for anything else (an admin's free text, an older plain text). */
function reasonCodes(reason: string | null | undefined): unknown[] | null {
  if (!reason || !reason.trimStart().startsWith('{')) return null;
  try {
    const parsed: unknown = JSON.parse(reason);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const issues = (parsed as { issues?: unknown }).issues;
    if (!Array.isArray(issues)) return null;
    return issues.map((issue: unknown) => !!issue && typeof issue === 'object' ? (issue as { code?: unknown }).code : undefined);
  } catch { return null; }
}

/** The worker's structured reason names exactly one issue, `SCALE_MISMATCH` (OC-07 D1's partial scan). Anything else: false. */
export function onlyScaleMismatch(reason: string | null | undefined): boolean {
  const codes = reasonCodes(reason);
  return !!codes && codes.length === 1 && codes[0] === 'SCALE_MISMATCH';
}

/** OC-00 rule 28 (b): the worker's structured reason names `SCALE_MISMATCH`, alone or with other issues. */
export function hasScaleMismatch(reason: string | null | undefined): boolean {
  return !!reasonCodes(reason)?.includes('SCALE_MISMATCH');
}

/**
 * OC-06 06d-4: what the status screen does with the root it polls.
 * - `follow`: the root was rejected for a partial scan's size alone and the worker made its repair child; the screen polls
 *   and shows the child from now on.
 * - `completing`: the same rejection without a child yet, while the server says the worker is still checking whether one
 *   follows (`repair: 'CHECKING'`); shown as still being worked on, and the root is polled further within the screen's
 *   poll limit. When the limit passes first, the root's rejection is shown as today.
 * - `show`: any other state, an admin's free-text rejection, a rejection with another or a further issue, or the same
 *   rejection once the server says no child follows (`repair: 'NONE'`, or no `repair` at all from an older server):
 *   the rejection and its reason at once, as today.
 */
export type RepairFollow = { kind: 'show' } | { kind: 'completing' } | { kind: 'follow'; childId: string; rootInReview: boolean };
const childOf = (root: ScanAsset): string | null => {
  const child = root.repairedAssetId;
  return typeof child === 'string' && isScanId(child) && child.toLowerCase() !== root.id.toLowerCase() ? child : null;
};
export function repairFollowOf(root: ScanAsset): RepairFollow {
  // OC-00 rule 28 (a): a root that went to review and got a repair child at the checkpoint is followed to that child too,
  // so that the first model the vendor sees is the repaired one (`rootInReview`: the screen goes back to the root when the
  // child ends rejected or failed, because then no repair was made and the uploaded model is the one in review).
  if (root.status === 'ADMIN_REVIEW') {
    const child = childOf(root);
    return child ? { kind: 'follow', childId: child, rootInReview: true } : { kind: 'show' };
  }
  if (root.status !== 'REJECTED' || !onlyScaleMismatch(root.rejectionReason)) return { kind: 'show' };
  const child = childOf(root);
  if (child) return { kind: 'follow', childId: child, rootInReview: false };
  return root.repair === 'CHECKING' ? { kind: 'completing' } : { kind: 'show' };
}

/**
 * OC-00 rule 28 (a): the AR preview the status screen offers, always of a file the server made (never the phone's own).
 * - `ready`: the shown version's server USDZ (the repair child's once followed, the root's otherwise).
 * - `waiting`: the server is not done yet. A version still processing; or a root in review without a child and without
 *   its USDZ: the worker writes the root's review status, then makes a checkpoint child if there is one, and only then
 *   builds the root's USDZ (`apps/worker/src/pipeline.ts` processAsset), so its USDZ appearing first means no child is
 *   coming. With Blender off no USDZ ever comes: the screen then polls on silently within its existing limit.
 * - `none`: nothing to open: a rejected or failed version (a rejected root has no public file), or a finished version
 *   whose USDZ could not be made.
 */
export type ScanPreview = { kind: 'ready'; usdzUrl: string } | { kind: 'waiting' } | { kind: 'none' };
export function scanPreviewOf(shown: ScanAsset, rootId: string): ScanPreview {
  if (isProcessingAsset(shown.status)) return { kind: 'waiting' };
  if (shown.status !== 'ADMIN_REVIEW' && shown.status !== 'VALIDATED') return { kind: 'none' };
  const url = shown.usdzUrl;
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) return { kind: 'ready', usdzUrl: url };
  return shown.status === 'ADMIN_REVIEW' && shown.id.toLowerCase() === rootId.toLowerCase() ? { kind: 'waiting' } : { kind: 'none' };
}

/** One request at a time. Blur/unmount cancels requests/timers; deadline survives refocus in the screen. */
export function pollScanAsset(options: {
  load(signal: AbortSignal): Promise<ScanAsset>;
  onAsset(asset: ScanAsset): void;
  onError(error: unknown): void;
  onTimeout(): void;
  remainingMs?: number;
  /** The longest this poller may run (default `assetPollLimit`; `assetPollLimitRefining` once a refine run was seen, 2b). */
  limitMs?: number;
  /**
   * OC-11 2b: after each answer, a later deadline (a `Date.now()` time) to move this poller's deadline to, or null. Only a
   * later time moves it; the caller keeps it within its own limit.
   */
  extendTo?(asset: ScanAsset): number | null;
  /** Keep polling an asset that is no longer processing (06c-4: its tips are still pending), within the same deadline. */
  keepPolling?(asset: ScanAsset): boolean;
}): () => void {
  let stopped = false;
  let failures = 0;
  let next: ReturnType<typeof setTimeout> | undefined;
  const timers: { deadline?: ReturnType<typeof setTimeout> } = {};
  let request: AbortController | undefined;
  const stop = () => {
    stopped = true;
    clearTimeout(next); clearTimeout(timers.deadline); request?.abort();
  };
  const limit = options.limitMs ?? assetPollLimit;
  const remaining = Math.min(limit, options.remainingMs ?? limit);
  if (remaining <= 0) { options.onTimeout(); return stop; }
  const expire = () => { stop(); options.onTimeout(); };
  let deadlineAt = Date.now() + remaining;
  timers.deadline = setTimeout(expire, remaining);
  const tick = async () => {
    if (stopped) return;
    request = new AbortController();
    try {
      const asset = await options.load(request.signal);
      if (stopped) return;
      failures = 0;
      options.onAsset(asset);
      const later = stopped ? null : options.extendTo?.(asset) ?? null;
      if (later !== null && later > deadlineAt) {
        deadlineAt = later;
        clearTimeout(timers.deadline);
        timers.deadline = setTimeout(expire, later - Date.now());
      }
      if (!stopped && (isProcessingAsset(asset.status) || options.keepPolling?.(asset))) next = setTimeout(() => { void tick(); }, assetPollInterval);
      else stop();
    } catch (error) {
      if (!stopped) {
        failures += 1;
        if (failures >= 3) { stop(); options.onError(error); }
        else next = setTimeout(() => { void tick(); }, assetPollInterval);
      }
    }
  };
  void tick();
  return stop;
}
