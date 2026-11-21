import type { RoomType } from '../generated/prisma/client';

/**
 * P3-2m: the catalogue has no terrace or garden categories; both are outdoor spaces. A room-type filter built from a space
 * (the editor rail, the AI candidate slots) maps TERRACE and GARDEN to OUTDOOR before it reaches a category filter, so an
 * outdoor space still lists the outdoor catalogue. ENTRANCE maps to HALLWAY (the closest catalogue room type; no category lists ENTRANCE, review L3).
 */
export function catalogRoomType<T extends RoomType | string>(roomType: T): Exclude<T, 'TERRACE' | 'GARDEN' | 'ENTRANCE'> | 'OUTDOOR' | 'HALLWAY' {
  if (roomType === 'ENTRANCE') return 'HALLWAY';
  return (roomType === 'TERRACE' || roomType === 'GARDEN' ? 'OUTDOOR' : roomType) as Exclude<T, 'TERRACE' | 'GARDEN' | 'ENTRANCE'> | 'OUTDOOR';
}
