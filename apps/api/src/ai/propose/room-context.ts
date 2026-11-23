import { wallsOf, type LayoutContext } from '@keyif/scene-engine';
import type { RoomDocument, RoomType, Vec2 } from '@keyif/scene-schema';
import type { RoomHomeContext } from '../../homes/homes.service';

/** AI-31 section 3: a kitchen door is a serving source 0.3 m into the room, along the wall's inward normal. */
export const KITCHEN_DOOR_INSET_M = 0.3;

type Leads = LayoutContext['openings'][number];

/**
 * AI-31 section 3 (pure): the room's `LayoutContext` from the document, the home read (`HomesService.contextForRoom`, null for a
 * standalone room) and the brief's room type.
 *
 * - `roomType`: the HomeSpace's, else the brief's, else undefined.
 * - `openings`: one entry per `room.openings` id, sorted by id. A DOOR/OPENING connection that is not stale and names the opening
 *   gives `room` (with the other space's type when it has one) or `outside`; everything else (no connection, a STAIR, a stale row,
 *   a `structureOpenings` id, a design-layer opening merged by `effectiveRoom`) stays `unknown`.
 * - `servingSources`: a `kitchenDoor` for every opening whose other side is a KITCHEN, sorted by id. `kitchenRun` sources are the
 *   engine's business (they come from the layout, not from the home).
 */
export function buildLayoutContext(room: RoomDocument, homeCtx: RoomHomeContext | null, briefRoomType?: RoomType): LayoutContext {
  const roomType = homeCtx?.roomType ?? briefRoomType ?? undefined;
  const zoneTypes = room.zones?.map((z) => ({ zoneId: z.id, roomType: z.roomType }));

  const byOpening = new Map<string, RoomHomeContext['connections'][number]>();
  for (const c of homeCtx?.connections ?? []) {
    if ((c.kind !== 'DOOR' && c.kind !== 'OPENING') || c.stale || !c.ourOpeningId) continue;
    if (!byOpening.has(c.ourOpeningId)) byOpening.set(c.ourOpeningId, c);
  }

  const walls = wallsOf(room.floorPolygon);
  const openings: Leads[] = [];
  const servingSources: LayoutContext['servingSources'] = [];
  for (const o of [...room.openings].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const c = byOpening.get(o.id);
    if (!c) { openings.push({ id: o.id, leadsTo: 'unknown' }); continue; }
    if (c.outside) { openings.push({ id: o.id, leadsTo: 'outside' }); continue; }
    openings.push({ id: o.id, leadsTo: 'room', ...(c.otherRoomType ? { roomType: c.otherRoomType as RoomType } : {}) });
    if (c.otherRoomType !== 'KITCHEN') continue;
    const wall = walls[o.wallIndex];
    if (!wall || !Number.isFinite(wall.length) || wall.length === 0) continue;
    const along = o.offset + o.width / 2;
    const point: Vec2 = [
      wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * KITCHEN_DOOR_INSET_M,
      wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * KITCHEN_DOOR_INSET_M,
    ];
    servingSources.push({ kind: 'kitchenDoor', point, openingId: o.id });
  }

  return { ...(roomType ? { roomType } : {}), ...(zoneTypes ? { zoneTypes } : {}), openings, servingSources };
}
