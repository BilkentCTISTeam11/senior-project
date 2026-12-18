import type { Vec2 } from '@keyif/scene-schema';
import { distancePointToSegment } from './geometry';
import { ringsViewAngle } from './homeView';
import { pointInPolygon, polygonArea } from './polygon';

/**
 * S7-07b (§8 S4): where the baked reflection probe is captured, and the oriented box its reflections are projected on.
 * Pure and deterministic (the bake runs it once; nothing at view time recomputes it, the manifest records the result).
 *
 * World frame: the room's `floorPolygon` holds world (x, z), the floor is at y = 0 and the flat ceiling at `ceilingHeight`
 * (the editor is single-room; `buildRenderScene` uses the same frame).
 *
 * Box convention (the web app's `BakeProbeRecord.box` and the live shader `bakedProbeToBox`): `yaw` is the angle of the
 * box's local +X axis in the world XZ plane, `atan2(z, x)`. Local +X = (cos yaw, 0, sin yaw), local +Z = (−sin yaw, 0,
 * cos yaw), local +Y = world +Y. A world vector v has local coordinates (c·vx + s·vz, vy, −s·vx + c·vz).
 */

/** Capture height above the floor (metres), lowered on rooms whose ceiling is below 2.5 m (`PROBE_HEIGHT_SHARE`). */
export const PROBE_HEIGHT_M = 1.5;
/** The probe is never higher than this share of the ceiling height. */
export const PROBE_HEIGHT_SHARE = 0.6;
/** An item box blocks the probe when its vertical range, grown by this much, contains the capture height. */
export const PROBE_ITEM_CLEARANCE_M = 0.15;
/** The least plan clearance (metres) of a usable capture point; see `planReflectionProbe`. */
export const PROBE_MIN_CLEARANCE_M = 0.1;
/** Grid cells along the polygon's longer side in the first search pass; each refinement pass is a 9 × 9 grid. */
export const PROBE_GRID_CELLS = 48;
const REFINE_PASSES = 4;
const REFINE_CELLS = 9;
/** Clearances closer than this (metres) are a tie, broken by the distance to the area centroid. */
const TIE_M = 1e-6;

export type ProbeVec3 = [number, number, number];

/** A world axis-aligned bounding box (an item's bounds). */
export interface ProbeObstacleBox {
  min: ProbeVec3;
  max: ProbeVec3;
}

export interface OrientedProbeBox {
  center: ProbeVec3;
  halfExtents: ProbeVec3;
  yaw: number;
}

export interface ReflectionProbePlacement {
  /** Capture point (world metres). */
  position: ProbeVec3;
  /** The projection box: the floor polygon's bounding box in the yaw frame, floor to ceiling. */
  box: OrientedProbeBox;
  /** Floor polygon area / box footprint area, in (0, 1]: 1 for a rectangle, about 0.75 for a typical L (S4 limit). */
  fill: number;
  /** Plan distance (metres) from the capture point to the nearest wall or blocking item box. */
  clearance: number;
}

/** Signed plan distance from `p` to an axis-aligned rectangle: positive outside, negative (depth) inside. */
function rectSignedDistance(p: Vec2, minX: number, minZ: number, maxX: number, maxZ: number): number {
  const dx = Math.max(minX - p[0], 0, p[0] - maxX);
  const dz = Math.max(minZ - p[1], 0, p[1] - maxZ);
  if (dx > 0 || dz > 0) return Math.hypot(dx, dz);
  return -Math.min(p[0] - minX, maxX - p[0], p[1] - minZ, maxZ - p[1]);
}

function boundaryDistance(p: Vec2, polygon: readonly Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i < polygon.length; i++) {
    const d = distancePointToSegment(p, polygon[i]!, polygon[(i + 1) % polygon.length]!);
    if (d < best) best = d;
  }
  return best;
}

export interface PoleOfInaccessibility {
  point: Vec2;
  /** min(distance to the polygon boundary, signed distance to each obstacle rectangle). */
  clearance: number;
}

/**
 * Grid-search pole of inaccessibility: the interior point of `polygon` farthest from its boundary and from the plan
 * rectangles `obstacles` (inside an obstacle counts negative, so the search leaves it). A coarse grid over the bounds,
 * then `REFINE_PASSES` finer grids around the best point. Ties (within `TIE_M`) go to the point nearer the area
 * centroid, then to the first in scan order (x fastest, then z), so the result is deterministic. Null for a polygon with fewer than 3 points, no area or a non-finite vertex.
 */
export function poleOfInaccessibility(
  polygon: readonly Vec2[],
  obstacles: readonly { minX: number; minZ: number; maxX: number; maxZ: number }[] = [],
): PoleOfInaccessibility | null {
  if (polygon.length < 3 || !polygon.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))) return null;
  if (!(polygonArea(polygon) > 1e-6)) return null;
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of polygon) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const score = (p: Vec2): number => {
    let f = boundaryDistance(p, polygon);
    for (const o of obstacles) {
      const d = rectSignedDistance(p, o.minX, o.minZ, o.maxX, o.maxZ);
      if (d < f) f = d;
    }
    return f;
  };
  // Area centroid: the tie-break (a rectangle's best points form a segment; the middle one wins).
  let a2 = 0;
  let gx = 0;
  let gz = 0;
  for (let i = 0; i < polygon.length; i++) {
    const [x0, z0] = polygon[i]!;
    const [x1, z1] = polygon[(i + 1) % polygon.length]!;
    const cross = x0 * z1 - x1 * z0;
    a2 += cross;
    gx += (x0 + x1) * cross;
    gz += (z0 + z1) * cross;
  }
  const centroid: Vec2 = [gx / (3 * a2), gz / (3 * a2)];
  let best: PoleOfInaccessibility | null = null;
  let bestToCentroid = Infinity;
  const consider = (p: Vec2) => {
    if (!pointInPolygon(p, polygon)) return;
    const f = score(p);
    const toCentroid = Math.hypot(p[0] - centroid[0], p[1] - centroid[1]);
    const current = best as PoleOfInaccessibility | null;
    if (!current || f > current.clearance + TIE_M || (f >= current.clearance - TIE_M && toCentroid < bestToCentroid - 1e-12)) {
      best = { point: p, clearance: f };
      bestToCentroid = toCentroid;
    }
  };
  const step = Math.max(maxX - minX, maxZ - minZ) / PROBE_GRID_CELLS;
  const nx = Math.max(1, Math.ceil((maxX - minX) / step));
  const nz = Math.max(1, Math.ceil((maxZ - minZ) / step));
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) consider([minX + (i + 0.5) * step, minZ + (j + 0.5) * step]);
  }
  if (!best) return null;
  let h = step;
  for (let pass = 0; pass < REFINE_PASSES; pass++) {
    const centre: Vec2 = (best as PoleOfInaccessibility).point;
    const span = 2 * h;
    const cell = span / (REFINE_CELLS - 1);
    for (let j = 0; j < REFINE_CELLS; j++) {
      for (let i = 0; i < REFINE_CELLS; i++) consider([centre[0] - h + i * cell, centre[1] - h + j * cell]);
    }
    h = cell;
  }
  return best;
}

/**
 * The box yaw: the room's dominant wall direction, from the plan-alignment vote `ringsViewAngle` (P3-6h). That function
 * returns the VIEW angle that turns the walls onto the screen axes, i.e. minus the wall direction, folded into (−45°, 45°]
 * and snapped to 0 within 1°. The box's local +X runs along the walls, so `yaw = −ringsViewAngle([polygon])` (−0 → 0).
 * The snap only loosens the box of a room within 1° of the axes; the box is fitted in whatever frame the yaw gives.
 */
export function probeBoxYaw(polygon: readonly Vec2[]): number {
  return -ringsViewAngle([polygon]) || 0;
}

/** World (x, z) → box-local (u, w) for a yaw (the shader's `bakedProbeToBox`, without y). */
export function toProbeBoxFrame(x: number, z: number, yaw: number): Vec2 {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return [c * x + s * z, -s * x + c * z];
}

/** Box-local (u, w) → world (x, z) (inverse of `toProbeBoxFrame`). */
export function fromProbeBoxFrame(u: number, w: number, yaw: number): Vec2 {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return [c * u - s * w, s * u + c * w];
}

/** The polygon's bounding box in the yaw frame, from `floorY` to `ceilingY`. */
export function orientedFloorBox(polygon: readonly Vec2[], yaw: number, floorY: number, ceilingY: number): OrientedProbeBox {
  let minU = Infinity;
  let minW = Infinity;
  let maxU = -Infinity;
  let maxW = -Infinity;
  for (const [x, z] of polygon) {
    const [u, w] = toProbeBoxFrame(x, z, yaw);
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (w < minW) minW = w;
    if (w > maxW) maxW = w;
  }
  const [cx, cz] = fromProbeBoxFrame((minU + maxU) / 2, (minW + maxW) / 2, yaw);
  return {
    center: [cx, (floorY + ceilingY) / 2, cz],
    halfExtents: [Math.max(1e-3, (maxU - minU) / 2), Math.max(1e-3, (ceilingY - floorY) / 2), Math.max(1e-3, (maxW - minW) / 2)],
    yaw,
  };
}

/**
 * S7-07b §8 S4: the probe's capture point and projection box.
 * - Height: `PROBE_HEIGHT_M`, at most `PROBE_HEIGHT_SHARE` of the ceiling height.
 * - Plan position: the pole of inaccessibility of the floor polygon, with the plan rectangles of the item boxes that
 *   reach the capture height (± `PROBE_ITEM_CLEARANCE_M`) as obstacles: the probe moves out of a wardrobe or a pendant
 *   lamp but stays above a table or a sofa. If that leaves less than `PROBE_MIN_CLEARANCE_M` (items everywhere), the items
 *   are ignored; if the walls alone leave less than that (a sliver of a room), there is no probe.
 * - Box: `orientedFloorBox` at `probeBoxYaw`, floor (y = 0) to ceiling.
 * Null for an unusable polygon or ceiling height, or a room with no point `PROBE_MIN_CLEARANCE_M` from its walls.
 */
export function planReflectionProbe(input: {
  floorPolygon: readonly Vec2[];
  ceilingHeight: number;
  obstacles?: readonly ProbeObstacleBox[];
}): ReflectionProbePlacement | null {
  const { floorPolygon, ceilingHeight } = input;
  if (!(Number.isFinite(ceilingHeight) && ceilingHeight > 0)) return null;
  const y = Math.min(PROBE_HEIGHT_M, PROBE_HEIGHT_SHARE * ceilingHeight);
  const blocking = (input.obstacles ?? [])
    .filter(
      (b) =>
        [...b.min, ...b.max].every(Number.isFinite) &&
        b.min[1] - PROBE_ITEM_CLEARANCE_M < y &&
        b.max[1] + PROBE_ITEM_CLEARANCE_M > y,
    )
    .map((b) => ({ minX: b.min[0], minZ: b.min[2], maxX: b.max[0], maxZ: b.max[2] }));
  // Review finding 3: items covering the whole interior would put the pole inside one (every reflection dark). Below
  // `PROBE_MIN_CLEARANCE_M` the items are ignored; a room whose own walls leave less than that gets no probe.
  let pole = poleOfInaccessibility(floorPolygon, blocking);
  if (pole && pole.clearance < PROBE_MIN_CLEARANCE_M && blocking.length > 0) pole = poleOfInaccessibility(floorPolygon);
  if (!pole || pole.clearance < PROBE_MIN_CLEARANCE_M) return null;
  const yaw = probeBoxYaw(floorPolygon);
  const box = orientedFloorBox(floorPolygon, yaw, 0, ceilingHeight);
  const fill = Math.min(1, polygonArea(floorPolygon) / (4 * box.halfExtents[0] * box.halfExtents[2]));
  return { position: [pole.point[0], y, pole.point[1]], box, fill, clearance: pole.clearance };
}
