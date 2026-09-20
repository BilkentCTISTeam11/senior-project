import { type WallSegment } from './polygon';

/** Metres outside a wall plane before it begins fading out. */
export const HIDE_BELOW = 0.05;
/** Metres inside a wall plane before it begins fading back in. */
export const SHOW_ABOVE = 0.05;

/**
 * Signed camera distance from a wall's infinite plane along its inward normal.
 * Positive values are on the room side of the wall.
 */
export function wallSideDistance(
  wall: WallSegment,
  camera: { x: number; z: number },
): number {
  return (
    (camera.x - wall.start[0]) * wall.inwardNormal[0] +
    (camera.z - wall.start[1]) * wall.inwardNormal[1]
  );
}

/**
 * Determines which walls should render for a camera position. The interval around each wall
 * plane is hysteretic, preventing a wall from flickering as the camera crosses that plane.
 */
export function nextWallVisibility(
  walls: readonly WallSegment[],
  camera: { x: number; z: number },
  previous: readonly boolean[],
): boolean[] {
  return walls.map((wall, index) => {
    const distance = wallSideDistance(wall, camera);
    if (distance < -HIDE_BELOW) return false;
    if (distance > SHOW_ABOVE) return true;
    return previous[index] ?? true;
  });
}

/**
 * Determines whether a horizontal surface is visible from the side containing the room interior.
 * The margin around the plane retains the previous state to prevent flicker while crossing it.
 */
export function surfaceVisible(
  cameraY: number,
  surfaceY: number,
  roomSide: 'above' | 'below',
  previous: boolean,
): boolean {
  const sideDistance = (cameraY - surfaceY) * (roomSide === 'above' ? 1 : -1);
  if (sideDistance > SHOW_ABOVE) return true;
  if (sideDistance < -HIDE_BELOW) return false;
  return previous;
}
