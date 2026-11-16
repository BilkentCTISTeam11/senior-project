import pc from 'polygon-clipping';
import type { RoomStructure, Vec2 } from '@keyif/scene-schema';
import { polygonArea } from './polygon';
import { structureCorners } from './structures';

type Ring = [number, number][];
/** Rings are snapped to 1 mm, as in `stairFromScan`: polygon-clipping can fail on near-coincident edges. */
const toRing = (r: readonly Vec2[]): Ring => r.map(([x, z]) => [Math.round(x * 1000) / 1000, Math.round(z * 1000) / 1000] as [number, number]);

/** Outer ring minus its holes, summed over the polygons of a multipolygon. */
function multiArea(mp: ReturnType<typeof pc.union>): number {
  let a = 0;
  for (const poly of mp) poly.forEach((ring, i) => (a += (i === 0 ? 1 : -1) * polygonArea(ring as Vec2[])));
  return a;
}

/**
 * The area (m²) of the standing structures' footprints that lies inside `region` (polygon-clipping rings): interior walls
 * (thickness included) and columns, hanging walls left out, overlapping footprints counted once. 0 when there is nothing
 * to remove or the clipping fails.
 */
export function structureFootprintArea(region: ReturnType<typeof pc.union>, structures: readonly RoomStructure[] | undefined): number {
  const standing = (structures ?? []).filter((s) => !(s.kind === 'WALL' && s.drop !== undefined));
  if (standing.length === 0) return 0;
  try {
    const footprints = standing.map((s) => [toRing(structureCorners(s))] as [Ring]);
    const blocked = pc.union(footprints[0]!, ...footprints.slice(1));
    return multiArea(pc.intersection(region, blocked));
  } catch {
    return 0;
  }
}

/**
 * P3-8c "taramadan net alan" of one room, m² (pure; the room's own frame, a rigid motion does not change it): the floor
 * polygon minus the footprints of the interior walls (their thickness included) and columns standing inside it.
 * Hanging walls (`drop` set) do not stand on the floor and are left out. Only the part of a footprint inside the polygon
 * is removed, and overlapping footprints are removed once. Returns `area` (the geometric polygon area) when there is
 * nothing to remove or the clipping fails.
 */
export function roomNetArea(floorPolygon: readonly Vec2[], structures: readonly RoomStructure[] | undefined, area: number): number {
  const removed = structureFootprintArea([[toRing(floorPolygon)]], structures);
  return removed === 0 ? area : Math.max(0, area - removed);
}
