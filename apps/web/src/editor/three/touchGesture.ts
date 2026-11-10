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
const secondFingerListeners = new Set<(e: PointerEvent) => void>();

const onDown = (e: PointerEvent) => {
  if (e.pointerType !== 'touch') return;
  // The primary pointer is the first finger of a new gesture: forget any finger whose lift was never delivered (a system
  // gesture, the app going to the background, an overlay taking the touch), or the tracker would stay "multi" for good.
  if (e.isPrimary) down.clear();
  if (down.size === 0) multi = false;
  down.add(e.pointerId);
  if (down.size > 1) {
    multi = true;
    // Task 65 (B3): a second finger may land on empty canvas, where no item handler runs; whoever owns a pending or active
    // drag hears it here, in the capture phase, before the orbit controls see the same event.
    for (const listener of [...secondFingerListeners]) listener(e);
  }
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

/** Whether this touch pointer is down right now (as far as the window has seen). */
export const isTouchDown = (pointerId: number): boolean => down.has(pointerId);

/**
 * Task 65 (B3) + CV3-05a §6.4 (M2): `listener` runs at the pointerdown of every further finger of a gesture (a touch pointerdown while another touch
 * is already down), in the window capture phase. Installs the tracker on first use. Returns the unsubscribe. The run drag
 * (CV3-05a) cancels itself here, before the orbit controls see the finger; the disposer only removes this very listener, so a
 * press that ends late cannot drop the one a newer press registered (review MJ3).
 */
export function onSecondFinger(listener: (e: PointerEvent) => void, target: Pick<Window, 'addEventListener'> = window): () => void {
  watchTouchGesture(target);
  secondFingerListeners.add(listener);
  return () => void secondFingerListeners.delete(listener);
}

/** Tests only: forget every pointer and the listener. */
export function resetTouchGestureForTests(): void {
  down.clear();
  multi = false;
  installed = false;
  secondFingerListeners.clear();
}
