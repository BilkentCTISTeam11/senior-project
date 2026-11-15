import { isProcessingAsset, type ScanAsset } from './model';

export const assetPollInterval = 3_000;
export const assetPollLimit = 10 * 60_000;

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
