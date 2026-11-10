import { type Camera, type OrthographicCamera, type PerspectiveCamera, Vector3 } from 'three';
import { touchCentreNdc } from './touchPositions';

/**
 * Task 65 (B-zoom): a two-finger pinch zooms about the point between the fingers, not about the orbit target.
 *
 * `zoomToCursor` of the orbit controls would be the obvious switch, but the controls in use (three-stdlib 2.36.1, behind drei)
 * only read the cursor for the mouse wheel and a mouse dolly: a touch dolly never calls `updateMouseParameters`, so the flag has no
 * effect on a pinch. This does the same job after the controls' own dolly step: the dolly moves the camera along its axis by
 * `radiusBefore - radiusAfter`; zooming about the pinch centre moves it along the ray through the centre by the same amount, and
 * the target goes with it (the camera and the target shift together, so the view direction does not change).
 *
 * Touch only: the tracker (touchPositions.ts) sees touch pointers and nothing else, so wheel and mouse zoom keep their feel.
 */

const centre = { x: 0, y: 0 };

/**
 * The centre of the pinch in the canvas' normalised device coordinates, or null unless exactly two touch pointers are down.
 * The returned object is reused: read it before the next call.
 */
export function pinchCentreNdc(rect: { left: number; top: number; width: number; height: number }): { x: number; y: number } | null {
  return touchCentreNdc(rect, centre) ? centre : null;
}

/**
 * Perspective camera: how far the camera and its target move together, after the controls' dolly changed the camera-to-target
 * distance from `radiusBefore` to `radiusAfter`. `forward` is the camera's view direction, `ray` the unit ray through the
 * pinch centre (both unit vectors). Zero when the centre is on the axis or the distance did not change.
 */
export function perspectivePinchShift(forward: Vector3, ray: Vector3, radiusBefore: number, radiusAfter: number, out = new Vector3()): Vector3 {
  return out.copy(ray).sub(forward).multiplyScalar(radiusBefore - radiusAfter);
}

/**
 * Orthographic camera: the shift that keeps the world point under the pinch centre under it while the zoom goes from
 * `zoomBefore` to `zoomAfter`. `right` and `up` are the camera's unit axes, `halfWidth` / `halfHeight` the frustum's half
 * extents at zoom 1.
 */
export function orthographicPinchShift(
  right: Vector3,
  up: Vector3,
  halfWidth: number,
  halfHeight: number,
  ndc: { x: number; y: number },
  zoomBefore: number,
  zoomAfter: number,
  out = new Vector3(),
): Vector3 {
  const k = 1 / zoomBefore - 1 / zoomAfter;
  return out.set(0, 0, 0).addScaledVector(right, ndc.x * halfWidth * k).addScaledVector(up, ndc.y * halfHeight * k);
}

export interface PinchState {
  radius: number;
  zoom: number;
}

/** The camera's current state, as `applyPinchZoom` compares it with the next one. Writes into `out` when given. */
export function pinchStateOf(camera: Camera, target: Vector3, out: PinchState = { radius: 0, zoom: 1 }): PinchState {
  out.radius = camera.position.distanceTo(target);
  out.zoom = (camera as OrthographicCamera).zoom ?? 1;
  return out;
}

const forward = new Vector3();
const ray = new Vector3();
const right = new Vector3();
const up = new Vector3();
const shift = new Vector3();
const nowState: PinchState = { radius: 0, zoom: 1 };

/**
 * After a controls update while two fingers are down: move `camera` and `target` together so the point under the pinch centre
 * stays under it. `previous` is the state before the controls' dolly step. Returns the shift that was applied (zero: none).
 */
export function applyPinchZoom(
  camera: PerspectiveCamera | OrthographicCamera,
  target: Vector3,
  previous: PinchState,
  ndc: { x: number; y: number },
): Vector3 {
  shift.set(0, 0, 0);
  const now = pinchStateOf(camera, target, nowState);
  camera.updateMatrixWorld();
  if ((camera as PerspectiveCamera).isPerspectiveCamera) {
    if (Math.abs(previous.radius - now.radius) < 1e-9) return shift;
    camera.getWorldDirection(forward);
    ray.set(ndc.x, ndc.y, 0.5).unproject(camera).sub(camera.position).normalize();
    perspectivePinchShift(forward, ray, previous.radius, now.radius, shift);
  } else {
    const ortho = camera as OrthographicCamera;
    if (Math.abs(previous.zoom - now.zoom) < 1e-12) return shift;
    right.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
    up.setFromMatrixColumn(camera.matrixWorld, 1).normalize();
    orthographicPinchShift(right, up, (ortho.right - ortho.left) / 2, (ortho.top - ortho.bottom) / 2, ndc, previous.zoom, now.zoom, shift);
  }
  camera.position.add(shift);
  target.add(shift);
  camera.updateMatrixWorld();
  return shift;
}
