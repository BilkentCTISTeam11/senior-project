import { type RoomDocument } from '@keyif/scene-schema';
import { pointInPolygon, type WallSegment } from './polygon';

/** Metres outside a wall plane before it begins fading out. */
export const HIDE_BELOW = 0.05;
/** Metres inside a wall plane before it begins fading back in. */
export const SHOW_ABOVE = 0.05;

/**
 * Signed camera distance from a wall's infinite plane along its inward normal.
 * Positive values are on the room side of the wall.
 */
export function wallSideDistance(wall: WallSegment, camera: { x: number; z: number }): number {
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

/**
 * Task 57-C: whether the room's ceiling (the plane at `ceilingHeight`, dropped areas and the
 * ceiling frame) should be drawn. Hysteresis is kept only on the way back in: the ceiling returns
 * once the camera is `SHOW_ABOVE` below it. Above the ceiling it is hidden at once, with no margin,
 * because a plane at `h` seen from just above reads as a ledge 10 cm under the slab rim's top
 * (`h + CEILING_EDGE_THICKNESS`).
 */
export function ceilingVisible(cameraY: number, ceilingY: number, previous: boolean): boolean {
  if (cameraY > ceilingY) return false;
  if (cameraY < ceilingY - SHOW_ABOVE) return true;
  return previous;
}

/** Camera height, as a fraction of ceiling height, at and below which the wall-length badges fade fully out. */
const WALL_LABEL_HIDDEN_BELOW = 0.4;
/** Fraction of ceiling height at and above which the wall-length badges are fully shown. */
const WALL_LABEL_SHOWN_ABOVE = 0.9;
/** Fraction-of-ceiling-height band the ceiling-height badge is offered in: roughly eye level. */
const CEILING_LABEL_MIN = 0.15;
const CEILING_LABEL_MAX = 0.75;
/** Half-width of the hysteresis band around each ceiling-label threshold, so a camera hovering
 * right at the edge does not flicker the badge in and out. */
const CEILING_LABEL_MARGIN = 0.05;

export interface RoomMeasureVisibility {
  /** How visible the wall-length badges are: 0 (hidden) to 1 (fully shown). */
  wallLabels: number;
  /** Whether the ceiling-height badge is worth showing from here. */
  ceilingLabel: boolean;
}

/**
 * Room-measurement visibility from the camera's position alone (no orbit target, so it works the
 * same from any camera mode). The wall-length badges fade in linearly as the camera rises toward a
 * bird's-eye view (below 40% of ceiling height they are gone, above 90% fully shown). The
 * ceiling-height badge is the opposite case: it only earns its place from roughly eye level
 * (15%–75% of ceiling height) and only once the camera has stepped outside the room, where the top
 * of a wall would otherwise be off-screen. Both computations are pure and cheap enough to call once
 * a frame from the caller's own damped fade (see RoomShell's ceiling fade for the pattern).
 */
export function roomMeasureAlpha(
  camera: { x: number; y: number; z: number },
  room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight'>,
  previousCeilingLabel: boolean,
): RoomMeasureVisibility {
  const fraction = room.ceilingHeight > 0 ? camera.y / room.ceilingHeight : 0;
  const wallLabels =
    fraction >= WALL_LABEL_SHOWN_ABOVE
      ? 1
      : fraction <= WALL_LABEL_HIDDEN_BELOW
        ? 0
        : (fraction - WALL_LABEL_HIDDEN_BELOW) / (WALL_LABEL_SHOWN_ABOVE - WALL_LABEL_HIDDEN_BELOW);
  const eyeLevel =
    fraction > CEILING_LABEL_MIN + CEILING_LABEL_MARGIN &&
    fraction < CEILING_LABEL_MAX - CEILING_LABEL_MARGIN
      ? true
      : fraction < CEILING_LABEL_MIN - CEILING_LABEL_MARGIN ||
          fraction > CEILING_LABEL_MAX + CEILING_LABEL_MARGIN
        ? false
        : previousCeilingLabel;
  const outside = !pointInPolygon([camera.x, camera.z], room.floorPolygon);
  return { wallLabels, ceilingLabel: eyeLevel && outside };
}
