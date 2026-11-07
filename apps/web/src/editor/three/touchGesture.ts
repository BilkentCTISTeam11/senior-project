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

/**
 * CV3-05a §6.4 (M2): what a second finger does to a run drag in progress. It runs here, in the window's capture phase,
 * before the orbit controls' own listener sees that finger: the drag is cancelled and the controls re-enabled at once,
 * so they register both fingers of the pinch.
 */
let secondFinger: (() => void) | null = null;
/**
 * Registers the (single) second-finger handler and returns its disposer. The disposer clears the registration only
 * while it is still this handler's: a press that ends late must not drop the handler a newer press registered (review
 * MJ3: a stale handler once re-enabled the controls and cancelled another gesture's hold).
 */
export function onSecondFinger(handler: () => void): () => void {
  secondFinger = handler;
  return () => {
    if (secondFinger === handler) secondFinger = null;
  };
}

const onDown = (e: PointerEvent) => {
  if (e.pointerType !== 'touch') return;
  // The primary pointer is the first finger of a new gesture: forget any finger whose lift was never delivered (a system
  // gesture, the app going to the background, an overlay taking the touch), or the tracker would stay "multi" for good.
  if (e.isPrimary) down.clear();
  if (down.size === 0) multi = false;
  down.add(e.pointerId);
  if (down.size > 1) {
    multi = true;
    const handler = secondFinger;
    secondFinger = null;
    handler?.();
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

/** Tests only: forget every pointer and the listener. */
export function resetTouchGestureForTests(): void {
  secondFinger = null;
  down.clear();
  multi = false;
  installed = false;
}
