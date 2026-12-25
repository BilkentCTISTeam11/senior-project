import { type OrthographicCamera, type PerspectiveCamera, Vector3 } from 'three';
import type { Bounds } from './zoom';

/**
 * The desktop wheel: a mouse wheel zooms, a trackpad's two-finger scroll pans (like two fingers on a phone) and its pinch
 * (a `wheel` with ctrlKey) zooms. Zoom amounts are natural logs of the camera distance factor (positive = farther), so
 * several events add up and ease as one.
 */

/** One mouse notch multiplies the distance by this (OrbitControls' own step was 1 / 0.95 = 1.053 per event). */
export const WHEEL_NOTCH_FACTOR = 1.03;
const NOTCH = Math.log(WHEEL_NOTCH_FACTOR);
/** Browsers send a pinch of scale s as deltaY = -100 ln(s), so this follows the fingers 1:1. */
const PINCH_PER_PX = 0.01;
const PINCH_MAX = 0.25;
/** A pause this long ends a scroll gesture; a momentum tail has none. */
export const GESTURE_GAP_MS = 200;
/** Time constant of the zoom ease: about 95% of the way after 120 ms. */
export const ZOOM_EASE_TAU_MS = 40;
const SETTLED = 0.001;
/** Chrome on macOS sends a mouse wheel as multiples of this. */
const MAC_WHEEL_UNIT = 4.000244140625;

export interface WheelLike {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  shiftKey: boolean;
  wheelDeltaY?: number;
}

export type WheelDevice = 'mouse' | 'trackpad' | 'unsure';

/** What one event says about its device; `unsure` zooms, so a mouse user never loses zoom. */
export function wheelDeviceOf(event: WheelLike): WheelDevice {
  // Read first: Firefox reports a wheel in lines only if the mode is asked before the deltas.
  if (event.deltaMode !== 0) return 'mouse';
  const { deltaX, deltaY, wheelDeltaY = 0 } = event;
  if (deltaX !== 0) return event.shiftKey ? 'mouse' : 'trackpad';
  const size = Math.abs(deltaY);
  if (size === 0) return 'unsure';
  if (size % MAC_WHEEL_UNIT === 0) return 'mouse';
  // A wheel's legacy value counts in notches of 120; a trackpad's is always -3 x deltaY.
  if (wheelDeltaY !== 0 && wheelDeltaY % 120 === 0 && wheelDeltaY !== -3 * deltaY) return 'mouse';
  if (size < 50) return 'trackpad';
  return size >= 100 && Number.isInteger(size) ? 'mouse' : 'unsure';
}

export interface WheelGesture {
  device: WheelDevice;
  at: number;
}

export const newWheelGesture = (): WheelGesture => ({ device: 'unsure', at: -Infinity });

/** The device of the running gesture: the first event that tells decides it until the events pause. */
export function gestureDevice(gesture: WheelGesture, event: WheelLike, now: number): WheelDevice {
  if (now - gesture.at > GESTURE_GAP_MS) gesture.device = 'unsure';
  gesture.at = now;
  if (gesture.device === 'unsure') gesture.device = wheelDeviceOf(event);
  return gesture.device;
}

/** The zoom one event asks for, as ln(distance factor). */
export function wheelZoomLog(event: WheelLike, device: WheelDevice): number {
  const { deltaY } = event;
  if (deltaY === 0) return 0;
  if (event.ctrlKey) {
    // ctrl + a mouse notch is not a pinch.
    if (event.deltaMode === 0 && Math.abs(deltaY) < 50)
      return Math.max(-PINCH_MAX, Math.min(PINCH_MAX, deltaY * PINCH_PER_PX));
    return Math.sign(deltaY) * NOTCH;
  }
  if (device === 'mouse') return Math.sign(deltaY) * NOTCH;
  return NOTCH * Math.sign(deltaY) * Math.min(1, Math.abs(deltaY) / 100);
}

/** `pending` plus `add`, kept inside what is left from `value` to the bounds of a distance. */
export function pendingDolly(distance: number, pending: number, add: number, bounds: Bounds): number {
  const goal = Math.max(bounds.min, Math.min(bounds.max, distance * Math.exp(pending + add)));
  return Math.log(goal / distance);
}

/** The same for an orthographic `zoom`, where farther means a smaller number. */
export function pendingOrthoZoom(zoom: number, pending: number, add: number, bounds: Bounds): number {
  const goal = Math.max(bounds.min, Math.min(bounds.max, zoom * Math.exp(-(pending + add))));
  return -Math.log(goal / zoom);
}

/** The part of `pending` to apply after `elapsedMs`, the same whatever the frame rate. All of it once it is too small to see. */
export function easeStep(pending: number, elapsedMs: number): number {
  const step = pending * (1 - Math.exp(-Math.max(0, elapsedMs) / ZOOM_EASE_TAU_MS));
  return Math.abs(pending - step) < SETTLED ? pending : step;
}

/**
 * The world shift of camera and target for a scroll of `dx`, `dy` px: what OrbitControls' screen-space pan does, so the
 * picture follows the fingers as with two fingers on a phone.
 */
export function wheelPanShift(
  camera: PerspectiveCamera | OrthographicCamera,
  target: Vector3,
  dx: number,
  dy: number,
  viewport: { width: number; height: number },
  out = new Vector3(),
): Vector3 {
  let perPxX: number;
  let perPxY: number;
  if ((camera as PerspectiveCamera).isPerspectiveCamera) {
    const { fov } = camera as PerspectiveCamera;
    perPxX = perPxY = (2 * camera.position.distanceTo(target) * Math.tan((fov * Math.PI) / 360)) / viewport.height;
  } else {
    const o = camera as OrthographicCamera;
    perPxX = (o.right - o.left) / o.zoom / viewport.width;
    perPxY = (o.top - o.bottom) / o.zoom / viewport.height;
  }
  camera.updateMatrix();
  const up = new Vector3().setFromMatrixColumn(camera.matrix, 1);
  return out.setFromMatrixColumn(camera.matrix, 0).multiplyScalar(dx * perPxX).addScaledVector(up, -dy * perPxY);
}
