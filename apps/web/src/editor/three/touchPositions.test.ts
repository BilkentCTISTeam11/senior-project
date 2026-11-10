import { afterEach, describe, expect, it } from 'vitest';
import { livePointerPage, resetTouchPositionsForTests, touchCount, touchPosition, watchTouchPositions } from './touchPositions';

/** Task 65: the positions of the touch pointers that are down, and the live pageX / pageY of a pointerdown event. */
describe('touch positions', () => {
  afterEach(resetTouchPositionsForTests);
  const setup = () => {
    const t = new EventTarget();
    watchTouchPositions(t as unknown as Window);
    return (type: string, pointerId: number, x: number, y: number, pointerType = 'touch', isPrimary = false) => {
      const e = Object.assign(new Event(type), { pointerId, pointerType, isPrimary, clientX: x, clientY: y });
      t.dispatchEvent(e);
      return e as Event & { pageX?: number; pageY?: number };
    };
  };

  it('follows each finger and forgets it on the lift', () => {
    const fire = setup();
    fire('pointerdown', 1, 10, 20, 'touch', true);
    fire('pointerdown', 2, 30, 40);
    fire('pointerdown', 9, 1, 1, 'mouse');
    expect(touchCount()).toBe(2);
    fire('pointermove', 1, 50, 60);
    expect(touchPosition(1)).toEqual({ x: 50, y: 60 });
    fire('pointerup', 1, 0, 0);
    expect(touchCount()).toBe(1);
    expect(touchPosition(1)).toBeUndefined();
  });

  it("makes a touch pointerdown's pageX / pageY read the finger's current position, not where it went down", () => {
    const fire = setup();
    const down = fire('pointerdown', 1, 100, 100, 'touch', true);
    expect([down.pageX, down.pageY]).toEqual([100, 100]);
    fire('pointermove', 1, 250, 130);
    expect([down.pageX, down.pageY]).toEqual([250, 130]);
    // After the lift it falls back to where the finger went down.
    fire('pointerup', 1, 250, 130);
    expect([down.pageX, down.pageY]).toEqual([100, 100]);
  });

  it('leaves a mouse event alone', () => {
    const fire = setup();
    const down = fire('pointerdown', 1, 100, 100, 'mouse', true);
    expect(down.pageX).toBeUndefined();
  });

  it('livePointerPage works on a single event by itself', () => {
    const e = Object.assign(new Event('pointerdown'), { pointerId: 3, clientX: 7, clientY: 8 }) as unknown as PointerEvent;
    livePointerPage(e);
    expect([e.pageX, e.pageY]).toEqual([7, 8]);
  });
});
