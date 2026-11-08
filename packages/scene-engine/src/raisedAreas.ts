import { MIN_HEADROOM, HEADROOM_EPSILON } from './headroom';
import { type RaisedArea, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { footprintCorners, footprintInsidePolygon, type Footprint } from './geometry';
import { pointInPolygon, segmentsIntersect } from './polygon';

export type RaisedAreaIssueCode =
  | 'TOO_MANY_RAISED_AREAS'
  | 'RAISED_AREA_OUTSIDE'
  | 'RAISED_ELEVATION_RANGE'
  | 'RAISED_HEADROOM'
  | 'RAISED_POLYGON_UNSUPPORTED';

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
    if (area.polygon) {
      issues.push({
        code: 'RAISED_POLYGON_UNSUPPORTED',
        message: 'A raised floor area must be a rectangle.',
        areaId: area.id,
      });
    }
    if (!footprintInsidePolygon(raisedAreaCorners(area), room.floorPolygon)) {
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
    if (x >= area.x && x <= area.x + area.width && z >= area.z && z <= area.z + area.depth) {
      return area.elevation;
    }
  }
  return 0;
}

/** Items snapped flush against the step edge (within 2 mm) must not count as straddling it. */
const STEP_EDGE_TOLERANCE = 0.002;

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
