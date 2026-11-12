import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { throttle } from './throttle';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('sends the first call at once and collapses the rest of the window to the latest, sent at its end', () => {
  const fn = vi.fn();
  const t = throttle(fn, 100);
  t.call(1); t.call(2); t.call(3);
  expect(fn.mock.calls).toEqual([[1]]);
  vi.advanceTimersByTime(99);
  expect(fn).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  expect(fn.mock.calls).toEqual([[1], [3]]);
  vi.advanceTimersByTime(500);
  expect(fn).toHaveBeenCalledTimes(2);
  t.call(4);
  expect(fn.mock.calls.at(-1)).toEqual([4]);
});

it('flush sends now and drops the pending call; cancel drops it', () => {
  const fn = vi.fn();
  const t = throttle(fn, 100);
  t.call(1); t.call(2);
  t.flush(9);
  expect(fn.mock.calls).toEqual([[1], [9]]);
  vi.advanceTimersByTime(300);
  expect(fn).toHaveBeenCalledTimes(2);
  t.call(5); t.call(6);
  t.cancel();
  vi.advanceTimersByTime(300);
  expect(fn.mock.calls.map((c) => c[0])).toEqual([1, 9, 5]);
});
