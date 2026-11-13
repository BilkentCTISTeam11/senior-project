import type { PlacedItem, RoomDocument } from '@keyif/scene-schema';
import { footprintCorners, minCeilingOverFootprint, placedItemRotationY } from '@keyif/scene-engine';

/** LV-5e: the lowest ceiling over a footprint (centre x, z; size; rotation), the same per-face minimum the validator uses. */
export function lowestCeilingOverFootprint(
  room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight' | 'ceilingAreas' | 'ceilingFrame'>,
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
  room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight' | 'ceilingAreas' | 'ceilingFrame'>,
  item: CeilingItemLike,
  size: { width: number; depth: number },
  at: { x: number; z: number } = item.position,
): number {
  return lowestCeilingOverFootprint(room, at.x, at.z, size, placedItemRotationY(item, room.floorPolygon));
}
