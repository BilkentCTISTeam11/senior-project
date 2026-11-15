import type { DesignRoom, ResolvedWallZone } from '@keyif/scene-engine';

/**
 * LV-8f-2 (spec §3.2, §3.3): the wall frame the strip editor and the 3D overlays share. A wall is a rectangle `length x ceilingHeight`; `u` runs along
 * it from the start vertex (as an opening's `offset` does), `y` is the height above the base floor. Pure, no React, no store.
 */
export interface Rect {
  u0: number;
  u1: number;
  y0: number;
  y1: number;
}

/** An opening as a rectangle in the wall frame. */
export const openingRects = (room: Pick<DesignRoom, 'openings'>, wallIndex: number): Rect[] =>
  room.openings
    .filter((o) => o.wallIndex === wallIndex)
    .map((o) => ({ u0: o.offset, u1: o.offset + o.width, y0: o.sillHeight, y1: o.sillHeight + o.height }));

/**
 * The part of `rect` that is NOT covered by the `holes` (scanned openings), as disjoint rectangles: a finish zone over a door or window skips its
 * area (render and price, spec §3.2). Columns of the hole edges, then the free height spans of each column. Pure; the pieces' area is
 * `area(rect) - sum(area(rect ∩ hole))` for openings that do not overlap each other.
 */
export function wallZonePieces(rect: Rect, holes: readonly Rect[]): Rect[] {
  const cuts = [...new Set([rect.u0, rect.u1, ...holes.flatMap((h) => [h.u0, h.u1]).filter((u) => u > rect.u0 && u < rect.u1)])].sort((a, b) => a - b);
  const out: Rect[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const ua = cuts[i]!;
    const ub = cuts[i + 1]!;
    if (ub - ua < 1e-6) continue;
    const mid = (ua + ub) / 2;
    const spans = holes.filter((h) => h.u0 <= mid && mid <= h.u1).sort((a, b) => a.y0 - b.y0);
    let from = rect.y0;
    for (const h of spans) {
      if (h.y0 > from + 1e-6) out.push({ u0: ua, u1: ub, y0: from, y1: Math.min(h.y0, rect.y1) });
      from = Math.max(from, h.y1);
    }
    if (from < rect.y1 - 1e-6) out.push({ u0: ua, u1: ub, y0: from, y1: rect.y1 });
  }
  // Neighbouring columns with the same height span are one piece (fewer quads).
  const merged: Rect[] = [];
  for (const piece of out) {
    const last = merged[merged.length - 1];
    if (last && Math.abs(last.u1 - piece.u0) < 1e-6 && Math.abs(last.y0 - piece.y0) < 1e-6 && Math.abs(last.y1 - piece.y1) < 1e-6) last.u1 = piece.u1;
    else merged.push({ ...piece });
  }
  return merged;
}

/** The wall rectangle of a resolved wall zone. */
export const zoneRect = (z: Pick<ResolvedWallZone, 'from' | 'to' | 'top' | 'bottom'>): Rect => ({ u0: z.from, u1: z.to, y0: z.bottom ?? 0, y1: z.top });

export const r2 = (v: number): number => Math.round(v * 100) / 100;

/** What the strip snaps to along the wall: the wall ends, every opening edge and the 5 cm grid. */
export interface SnapTargets {
  /** u values (along) the point snaps to within the radius. */
  along: number[];
  /** y values (height) the point snaps to: the floor, the ceiling and every opening's sill / head. */
  up: number[];
}

export function snapTargets(room: Pick<DesignRoom, 'openings' | 'ceilingHeight'>, wallIndex: number, length: number): SnapTargets {
  const rects = openingRects(room, wallIndex);
  return {
    along: [0, length, ...rects.flatMap((r) => [r.u0, r.u1])],
    up: [0, room.ceilingHeight, ...rects.flatMap((r) => [r.y0, r.y1])],
  };
}

/** Snaps `v` to the nearest target within `radius` metres, else (grid on) to the 5 cm grid, else to the 1 cm the layer stores. */
export function snapValue(v: number, targets: readonly number[], radius: number, snap: boolean, max: number): number {
  const clamped = Math.max(0, Math.min(max, v));
  if (!snap) return Math.max(0, Math.min(max, r2(clamped)));
  let best = Number.NaN;
  let bd = radius;
  for (const t of targets) {
    const d = Math.abs(t - clamped);
    if (d <= bd) {
      best = t;
      bd = d;
    }
  }
  if (!Number.isNaN(best)) return r2(best);
  return Math.max(0, Math.min(max, r2(Math.round(clamped / 0.05) * 0.05)));
}

/** A drag in the strip: which part of a zone rectangle moves. */
export type StripHandle = 'from' | 'to' | 'top' | 'bottom' | 'body';

export interface RectLimits {
  length: number;
  height: number;
  /** Smallest side (m): the strip never collapses a zone. */
  min: number;
}

/**
 * The rectangle after dragging `handle` to the wall-frame point (`u`, `y`) (both already snapped by the caller). A side moves alone and stops `min`
 * short of its opposite; the body moves both along and up by the pointer's offset from where it was grabbed (`grab`), kept inside the wall.
 * Rounded to 1 cm, as the layer stores it.
 */
export function dragRect(rect: Rect, handle: StripHandle, u: number, y: number, limits: RectLimits, grab?: { u: number; y: number }): Rect {
  const { length, height, min } = limits;
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  if (handle === 'from') return { ...rect, u0: r2(clamp(u, 0, rect.u1 - min)) };
  if (handle === 'to') return { ...rect, u1: r2(clamp(u, rect.u0 + min, length)) };
  if (handle === 'bottom') return { ...rect, y0: r2(clamp(y, 0, rect.y1 - min)) };
  if (handle === 'top') return { ...rect, y1: r2(clamp(y, rect.y0 + min, height)) };
  const du = u - (grab?.u ?? u);
  const dy = y - (grab?.y ?? y);
  const w = rect.u1 - rect.u0;
  const h = rect.y1 - rect.y0;
  const u0 = clamp(rect.u0 + du, 0, length - w);
  const y0 = clamp(rect.y0 + dy, 0, height - h);
  return { u0: r2(u0), u1: r2(u0 + w), y0: r2(y0), y1: r2(y0 + h) };
}

/** A rectangle drawn by dragging between two wall-frame points (any corner order), at least `min` on each side where the wall allows. */
export function rectBetween(a: { u: number; y: number }, b: { u: number; y: number }, limits: RectLimits): Rect | null {
  const u0 = Math.min(a.u, b.u);
  const u1 = Math.max(a.u, b.u);
  const y0 = Math.min(a.y, b.y);
  const y1 = Math.max(a.y, b.y);
  if (u1 - u0 < limits.min || y1 - y0 < limits.min) return null;
  return { u0: r2(Math.max(0, u0)), u1: r2(Math.min(limits.length, u1)), y0: r2(Math.max(0, y0)), y1: r2(Math.min(limits.height, y1)) };
}

/** Smallest side of a drawn zone (m). */
export const MIN_SIDE = 0.05;
