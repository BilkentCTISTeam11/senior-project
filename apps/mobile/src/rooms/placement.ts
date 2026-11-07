import type { Design, Room } from '@keyif/api-client';
import { isValidDesignId } from '../editor/bridge';

export function placementSearch(value: unknown): string {
  return isValidDesignId(value) ? `?place=${value}` : '';
}

/** The configurator opened from the "Describe it" entry: the AI draft card on top, placement intent kept. */
export function aiConfiguratorPath(place: unknown): string {
  const search = placementSearch(place);
  return `/rooms/configurator?ai=1${search ? `&${search.slice(1)}` : ''}`;
}

export function groupDesignsByRoom(rooms: Room[], designs: Design[]) {
  return rooms.map((room) => ({ room, designs: designs.filter((design) => design.roomId === room.id)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) }));
}
