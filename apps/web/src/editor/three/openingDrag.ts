import type { Ray } from 'three';
import { clampOpeningOffset, OPENING_END_MARGIN, validateOpeningResize, type WallSegment } from '@keyif/scene-engine';
import type { RoomOpening } from '@keyif/scene-schema';
import type { OpeningEdge, OpeningPlace, OpeningResize } from '../openingMove';
import { onWallPlane } from './wallDrag';

/**
 * GENEL-11: the pure part of dragging a saved door/window on its wall. The opening keeps its distance to the pointer, so it never
 * jumps when it is grabbed. A window also moves up and down.
 */
export interface OpeningGrab {
  wall: WallSegment;
  opening: Pick<RoomOpening, 'type' | 'width' | 'height' | 'offset' | 'sillHeight'>;
  /** Seen from (nearly) straight above: the pointer is followed on the horizontal plane it grabbed, and the height stays. */
  level: number | null;
  along: number;
  y: number;
}

/** From here on (about 65 degrees down) a wall is a thin line on the screen: a few pixels would be metres of its height. */
const FROM_ABOVE = 0.9;
export const isFromAbove = (directionY: number): boolean => Math.abs(directionY) > FROM_ABOVE;
/** Metres a window has to be moved along one axis before it leaves its old value on it: sliding it sideways keeps its height. */
export const KEEP_PLACE = 0.05;

function hit(ray: Ray, wall: WallSegment, level: number | null): { along: number; y: number } | null {
  if (level === null) return onWallPlane(ray, wall, 0);
  if (Math.abs(ray.direction.y) < 1e-6) return null;
  const t = (level - ray.origin.y) / ray.direction.y;
  if (t <= 0) return null;
  const x = ray.origin.x + ray.direction.x * t - wall.start[0];
  const z = ray.origin.z + ray.direction.z * t - wall.start[1];
  return { along: x * wall.dir[0] + z * wall.dir[1], y: level };
}

/**
 * The start of a drag, or null when the pointer's ray says nothing about a place on the wall. A top or bottom `edge` is always followed on
 * the wall: its handle is not shown from above, and next to that limit it must not be one that does nothing.
 */
export function grabOpening(ray: Ray, wall: WallSegment, opening: OpeningGrab['opening'], height: number, edge?: OpeningEdge): OpeningGrab | null {
  const level = edge !== 'top' && edge !== 'bottom' && isFromAbove(ray.direction.y) ? height : null;
  const at = hit(ray, wall, level);
  return at && { wall, opening, level, ...at };
}

const wholeCm = (metres: number, max: number) => {
  const rounded = Math.round(metres * 100) / 100;
  return rounded >= 0 && rounded <= max ? rounded : metres;
};

/**
 * Where the opening is for the pointer's ray now: inside its wall's ends and under the ceiling, in whole centimetres (what the card
 * shows is what is saved). Another opening or a column in the way does not stop it; the drop is refused there.
 */
export function dragOpening(grab: OpeningGrab, ray: Ray, ceilingHeight: number): OpeningPlace | null {
  const at = hit(ray, grab.wall, grab.level);
  if (!at) return null;
  const { wall, opening } = grab;
  const place: OpeningPlace = { offset: opening.offset, sillHeight: opening.sillHeight };
  const isWindow = opening.type === 'WINDOW';
  const keep = isWindow ? KEEP_PLACE : 0.005;

  const end = wall.length - opening.width;
  // One that already stands nearer to a wall's end than the usual margin may stay there.
  const margin = Math.max(0, Math.min(OPENING_END_MARGIN, opening.offset, end - opening.offset));
  const offset = clampOpeningOffset(opening.offset + opening.width / 2 + at.along - grab.along, wall.length, opening.width, margin);
  if (Math.abs(offset - opening.offset) >= keep) place.offset = wholeCm(offset, end);

  if (isWindow && grab.level === null) {
    const top = Math.max(0, ceilingHeight - opening.height);
    const sill = Math.max(0, Math.min(top, opening.sillHeight + at.y - grab.y));
    if (Math.abs(sill - opening.sillHeight) >= keep) place.sillHeight = wholeCm(sill, top);
  }
  return place;
}

/** Hides the float noise of a sum of metres. */
const tidy = (metres: number) => Math.round(metres * 1e6) / 1e6;

/**
 * GENEL-14: the opening with one edge at the pointer: a size in whole centimetres, the opposite edge exactly where it was. What the
 * engine does not accept as a size (`validateOpeningResize`) is not reached: the edge stops at the last one it does, before the wall's
 * ends as the move does. Another opening does not stop it; the drop is refused there. Null when the edge cannot be dragged from here.
 */
export function resizeOpening(grab: OpeningGrab, edge: OpeningEdge, ray: Ray, ceilingHeight: number): OpeningResize | null {
  const { wall, opening } = grab;
  const sideways = edge === 'left' || edge === 'right';
  if (!sideways && grab.level !== null) return null;
  const at = hit(ray, wall, grab.level);
  if (!at) return null;
  const { offset, sillHeight, width, height } = opening;
  const old: OpeningResize = { offset, sillHeight, width, height };
  const outwards = { left: grab.along - at.along, right: at.along - grab.along, top: at.y - grab.y, bottom: grab.y - at.y }[edge];
  const start = Math.round((sideways ? width : height) * 100);
  const wanted = Math.round(((sideways ? width : height) + outwards) * 100);
  if (wanted === start) return old;

  const sized = (cm: number): OpeningResize => {
    const size = cm / 100;
    if (sideways) return { ...old, width: size, offset: edge === 'left' ? tidy(offset + width - size) : offset };
    return { ...old, height: size, sillHeight: edge === 'bottom' ? tidy(sillHeight + height - size) : sillHeight };
  };
  // One that already stands nearer to a wall's end than the usual margin, or above a lowered ceiling, is measured from there.
  const near = Math.max(0, Math.min(OPENING_END_MARGIN, offset));
  const far = Math.max(0, Math.min(OPENING_END_MARGIN, wall.length - offset - width));
  const room = { wallLength: wall.length - near - far, ceilingHeight: Math.max(ceilingHeight, sillHeight + height), siblings: [] };
  const fits = (cm: number) => {
    const next = sized(cm);
    return validateOpeningResize({ ...next, offset: next.offset - near, ...room }) === null;
  };
  if (fits(wanted)) return sized(wanted);
  let [last, beyond] = [start, wanted];
  while (Math.abs(beyond - last) > 1) {
    const middle = Math.trunc((last + beyond) / 2);
    if (fits(middle)) last = middle;
    else beyond = middle;
  }
  return last === start ? old : sized(last);
}
