import { type Vec2 } from '@keyif/scene-schema';
import { footprintInsidePolygon } from './geometry';
import { offsetPolygon } from './offset';
import { ensureCounterClockwise, type WallSegment } from './polygon';

/**
 * Perpendicular distance (metres) within which a point counts as lying on a line. Server snapping of a
 * derived region to 1e-6 moves a vertex by far less than this.
 */
export const ON_LINE_TOLERANCE = 1e-5;

/** True when `p` lies within ON_LINE_TOLERANCE of the infinite line through `a`→`b`. */
export function pointOnLine(p: Vec2, a: Vec2, b: Vec2): boolean {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (length < 1e-12) return false;
  const cross = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
  return Math.abs(cross) / length <= ON_LINE_TOLERANCE;
}

/**
 * The parts of the segment `start`→`end` (metres from `start`) that lie on a room wall: a wall
 * counts when both its ends are within ON_LINE_TOLERANCE of the segment's line. Sorted by `from`;
 * overlaps shorter than 1 µm are dropped. The one coincidence rule shared by the raised risers and the
 * dropped-ceiling risers.
 */
export function wallCoveredIntervals(
  walls: readonly WallSegment[],
  start: Vec2,
  end: Vec2,
): { from: number; to: number }[] {
  const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
  if (length < 1e-9) return [];
  const dir: Vec2 = [(end[0] - start[0]) / length, (end[1] - start[1]) / length];
  return walls
    .flatMap((wall): { from: number; to: number }[] => {
      if (!pointOnLine(wall.start, start, end) || !pointOnLine(wall.end, start, end)) return [];
      const t0 = (wall.start[0] - start[0]) * dir[0] + (wall.start[1] - start[1]) * dir[1];
      const t1 = (wall.end[0] - start[0]) * dir[0] + (wall.end[1] - start[1]) * dir[1];
      const from = Math.max(0, Math.min(t0, t1));
      const to = Math.min(length, Math.max(t0, t1));
      return to - from > 1e-6 ? [{ from, to }] : [];
    })
    .sort((a, b) => a.from - b.from);
}

/** Sorted, overlap-merged copy of `intervals` (the covered list clamps but does not merge overlaps). */
export function mergeIntervals(intervals: readonly { from: number; to: number }[]): { from: number; to: number }[] {
  const merged: { from: number; to: number }[] = [];
  for (const i of [...intervals].sort((a, b) => a.from - b.from)) {
    const last = merged[merged.length - 1];
    if (last && i.from <= last.to + 1e-9) last.to = Math.max(last.to, i.to);
    else merged.push({ from: i.from, to: i.to });
  }
  return merged;
}

/** [x, y, z] in metres. */
export type WallCapPoint = [number, number, number];

/**
 * LV-8c: a vertical face lying on a room wall's inner face (a "wall cap"), four corners in 3D metres in a
 * consistent loop, with the normal pointing into the room as [x, z]. The one shape every wall-cap array carries.
 */
export interface WallCapQuad {
  points: [WallCapPoint, WallCapPoint, WallCapPoint, WallCapPoint];
  /** Horizontal unit normal, into the room. */
  normal: Vec2;
}

/**
 * `outline` lies inside `room`, allowing vertices up to ON_LINE_TOLERANCE outside it (a region derived
 * from the room and snapped to 1e-6). Tested against the room grown by the tolerance.
 */
export function outlineInsideRoomTolerant(outline: readonly Vec2[], room: readonly Vec2[]): boolean {
  const grown = offsetPolygon(ensureCounterClockwise(room), ON_LINE_TOLERANCE);
  return footprintInsidePolygon(outline, grown);
}
