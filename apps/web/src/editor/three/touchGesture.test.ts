import { afterEach, describe, expect, it } from 'vitest';
import { isMultiTouchGesture, isTouchDown, onSecondFinger, resetTouchGestureForTests, watchTouchGesture } from './touchGesture';

/** A plain event target standing in for the window; jsdom has no PointerEvent, so the events carry its fields. */
function target() {
  const t = new EventTarget();
  watchTouchGesture(t as unknown as Window);
  const fire = (type: string, pointerId: number, pointerType = 'touch', isPrimary = false) =>
    t.dispatchEvent(Object.assign(new Event(type), { pointerId, pointerType, isPrimary }));
  return fire;
}

describe('touch gesture tracking (CV3-03c phone test)', () => {
  afterEach(resetTouchGestureForTests);

  it('reports a pinch until the next gesture starts, even after its last finger lifts', () => {
    const fire = target();
    fire('pointerdown', 1);
    expect(isMultiTouchGesture()).toBe(false);
    fire('pointerdown', 2);
    expect(isMultiTouchGesture()).toBe(true);
    fire('pointerup', 2);
    fire('pointerup', 1);
    // The handler of the last pointerup still sees the pinch it ends.
    expect(isMultiTouchGesture()).toBe(true);
    fire('pointerdown', 3);
    expect(isMultiTouchGesture()).toBe(false);
    fire('pointercancel', 3);
    expect(isMultiTouchGesture()).toBe(false);
  });

  it('ignores mouse and pen pointers', () => {
    const fire = target();
    fire('pointerdown', 1, 'mouse');
    fire('pointerdown', 2, 'touch');
    expect(isMultiTouchGesture()).toBe(false);
  });

  it('starts over on the first finger of a new gesture, even if a lift was never delivered (review S1)', () => {
    const fire = target();
    fire('pointerdown', 1, 'touch', true);
    fire('pointerdown', 2);
    expect(isMultiTouchGesture()).toBe(true);
    // Neither lift arrives (the app went to the background mid-pinch). The next one-finger touch is a new gesture.
    fire('pointerdown', 3, 'touch', true);
    expect(isMultiTouchGesture()).toBe(false);
    fire('pointerup', 3);
    fire('pointerdown', 4, 'touch', true);
    expect(isMultiTouchGesture()).toBe(false);
  });

  it('tells the second-finger listeners about every further finger, never the first, never a mouse (task 65, B3)', () => {
    const t = new EventTarget();
    const heard: number[] = [];
    const stop = onSecondFinger((e) => heard.push(e.pointerId), t as unknown as Window);
    const fire = (type: string, pointerId: number, pointerType = 'touch', isPrimary = false) =>
      t.dispatchEvent(Object.assign(new Event(type), { pointerId, pointerType, isPrimary }));
    fire('pointerdown', 1, 'touch', true);
    expect(isTouchDown(1)).toBe(true);
    fire('pointerdown', 9, 'mouse', true);
    expect(heard).toEqual([]);
    fire('pointerdown', 2);
    fire('pointerdown', 3);
    expect(heard).toEqual([2, 3]);
    fire('pointerup', 2);
    expect(isTouchDown(2)).toBe(false);
    // A new gesture starts over; unsubscribed listeners hear nothing.
    fire('pointerdown', 4, 'touch', true);
    stop();
    fire('pointerdown', 5);
    expect(heard).toEqual([2, 3]);
  });
});
