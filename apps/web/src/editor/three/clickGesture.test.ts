// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLICK_MAX_MS, CLICK_MAX_PX, installClickGesture, isClick, recordClickForTest, takeClick } from './clickGesture';

afterEach(() => {
  recordClickForTest(null);
  vi.useRealTimers();
});

describe('isClick (58-C B2)', () => {
  const down = { x: 100, y: 100, t: 1000 };
  it.each([
    ['a still, short, single press', { x: 100, y: 100, t: 1100 }, 1, undefined, true],
    ['released exactly 8 px away', { x: 100 + CLICK_MAX_PX, y: 100, t: 1100 }, 1, undefined, true],
    ['released 9 px away (an orbit/pan)', { x: 109, y: 100, t: 1100 }, 1, undefined, false],
    ['moved 20 px and came back', { x: 100, y: 100, t: 1100 }, 1, 20, false],
    ['held exactly 450 ms', { x: 100, y: 100, t: 1000 + CLICK_MAX_MS }, 1, undefined, true],
    ['held 451 ms (a press-and-hold)', { x: 100, y: 100, t: 1451 }, 1, undefined, false],
    ['two fingers (pinch)', { x: 100, y: 100, t: 1100 }, 2, undefined, false],
    ['a clock running backwards', { x: 100, y: 100, t: 900 }, 1, undefined, false],
  ])('%s', (_name, up, pointers, travel, expected) => {
    expect(isClick({ ...down, travel }, up, pointers)).toBe(expected);
  });
});

describe('takeClick', () => {
  it('is taken once, at the release point, and only while fresh', () => {
    recordClickForTest({ x: 10, y: 10, t: 0 });
    expect(takeClick({ clientX: 30, clientY: 10 }, 10)).toBe(false); // somewhere else
    expect(takeClick({ clientX: 12, clientY: 11 }, 2000)).toBe(false); // stale
    recordClickForTest({ x: 10, y: 10, t: 0 });
    expect(takeClick({ clientX: 12, clientY: 11 }, 10)).toBe(true);
    // The wall behind an opening (or the canvas miss) cannot act on the same click again.
    expect(takeClick({ clientX: 12, clientY: 11 }, 11)).toBe(false);
  });
});

describe('installClickGesture', () => {
  const pointer = (type: string, init: { id?: number; x: number; y: number; pointerType?: string; primary?: boolean }) =>
    Object.assign(new Event(type), {
      pointerId: init.id ?? 1,
      clientX: init.x,
      clientY: init.y,
      pointerType: init.pointerType ?? 'mouse',
      isPrimary: init.primary ?? (init.id ?? 1) === 1,
    });

  it('records a click, refuses a drag and a two-finger tap, and clears the touch hover on a tap', () => {
    const canvas = document.createElement('canvas');
    const onTouchUp = vi.fn();
    const stop = installClickGesture(canvas, onTouchUp);
    canvas.dispatchEvent(pointer('pointerdown', { x: 50, y: 50 }));
    canvas.dispatchEvent(pointer('pointerup', { x: 52, y: 51 }));
    expect(takeClick({ clientX: 52, clientY: 51 })).toBe(true);
    expect(onTouchUp).not.toHaveBeenCalled();

    // A press that wanders off and comes back is a drag.
    canvas.dispatchEvent(pointer('pointerdown', { x: 50, y: 50 }));
    canvas.dispatchEvent(pointer('pointermove', { x: 90, y: 50 }));
    canvas.dispatchEvent(pointer('pointerup', { x: 50, y: 50 }));
    expect(takeClick({ clientX: 50, clientY: 50 })).toBe(false);

    // Two fingers down together never select, even when the last one lifts still.
    canvas.dispatchEvent(pointer('pointerdown', { id: 1, x: 50, y: 50, pointerType: 'touch' }));
    canvas.dispatchEvent(pointer('pointerdown', { id: 2, x: 80, y: 50, pointerType: 'touch' }));
    canvas.dispatchEvent(pointer('pointerup', { id: 2, x: 80, y: 50, pointerType: 'touch' }));
    canvas.dispatchEvent(pointer('pointerup', { id: 1, x: 50, y: 50, pointerType: 'touch' }));
    expect(takeClick({ clientX: 50, clientY: 50 })).toBe(false);
    expect(onTouchUp).toHaveBeenCalledTimes(2);

    // A single tap selects.
    canvas.dispatchEvent(pointer('pointerdown', { x: 20, y: 20, pointerType: 'touch' }));
    canvas.dispatchEvent(pointer('pointerup', { x: 21, y: 20, pointerType: 'touch' }));
    expect(takeClick({ clientX: 21, clientY: 20 })).toBe(true);

    // A touch whose release was lost does not turn the next mouse click into a two-pointer gesture.
    canvas.dispatchEvent(pointer('pointerdown', { id: 7, x: 20, y: 20, pointerType: 'touch' }));
    canvas.dispatchEvent(pointer('pointerdown', { id: 1, x: 60, y: 60 }));
    canvas.dispatchEvent(pointer('pointerup', { id: 1, x: 60, y: 60 }));
    expect(takeClick({ clientX: 60, clientY: 60 })).toBe(true);

    // A long press does not.
    vi.useFakeTimers({ toFake: ['performance'] });
    canvas.dispatchEvent(pointer('pointerdown', { x: 20, y: 20 }));
    vi.advanceTimersByTime(600);
    canvas.dispatchEvent(pointer('pointerup', { x: 20, y: 20 }));
    expect(takeClick({ clientX: 20, clientY: 20 })).toBe(false);
    stop();
  });
});
