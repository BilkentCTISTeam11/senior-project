// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { easeOpenProgress, OPEN_PROGRESS_MS, useOpenProgress } from './useOpenProgress';

// CV2-16g1b-1b-render: the 0..1 open animation of a sliding product. `useFrame` is captured and called by hand with a controlled clock.
const frames = vi.hoisted(() => ({ callbacks: [] as (() => void)[] }));
vi.mock('@react-three/fiber', () => ({
  useFrame: (callback: () => void) => {
    frames.callbacks.push(callback);
  },
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let now = 1000;
let root: Root;
let applied: number[] = [];
const tick = () => frames.callbacks[frames.callbacks.length - 1]!();

function Probe({ open, apply }: { open: boolean; apply: (p: number) => void }) {
  useOpenProgress(open, apply);
  return null;
}
const record = (p: number) => applied.push(p);
const render = (open: boolean, apply = record) => act(async () => root.render(<Probe open={open} apply={apply} />));

beforeEach(() => {
  frames.callbacks = [];
  applied = [];
  now = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  window.matchMedia = (() => ({ matches: false })) as unknown as typeof window.matchMedia;
  root = createRoot(document.createElement('div'));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
});

describe('easeOpenProgress', () => {
  it('maps 0..1 to 0..1, symmetric, clamped', () => {
    expect(easeOpenProgress(0)).toBe(0);
    expect(easeOpenProgress(1)).toBe(1);
    expect(easeOpenProgress(0.5)).toBeCloseTo(0.5);
    expect(easeOpenProgress(0.25)).toBeCloseTo(1 - easeOpenProgress(0.75));
    expect(easeOpenProgress(-1)).toBe(0);
    expect(easeOpenProgress(2)).toBe(1);
  });
});

describe('useOpenProgress', () => {
  it('starts settled at the current state: a shut door at 0, an open one at 1, and the frame callback does nothing', async () => {
    await render(false);
    expect(applied).toEqual([0]);
    tick();
    tick();
    expect(applied).toEqual([0]);
    await act(async () => root.unmount());
    root = createRoot(document.createElement('div'));
    applied = [];
    await render(true);
    expect(applied).toEqual([1]);
    tick();
    expect(applied).toEqual([1]);
  });

  it('animates 0 to 1 over 300 ms, eased, ends exactly on 1 and then early-outs', async () => {
    await render(false);
    applied = [];
    await render(true);
    expect(applied).toEqual([]);
    tick(); // first frame stamps the start
    expect(applied.at(-1)).toBe(0);
    now += OPEN_PROGRESS_MS / 2;
    tick();
    expect(applied.at(-1)).toBeCloseTo(0.5);
    now += OPEN_PROGRESS_MS / 4;
    tick();
    expect(applied.at(-1)).toBeCloseTo(easeOpenProgress(0.75));
    now += OPEN_PROGRESS_MS;
    tick();
    expect(applied.at(-1)).toBe(1);
    const calls = applied.length;
    tick();
    tick();
    expect(applied).toHaveLength(calls);
  });

  it('closing mid-way continues from the current value, not from 1', async () => {
    await render(false);
    await render(true);
    tick();
    now += OPEN_PROGRESS_MS / 2;
    tick();
    const mid = applied.at(-1)!;
    expect(mid).toBeCloseTo(0.5);
    await render(false);
    tick();
    expect(applied.at(-1)).toBeCloseTo(mid);
    now += OPEN_PROGRESS_MS;
    tick();
    expect(applied.at(-1)).toBe(0);
  });

  it('prefers-reduced-motion snaps at once', async () => {
    window.matchMedia = ((query: string) => ({ matches: query.includes('reduce') })) as unknown as typeof window.matchMedia;
    await render(false);
    applied = [];
    await render(true);
    expect(applied).toEqual([1]);
    tick();
    expect(applied).toEqual([1]);
  });

  it('re-applies the current value when `apply` changes (a re-cloned model)', async () => {
    await render(true);
    const second: number[] = [];
    await render(true, (p) => second.push(p));
    expect(second).toEqual([1]);
  });
});
