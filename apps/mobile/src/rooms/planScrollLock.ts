import { useState } from 'react';

/**
 * P3-2g-g R10: a zoomable `FloorPlanCanvas` inside a vertical `ScrollView`. On iOS the scroll view's own pan recognizer
 * takes any number of fingers, and gesture-handler never lets its gestures run together with it, so a two-finger
 * pinch or pan whose centre moves a few points starts a scroll and the plan's pinch and pan fail (the same happens on Android,
 * where the scroll view intercepts the touch). The plan reports a second finger (`onMultiTouch`), and the sheet turns
 * its scroll off until a finger lifts, so the two-finger gesture stays on the plan. One-finger scrolling over the plan
 * is unchanged.
 *
 *   const planScroll = usePlanScrollLock();
 *   <ScrollView scrollEnabled={planScroll.scrollEnabled}>
 *     <FloorPlanCanvas zoomable onMultiTouch={planScroll.onMultiTouch} … />
 */
export function usePlanScrollLock() {
  const [locked, setLocked] = useState(false);
  return { scrollEnabled: !locked, onMultiTouch: setLocked };
}
