import { homePlan, type HomePlanInput, type PlanBounds } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';

/**
 * P3-6h h3.2: the plan extent the stair editor freezes while the lower and upper level stay the same, so moving the stair
 * never rescales the plan: the placed rooms of the given levels (the stair's lower and upper level), the stair footprint
 * as it was when the extent was computed and a margin all round. Unplaced rooms and the strip they sit in are left out.
 * Null when there is nothing to frame. Port of apps/web/src/rooms/stairEditor/fitExtent.ts: keep the two in step.
 */
export function editorFitExtent(
  home: HomePlanInput,
  levelIds: readonly (string | null | undefined)[],
  footprint: readonly Vec2[] | null,
  margin = 1,
): PlanBounds | null {
  const points: Vec2[] = [];
  for (const id of new Set(levelIds)) {
    if (!id) continue;
    for (const room of homePlan(home, id).rooms) if (room.placed && room.polygon.length >= 3) points.push(...room.polygon);
  }
  if (footprint) points.push(...footprint);
  if (points.length === 0) return null;
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const [x, z] of points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX: minX - margin, minZ: minZ - margin, maxX: maxX + margin, maxZ: maxZ + margin };
}

/** The footprint of one stair on its lower level plan (home frame); null when it has none there. */
export function stairFootprintOn(home: HomePlanInput, levelId: string | null | undefined, connectionId: string): Vec2[] | null {
  if (!levelId) return null;
  const stair = homePlan(home, levelId).stairs.find((s) => s.connectionId === connectionId);
  return stair && stair.footprint.length >= 3 ? stair.footprint : null;
}
