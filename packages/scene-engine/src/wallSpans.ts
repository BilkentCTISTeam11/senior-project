import { type Vec2 } from '@keyif/scene-schema';
import { wallsOf, type WallSegment } from './polygon';

/**
 * P3-2f §5.5: a vertex-preserving room resize, from the polygon before to the polygon after. Both list the same
 * vertices in the same order, so every `wallIndex` still names the same side.
 */
export interface WallSpanRemap {
  from: readonly Vec2[];
  to: readonly Vec2[];
}

/**
 * Whether a wall got another direction. Corners lie on whole millimetres, so in a turned room rounding alone moves the direction of a wall:
 * by up to 2.4 mm over the shorter of its two lengths, as measured (PRO-V2-14). By distance and not only by angle, because a short wall makes a
 * large angle of a rounded corner. The distance of the two unit vectors, not their cross product: that is 0 for a wall that was reversed.
 */
function isTurned(before: WallSegment, after: WallSegment): boolean {
  const by = Math.hypot(before.dir[0] - after.dir[0], before.dir[1] - after.dir[1]);
  return by > Math.SQRT2 * 1e-3 && by * Math.min(before.length, after.length) > 3e-3;
}

const minCorner = (polygon: readonly Vec2[]): Vec2 => [
  Math.min(...polygon.map(([x]) => x)),
  Math.min(...polygon.map(([, z]) => z)),
];

/**
 * Resizes an axis-aligned rectangle vertex by vertex (P3-2f §5.5 point 1): each vertex keeps its index, a vertex on
 * the min side (within 1 mm) stays, the others move to `min + width` / `min + depth`. Order and winding are kept, so
 * every wall index still names the same side.
 */
export function resizeRectangleKeepingVertices(polygon: readonly Vec2[], width: number, depth: number): Vec2[] {
  const [x0, z0] = minCorner(polygon);
  return polygon.map(([x, z]) => [
    Math.abs(x - x0) <= 1e-3 ? x0 : x0 + width,
    Math.abs(z - z0) <= 1e-3 ? z0 : z0 + depth,
  ]);
}

/**
 * Carries anything stored as `wallIndex` + `offset` (openings, curtain rails) over a vertex-preserving resize, so it
 * stays where it is in the room: its start point keeps its place relative to the room's min corner and is projected
 * onto the same wall of the new polygon. On a rectangle this is the moving-corner rule: on a wall whose start corner
 * moves, `offset' = offset + (newLength - oldLength)`; on a wall whose start corner is fixed, the offset is kept. The
 * result may lie off a shorter wall; fitting it back is the caller's rule. A span whose wall is missing or changed
 * direction, or any span when the vertex count differs, is returned as it is; an unchanged span keeps its object
 * (moves under 1e-7 m are not applied).
 *
 * `anchor` says what stands still: the room's min corner (the default), or the `'sheet'`, where the coordinates count as they are and the
 * outline may grow to the left or up (PRO-V2-14 D5b).
 */
export function remapWallSpans<T extends { wallIndex: number; offset: number }>(
  from: readonly Vec2[],
  to: readonly Vec2[],
  spans: readonly T[],
  { anchor = 'minCorner' }: { anchor?: 'minCorner' | 'sheet' } = {},
): T[] {
  if (from.length !== to.length || from.length < 3) return [...spans];
  const oldWalls = wallsOf(from);
  const newWalls = wallsOf(to);
  const [ox, oz] = anchor === 'sheet' ? [0, 0] : minCorner(from);
  const [nx, nz] = anchor === 'sheet' ? [0, 0] : minCorner(to);
  return spans.map((span) => {
    const before = oldWalls[span.wallIndex];
    const after = newWalls[span.wallIndex];
    if (!before || !after) return span;
    if (isTurned(before, after)) return span;
    const px = before.start[0] + before.dir[0] * span.offset - ox + nx;
    const pz = before.start[1] + before.dir[1] * span.offset - oz + nz;
    const along = (px - after.start[0]) * after.dir[0] + (pz - after.start[1]) * after.dir[1];
    // Rounded to a micrometre so `1.2 + 0.5` is stored as 1.7, not 1.7000000000000002.
    return Math.abs(along - span.offset) < 1e-7 ? span : { ...span, offset: Math.round(along * 1e6) / 1e6 };
  });
}
