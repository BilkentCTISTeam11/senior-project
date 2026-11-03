import { afterEach, describe, expect, it } from 'vitest';
import { isMultiTouchGesture, resetTouchGestureForTests, watchTouchGesture } from './touchGesture';

/** A plain event target standing in for the window; jsdom has no PointerEvent, so the events carry its fields. */
function target() {
  const t = new EventTarget();
  watchTouchGesture(t as unknown as Window);
  const fire = (type: string, pointerId: number, pointerType = 'touch') =>
    t.dispatchEvent(Object.assign(new Event(type), { pointerId, pointerType }));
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
});
