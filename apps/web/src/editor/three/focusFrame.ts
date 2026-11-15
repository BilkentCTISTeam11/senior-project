import { MathUtils, Vector3 } from 'three';
import type { VisibleWindow } from './sunHandleFrame';

export interface FramePose {
  position: [number, number, number];
  target: [number, number, number];
  fov: number;
}

/**
 * M9-5: a focus flight aims the camera at the object; with a panel covering part of the view that puts the object behind the panel on a
 * phone. This slides the whole pose sideways and up/down in the camera's own plane (the viewing direction, the distance and the lens stay)
 * so the target lands in the middle of `window`, the part of the view the panel leaves visible. Pure.
 */
export function shiftPoseIntoWindow(pose: FramePose, window: VisibleWindow, aspect: number): FramePose {
  const position = new Vector3(...pose.position);
  const target = new Vector3(...pose.target);
  const forward = target.clone().sub(position);
  const distance = forward.length();
  if (distance < 1e-6) return pose;
  forward.normalize();
  const right = forward.clone().cross(new Vector3(0, 1, 0));
  // Looking straight down (or up): the screen's right is the world's x.
  if (right.lengthSq() < 1e-8) right.set(1, 0, 0);
  right.normalize();
  const up = right.clone().cross(forward).normalize();
  const halfHeight = distance * Math.tan(MathUtils.degToRad(pose.fov) / 2);
  const ndcX = window.left + window.right - 1;
  const ndcY = 1 - (window.top + window.bottom);
  const delta = right.multiplyScalar(ndcX * halfHeight * aspect).add(up.multiplyScalar(ndcY * halfHeight));
  position.sub(delta);
  target.sub(delta);
  return { position: [position.x, position.y, position.z], target: [target.x, target.y, target.z], fov: pose.fov };
}
