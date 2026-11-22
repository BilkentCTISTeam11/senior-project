/**
 * CV3-09 §10 — `window.__storagePerf`: renderer draw calls and triangles (the previous frame, shadow passes included) and the
 * frame times of open/close transitions, sampled only while measuring (`?perf=1` or a dev build, like `__kitchenDragPerf`).
 * A production visit records nothing and leaves no global.
 */
const SAMPLES = 240;
const enabled = (() => {
  try {
    return import.meta.env.DEV || (typeof location !== 'undefined' && new URLSearchParams(location.search).get('perf') === '1');
  } catch {
    return false;
  }
})();

const frames: number[] = [];
let info: (() => { calls: number; triangles: number }) | null = null;
let installed = false;

function summary(values: readonly number[]) {
  if (!values.length) return { count: 0, p50: 0, p95: 0, max: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;
  const r = (n: number) => Math.round(n * 100) / 100;
  return { count: values.length, p50: r(at(50)), p95: r(at(95)), max: r(sorted[sorted.length - 1]!) };
}

export const storagePerf = {
  enabled,
  /** The renderer's `info.render` reader; set by the first storage item mounted. */
  attach(read: () => { calls: number; triangles: number }) {
    if (!enabled || typeof window === 'undefined') return;
    info = read;
    if (installed) return;
    installed = true;
    Object.defineProperty(window, '__storagePerf', {
      configurable: true,
      get: () => ({ ...(info?.() ?? { calls: 0, triangles: 0 }), transitions: summary(frames) }),
    });
  },
  /** One frame of a running transition, in milliseconds. */
  frame(ms: number) {
    if (!enabled) return;
    frames.push(ms);
    if (frames.length > SAMPLES) frames.shift();
  },
  reset() {
    frames.length = 0;
  },
  summary: () => summary(frames),
};
