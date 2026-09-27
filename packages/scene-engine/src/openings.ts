/** Along-wall placement helpers for doors/windows: overlap and default-slot placement. */

export interface WallSpan {
  offset: number;
  width: number;
}

/** True when two openings on the same wall overlap along it; touching edge-to-edge is fine. */
export function openingsOverlap(a: WallSpan, b: WallSpan, epsilon = 1e-6): boolean {
  return a.offset < b.offset + b.width - epsilon && b.offset < a.offset + a.width - epsilon;
}

/**
 * A sensible starting offset for a new opening of `width` on a wall of `wallLength`, clear of
 * `existing` openings already on that wall. Prefers the wall's centre; otherwise the first gap
 * (scanning left to right) wide enough to hold it with `margin` clearance on both sides. Returns
 * `null` when nothing fits — the caller should refuse to add rather than force an overlap.
 */
export function findFreeOffsetOnWall(
  existing: readonly WallSpan[],
  wallLength: number,
  width: number,
  margin = 0.05,
): number | null {
  if (width > wallLength) return null;
  const centred = (wallLength - width) / 2;
  const fits = (offset: number) =>
    offset >= 0 &&
    offset + width <= wallLength + 1e-6 &&
    existing.every((o) => !openingsOverlap(o, { offset, width }));
  if (fits(centred)) return centred;

  // Gaps between occupied spans (and before the first / after the last), each inset by `margin`.
  const sorted = [...existing].sort((a, b) => a.offset - b.offset);
  const bounds: [number, number][] = [];
  let cursor = 0;
  for (const o of sorted) {
    bounds.push([cursor, o.offset]);
    cursor = Math.max(cursor, o.offset + o.width);
  }
  bounds.push([cursor, wallLength]);

  for (const [start, end] of bounds) {
    const from = start + margin;
    const to = end - margin;
    if (to - from >= width) return from;
  }
  return null;
}

export type OpeningResizeError = 'RANGE' | 'TOO_WIDE' | 'TOO_TALL' | 'OVERLAP';

/**
 * Whether resizing an opening (offset unchanged, only width/height/sillHeight) is safe to send to
 * the server — the same fit/overlap rules the API enforces, checked client-side first so a bad
 * value gets an inline message instead of a round trip. `null` means the size is fine.
 */
export function validateOpeningResize(params: {
  offset: number;
  width: number;
  height: number;
  sillHeight: number;
  wallLength: number;
  ceilingHeight: number;
  /** Other openings already on the same wall (not this one). */
  siblings: readonly WallSpan[];
}): OpeningResizeError | null {
  const { offset, width, height, sillHeight, wallLength, ceilingHeight, siblings } = params;
  const inRange = (v: number, min: number, max: number) =>
    Number.isFinite(v) && v >= min && v <= max;
  if (
    !Number.isFinite(offset) ||
    offset < 0 ||
    !inRange(width, 0.3, 6) ||
    !inRange(height, 0.3, 6) ||
    !inRange(sillHeight, 0, 3)
  ) {
    return 'RANGE';
  }
  if (offset + width > wallLength + 1e-6) return 'TOO_WIDE';
  if (sillHeight + height > ceilingHeight + 1e-6) return 'TOO_TALL';
  if (siblings.some((s) => openingsOverlap({ offset, width }, s))) return 'OVERLAP';
  return null;
}
