import { rotateY, type Vec2 } from '@keyif/scene-schema';
import type { FootprintUnit, UnitPlacement } from './buildings.api';

/**
 * Home frame -> building frame: rotate about +Y by `bRotationY` (`rotateY`: x' = x cos + z sin, z' = -x sin + z cos),
 * then translate by (bx, bz). An unplaced unit (null placement) has no position: returns null.
 */
export function unitFootprintToBuilding(points: readonly (readonly [number, number])[], placement: UnitPlacement | null): Vec2[] | null {
  if (!placement) return null;
  return points.map((p) => {
    const [x, z] = rotateY([p[0], p[1]], placement.bRotationY);
    return [x + placement.bx, z + placement.bz] as Vec2;
  });
}

export interface PlanPolygon {
  homeId: string;
  /** Outer ring first, holes after, in the building frame. */
  rings: Vec2[][];
}

/** The placed footprints of one level as polygons in the building frame; a unit without a placement is skipped. */
export function footprintPolygons(units: readonly FootprintUnit[]): PlanPolygon[] {
  const out: PlanPolygon[] = [];
  for (const unit of units) {
    for (const polygon of unit.outline ?? []) {
      const rings = polygon.map((ring) => unitFootprintToBuilding(ring as [number, number][], unit.placement)).filter((r): r is Vec2[] => r !== null && r.length >= 3);
      if (rings.length > 0) out.push({ homeId: unit.homeId, rings });
    }
  }
  return out;
}

export interface Bounds {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

export function boundsOf(polygons: readonly PlanPolygon[]): Bounds | null {
  let b: Bounds | null = null;
  for (const poly of polygons) {
    for (const ring of poly.rings) {
      for (const [x, z] of ring) {
        b = b ? { minX: Math.min(b.minX, x), minZ: Math.min(b.minZ, z), maxX: Math.max(b.maxX, x), maxZ: Math.max(b.maxZ, z) } : { minX: x, minZ: z, maxX: x, maxZ: z };
      }
    }
  }
  return b;
}

/** Mean of the outer ring's vertices of the polygon with the most vertices of a unit: where its label goes. */
export function labelPoint(polygons: readonly PlanPolygon[]): Vec2 | null {
  const biggest = [...polygons].sort((a, c) => c.rings[0]!.length - a.rings[0]!.length)[0];
  if (!biggest) return null;
  const ring = biggest.rings[0]!;
  return [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
}

export const radToDeg = (rad: number): number => (rad * 180) / Math.PI;
export const degToRad = (deg: number): number => (deg * Math.PI) / 180;
