import { useEffect, useEffectEvent } from 'react';

/** Horizontal wheel travel (px) that counts as one swipe. */
const SWIPE_DISTANCE = 40;
/** A gesture (and its momentum tail) ends once the wheel has been quiet this long. */
const GESTURE_IDLE_MS = 220;

/**
 * Two-finger horizontal touchpad swipes on `element`: calls `onStep(1)` for a swipe left (next) and `onStep(-1)`
 * for a swipe right (previous), once per gesture however long its momentum runs. Mostly-vertical wheel movement
 * is left alone so the page still scrolls; horizontal movement is consumed so the browser does not navigate back.
 */
export function useWheelSwipe(element: HTMLElement | null, onStep: (delta: 1 | -1) => void) {
  const step = useEffectEvent(onStep);
  useEffect(() => {
    if (!element) return;
    let travel = 0;
    let fired = false;
    let idle: number | undefined;
    const onWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
      event.preventDefault();
      window.clearTimeout(idle);
      idle = window.setTimeout(() => {
        travel = 0;
        fired = false;
      }, GESTURE_IDLE_MS);
      if (fired) return;
      travel += event.deltaX;
      if (Math.abs(travel) < SWIPE_DISTANCE) return;
      fired = true;
      step(travel > 0 ? 1 : -1);
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      element.removeEventListener('wheel', onWheel);
      window.clearTimeout(idle);
    };
  }, [element]);
}
