import type { PlacedItem, RoomDocument } from '@keyif/scene-schema';
import {
  alongWall,
  backFaceMidpoint,
  footprintCorners,
  type CeilingMembersField,
  minCeilingOverFootprint,
  nearestMountWall,
  placedItemRotationY,
  wallMountPoint,
  wallsOf,
} from '@keyif/scene-engine';

/** CV2-23 C0b: the room fields the ceiling surface reads, including the (future) ceiling members. */
type CeilingRoomArg = Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight' | 'ceilingAreas' | 'ceilingFrame'> &
  CeilingMembersField;

/** LV-5e: the lowest ceiling over a footprint (centre x, z; size; rotation), the same per-face minimum the validator uses. */
export function lowestCeilingOverFootprint(
  room: CeilingRoomArg,
  x: number,
  z: number,
  size: { width: number; depth: number },
  rotationY: number,
): number {
  return minCeilingOverFootprint(
    room,
    footprintCorners({ cx: x, cz: z, width: size.width, depth: size.depth, rotationY }),
  );
}

export type CeilingItemLike = Pick<PlacedItem, 'anchor' | 'rotationY' | 'wallIndex'> & {
  position: { x: number; z: number };
};

/**
 * The lowest ceiling over a placed item's footprint, at its own position (or `at`), turned the way the item is
 * placed (a wall item takes its wall's rotation).
 */
export function lowestCeilingOverItem(
  room: CeilingRoomArg,
  item: CeilingItemLike,
  size: { width: number; depth: number },
  at: { x: number; z: number } = item.position,
): number {
  return lowestCeilingOverFootprint(room, at.x, at.z, size, placedItemRotationY(item, room.floorPolygon));
}

/**
 * CV2-23 C0d: the lowest ceiling over the footprint a product of `size` would have ON A WALL for the wall-mount guard. An item already
 * on a wall is measured where it is. A floor or surface item that would be remounted is measured where `mountOnWall` puts it: at the
 * nearest mount wall's point (`wallMountPoint`, kept inside the wall's ends) with that wall's rotation, not at its floor pose. Column and
 * interior-wall clearing (`clearAlong`) is not repeated here, so the point can differ from the store's by that nudge. With no wall long
 * enough (the `noWall` refusal covers it) the item's own pose is used.
 */
export function lowestCeilingForWallMount(
  room: CeilingRoomArg,
  item: CeilingItemLike,
  size: { width: number; depth: number },
): number {
  if (item.anchor === 'WALL') return lowestCeilingOverItem(room, item, size);
  const { x: cx, z: cz } = item.position;
  const wall = nearestMountWall(
    wallsOf(room.floorPolygon),
    [cx, cz],
    backFaceMidpoint(cx, cz, item.rotationY, size.depth),
    size.width,
  );
  if (!wall) return lowestCeilingOverItem(room, item, size);
  const { x, z } = wallMountPoint(wall, alongWall(wall, cx, cz), size);
  return lowestCeilingOverFootprint(room, x, z, size, Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]));
}
