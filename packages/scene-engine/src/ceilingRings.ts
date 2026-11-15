import { type CeilingArea, type Vec2 } from '@keyif/scene-schema';
import { normalizeHoleWinding, pointInRegion, regionTriangles, type AreaRegion } from './areaRegion';
import { polygonsOverlapArea } from './geometry';
import { areaOutline, raisedHoles, raisedOutline, type RaisedShape } from './raisedAreas';
import { ensureCounterClockwise, pointInPolygon } from './polygon';
import type { CeilingFace } from './ceilingSurface';

/**
 * LV-8b step 2: ring-shaped ceiling areas (a dropped area with `holes`). Everything a reader needs to treat a ceiling area as a
 * REGION (outline minus holes) lives here, so `ceilingSurface.ts` (Katalog v2) needs one additive branch only.
 *
 * Meaning: the area is dropped by its `elevation` everywhere inside its outline except inside a hole, where the surface is the
 * underlying ceiling. A hole's edge belongs to the area (`pointInRegion`).
 */
type RingShape = Pick<CeilingArea, 'x' | 'z' | 'width' | 'depth'> & {
  polygon?: readonly Vec2[];
  holes?: readonly (readonly Vec2[])[];
};

/** True when the area carries at least one hole. */
export const hasCeilingHoles = (area: { holes?: readonly unknown[] }): boolean => (area.holes?.length ?? 0) > 0;

/** The area as a region: counter-clockwise outline, clockwise holes (copies). */
export function ceilingAreaRegion(area: RingShape): AreaRegion {
  return { outline: ensureCounterClockwise(areaOutline(area)), holes: normalizeHoleWinding(area.holes) };
}

/**
 * True when (x, z) lies under the area: the legacy rule for an area without holes (rectangle inclusive, or the polygon with its
 * boundary), the region rule (`pointInRegion`: holes excluded, a hole's edge included) for a ring.
 */
export function pointUnderCeilingArea(area: RingShape, x: number, z: number): boolean {
  if (hasCeilingHoles(area)) return pointInRegion([x, z], ceilingAreaRegion(area));
  return area.polygon
    ? pointInPolygon([x, z], area.polygon)
    : x >= area.x && x <= area.x + area.width && z >= area.z && z <= area.z + area.depth;
}

/**
 * The flat faces of a ring: the region's earcut triangles (holes honoured), each one a plain FLAT `'AREA'` face at `y`, so the
 * point test, the footprint clip, the pair and stairwell checks need no hole logic of their own. Hole edges are triangle edges,
 * so a point on a hole's edge still belongs to the area, as in `pointInRegion`.
 */
export function ceilingRingFaces(area: RingShape & { id: string }, y: number): CeilingFace[] {
  return regionTriangles(ceilingAreaRegion(area)).map((tri) => ({
    outline: tri,
    y: tri.map(() => y),
    source: 'AREA' as const,
    areaId: area.id,
    kind: 'FLAT' as const,
  }));
}

/** The rings of an area an edge-based reader must treat as boundaries: the outline, then every hole (copies, clockwise holes). */
export function ceilingAreaRings(area: RingShape): Vec2[][] {
  const outline = areaOutline(area);
  return hasCeilingHoles(area) ? [outline, ...normalizeHoleWinding(area.holes)] : [outline];
}

/**
 * True when a ring (outline minus holes) and a raised area (its own outline minus its own holes) overlap with positive area.
 * Exact by inclusion-exclusion over the rings (holes lie inside their outline and do not touch each other):
 * |Oa n Ob| - sum |Ha n Ob| - sum |Oa n Hb| + sum sum |Ha n Hb|. Used by the ceiling-vs-raised headroom rule, so a platform wholly
 * inside a ceiling hole raises no headroom conflict.
 */
export function ringOverlapsRaised(ceiling: RingShape, raised: RaisedShape): boolean {
  const { outline, holes } = ceilingAreaRegion(ceiling);
  const rOutline = raisedOutline(raised);
  const rHoles = raisedHoles(raised);
  let overlap = polygonsOverlapArea(outline, rOutline);
  for (const h of holes) overlap -= polygonsOverlapArea(h, rOutline);
  for (const g of rHoles) overlap -= polygonsOverlapArea(outline, g);
  for (const h of holes) for (const g of rHoles) overlap += polygonsOverlapArea(h, g);
  return overlap > 1e-9;
}
