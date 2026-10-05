import type { Design, Room } from '@keyif/api-client';
import { isValidDesignId } from '../editor/bridge';

export function placementSearch(value: unknown): string {
  return isValidDesignId(value) ? `?place=${value}` : '';
}

export function groupDesignsByRoom(rooms: Room[], designs: Design[]) {
  return rooms.map((room) => ({ room, designs: designs.filter((design) => design.roomId === room.id)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) }));
}
