import { OrthographicCamera, PerspectiveCamera } from 'three';
import { afterEach, expect, it } from 'vitest';
import { cameraHeadingRad, currentViewHeadingRad, PLAN_HEADING_RAD, registerViewCamera } from './viewHeading';
import { useEditorStore } from './editor.store';

const cameraAt = (from: [number, number, number], to: [number, number, number]) => {
  const camera = new PerspectiveCamera();
  camera.position.set(...from);
  camera.lookAt(...to);
  camera.updateMatrixWorld(true);
  return camera;
};
let off: (() => void) | null = null;
afterEach(() => { off?.(); off = null; useEditorStore.setState({ cameraMode: 'ORBIT' }); });

it('the heading is the floor angle of the look direction in the rotationY convention (forward = (sin θ, cos θ))', () => {
  expect(cameraHeadingRad(cameraAt([0, 1.5, 0], [0, 1.5, 1]))).toBe(0); // looking along +z
  expect(cameraHeadingRad(cameraAt([0, 1.5, 0], [1, 1.5, 0]))).toBeCloseTo(Math.PI / 2, 3); // +x
  expect(Math.abs(cameraHeadingRad(cameraAt([0, 1.5, 0], [0, 1.5, -1]))!)).toBeCloseTo(Math.PI, 3); // -z
  expect(cameraHeadingRad(cameraAt([0, 1.5, 0], [-1, 1.5, 0]))).toBeCloseTo(-Math.PI / 2, 3); // -x
});

it('a tilted orbit camera uses the floor projection of where it looks (pitch does not matter)', () => {
  expect(cameraHeadingRad(cameraAt([-3, 4, 0], [0, 0, 0]))).toBeCloseTo(Math.PI / 2, 3);
});

it('a camera looking straight down uses its screen-up direction, so a top view still has a heading', () => {
  const camera = new PerspectiveCamera();
  camera.position.set(0, 10, 0);
  camera.up.set(1, 0, 0); // screen up = +x on the floor
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);
  expect(cameraHeadingRad(camera)).toBeCloseTo(Math.PI / 2, 3);
  const ortho = new OrthographicCamera(-5, 5, 5, -5);
  ortho.position.set(0, 10, 0);
  ortho.up.set(0, 0, -1);
  ortho.lookAt(0, 0, 0);
  ortho.updateMatrixWorld(true);
  expect(Math.abs(cameraHeadingRad(ortho)!)).toBeCloseTo(Math.PI, 3);
});

it('the plan is north-up: screen up (room -z) is its heading; no registered camera in 3D gives none (never guessed)', () => {
  useEditorStore.setState({ cameraMode: 'FLOOR_PLAN' });
  expect(currentViewHeadingRad()).toBe(PLAN_HEADING_RAD);
  useEditorStore.setState({ cameraMode: 'ORBIT' });
  expect(currentViewHeadingRad()).toBeUndefined();
  off = registerViewCamera(() => cameraAt([0, 1.5, 0], [1, 1.5, 0]));
  expect(currentViewHeadingRad()).toBeCloseTo(Math.PI / 2, 3);
  off(); off = null;
  expect(currentViewHeadingRad()).toBeUndefined();
});

it('the heading is rounded so a camera that has not really moved gives the same value', () => {
  const a = cameraHeadingRad(cameraAt([0, 1.5, 0], [1, 1.5, 0.0001]))!;
  const b = cameraHeadingRad(cameraAt([0, 1.5, 0], [1, 1.5, 0.00012]))!;
  expect(a).toBe(b);
});
