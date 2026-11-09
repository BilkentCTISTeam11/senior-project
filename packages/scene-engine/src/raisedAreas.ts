import { MIN_HEADROOM, HEADROOM_EPSILON } from './headroom';
import { type RaisedArea, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import {
  convexPolygonsOverlap,
  distanceToBoundary,
  footprintCorners,
  intersectionVertices,
  footprintInsidePolygon,
  polygonsOverlap,
  type Footprint,
} from './geometry';
import { ensureCounterClockwise, pointInPolygon, polygonArea, segmentsIntersect, validatePolygon } from './polygon';
import { deriveSplitRegion } from './ceilingSplit';

export type RaisedAreaIssueCode =
  | 'TOO_MANY_RAISED_AREAS'
  | 'RAISED_AREA_OUTSIDE'
  | 'RAISED_ELEVATION_RANGE'
  | 'RAISED_HEADROOM'
  | 'RAISED_POLYGON_UNSUPPORTED'
  | 'RAISED_SPLIT_INVALID'
  | 'RAISED_POLYGON_INVALID';

export interface RaisedAreaIssue {
  code: RaisedAreaIssueCode;
  message: string;
  areaId?: string;
}

/** Four corners in counter-clockwise XZ order. */
export function raisedAreaCorners(area: Pick<RaisedArea, 'x' | 'z' | 'width' | 'depth'>): Vec2[] {
  return [
    [area.x, area.z],
    [area.x + area.width, area.z],
    [area.x + area.width, area.z + area.depth],
    [area.x, area.z + area.depth],
  ];
}

/**
 * LV-5c: the outline of a raised or dropped-ceiling area, counter-clockwise: its `polygon` when it
 * has one, otherwise the rectangle corners. The single footprint helper for both area kinds.
 */
export function areaOutline(
  area: Pick<RaisedArea, 'x' | 'z' | 'width' | 'depth'> & { polygon?: readonly Vec2[] },
): Vec2[] {
  return area.polygon ? area.polygon.map(([x, z]) => [x, z] as Vec2) : raisedAreaCorners(area);
}

/** Smallest area (m²) of a raised region and of the piece of the room the step line leaves. */
const MIN_REGION_AREA = 0.05;
/** Shortest allowed step line (metres). */
const MIN_SPLIT_LENGTH = 0.1;

/** The stored polygon equals the derived region (area within 1e-4 m², vertices within 1e-4 m, bounding box within 1 mm). */
function sameRegion(
  area: Pick<RaisedArea, 'x' | 'z' | 'width' | 'depth'> & { polygon?: readonly Vec2[] },
  derived: readonly Vec2[],
): boolean {
  const polygon = area.polygon;
  if (!polygon || validatePolygon(polygon).length > 0) return false;
  if (Math.abs(polygonArea(polygon) - polygonArea(derived)) > 1e-4) return false;
  const near = (p: Vec2, ring: readonly Vec2[]) => distanceToBoundary(p, ring) <= 1e-4;
  if (!polygon.every((p) => near(p, derived)) || !derived.every((p) => near(p, polygon))) return false;
  const xs = polygon.map(([x]) => x);
  const zs = polygon.map(([, z]) => z);
  const minX = Math.min(...xs);
  const minZ = Math.min(...zs);
  return (
    Math.abs(area.x - minX) <= 0.001 &&
    Math.abs(area.z - minZ) <= 0.001 &&
    Math.abs(area.width - (Math.max(...xs) - minX)) <= 0.001 &&
    Math.abs(area.depth - (Math.max(...zs) - minZ)) <= 0.001
  );
}

/** A raised area as the readers see it: its `polygon` counts only together with a `split` (a free polygon is unsupported). */
type RaisedShape = Parameters<typeof areaOutline>[0] & { split?: unknown };

/** The region polygon of a raised side, or undefined for a rectangle. */
function raisedPolygon(area: RaisedShape): readonly Vec2[] | undefined {
  return area.polygon && area.split ? area.polygon : undefined;
}

/**
 * The outline of a raised area as the readers use it: `areaOutline`, counter-clockwise (the riser and top
 * builders assume it). A rectangle is already counter-clockwise, so rooms without a raised side are unchanged.
 */
export function raisedOutline(area: RaisedShape): Vec2[] {
  const polygon = raisedPolygon(area);
  return polygon ? ensureCounterClockwise(areaOutline({ ...area, polygon })) : raisedAreaCorners(area);
}

/** True when `corners` overlaps the raised area with positive area; concave-safe when the area has a polygon. */
export function overlapsRaisedArea(corners: readonly Vec2[], area: RaisedShape): boolean {
  if (!raisedPolygon(area)) return convexPolygonsOverlap(corners, raisedAreaCorners(area));
  return polygonsOverlap(corners, raisedOutline(area));
}

export function validateRaisedAreas(
  room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight' | 'raisedAreas'>,
): RaisedAreaIssue[] {
  const issues: RaisedAreaIssue[] = [];
  if (room.raisedAreas.length > 1) {
    issues.push({
      code: 'TOO_MANY_RAISED_AREAS',
      message: 'Only one raised floor area is supported.',
    });
  }
  for (const area of room.raisedAreas) {
    let outline: Vec2[] = raisedAreaCorners(area);
    if (area.polygon && !area.split) {
      issues.push({
        code: 'RAISED_POLYGON_UNSUPPORTED',
        message: 'A raised floor area must be a rectangle.',
        areaId: area.id,
      });
    }
    if (area.split) {
      const length = Math.hypot(area.split.b[0] - area.split.a[0], area.split.b[1] - area.split.a[1]);
      const derived = length < MIN_SPLIT_LENGTH ? null : deriveSplitRegion(room.floorPolygon, area.split);
      if (!derived || !derived.ok) {
        issues.push({
          code: 'RAISED_SPLIT_INVALID',
          message:
            derived && !derived.ok ? derived.reason : 'The step line must be at least 0.10 m long.',
          areaId: area.id,
        });
        continue;
      }
      if (polygonArea(derived.polygon) < MIN_REGION_AREA || derived.restArea < MIN_REGION_AREA) {
        issues.push({
          code: 'RAISED_SPLIT_INVALID',
          message: 'Both sides of the step must be at least 0.05 m².',
          areaId: area.id,
        });
        continue;
      }
      // With a split the stored polygon must be the derived region; "inside the room" is then true by
      // construction, so a region snapped to 1e-6 is not rejected for sitting a hair outside a wall.
      outline = derived.polygon;
      if (!area.polygon || !sameRegion(area, derived.polygon)) {
        issues.push({
          code: 'RAISED_POLYGON_INVALID',
          message: 'The raised outline must be the region of its step line, with a matching bounding rectangle.',
          areaId: area.id,
        });
        continue;
      }
    }
    if (!footprintInsidePolygon(outline, room.floorPolygon)) {
      issues.push({
        code: 'RAISED_AREA_OUTSIDE',
        message: 'The raised area must lie completely inside the room.',
        areaId: area.id,
      });
    }
    if (area.elevation < 0.02 || area.elevation > 1) {
      issues.push({
        code: 'RAISED_ELEVATION_RANGE',
        message: 'Raised floor elevation must be between 0.02 m and 1.00 m.',
        areaId: area.id,
      });
    }
    // Decimal centimetres can subtract to 1.7999999999999998 at the exact limit.
    if (room.ceilingHeight - area.elevation < MIN_HEADROOM - HEADROOM_EPSILON) {
      issues.push({
        code: 'RAISED_HEADROOM',
        message: 'At least 1.80 m of headroom is required above the raised area.',
        areaId: area.id,
      });
    }
  }
  return issues;
}

/** A point on an edge belongs to the raised level. */
export function floorElevationAt(
  room: Pick<RoomDocument, 'raisedAreas'>,
  x: number,
  z: number,
): number {
  for (const area of room.raisedAreas) {
    const polygon = raisedPolygon(area);
    if (polygon) {
      if (pointInPolygon([x, z], polygon)) return area.elevation;
      continue;
    }
    if (x >= area.x && x <= area.x + area.width && z >= area.z && z <= area.z + area.depth) {
      return area.elevation;
    }
  }
  return 0;
}

/** Items snapped flush against the step edge (within 2 mm) must not count as straddling it. */
const STEP_EDGE_TOLERANCE = 0.002;

/**
 * LV-4m: the polygon version, a 2 mm depth rule like the rectangle path. A footprint straddles when it
 * is not wholly on the raised level within 2 mm (a corner more than 2 mm outside the region, or a region
 * vertex more than 2 mm inside the footprint: a notch) AND it reaches into the region deeper than 2 mm
 * (some vertex of footprint ∩ region lies more than 2 mm from the region's boundary). The region is
 * never offset (mitre offsets are fragile on concave outlines).
 */
function footprintStraddlesRegion(corners: readonly Vec2[], region: readonly Vec2[]): boolean {
  const tol = STEP_EDGE_TOLERANCE;
  const outside = corners.some((c) => !pointInPolygon(c, region) && distanceToBoundary(c, region) > tol);
  const notch = region.some((v) => pointInPolygon(v, corners) && distanceToBoundary(v, corners) > tol);
  if (!outside && !notch) return false;
  return intersectionVertices(region, ensureCounterClockwise(corners)).some(
    (v) => distanceToBoundary(v, region) > tol,
  );
}

/**
 * True if the footprint overlaps the raised rectangle's interior and is not wholly on it. Edge contact
 * within STEP_EDGE_TOLERANCE is not an overlap, from either side, so furniture can sit flush to the step.
 */
export function footprintTouchesBothLevels(
  room: Pick<RoomDocument, 'raisedAreas'>,
  footprint: Footprint,
): boolean {
  const area = room.raisedAreas[0];
  if (!area) return false;
  const tol = STEP_EDGE_TOLERANCE;
  const corners = footprintCorners(footprint);
  if (raisedPolygon(area)) return footprintStraddlesRegion(corners, raisedOutline(area));
  const wholly = corners.every(
    ([x, z]) =>
      x >= area.x - tol &&
      x <= area.x + area.width + tol &&
      z >= area.z - tol &&
      z <= area.z + area.depth + tol,
  );
  if (wholly) return false;
  const core = raisedAreaCorners({
    ...area,
    x: area.x + tol,
    z: area.z + tol,
    width: Math.max(1e-6, area.width - 2 * tol),
    depth: Math.max(1e-6, area.depth - 2 * tol),
  });
  if (corners.some((corner) => pointInPolygon(corner, core))) return true;
  if (core.some((corner) => pointInPolygon(corner, corners))) return true;
  for (let i = 0; i < corners.length; i++) {
    for (let j = 0; j < core.length; j++) {
      if (
        segmentsIntersect(
          corners[i]!,
          corners[(i + 1) % corners.length]!,
          core[j]!,
          core[(j + 1) % core.length]!,
        )
      ) {
        return true;
      }
    }
  }
  return false;
}
