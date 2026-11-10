/**
 * Task 65: where the touch pointers that are down are right now, kept from window capture listeners (they run before the orbit
 * controls' own listeners on the canvas and the document).
 *
 * Two users:
 * - the pinch-centre zoom (pinchZoom.ts) needs the midpoint of the two fingers;
 * - the orbit controls (three-stdlib 2.36.1) keep each finger's pointerdown EVENT and read `pageX` / `pageY` of it when a second
 *   finger lands (`handleTouchStartDolly` / `handleTouchStartPan`). That is the position where the finger went down, not where it
 *   is: after a finger has moved 150 px (an item drag that a second finger then cancels) the first pinch frame would jump the
 *   view. `livePointerPage` makes those two fields of a touch pointerdown event read the finger's current position instead.
 */
const touches = new Map<number, { x: number; y: number }>();
let installed = false;

const track = (e: PointerEvent) => {
  if (e.pointerType !== 'touch') return;
  const position = touches.get(e.pointerId);
  if (position) {
    position.x = e.clientX;
    position.y = e.clientY;
  } else touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
};
const forget = (e: PointerEvent) => {
  if (e.pointerType === 'touch') touches.delete(e.pointerId);
};

const scrollOf = (axis: 'scrollX' | 'scrollY') => (typeof window === 'undefined' ? 0 : window[axis] || 0);

/** `pageX` / `pageY` of this touch pointerdown event follow the finger from now on (see the file comment). */
export function livePointerPage(e: PointerEvent): void {
  const id = e.pointerId;
  const x0 = e.clientX;
  const y0 = e.clientY;
  Object.defineProperty(e, 'pageX', { configurable: true, get: () => (touches.get(id)?.x ?? x0) + scrollOf('scrollX') });
  Object.defineProperty(e, 'pageY', { configurable: true, get: () => (touches.get(id)?.y ?? y0) + scrollOf('scrollY') });
}

const onDown = (e: PointerEvent) => {
  if (e.pointerType !== 'touch') return;
  // The first finger of a gesture: forget any finger whose lift never arrived.
  if (e.isPrimary) touches.clear();
  track(e);
  livePointerPage(e);
};

/** Starts tracking touch pointers (once). */
export function watchTouchPositions(target: Pick<Window, 'addEventListener'> = window): void {
  if (installed) return;
  installed = true;
  target.addEventListener('pointerdown', onDown, true);
  target.addEventListener('pointermove', track, true);
  target.addEventListener('pointerup', forget, true);
  target.addEventListener('pointercancel', forget, true);
}

export const touchCount = (): number => touches.size;

/** The current position of a touch pointer that is down (CSS px), or undefined. */
export const touchPosition = (pointerId: number): { x: number; y: number } | undefined => touches.get(pointerId);

/**
 * The midpoint of the two fingers in the canvas' normalised device coordinates, written into `out`; false unless exactly two
 * touch pointers are down (one finger orbits or pans; a third leaves the pinch to the controls).
 */
export function touchCentreNdc(rect: { left: number; top: number; width: number; height: number }, out: { x: number; y: number }): boolean {
  if (touches.size !== 2) return false;
  let sx = 0;
  let sy = 0;
  for (const p of touches.values()) {
    sx += p.x;
    sy += p.y;
  }
  out.x = ((sx / 2 - rect.left) / rect.width) * 2 - 1;
  out.y = -(((sy / 2 - rect.top) / rect.height) * 2 - 1);
  return true;
}

/** Tests only. */
export function resetTouchPositionsForTests(): void {
  touches.clear();
  installed = false;
}
