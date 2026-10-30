import { type CurtainRail, type RoomOpening, type Vec2 } from '@keyif/scene-schema';
import { WINDOW_SILL_INWARD_REACH } from './geometry';
import { type WallSegment } from './polygon';

/**
 * 54-C: how far in front of the wall face a curtain rail's rod runs. A curtain hangs centred on
 * it, so with this clearance its back stays in front of a window's frame (6 cm) and sill
 * (`WINDOW_SILL_INWARD_REACH`, 12 cm) instead of passing through the glass.
 */
export const CURTAIN_RAIL_STANDOFF = WINDOW_SILL_INWARD_REACH + 0.1;
/** How far a rail added over a window reaches past it on each side, and above its head. */
export const CURTAIN_RAIL_OVERHANG = 0.15;
/** Rails stay this far below the ceiling, so the rod and its brackets fit. */
const CEILING_CLEARANCE = 0.05;

/** A rail for a window: a bit wider than it and a bit above its head, kept on its wall. */
export function railForWindow(
  opening: Pick<RoomOpening, 'wallIndex' | 'offset' | 'width' | 'sillHeight' | 'height'>,
  wall: Pick<WallSegment, 'length'>,
  ceilingHeight: number,
  id: string,
): CurtainRail {
  const start = Math.max(0, opening.offset - CURTAIN_RAIL_OVERHANG);
  const end = Math.min(wall.length, opening.offset + opening.width + CURTAIN_RAIL_OVERHANG);
  return {
    id,
    wallIndex: opening.wallIndex,
    offset: start,
    length: Math.max(0.3, end - start),
    height: Math.min(ceilingHeight - CEILING_CLEARANCE, opening.sillHeight + opening.height + CURTAIN_RAIL_OVERHANG),
  };
}

/**
 * AI-07 E6c: the part of `rail` that belongs to `opening` (the window plus `CURTAIN_RAIL_OVERHANG` on each side, as
 * `railForWindow` would make it), clamped to the rail. A rail the user lengthened, or one over several windows, therefore
 * gives each window only its own span: curtains of a pair are sized and aligned to it, not to the rail's ends.
 */
export function windowRailSpan(
  rail: Pick<CurtainRail, 'offset' | 'length'>,
  opening: Pick<RoomOpening, 'offset' | 'width'>,
): { start: number; end: number } {
  const start = Math.max(rail.offset, opening.offset - CURTAIN_RAIL_OVERHANG);
  const end = Math.min(rail.offset + rail.length, opening.offset + opening.width + CURTAIN_RAIL_OVERHANG);
  return end > start ? { start, end } : { start: rail.offset, end: rail.offset + rail.length };
}

/** The rail on `wallIndex` that a curtain centred `along` the wall hangs from, if any. */
export function railAt(
  rails: readonly CurtainRail[] | undefined,
  wallIndex: number | undefined,
  along: number,
): CurtainRail | null {
  if (wallIndex === undefined) return null;
  return (
    (rails ?? []).find(
      (r) => r.wallIndex === wallIndex && along >= r.offset - 1e-6 && along <= r.offset + r.length + 1e-6,
    ) ?? null
  );
}

/** The rail on `wallIndex` nearest to `along` (for snapping a dragged curtain), if the wall has any. */
export function nearestRail(
  rails: readonly CurtainRail[] | undefined,
  wallIndex: number | undefined,
  along: number,
): CurtainRail | null {
  let best: CurtainRail | null = null;
  let gap = Infinity;
  for (const r of rails ?? []) {
    if (r.wallIndex !== wallIndex) continue;
    const d = along < r.offset ? r.offset - along : along > r.offset + r.length ? along - r.offset - r.length : 0;
    if (d < gap) {
      gap = d;
      best = r;
    }
  }
  return best;
}

/**
 * Where a curtain hangs on `rail`: centred on its rod, at `along` kept within the rail, its top at
 * the rod. Returns the world position of the item's origin (bottom centre).
 */
export function curtainOnRail(
  rail: CurtainRail,
  wall: Pick<WallSegment, 'start' | 'dir' | 'inwardNormal'>,
  along: number,
  height: number,
): { x: number; y: number; z: number; along: number } {
  const a = Math.max(rail.offset, Math.min(rail.offset + rail.length, along));
  const p: Vec2 = [
    wall.start[0] + wall.dir[0] * a + wall.inwardNormal[0] * CURTAIN_RAIL_STANDOFF,
    wall.start[1] + wall.dir[1] * a + wall.inwardNormal[1] * CURTAIN_RAIL_STANDOFF,
  ];
  return { x: p[0], y: Math.max(0, rail.height - height), z: p[1], along: a };
}
