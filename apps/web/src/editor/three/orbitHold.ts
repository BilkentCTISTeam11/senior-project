/**
 * CV3-05a3 review MJ1/mn2 — how a run member's pointer protocol holds, and hands back, the orbit controls' one-finger
 * rotation. The controls are three-stdlib's `OrbitControls` (what drei's `<OrbitControls>` wraps): its state machine is
 * closure-private, so (unlike three's own class) there is no `_onTouchStart` to re-seed.
 *
 * - `holdOrbitRotation` (every press on a run member): rotation is held by `rotateSpeed = 0`, not by `enableRotate =
 *   false`. With `enableRotate` false the controls ignore the pointerdown in `onTouchStart` (state stays NONE), and
 *   nothing could start the rotation later when the finger turns out to be an orbit; with speed 0 the finger is tracked
 *   as usual (state TOUCH_ROTATE) and the rotate deltas are simply multiplied by zero, moved along with the finger
 *   (`rotateStart` follows every move). Releasing the hold restores the speed: the very next move orbits, with no jump.
 *   A tap therefore still turns nothing (CV3-03c); pinch (dolly and pan) never reads the rotate speed.
 * - `syncOrbitPointer` (a second finger cancels a run drag): the drag sets `enabled` false, so the controls stopped
 *   tracking finger 1 and the pinch would start from where it went down. Two places hold finger 1's position and both
 *   are refreshed before the controls see finger 2: `pointerPositions` (read by the pinch's moves), fed by one
 *   `pointermove` for finger 1 on the document where the controls listen, and the stored pointerdown event itself,
 *   which this version's `handleTouchStartDolly` reads for the start distance (`pointers[0].pageX`): its `pageX/pageY`
 *   are overridden on that event object (`nativeEvent` of the press). Both are no-ops on a controls build that does
 *   not work this way.
 */
interface OrbitLike {
  enableRotate?: boolean;
  rotateSpeed?: number;
  domElement?: HTMLElement | null;
}

/** Holds one-finger rotation until the press ends; returns the release (idempotent), or undefined when nothing to hold. */
export function holdOrbitRotation(controls: unknown, pointerId: number): (() => void) | undefined {
  const orbit = controls as OrbitLike | null;
  if (!orbit || orbit.enableRotate !== true || typeof orbit.rotateSpeed !== 'number' || orbit.rotateSpeed <= 0) return undefined;
  const speed = orbit.rotateSpeed;
  orbit.rotateSpeed = 0;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    orbit.rotateSpeed = speed;
    window.removeEventListener('pointerup', end, true);
    window.removeEventListener('pointercancel', end, true);
    window.removeEventListener('pointerdown', next, true);
  };
  const end = (e: PointerEvent) => {
    if (e.pointerId === pointerId) release();
  };
  // Review R2-S1: a lift that never arrives (a system gesture, the app going to the background, an overlay taking the
  // touch) must not leave rotation off for good. The first finger of the next gesture ends the hold before the orbit
  // controls see it (capture on the window); a member under it starts a new one.
  const next = (e: PointerEvent) => {
    if (e.pointerType === 'touch' && e.isPrimary && e.pointerId !== pointerId) release();
  };
  window.addEventListener('pointerup', end, true);
  window.addEventListener('pointercancel', end, true);
  window.addEventListener('pointerdown', next, true);
  return release;
}

export interface PointerPoint {
  pointerId: number;
  x: number;
  y: number;
  /** The pointerdown event the controls stored for this finger (`ThreeEvent.nativeEvent`). */
  down?: Event;
}

/** Tells the controls where finger 1 is now (they ignore it while `enabled` is false: call this after re-enabling). */
export function syncOrbitPointer(controls: unknown, point: PointerPoint): void {
  if (point.down) {
    try {
      Object.defineProperties(point.down, { pageX: { value: point.x, configurable: true }, pageY: { value: point.y, configurable: true } });
    } catch {
      // A frozen event: the position stays the pointerdown's (the pinch starts from it).
    }
  }
  const doc = (controls as OrbitLike | null)?.domElement?.ownerDocument;
  if (!doc) return;
  const init = { pointerId: point.pointerId, pointerType: 'touch', clientX: point.x, clientY: point.y };
  const event =
    typeof PointerEvent === 'function'
      ? new PointerEvent('pointermove', { ...init, bubbles: true })
      : Object.assign(new Event('pointermove', { bubbles: true }), { ...init, pageX: point.x, pageY: point.y });
  doc.dispatchEvent(event);
}
