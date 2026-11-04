/**
 * Task 61-I (phone test 61.9): the orange height/drop handle follows its own finger at the window level for the whole
 * press, instead of relying on R3F to route each move back to the handle mesh. R3F re-raycasts every move from the
 * event target's `offsetX/Y`; when a DOM element appears under the finger mid-press (the drop readout did) the target
 * and those offsets change, and R3F never forwards a native `pointercancel` to object handlers. Window listeners see
 * every move, release and cancel of that pointer, whatever element it lands on.
 */
export interface TrackedPointer {
  onMove: (event: PointerEvent) => void;
  /** Called once, on the pointer's release or cancel (not after `detach`). */
  onEnd: (event: PointerEvent) => void;
}

/** Listens to one pointer on `target` (the window by default) until it ends; returns `detach`. */
export function trackPointer(
  pointerId: number,
  { onMove, onEnd }: TrackedPointer,
  target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window,
): () => void {
  const move = (event: Event) => {
    if ((event as PointerEvent).pointerId === pointerId) onMove(event as PointerEvent);
  };
  const end = (event: Event) => {
    if ((event as PointerEvent).pointerId !== pointerId) return;
    detach();
    onEnd(event as PointerEvent);
  };
  function detach() {
    target.removeEventListener('pointermove', move);
    target.removeEventListener('pointerup', end);
    target.removeEventListener('pointercancel', end);
  }
  target.addEventListener('pointermove', move);
  target.addEventListener('pointerup', end);
  target.addEventListener('pointercancel', end);
  return detach;
}
