import { spaceToHome, type Vec2 } from '@keyif/scene-schema';
import type { HomePlanInput } from './homePlan';
import { polygonArea } from './polygon';
import { polygonIntersectionArea } from './stairOverlap';

/** Share of the smaller room's area that must overlap for two rooms to count as scanned inside each other. */
export const NESTED_OVERLAP_SHARE = 0.3;

/** P3-6n: two rooms of one level whose floors overlap by `share` (intersection area / the smaller area) > `NESTED_OVERLAP_SHARE`. */
export interface NestedPair {
  /** Pair key is `${aId}|${bId}` (as `PlacementAlignResidual.pairKey` for a room overlap). */
  aId: string;
  bId: string;
  share: number;
}

/** Intersection area / smaller area of two polygons in one frame; 0 when the smaller one is degenerate. */
export function nestedShare(pa: readonly Vec2[], pb: readonly Vec2[]): number {
  const smaller = Math.min(polygonArea(pa as Vec2[]), polygonArea(pb as Vec2[]));
  if (!(smaller > 0)) return 0;
  return polygonIntersectionArea(pa, pb) / smaller;
}

/** True when the pair counts as nested (`nestedShare` > `NESTED_OVERLAP_SHARE`). */
export function isNested(pa: readonly Vec2[], pb: readonly Vec2[]): boolean {
  const smaller = Math.min(polygonArea(pa as Vec2[]), polygonArea(pb as Vec2[]));
  return smaller > 0 && polygonIntersectionArea(pa, pb) > NESTED_OVERLAP_SHARE * smaller;
}

/** Nested pairs among polygons that already share one frame; only same-`levelId` items pair. Pairs follow the input order (a before b). */
export function nestedPairsOfPolygons(items: readonly { id: string; levelId: string; poly: readonly Vec2[] }[]): NestedPair[] {
  const out: NestedPair[] = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i]!, b = items[j]!;
      if (a.levelId !== b.levelId || !isNested(a.poly, b.poly)) continue;
      out.push({ aId: a.id, bId: b.id, share: nestedShare(a.poly, b.poly) });
    }
  }
  return out;
}

/**
 * P3-6n: the placed, valid rooms of each level that overlap by more than `NESTED_OVERLAP_SHARE` of the smaller one (rooms scanned
 * inside each other). Home frame; ids sorted inside a pair (aId < bId) and pairs sorted by key.
 */
export function nestedPairs(home: Pick<HomePlanInput, 'levels' | 'spaces'>): NestedPair[] {
  const items: { id: string; levelId: string; poly: Vec2[] }[] = [];
  for (const s of home.spaces) {
    const level = home.levels.find((l) => l.id === s.levelId);
    const fp = s.room.floorPolygon;
    if (!level || !s.placed || s.room.invalid || fp.length < 3) continue;
    if (!fp.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])) || !Number.isFinite(s.x) || !Number.isFinite(s.z) || !Number.isFinite(s.rotationY)) continue;
    items.push({
      id: s.id,
      levelId: s.levelId,
      poly: fp.map((p) => {
        const h = spaceToHome(s, level.elevation, [p[0], p[1]]);
        return [h.x, h.z] as Vec2;
      }),
    });
  }
  items.sort((p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0));
  return nestedPairsOfPolygons(items);
}
