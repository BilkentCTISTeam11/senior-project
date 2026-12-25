import { openingsOverlap, remapWallSpans, wallsOf, type WallSegment } from '@keyif/scene-engine';
import type { RoomOpening, Vec2 } from '@keyif/scene-schema';

/** What a rectangle resize does to the room's openings (P3-2f §5.5 points 2 and 5). */
export interface ResizedOpenings {
  openings: RoomOpening[];
  /** Some `wallIndex` or `offset` differs from the stored value, so the PATCH must send the openings. */
  changed: boolean;
  /** Openings that would have left their shorter wall and were moved back onto it. */
  moved: number;
  /** Openings wider than their new wall: they block the save. */
  tooWide: number;
  /** Openings (moved back or kept) that now overlap another opening on their wall: they block the save. */
  overlapping: number;
}

const EPSILON = 1e-6;

/** The ids of the openings that cannot stay as they are, in the order of `openings`. */
export interface OpeningFaults {
  /** Wider than their wall. */
  tooWide: string[];
  /** Narrow enough, but past an end of their wall, or on a wall that is not there. */
  offWall: string[];
  /** On top of another opening on their wall. A too wide one already blocks by itself and is not counted here as well. */
  overlapping: string[];
}

/** Whether every opening fits its wall and none lies on another, whatever brought them there. */
export function openingFaults(openings: readonly RoomOpening[], walls: readonly WallSegment[]): OpeningFaults {
  const wide = new Set<string>();
  const off = new Set<string>();
  for (const opening of openings) {
    const wall = walls[opening.wallIndex];
    if (wall && opening.width > wall.length + EPSILON) wide.add(opening.id);
    else if (!wall || opening.offset < -EPSILON || opening.offset + opening.width > wall.length + EPSILON) off.add(opening.id);
  }
  const fitting = openings.filter((o) => !wide.has(o.id));
  const overlapping = fitting.filter((o) =>
    fitting.some((other) => other.id !== o.id && other.wallIndex === o.wallIndex && openingsOverlap(o, other)),
  );
  return { tooWide: [...wide], offWall: [...off], overlapping: overlapping.map((o) => o.id) };
}

/**
 * Carries the openings over a vertex-preserving resize with `remapWallSpans` (each stays where it is in the room), then
 * fits them onto the new walls: one that runs off a shorter wall but still fits is moved back onto it; one wider than
 * its wall is left for the block; after that, any opening overlapping another one on its wall blocks too.
 * `anchor` is that of `remapWallSpans`: the room's min corner (the default), or the `'sheet'` for a drawing that may grow to the left or up.
 */
export function resizeOpenings(
  openings: readonly RoomOpening[],
  from: readonly Vec2[],
  to: readonly Vec2[],
  options: { anchor?: 'minCorner' | 'sheet' } = {},
): ResizedOpenings {
  const walls = wallsOf(to);
  let moved = 0;
  const next = remapWallSpans(from, to, openings, options).map((opening) => {
    const wall = walls[opening.wallIndex];
    if (!wall || opening.width > wall.length + EPSILON) return opening;
    if (opening.offset >= -EPSILON && opening.offset + opening.width <= wall.length + EPSILON) return opening;
    moved += 1;
    const offset = Math.round(Math.min(wall.length - opening.width, opening.offset) * 1e6) / 1e6;
    // Clamped after rounding, so a -1e-6 never reaches the DTO's @Min(0).
    return { ...opening, offset: Math.max(0, offset) };
  });
  const faults = openingFaults(next, walls);
  const changed = next.some((o, i) => o.wallIndex !== openings[i]!.wallIndex || o.offset !== openings[i]!.offset);
  return { openings: next, changed, moved, tooWide: faults.tooWide.length, overlapping: faults.overlapping.length };
}
