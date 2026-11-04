/**
 * CV3-03c phone test: whether the touch gesture under way (or the one that just ended) has had two fingers down at once,
 * i.e. a pinch or a two-finger pan, which the orbit controls own. A run module under the first finger of a pinch must not
 * be selected, nor flag "locked", nor take hover on every finger move: each of those is a store change, a React commit
 * and a sun-shadow redraw in the middle of a zoom.
 *
 * One capture listener set on the window, installed on first use: it sees every pointer before the canvas does. The flag
 * is reset when the next gesture starts (the first finger down), not when the last finger lifts, so the handler of the
 * last `pointerup` still reads the gesture it ends.
 */
const down = new Set<number>();
let multi = false;
let installed = false;

const onDown = (e: PointerEvent) => {
  if (e.pointerType !== 'touch') return;
  // The primary pointer is the first finger of a new gesture: forget any finger whose lift was never delivered (a system
  // gesture, the app going to the background, an overlay taking the touch), or the tracker would stay "multi" for good.
  if (e.isPrimary) down.clear();
  if (down.size === 0) multi = false;
  down.add(e.pointerId);
  if (down.size > 1) multi = true;
};
const onUp = (e: PointerEvent) => {
  if (e.pointerType === 'touch') down.delete(e.pointerId);
};

export function watchTouchGesture(target: Pick<Window, 'addEventListener'> = window): void {
  if (installed) return;
  installed = true;
  target.addEventListener('pointerdown', onDown, true);
  target.addEventListener('pointerup', onUp, true);
  target.addEventListener('pointercancel', onUp, true);
}

export const isMultiTouchGesture = (): boolean => multi;

/** Tests only: forget every pointer and the listener. */
export function resetTouchGestureForTests(): void {
  down.clear();
  multi = false;
  installed = false;
}
