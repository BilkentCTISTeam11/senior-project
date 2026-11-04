/**
 * Task 58-C (B2): one rule for "this was a click, not an orbit/pan drag", shared by every shell pick (opening, wall,
 * floor, structure), the wall pick and the canvas `onPointerMissed`. Press-and-drag keeps orbiting; only a short,
 * still, single-pointer press selects.
 */

/** Pointer travel (px) a click may have, at any moment of the press. */
export const CLICK_MAX_PX = 8;
/** Press duration (ms, pointerdown to pointerup) a click may have. */
export const CLICK_MAX_MS = 450;

export interface PointerSample {
  x: number;
  y: number;
  /** ms (performance.now). */
  t: number;
}

/**
 * Pure: whether a press is a click. `down.travel` is the largest distance the pointer reached during the press
 * (defaults to the release distance); `pointers` the most pointers that were down together during it.
 */
export function isClick(down: PointerSample & { travel?: number }, up: PointerSample, pointers: number): boolean {
  const release = Math.hypot(up.x - down.x, up.y - down.y);
  const travel = Math.max(release, down.travel ?? 0);
  const duration = up.t - down.t;
  return pointers === 1 && travel <= CLICK_MAX_PX && duration >= 0 && duration <= CLICK_MAX_MS;
}

/** The last press that ended as a click, where it ended. Module-level: one canvas is mounted at a time. */
let lastClick: { x: number; y: number; t: number } | null = null;

/** A stale click (its `click` event never came) is not taken by a later, unrelated event. */
const CLICK_EVENT_WINDOW_MS = 1000;

/**
 * Takes the click that just ended at this event's position, once: the first handler to act on a click consumes it, so
 * a wall behind an opening (or the canvas miss handler) cannot act on the same click again.
 */
export function takeClick(event: { clientX: number; clientY: number }, now = performance.now()): boolean {
  const click = lastClick;
  if (!click || now - click.t > CLICK_EVENT_WINDOW_MS) return false;
  if (Math.hypot(event.clientX - click.x, event.clientY - click.y) > CLICK_MAX_PX) return false;
  lastClick = null;
  return true;
}

/** Test seam: records a click as if a press had just ended there. */
export function recordClickForTest(click: { x: number; y: number; t?: number } | null): void {
  lastClick = click ? { x: click.x, y: click.y, t: click.t ?? performance.now() } : null;
}

/**
 * Capture-phase listeners on the canvas element: they see every press before r3f does, track each pointer's travel
 * and how many were down together, and record a finished click for `takeClick`. `onTouchUp` runs for every non-mouse
 * release (S4: a tap never leaves a hover behind).
 */
export function installClickGesture(canvas: HTMLElement, onTouchUp?: () => void): () => void {
  const pointers = new Map<number, PointerSample & { travel: number }>();
  let peak = 0;
  const down = (event: PointerEvent) => {
    // A primary press starts a new gesture: a pointer whose release never reached the canvas (a touch lifted
    // outside it, a lost pointerup) must not make every later click count as a two-pointer gesture.
    if (event.isPrimary !== false) {
      pointers.clear();
      peak = 0;
    }
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, t: performance.now(), travel: 0 });
    peak = Math.max(peak, pointers.size);
    lastClick = null;
  };
  const move = (event: PointerEvent) => {
    const pointer = pointers.get(event.pointerId);
    if (pointer)
      pointer.travel = Math.max(pointer.travel, Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y));
  };
  const up = (event: PointerEvent) => {
    const pointer = pointers.get(event.pointerId);
    const sample = { x: event.clientX, y: event.clientY, t: performance.now() };
    lastClick = pointer && isClick(pointer, sample, peak) ? sample : null;
    pointers.delete(event.pointerId);
    if (pointers.size === 0) peak = 0;
    if (event.pointerType !== 'mouse') onTouchUp?.();
  };
  const cancel = (event: PointerEvent) => {
    pointers.delete(event.pointerId);
    if (pointers.size === 0) peak = 0;
    lastClick = null;
  };
  canvas.addEventListener('pointerdown', down, true);
  canvas.addEventListener('pointermove', move, true);
  canvas.addEventListener('pointerup', up, true);
  canvas.addEventListener('pointercancel', cancel, true);
  return () => {
    canvas.removeEventListener('pointerdown', down, true);
    canvas.removeEventListener('pointermove', move, true);
    canvas.removeEventListener('pointerup', up, true);
    canvas.removeEventListener('pointercancel', cancel, true);
  };
}
