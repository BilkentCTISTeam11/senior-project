/**
 * CV3-05a §8 (05a3): the drag cost per offset change (snap, ops, obstacle check, transient commit with pose
 * derivation), sampled in the editor (only with `?perf=1` or in a dev build) and exposed (the owner's iPhone drag test) and to the tests as
 * `window.__kitchenDragPerf`.
 */
const SAMPLES = 240;

function summary(values: readonly number[]) {
  if (!values.length) return { count: 0, p50: 0, p95: 0, max: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;
  const r = (n: number) => Math.round(n * 100) / 100;
  return { count: values.length, p50: r(at(50)), p95: r(at(95)), max: r(sorted[sorted.length - 1]!) };
}

const values: number[] = [];

/**
 * Review mn1: recorded only while measuring: `?perf=1` (read once) or a dev build (the e2e runs against the dev server).
 * A production visit records nothing and leaves no global. The summary is computed on read (the PerfMeter's poll or the
 * `window.__kitchenDragPerf` getter), never per sample.
 */
const enabled = (() => {
  try {
    return import.meta.env.DEV || (typeof location !== 'undefined' && new URLSearchParams(location.search).get('perf') === '1');
  } catch {
    return false;
  }
})();
let exposed = false;
export const kitchenDragPerf = {
  enabled,
  record(ms: number) {
    if (!enabled) return;
    values.push(ms);
    if (values.length > SAMPLES) values.shift();
    if (!exposed && typeof window !== 'undefined') {
      exposed = true;
      Object.defineProperty(window, '__kitchenDragPerf', { configurable: true, get: () => summary(values) });
    }
  },
  summary: () => summary(values),
  reset() {
    values.length = 0;
  },
};
