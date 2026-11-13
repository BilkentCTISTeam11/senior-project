import { pointInPolygon } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';

/** P3-6n: a room as the pick resolver needs it (polygon in the home frame, area in m2). */
export interface PickRoom {
  spaceId: string;
  polygon: readonly Vec2[];
  area: number;
}

/**
 * Which room a pick means when the raycast's first hit (`pickedId`) belongs to a nested pair (rooms scanned inside each other).
 * Among the picked room and its nested partners: the smallest one whose polygon holds the ground point `point` (home frame,
 * [x, z]) wins, otherwise the largest. A room that is in no pair, or a missing point, leaves the pick as it is.
 */
export function resolveNestedPick(
  pickedId: string,
  point: Vec2 | null | undefined,
  pairs: readonly { aId: string; bId: string }[],
  rooms: readonly PickRoom[],
): string {
  if (!point || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) return pickedId;
  const ids = new Set<string>([pickedId]);
  for (const p of pairs) {
    if (p.aId === pickedId) ids.add(p.bId);
    else if (p.bId === pickedId) ids.add(p.aId);
  }
  if (ids.size === 1) return pickedId;
  const candidates = rooms.filter((r) => ids.has(r.spaceId) && r.polygon.length >= 3);
  if (candidates.length < 2) return pickedId;
  const byArea = (a: PickRoom, b: PickRoom) => a.area - b.area || a.spaceId.localeCompare(b.spaceId);
  const inside = candidates.filter((r) => pointInPolygon(point, r.polygon)).sort(byArea)[0];
  return (inside ?? [...candidates].sort(byArea).at(-1)!).spaceId;
}
