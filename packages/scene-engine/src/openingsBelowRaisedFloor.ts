import { type RoomDocument } from '@keyif/scene-schema';
import { wallFloorProfile, type FloorSourcesLike } from './floorProfile';

/** An opening whose sill is more than this far below the floor beside it counts as below the raised floor (1 cm). */
const SILL_TOLERANCE = 0.01;

/** The raised floor must cover at least this much of the opening's span (1 cm). */
const MIN_COVER = 0.01;

export interface OpeningBelowRaisedFloor {
  openingId: string;
  /** The highest floor under the opening span, metres above the base floor. */
  floorHeight: number;
}

/**
 * LV-4m: room-wall openings whose `sillHeight` (measured from the base floor) is more than 1 cm below
 * the highest floor over their span (offset to offset + width). A wall that runs across both levels is
 * sampled along the whole span, and a level counts only when it covers at least 1 cm of the span. Pure
 * helper: the editor shows it as a note; it is not a capture check. Only FLAT spans are read: SLOPE and
 * STAIR spans do not exist yet and would be ignored.
 */
export function openingsBelowRaisedFloor(
  room: FloorSourcesLike & Pick<RoomDocument, 'openings'>,
): OpeningBelowRaisedFloor[] {
  const out: OpeningBelowRaisedFloor[] = [];
  if (!(room.raisedAreas ?? []).length) return out;
  for (const opening of room.openings ?? []) {
    // An opening on a wall that does not exist (stale index) has no floor to compare with.
    if (opening.wallIndex >= room.floorPolygon.length) continue;
    const profile = wallFloorProfile(room, opening.wallIndex);
    const from = opening.offset;
    const to = opening.offset + opening.width;
    let highest = 0;
    for (const span of profile.spans) {
      if (span.kind !== 'FLAT') continue;
      if (Math.min(span.s1, to) - Math.max(span.s0, from) < MIN_COVER) continue;
      if (span.y > highest) highest = span.y;
    }
    if (highest > opening.sillHeight + SILL_TOLERANCE) {
      out.push({ openingId: opening.id, floorHeight: highest });
    }
  }
  return out;
}
