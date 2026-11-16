import pc from 'polygon-clipping';
import { StairParamsSchema, type Vec2 } from '@keyif/scene-schema';
import type { HomePlanLevel, HomePlanSpace } from './homePlan';
import { polygonArea } from './polygon';
import { stairLayout, type StairLayout } from './stairs';
import { stairwellOpening } from './stairwell';
import { stairWellGeometry } from './stairWellGeometry';

/**
 * P3-6h h1.7: do two stairs hit each other? Pure; home frame, metres, polygon-clipping (MIT).
 *
 * - Footprint against footprint, only for stairs whose vertical ranges overlap by more than `STAIR_OVERLAP_MIN_RANGE`
 *   (0.1 m), or that share the lower or the upper space (those always count). Two stairs stacked end to end
 *   (L0 to L1 and L1 to L2) therefore never hit through their footprints.
 * - The floor-level parts of B (its bottom landing and its first tread; the first wedge for a radial stair) against A's
 *   stairwell opening, when B starts on the level A arrives at: B must not stand in the hole A cuts in that floor.
 *   B's whole footprint is not tested against the opening (the upper flights of a stacked stair are above the hole).
 *
 * A hit is an area above `STAIR_OVERLAP_MIN_AREA` (1 cm x 1 cm x 10).
 */
export const STAIR_OVERLAP_MIN_RANGE = 0.1;
export const STAIR_OVERLAP_MIN_AREA = 0.001;

export interface StairOverlapEntry {
  id: string;
  lowerSpaceId: string;
  upperSpaceId: string;
  lowerLevelId: string;
  upperLevelId: string;
  lowerY: number;
  upperY: number;
  layout: StairLayout;
  /** The opening this stair makes in its upper floor (home frame rings). */
  stairwell: readonly (readonly Vec2[])[];
}

type Ring = [number, number][];
type Poly = Ring[];
const toRing = (r: readonly Vec2[]): Ring => r.map(([x, z]) => [x, z] as [number, number]);

function bbox(r: readonly Vec2[]): [number, number, number, number] {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const [x, z] of r) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  }
  return [x0, z0, x1, z1];
}

/** Area of the intersection of two simple polygons (m²). 0 when they are apart, degenerate or the clipper fails on both grids. */
export function polygonIntersectionArea(a: readonly Vec2[], b: readonly Vec2[]): number {
  if (a.length < 3 || b.length < 3) return 0;
  const [ax0, az0, ax1, az1] = bbox(a);
  const [bx0, bz0, bx1, bz1] = bbox(b);
  if (ax1 <= bx0 || bx1 <= ax0 || az1 <= bz0 || bz1 <= az0) return 0;
  const area = (mp: Poly[]) => {
    let s = 0;
    for (const poly of mp) poly.forEach((r, i) => (s += (i === 0 ? 1 : -1) * polygonArea(r as Vec2[])));
    return s;
  };
  try {
    return area(pc.intersection([toRing(a)], [toRing(b)]));
  } catch {
    // Rotated stairs leave shared edges equal only to ~1e-16; retry on a coarse grid (as stairwell.ts does).
    for (const q of [1e-7, 1e-6]) {
      const snap = (r: Ring): Ring => r.map(([x, z]) => [Math.round(x / q) * q, Math.round(z / q) * q] as [number, number]);
      try {
        return area(pc.intersection([snap(toRing(a))], [snap(toRing(b))]));
      } catch {
        /* next grid */
      }
    }
    return 0;
  }
}

/** B's floor-level parts: its bottom landing and its first tread (the first wedge of a radial stair). */
function footParts(layout: StairLayout): Vec2[][] {
  const out: Vec2[][] = [];
  for (const l of layout.landings) if (l.kind === 'BOTTOM') out.push(l.polygon);
  const t = layout.flights[0]?.treads[0];
  if (t) out.push(t.polygon);
  else if (layout.radial && layout.winders[0]) out.push(layout.winders[0].polygon);
  return out;
}

/** B's floor-level parts that stand in A's stairwell opening (m²); 0 unless B starts on the level A arrives at. */
function footInOpening(a: StairOverlapEntry, b: StairOverlapEntry): number {
  if (a.upperLevelId !== b.lowerLevelId) return 0;
  let s = 0;
  for (const part of footParts(b.layout)) for (const ring of a.stairwell) s += polygonIntersectionArea(part, ring);
  return s;
}

/** The overlap area of two stairs (m²), the largest of the footprint hit and the two opening hits. 0 when none applies. */
export function stairPairOverlapArea(a: StairOverlapEntry, b: StairOverlapEntry): number {
  const range = Math.min(a.upperY, b.upperY) - Math.max(a.lowerY, b.lowerY);
  const direct = a.lowerSpaceId === b.lowerSpaceId || a.upperSpaceId === b.upperSpaceId;
  const foot = range > STAIR_OVERLAP_MIN_RANGE || direct ? polygonIntersectionArea(a.layout.footprint, b.layout.footprint) : 0;
  return Math.max(foot, footInOpening(a, b), footInOpening(b, a));
}

export interface StairOverlapHit {
  /** The largest overlap this stair has with any other (m²). */
  area: number;
  /** The connection id of that other stair. */
  otherId: string;
}

/** Every stair that overlaps another (area above `STAIR_OVERLAP_MIN_AREA`), keyed by connection id. */
export function stairOverlaps(entries: readonly StairOverlapEntry[]): Map<string, StairOverlapHit> {
  const out = new Map<string, StairOverlapHit>();
  const note = (id: string, otherId: string, area: number) => {
    const cur = out.get(id);
    if (!cur || area > cur.area) out.set(id, { area, otherId });
  };
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i]!;
      const b = entries[j]!;
      const area = stairPairOverlapArea(a, b);
      if (area > STAIR_OVERLAP_MIN_AREA) {
        note(a.id, b.id, area);
        note(b.id, a.id, area);
      }
    }
  }
  return out;
}

/**
 * The overlap entry of a STAIR connection (or an editor draft) straight from the home: layout and opening are derived
 * here. Null when a space or level is missing or unplaced, both spaces share a level, a height is not finite, the params
 * do not parse or the rise is invalid.
 */
export function stairOverlapEntry(
  input: { levels: readonly HomePlanLevel[]; spaces: readonly Pick<HomePlanSpace, 'id' | 'levelId' | 'elevation' | 'placed'>[] },
  c: { id: string; spaceAId: string | null; spaceBId: string | null; params?: unknown },
): StairOverlapEntry | null {
  const a = c.spaceAId === null ? undefined : input.spaces.find((s) => s.id === c.spaceAId);
  const b = c.spaceBId === null ? undefined : input.spaces.find((s) => s.id === c.spaceBId);
  if (!a || !b || a.levelId === b.levelId || !a.placed || !b.placed) return null;
  const la = input.levels.find((l) => l.id === a.levelId);
  const lb = input.levels.find((l) => l.id === b.levelId);
  if (!la || !lb) return null;
  const lowerY = la.elevation + a.elevation;
  const upperY = lb.elevation + b.elevation;
  if (!Number.isFinite(lowerY) || !Number.isFinite(upperY) || upperY - lowerY < 0.1) return null;
  const parsed = StairParamsSchema.safeParse(c.params);
  if (!parsed.success) return null;
  try {
    const layout = stairLayout(parsed.data, lowerY, upperY);
    if (layout.flights.length === 0 && !layout.radial) return null;
    if (!layout.footprint.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))) return null;
    const well = stairWellGeometry(layout, parsed.data, lowerY, upperY);
    const stairwell = stairwellOpening(layout, upperY, { exclude: well?.exclude ?? [] });
    return { id: c.id, lowerSpaceId: a.id, upperSpaceId: b.id, lowerLevelId: a.levelId, upperLevelId: b.levelId, lowerY, upperY, layout, stairwell };
  } catch {
    return null;
  }
}
