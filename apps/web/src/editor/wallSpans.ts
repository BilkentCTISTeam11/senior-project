/**
 * Task 64 part B: a wall item's centre kept out of the stretches of its wall that a column or interior wall blocks
 * (`blockedWallSpans`). Pure; the store and the wall drag call it.
 */
import { blockedWallSpans, SNAP_INSET, type WallSegment } from '@keyif/scene-engine';
import type { RoomStructure } from '@keyif/scene-schema';

type Span = [number, number];

/** The centre positions (metres along the wall) the item can take: the wall's range minus the blocked spans, as closed intervals. */
function allowedIntervals(spans: readonly Span[], min: number, max: number): Span[] {
  const out: Span[] = [];
  let cursor = min;
  for (const [lo, hi] of spans) {
    // A blocked span is open: its own ends are flush faces, which are allowed (grown by the clearance a room wall gets).
    const start = lo - SNAP_INSET;
    const end = hi + SNAP_INSET;
    if (start >= cursor) out.push([cursor, Math.min(start, max)]);
    cursor = Math.max(cursor, end);
    if (cursor > max) break;
  }
  if (cursor <= max) out.push([cursor, max]);
  return out.filter(([a, b]) => b >= a - 1e-12 && a <= max + 1e-12);
}

/** Whether the item (this width and depth) has any place on `wall` that a structure does not block. */
export function wallHasRoomFor(
  wall: Pick<WallSegment, 'start' | 'dir' | 'inwardNormal' | 'length'>,
  structures: readonly RoomStructure[] | undefined,
  size: { width: number; depth: number },
): boolean {
  if (!structures?.length) return true;
  const min = Math.min(size.width / 2, wall.length / 2);
  const max = Math.max(wall.length - size.width / 2, wall.length / 2);
  return allowedIntervals(blockedWallSpans(wall, structures, size.depth, size.width), min, max).length > 0;
}

/**
 * The centre `along` the wall, moved out of the blocked spans. Free: unchanged (so a free target on the far side of a thin
 * wall is reached, B2). Blocked: with `from` (where the item is now, valid) the first span met on the way from `from` stops it
 * flush at its near face; without `from`, or when `from` is itself blocked, the nearest allowed position. Null when nothing is
 * allowed (the caller leaves the position as it is and validation reports it).
 */
export function clampAlongClear(
  along: number,
  spans: readonly Span[],
  min: number,
  max: number,
  from?: number,
): number | null {
  const target = Math.max(min, Math.min(max, along));
  const allowed = allowedIntervals(spans, min, max);
  const inside = (value: number) => allowed.some(([a, b]) => value >= a - 1e-12 && value <= b + 1e-12);
  if (inside(target)) return target;
  if (allowed.length === 0) return null;
  if (from !== undefined && inside(from)) {
    // The interval `from` is in holds the item until the pointer leaves it: the near end toward the target.
    const home = allowed.find(([a, b]) => from >= a - 1e-12 && from <= b + 1e-12)!;
    return target > from ? home[1] : home[0];
  }
  let best = allowed[0]![0];
  let bestDistance = Infinity;
  for (const [a, b] of allowed) {
    const value = Math.max(a, Math.min(b, target));
    if (Math.abs(value - target) < bestDistance) {
      bestDistance = Math.abs(value - target);
      best = value;
    }
  }
  return best;
}

/**
 * Where a NEW wall item (an add, a floor-to-wall mount, a captured replacement) goes along `wall`: `along` moved out of the
 * stretches a column or interior wall blocks, to the nearest allowed position (no `from`: a new item has no side to stay on).
 * `along` comes back unchanged when it is free or nothing is allowed (the caller keeps it and validation reports it).
 */
export function clearAlong(
  wall: Pick<WallSegment, 'start' | 'dir' | 'inwardNormal' | 'length'>,
  structures: readonly RoomStructure[] | undefined,
  size: { width: number; depth: number },
  along: number,
): number {
  if (!structures?.length) return along;
  const spans = blockedWallSpans(wall, structures, size.depth, size.width);
  if (spans.length === 0) return along;
  const min = Math.min(size.width / 2, wall.length / 2);
  const max = Math.max(wall.length - size.width / 2, wall.length / 2);
  return clampAlongClear(along, spans, min, max) ?? along;
}
