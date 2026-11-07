/**
 * CV3-05a §8 (05a3): the drag cost per offset change (snap, ops, obstacle check, transient commit with pose
 * derivation), sampled in the editor and exposed with `?perf=1` (the owner's iPhone drag test) and to the tests as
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
export const kitchenDragPerf = {
  record(ms: number) {
    values.push(ms);
    if (values.length > SAMPLES) values.shift();
    if (typeof window !== 'undefined') (window as unknown as { __kitchenDragPerf?: unknown }).__kitchenDragPerf = summary(values);
  },
  summary: () => summary(values),
  reset() {
    values.length = 0;
  },
};
