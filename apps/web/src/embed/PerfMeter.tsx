/**
 * Spike FPS meter (M0-05), shown with `?perf=1`. Counts requestAnimationFrame callbacks on its own loop
 * (independent of the R3F render loop), keeps 1 s buckets over a rolling 20 s window and reports a
 * `perf` message to the host every 5 s. Dev instrumentation, not product UI.
 */
import { useEffect, useState } from 'react';
import { postToHost } from './host';
import { rendererStats, type RendererStats } from './rendererStats';
import { kitchenDragPerf } from '../editor/kitchenPerf';

export const PERF_WINDOW_SEC = 20;
const REPORT_EVERY_MS = 5_000;

export interface FpsSummary {
  p50: number;
  p10: number;
  avg: number;
}

/** Nearest-rank percentile; p10 is the "slow tenth" of the window. */
function percentile(sorted: readonly number[], p: number): number {
  if (!sorted.length) return 0;
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(sorted.length, rank) - 1]!;
}

export function summarizeFps(buckets: readonly number[]): FpsSummary {
  if (!buckets.length) return { p50: 0, p10: 0, avg: 0 };
  const sorted = [...buckets].sort((a, b) => a - b);
  const round = (n: number) => Math.round(n * 10) / 10;
  return {
    p50: round(percentile(sorted, 50)),
    p10: round(percentile(sorted, 10)),
    avg: round(sorted.reduce((a, b) => a + b, 0) / sorted.length),
  };
}

export function PerfMeter() {
  const [view, setView] = useState<{ now: number; summary: FpsSummary; sample: number; renderer: RendererStats | null; drag: ReturnType<typeof kitchenDragPerf.summary> }>({
    now: 0,
    summary: { p50: 0, p10: 0, avg: 0 },
    sample: 0,
    renderer: null,
    drag: kitchenDragPerf.summary(),
  });

  useEffect(() => {
    const buckets: number[] = [];
    let frames = 0;
    let bucketStart = performance.now();
    let lastReport = bucketStart;
    let sample = 0;
    let raf = 0;

    const tick = (time: number) => {
      frames += 1;
      const elapsed = time - bucketStart;
      if (elapsed >= 1000) {
        // A long gap means the page was hidden or the loop was paused: drop that bucket.
        if (elapsed < 2000) {
          buckets.push((frames * 1000) / elapsed);
          if (buckets.length > PERF_WINDOW_SEC) buckets.shift();
        }
        frames = 0;
        bucketStart = time;
        const summary = summarizeFps(buckets);
        const now = buckets.length ? Math.round(buckets[buckets.length - 1]!) : 0;
        if (time - lastReport >= REPORT_EVERY_MS && buckets.length) {
          lastReport = time;
          sample += 1;
          postToHost({ type: 'perf', fps: summary, windowSec: buckets.length, sample });
        }
        // CV3-02 §10: the editor canvas's last frame (dev builds only; null otherwise).
        const renderer =
          import.meta.env.DEV && import.meta.env.MODE === 'development' && rendererStats.current ? { ...rendererStats.current } : null;
        setView({ now, summary, sample, renderer, drag: kitchenDragPerf.summary() });
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div
      data-testid="perf-meter"
      aria-hidden
      className="pointer-events-none fixed left-1 z-50 rounded bg-black/60 px-1.5 py-0.5 font-mono text-[10px] leading-tight text-white"
      style={{ top: 'calc(env(safe-area-inset-top) + 64px)' }}
    >
      {view.now} fps · p50 {view.summary.p50} · p10 {view.summary.p10}
      {view.renderer && (
        <span data-testid="perf-renderer">
          {' '}
          · {view.renderer.calls} draws · {view.renderer.triangles} tris
        </span>
      )}
      {/* CV3-05a3 §8: the run drag's cost per offset change (the owner's iPhone drag test). */}
      {view.drag.count > 0 && (
        <span data-testid="perf-kitchen-drag">
          {' '}
          · drag {view.drag.p50}/{view.drag.p95} ms (n {view.drag.count})
        </span>
      )}
    </div>
  );
}
