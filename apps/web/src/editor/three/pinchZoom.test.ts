import { afterEach, describe, expect, it } from 'vitest';
import { OrthographicCamera, PerspectiveCamera, Ray, Vector3 } from 'three';
import { applyPinchZoom, orthographicPinchShift, perspectivePinchShift, pinchCentreNdc, pinchStateOf } from './pinchZoom';
import { resetTouchPositionsForTests as resetPinchForTests, watchTouchPositions as watchPinch } from './touchPositions';

/** Task 65 (B-zoom): a pinch zooms about the point between the fingers. */
const rect = { left: 0, top: 0, width: 400, height: 300 };

function perspective(position: Vector3, target: Vector3) {
  const camera = new PerspectiveCamera(50, 4 / 3, 0.1, 100);
  camera.position.copy(position);
  camera.lookAt(target);
  camera.updateMatrixWorld();
  return camera;
}
/** What the controls' dolly does: the camera moves along its axis toward the target, the orientation stays. */
function dolly(camera: PerspectiveCamera, target: Vector3, radius: number) {
  const direction = camera.position.clone().sub(target).normalize();
  camera.position.copy(target).addScaledVector(direction, radius);
  camera.updateMatrixWorld();
}
const rayThrough = (camera: PerspectiveCamera, ndc: { x: number; y: number }) =>
  new Ray(camera.position.clone(), new Vector3(ndc.x, ndc.y, 0.5).unproject(camera).sub(camera.position).normalize());

describe('perspective pinch', () => {
  const ndc = { x: 0.6, y: -0.3 };

  it.each([
    ['in', 10, 7],
    ['out', 7, 10],
  ])('zooming %s keeps the world line through the pinch centre, and the distance and view direction the controls chose', (_label, before, after) => {
    const target = new Vector3(1, 0.5, 2);
    const camera = perspective(new Vector3(6, 5, 9).sub(target).setLength(before).add(target), target);
    const lineBefore = rayThrough(camera, ndc);
    const previous = pinchStateOf(camera, target);
    const forwardBefore = camera.getWorldDirection(new Vector3());
    dolly(camera, target, after);
    const shift = applyPinchZoom(camera, target, previous, ndc);
    expect(shift.length()).toBeGreaterThan(0.1);
    // The line through the centre is the same line: the camera's old position is on the new ray.
    const lineAfter = rayThrough(camera, ndc);
    expect(lineAfter.direction.clone().cross(lineBefore.origin.clone().sub(lineAfter.origin)).length()).toBeLessThan(1e-6); // distance to the (infinite) line
    expect(lineAfter.direction.distanceTo(lineBefore.direction)).toBeLessThan(1e-6);
    expect(camera.position.distanceTo(target)).toBeCloseTo(after, 6);
    expect(camera.getWorldDirection(new Vector3()).distanceTo(forwardBefore)).toBeLessThan(1e-9);
    // And the camera really got closer / farther along that line by the radius change.
    expect(camera.position.distanceTo(lineBefore.origin)).toBeCloseTo(Math.abs(before - after), 6);
  });

  it('a centre on the view axis, or no change of distance, shifts nothing', () => {
    const target = new Vector3(0, 0, 0);
    const camera = perspective(new Vector3(0, 3, 8), target);
    const previous = pinchStateOf(camera, target);
    dolly(camera, target, 5);
    expect(applyPinchZoom(camera, target, previous, { x: 0, y: 0 }).length()).toBeLessThan(1e-9);
    const state = pinchStateOf(camera, target);
    expect(applyPinchZoom(camera, target, state, { x: 0.8, y: 0.8 }).length()).toBe(0);
  });

  it('the shift is (ray - forward) times the distance change', () => {
    const forward = new Vector3(0, 0, -1);
    const ray = new Vector3(0.2, 0, -1).normalize();
    expect(perspectivePinchShift(forward, ray, 10, 8).distanceTo(ray.clone().sub(forward).multiplyScalar(2))).toBe(0);
  });
});

describe('orthographic pinch (the 2D top view)', () => {
  it('keeps the world point under the pinch centre under it while the zoom changes', () => {
    const camera = new OrthographicCamera(-4, 4, 3, -3, 0.1, 100);
    camera.position.set(2, 10, 2);
    camera.up.set(0, 0, -1);
    const target = new Vector3(2, 0, 2);
    camera.lookAt(target);
    camera.zoom = 1;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    const ndc = { x: 0.5, y: 0.4 };
    const under = () => {
      camera.updateMatrixWorld();
      const point = new Vector3(ndc.x, ndc.y, 0).unproject(camera);
      return point;
    };
    const before = under();
    const previous = pinchStateOf(camera, target);
    // The controls' ortho dolly: only the zoom changes.
    camera.zoom = 2.5;
    camera.updateProjectionMatrix();
    expect(under().distanceTo(before)).toBeGreaterThan(0.5);
    applyPinchZoom(camera, target, previous, ndc);
    expect(under().distanceTo(before)).toBeLessThan(1e-6);
    // The target went with the camera, so the view direction is unchanged.
    expect(target.x - camera.position.x).toBeCloseTo(0, 9);
    expect(target.z - camera.position.z).toBeCloseTo(0, 9);
  });

  it('the shift is zero at the centre of the view', () => {
    const shift = orthographicPinchShift(new Vector3(1, 0, 0), new Vector3(0, 0, -1), 4, 3, { x: 0, y: 0 }, 1, 3);
    expect(shift.length()).toBe(0);
  });
});

describe('pinch centre', () => {
  afterEach(resetPinchForTests);
  const fire = (t: EventTarget, type: string, pointerId: number, x: number, y: number, pointerType = 'touch', isPrimary = false) =>
    t.dispatchEvent(Object.assign(new Event(type), { pointerId, pointerType, isPrimary, clientX: x, clientY: y }));

  it('exists only while exactly two touch pointers are down, and follows their midpoint', () => {
    const t = new EventTarget();
    watchPinch(t as unknown as Window);
    fire(t, 'pointerdown', 1, 100, 100, 'touch', true);
    expect(pinchCentreNdc(rect)).toBeNull();
    fire(t, 'pointerdown', 2, 300, 200);
    const centre = pinchCentreNdc(rect)!; // midpoint (200, 150) is the centre of a 400 x 300 canvas
    expect(centre.x).toBeCloseTo(0, 9);
    expect(centre.y).toBeCloseTo(0, 9);
    fire(t, 'pointermove', 2, 400, 300);
    const moved = pinchCentreNdc(rect)!; // midpoint (250, 200)
    expect(moved.x).toBeCloseTo(0.25, 9);
    expect(moved.y).toBeCloseTo(-1 / 3, 9);
    fire(t, 'pointerdown', 3, 0, 0);
    expect(pinchCentreNdc(rect)).toBeNull();
    fire(t, 'pointerup', 3, 0, 0);
    fire(t, 'pointerup', 2, 0, 0);
    expect(pinchCentreNdc(rect)).toBeNull();
  });

  it('never counts a mouse or a pen, and starts over on the first finger of a new gesture', () => {
    const t = new EventTarget();
    watchPinch(t as unknown as Window);
    fire(t, 'pointerdown', 1, 100, 100, 'touch', true);
    fire(t, 'pointerdown', 2, 100, 100, 'mouse');
    fire(t, 'pointerdown', 3, 100, 100, 'pen');
    expect(pinchCentreNdc(rect)).toBeNull();
    // A lift that never arrived does not leave a ghost finger behind.
    fire(t, 'pointerdown', 4, 200, 100);
    expect(pinchCentreNdc(rect)).not.toBeNull();
    fire(t, 'pointerdown', 5, 50, 50, 'touch', true);
    expect(pinchCentreNdc(rect)).toBeNull();
  });
});
