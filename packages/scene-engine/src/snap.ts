import { type RoomOpening, type Vec2 } from '@keyif/scene-schema';
import { openingCollisionVolumes, type Footprint } from './geometry';
import { footprintOverlapsOpening, type HeightMap } from './openingCollision';
import { wallsOf, type WallSegment } from './polygon';

/** Maximum clear gap at which a floor item is attracted to a wall, in metres. */
export const SNAP_THRESHOLD = 0.12;
/** Small clearance retained after snapping to avoid an exact wall intersection. */
export const SNAP_INSET = 0.0005;

export interface OpeningSnapContext {
  openings: readonly RoomOpening[];
  y: number;
  height: number;
  heightMap?: HeightMap | null;
}

/** LV-8h: gap and along-overlap of a footprint against one face (also used for the raised-edge magnet). */
export interface WallProjection {
  gap: number;
  overlaps: boolean;
}

/**
 * Snaps an oriented floor footprint to nearby, overlapping wall segments.
 *
 * Candidates are ordered by their original clearance, then checked again after
 * each movement so snapping into a corner cannot overshoot a non-perpendicular
 * neighbouring wall.
 *
 * `extraWalls` are further faces to snap against — the sides of columns and interior walls
 * (`structureFaces`, task 40), whose `inwardNormal` points away from the structure into the room.
 */
export function snapFootprintToWalls(
  footprint: Footprint,
  polygon: readonly Vec2[],
  threshold = SNAP_THRESHOLD,
  context?: OpeningSnapContext,
  extraWalls: readonly WallSegment[] = [],
): { cx: number; cz: number; walls: number[] } {
  const walls = [...wallsOf(polygon), ...extraWalls];
  const candidates = walls
    .map((wall) => ({ wall, ...wallProjection(footprint.cx, footprint.cz, footprint, wall) }))
    .filter(({ gap, overlaps }) => overlaps && gap >= 0 && gap <= threshold)
    .sort((a, b) => a.gap - b.gap);

  let cx = footprint.cx;
  let cz = footprint.cz;
  const snappedWalls: number[] = [];
  for (const { wall } of candidates) {
    const { gap, overlaps } = wallProjection(cx, cz, footprint, wall);
    if (!overlaps || gap < 0 || gap > threshold) continue;
    let targetGap = SNAP_INSET;
    if (context) {
      const flush = { ...footprint, cx: cx - wall.inwardNormal[0] * (gap - SNAP_INSET), cz: cz - wall.inwardNormal[1] * (gap - SNAP_INSET) };
      for (const opening of context.openings) {
        if (opening.wallIndex !== wall.index) continue;
        for (const volume of openingCollisionVolumes(wall, opening)) {
          if (!footprintOverlapsOpening(flush, context.y, context.height, context.heightMap, volume)) continue;
          const front = Math.max(...volume.corners.map(([x, z]) =>
            (x - wall.start[0]) * wall.inwardNormal[0] + (z - wall.start[1]) * wall.inwardNormal[1]));
          targetGap = Math.max(targetGap, front + SNAP_INSET);
        }
      }
    }
    const shift = gap - targetGap;
    cx -= wall.inwardNormal[0] * shift;
    cz -= wall.inwardNormal[1] * shift;
    snappedWalls.push(wall.index);
  }
  return { cx, cz, walls: snappedWalls };
}

export function wallProjection(cx: number, cz: number, footprint: Footprint, wall: WallSegment): WallProjection {
  const hw = footprint.width / 2;
  const hd = footprint.depth / 2;
  const c = Math.cos(footprint.rotationY);
  const s = Math.sin(footprint.rotationY);
  // Local X and Z directions on the world XZ plane match footprintCorners().
  const ex: Vec2 = [c, -s];
  const ez: Vec2 = [s, c];
  const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
  const normalExtent = hw * Math.abs(dot(wall.inwardNormal, ex)) + hd * Math.abs(dot(wall.inwardNormal, ez));
  const alongExtent = hw * Math.abs(dot(wall.dir, ex)) + hd * Math.abs(dot(wall.dir, ez));
  const offset: Vec2 = [cx - wall.start[0], cz - wall.start[1]];
  const gap = dot(offset, wall.inwardNormal) - normalExtent;
  const along = dot(offset, wall.dir);
  return { gap, overlaps: along + alongExtent >= 0 && along - alongExtent <= wall.length };
}
