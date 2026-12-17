import type { DesignListItem, Room } from '@keyif/api-client';
import { placementQuery, validCompose } from '../editor/bridge';

/** `?place=<uuid>[&compose=<enc>]` for every placement hop; '' without a valid place (MOD-4: compose never travels alone). */
export function placementSearch(place: unknown, compose?: unknown): string {
  const query = placementQuery(place, compose);
  return query ? `?${query}` : '';
}

/** The configurator opened from the "Describe it" entry: the AI draft card on top, placement intent kept. */
export function aiConfiguratorPath(place: unknown, compose?: unknown): string {
  const search = placementSearch(place, compose);
  return `/rooms/configurator?ai=1${search ? `&${search.slice(1)}` : ''}`;
}

export function groupDesignsByRoom(rooms: Room[], designs: DesignListItem[]) {
  return rooms.map((room) => ({ room, designs: designs.filter((design) => design.roomId === room.id)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) }));
}

/** Guest return target of the room chooser. An over-long or missing `compose` is dropped; a kept one is percent-encoded. */
export function placeReturnTo(slug: unknown, compose?: unknown): string {
  const base = `/product/${typeof slug === 'string' ? slug : ''}`;
  const draft = validCompose(compose);
  return draft ? `${base}/place?compose=${encodeURIComponent(draft)}` : base;
}
