import { spaceToHome, Vec2Schema, type Vec2 } from '@keyif/scene-schema';
import { closeRings, convexHull, simplifyRing, unionMulti, type MultiPoly2 } from '@keyif/scene-engine';
import { z } from 'zod';

/** P3-8a §5.1 constants: closing distance (gaps up to 0.5 m fill in), simplification start tolerance and the vertex cap. */
export const FOOTPRINT_CLOSE = 0.25;
export const FOOTPRINT_TOLERANCE = 0.05;
export const FOOTPRINT_MAX_VERTICES = 64;
/** Per-process cache size; the key carries `home.updatedAt`, so without a cap it would grow with every edit. */
export const FOOTPRINT_CACHE_MAX = 2000;

const PolygonSchema = z.array(Vec2Schema).min(3);

/** One placed, indoor space as the footprint query reads it: `rooms.floor_polygon` (room-local) and the space pose. */
export interface FootprintSpaceRow {
  floorPolygon: unknown;
  x: number;
  z: number;
  rotationY: number;
}

/** Room-local floor polygons moved into the home frame; a malformed polygon is skipped (a degraded space never fails the building). */
export function homeFramePolygons(rows: readonly FootprintSpaceRow[]): Vec2[][] {
  const out: Vec2[][] = [];
  for (const row of rows) {
    const parsed = PolygonSchema.safeParse(row.floorPolygon);
    if (!parsed.success || ![row.x, row.z, row.rotationY].every(Number.isFinite)) continue;
    out.push(parsed.data.map((p) => {
      const h = spaceToHome({ x: row.x, z: row.z, rotationY: row.rotationY, elevation: 0 }, 0, p);
      return [h.x, h.z] as Vec2;
    }));
  }
  return out;
}

/**
 * Every ring of `mp` simplified (holes too) to at most `max` vertices: the tolerance doubles from `tol` until the ring
 * fits, and the vertex cap wins (a convex hull when doubling cannot get there; a ring that stays degenerate is dropped).
 */
export function capRings(mp: MultiPoly2, tol = FOOTPRINT_TOLERANCE, max = FOOTPRINT_MAX_VERTICES): MultiPoly2 {
  const cap = (ring: readonly Vec2[], outer: boolean): Vec2[] | null => {
    let t = tol;
    let r: Vec2[] = simplifyRing(ring, t, 3);
    for (let i = 0; i < 14 && r.length > max; i++) {
      t *= 2;
      r = simplifyRing(ring, t, 3);
    }
    if (r.length > max) r = outer ? convexHull(r) : [];
    return r.length >= 3 ? r : null;
  };
  const out: MultiPoly2 = [];
  for (const poly of mp) {
    const rings = poly.map((ring, i) => cap(ring, i === 0));
    if (!rings[0]) continue;
    out.push(rings.filter((r): r is Vec2[] => r !== null));
  }
  return out;
}

export interface ClosedFootprint {
  /** Multi-polygon in the home frame: polygons of rings (outer first, holes after), closed ring lists without the repeated first point. */
  outline: MultiPoly2;
  /** True when a clipping step threw and the grow-only (un-closed) outline, or the raw room polygons, were used. */
  fallback: boolean;
}

/**
 * The closed, simplified outline of a set of room polygons (home frame). Separately scanned rooms leave 0.10-0.40 m gaps, so
 * the union is closed with `closeRings(…, 0.25)`; as in `levelOutline` of the home shell, a clipping failure falls back
 * (to the union alone, and to the raw polygons when even the union throws). Empty input gives an empty outline.
 */
export function closeFootprint(polys: readonly (readonly Vec2[])[]): ClosedFootprint {
  const parts: MultiPoly2 = polys.map((p) => [p.map((q) => [q[0], q[1]] as Vec2)]);
  if (parts.length === 0) return { outline: [], fallback: false };
  let union: MultiPoly2;
  try {
    union = unionMulti(parts.map((p) => [p]));
  } catch {
    return { outline: capRings(parts), fallback: true };
  }
  try {
    return { outline: capRings(closeRings(union, FOOTPRINT_CLOSE)), fallback: false };
  } catch {
    return { outline: capRings(union), fallback: true };
  }
}

/** The union of already closed outlines (one per home level mapped to the same building level); concatenated when the union throws. */
export function unionOutlines(parts: readonly ClosedFootprint[]): ClosedFootprint {
  const fallback = parts.some((p) => p.fallback);
  const live = parts.filter((p) => p.outline.length > 0);
  if (live.length === 0) return { outline: [], fallback };
  if (live.length === 1) return { outline: live[0]!.outline, fallback };
  try {
    return { outline: capRings(unionMulti(live.map((p) => p.outline))), fallback };
  } catch {
    return { outline: live.flatMap((p) => p.outline), fallback: true };
  }
}

/**
 * A per-process, size-capped (oldest first out) cache of closed outlines keyed by `(homeId, home.updatedAt, homeLevelId)`.
 * Production runs one API container; with more, each keeps its own, which stays correct because the key carries the
 * version. `lockRoomHome` bumps `home.updatedAt` for every floor-polygon change, so a room edit is a new key.
 */
export class FootprintCache {
  private readonly map = new Map<string, ClosedFootprint>();
  hits = 0;
  misses = 0;

  constructor(private readonly max = FOOTPRINT_CACHE_MAX) {}

  static key(homeId: string, homeUpdatedAt: Date, homeLevelId: string): string {
    return `${homeId}|${homeUpdatedAt.getTime()}|${homeLevelId}`;
  }

  get size(): number {
    return this.map.size;
  }

  get(key: string): ClosedFootprint | undefined {
    const hit = this.map.get(key);
    if (hit === undefined) {
      this.misses++;
      return undefined;
    }
    this.hits++;
    this.map.delete(key); // refresh: the most recently used goes last
    this.map.set(key, hit);
    return hit;
  }

  set(key: string, value: ClosedFootprint): void {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string);
  }

  /** Cached value, or computed once with `compute` and stored. */
  async getOrCompute(key: string, compute: () => Promise<ClosedFootprint>): Promise<ClosedFootprint> {
    const hit = this.get(key);
    if (hit) return hit;
    const value = await compute();
    this.set(key, value);
    return value;
  }
}
