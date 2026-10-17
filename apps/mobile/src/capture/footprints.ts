import type { CaptureRoomInput } from './types';

/** RoomPlan yaw has no higher-side meaning. Snap only orthogonal footprints, sharing
 * the same quarter-turn tolerance and dimension swap for platforms and bulkheads. */
export function axisAlignedFootprint(object: CaptureRoomInput['capturedObjects'][number]) {
  const quarter = Math.round(object.rotationY / (Math.PI / 2));
  if (!Number.isFinite(object.rotationY) || Math.abs(object.rotationY - quarter * Math.PI / 2) > 5 * Math.PI / 180 + 1e-9) return null;
  const swap = Math.abs(quarter % 2) === 1;
  const width = swap ? object.depth : object.width;
  const depth = swap ? object.width : object.depth;
  return { x: object.position.x - width / 2, z: object.position.z - depth / 2, width, depth };
}
