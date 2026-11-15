import { isProcessingAsset, isScanId, type ScanAsset } from './model';

export const assetPollInterval = 3_000;
export const assetPollLimit = 10 * 60_000;

/** The worker's structured reason names exactly one issue, `SCALE_MISMATCH` (OC-07 D1's partial scan). Anything else: false. */
export function onlyScaleMismatch(reason: string | null | undefined): boolean {
  if (!reason || !reason.trimStart().startsWith('{')) return false;
  try {
    const parsed: unknown = JSON.parse(reason);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const issues = (parsed as { issues?: unknown }).issues;
    if (!Array.isArray(issues) || issues.length !== 1) return false;
    const issue: unknown = issues[0];
    return !!issue && typeof issue === 'object' && (issue as { code?: unknown }).code === 'SCALE_MISMATCH';
  } catch { return false; }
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
export type RepairFollow = { kind: 'show' } | { kind: 'completing' } | { kind: 'follow'; childId: string };
export function repairFollowOf(root: ScanAsset): RepairFollow {
  if (root.status !== 'REJECTED' || !onlyScaleMismatch(root.rejectionReason)) return { kind: 'show' };
  const child = root.repairedAssetId;
  if (typeof child === 'string' && isScanId(child) && child.toLowerCase() !== root.id.toLowerCase()) return { kind: 'follow', childId: child };
  return root.repair === 'CHECKING' ? { kind: 'completing' } : { kind: 'show' };
}

/** One request at a time. Blur/unmount cancels requests/timers; deadline survives refocus in the screen. */
export function pollScanAsset(options: {
  load(signal: AbortSignal): Promise<ScanAsset>;
  onAsset(asset: ScanAsset): void;
  onError(error: unknown): void;
  onTimeout(): void;
  remainingMs?: number;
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
  const remaining = Math.min(assetPollLimit, options.remainingMs ?? assetPollLimit);
  if (remaining <= 0) { options.onTimeout(); return stop; }
  timers.deadline = setTimeout(() => { stop(); options.onTimeout(); }, remaining);
  const tick = async () => {
    if (stopped) return;
    request = new AbortController();
    try {
      const asset = await options.load(request.signal);
      if (stopped) return;
      failures = 0;
      options.onAsset(asset);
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
