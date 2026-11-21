import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { shiftPoseIntoWindow } from './focusFrame';

/** Where `point` lands on screen (ndc, y up) for a pose. */
function ndcOf(pose: { position: number[]; target: number[]; fov: number }, aspect: number, point: Vector3) {
  const camera = new PerspectiveCamera(pose.fov, aspect, 0.1, 100);
  camera.position.set(pose.position[0]!, pose.position[1]!, pose.position[2]!);
  camera.lookAt(pose.target[0]!, pose.target[1]!, pose.target[2]!);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  return point.clone().project(camera);
}

describe('shiftPoseIntoWindow', () => {
  const pose = { position: [6, 4, 7] as [number, number, number], target: [2, 0.5, 3] as [number, number, number], fov: 50 };
  const aspect = 390 / 844;

  it('puts the target in the middle of the visible window (a bottom sheet covers the lower half)', () => {
    const window = { left: 0, right: 1, top: 0.1, bottom: 0.55 };
    const shifted = shiftPoseIntoWindow(pose, window, aspect);
    const ndc = ndcOf(shifted, aspect, new Vector3(...pose.target));
    expect(ndc.x).toBeCloseTo(0, 5);
    // the window's centre is at 0.325 of the height from the top: ndc y = 1 - 2 * 0.325
    expect(ndc.y).toBeCloseTo(0.35, 5);
  });

  it('keeps the viewing direction, the distance and the lens', () => {
    const shifted = shiftPoseIntoWindow(pose, { left: 0, right: 0.6, top: 0.1, bottom: 0.6 }, 1.6);
    const before = new Vector3(...pose.target).sub(new Vector3(...pose.position));
    const after = new Vector3(...shifted.target).sub(new Vector3(...shifted.position));
    expect(after.length()).toBeCloseTo(before.length(), 8);
    expect(after.normalize().distanceTo(before.normalize())).toBeCloseTo(0, 8);
    expect(shifted.fov).toBe(50);
  });

  it('is the identity for a centred window and works looking straight down', () => {
    expect(shiftPoseIntoWindow(pose, { left: 0, right: 1, top: 0, bottom: 1 }, aspect).position[0]).toBeCloseTo(pose.position[0], 8);
    const down = { position: [3, 9, 3.001] as [number, number, number], target: [3, 0, 3] as [number, number, number], fov: 50 };
    const shifted = shiftPoseIntoWindow(down, { left: 0, right: 1, top: 0.1, bottom: 0.55 }, aspect);
    expect(ndcOf(shifted, aspect, new Vector3(3, 0, 3)).y).toBeCloseTo(0.35, 4);
  });
});
