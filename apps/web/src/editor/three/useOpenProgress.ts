import { useFrame } from '@react-three/fiber';
import { useLayoutEffect, useRef } from 'react';

/** How long an open or close takes (ms), the same as `FadingOpening`'s transition. */
export const OPEN_PROGRESS_MS = 300;

/** Ease in and out: 0..1 in, 0..1 out. */
export function easeOpenProgress(p: number): number {
  const x = Math.min(1, Math.max(0, p));
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

const prefersReducedMotion = (): boolean =>
  typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

/**
 * CV2-16g1b-1b-render (spec section 9, `useOpenProgress`): drives a 0 (shut) .. 1 (open) value toward `open` over `OPEN_PROGRESS_MS` and hands each
 * step to `apply` (written straight to three.js nodes: no React state, no re-render per frame). It starts settled at the current `open`, so a
 * door that is already open when the scene loads appears open. The frame callback returns at once while settled, so a static door costs nothing.
 * `prefers-reduced-motion` snaps. `apply` may change between renders (a re-cloned model): the current value is re-applied then.
 */
export function useOpenProgress(open: boolean, apply: (progress: number) => void): void {
  const state = useRef({ value: open ? 1 : 0, target: open ? 1 : 0, from: open ? 1 : 0, startedAt: null as number | null });
  const applyRef = useRef(apply);
  useLayoutEffect(() => {
    applyRef.current = apply;
    apply(state.current.value);
  }, [apply]);
  useLayoutEffect(() => {
    const s = state.current;
    const target = open ? 1 : 0;
    if (s.target === target) return;
    s.target = target;
    s.from = s.value;
    s.startedAt = null;
    if (prefersReducedMotion()) {
      s.value = target;
      applyRef.current(target);
    }
  }, [open]);
  useFrame(() => {
    const s = state.current;
    if (s.value === s.target) return;
    if (s.startedAt === null) s.startedAt = performance.now();
    const p = Math.min(1, (performance.now() - s.startedAt) / OPEN_PROGRESS_MS);
    s.value = p >= 1 ? s.target : s.from + (s.target - s.from) * easeOpenProgress(p);
    applyRef.current(s.value);
  });
}

/**
 * CV2-21d: like `useOpenProgress` for a fraction 0 (closed) .. 1 (open) that need not be 0 or 1 (a curtain layer's `open`): the value eases toward
 * `target` over `OPEN_PROGRESS_MS` and each step goes to `apply`. It starts settled at `target`, snaps with reduced motion, re-applies the current
 * value when `apply` changes, and costs nothing while settled.
 */
export function useOpenFraction(target: number, apply: (fraction: number) => void, onSettled?: () => void): void {
  const state = useRef({ value: target, target, from: target, startedAt: null as number | null });
  const applyRef = useRef(apply);
  const settledRef = useRef(onSettled);
  useLayoutEffect(() => {
    settledRef.current = onSettled;
  }, [onSettled]);
  useLayoutEffect(() => {
    applyRef.current = apply;
    apply(state.current.value);
  }, [apply]);
  useLayoutEffect(() => {
    const s = state.current;
    if (s.target === target) return;
    s.target = target;
    s.from = s.value;
    s.startedAt = null;
    if (prefersReducedMotion()) {
      s.value = target;
      applyRef.current(target);
      settledRef.current?.();
    }
  }, [target]);
  useFrame(() => {
    const s = state.current;
    if (s.value === s.target) return;
    if (s.startedAt === null) s.startedAt = performance.now();
    const p = Math.min(1, (performance.now() - s.startedAt) / OPEN_PROGRESS_MS);
    s.value = p >= 1 ? s.target : s.from + (s.target - s.from) * easeOpenProgress(p);
    applyRef.current(s.value);
    if (s.value === s.target) settledRef.current?.();
  });
}
