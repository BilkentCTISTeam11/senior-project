import { MIN_HEADROOM, HEADROOM_EPSILON } from './headroom';
import {
  type CeilingArea,
  type CeilingFrame,
  type RoomDocument,
  type Vec2,
} from '@keyif/scene-schema';
import { footprintInsidePolygon } from './geometry';
import { offsetPolygon } from './offset';
import { ensureCounterClockwise, pointInPolygon, polygonArea, validatePolygon } from './polygon';
import { areaOutline, raisedAreaCorners } from './raisedAreas';
import { clipConvex } from './structureOpenings';
import { deriveSplitRegion } from './ceilingSplit';

export type CeilingAreaIssueCode =
  | 'TOO_MANY_CEILING_AREAS'
  | 'CEILING_AREA_OUTSIDE'
  | 'CEILING_POLYGON_INVALID'
  | 'CEILING_SPLIT_INVALID'
  | 'CEILING_ELEVATION_RANGE'
  | 'CEILING_HEADROOM'
  | 'CEILING_FLOOR_HEADROOM_CONFLICT'
  | 'CEILING_FRAME_ELEVATION_RANGE'
  | 'CEILING_FRAME_HEADROOM'
  | 'CEILING_FRAME_TOO_WIDE';

export interface CeilingAreaIssue {
  code: CeilingAreaIssueCode;
  message: string;
  areaId?: string;
}

/** Smallest area (m²) a dropped region, or the piece of the room a step leaves, may have. */
const MIN_REGION_AREA = 0.05;
/** Shortest allowed step line (metres). */
const MIN_SPLIT_LENGTH = 0.1;

/** LV-5c: a dropped-ceiling area's outline: its polygon, or the rectangle corners. */
export function ceilingAreaOutline(
  area: Pick<CeilingArea, 'x' | 'z' | 'width' | 'depth'> & { polygon?: readonly Vec2[] },
): Vec2[] {
  return areaOutline(area);
}

/** True if the area outline and the axis-aligned rectangle overlap with positive area. */
function outlineOverlapsRectangle(
  outline: readonly Vec2[],
  rect: Pick<CeilingArea, 'x' | 'z' | 'width' | 'depth'>,
): boolean {
  const subject = ensureCounterClockwise(outline);
  const clipped = clipConvex(subject, raisedAreaCorners(rect));
  return clipped.length >= 3 && polygonArea(clipped) > 1e-9;
}

/**
 * The open centre left by the room's whole-perimeter ceiling frame (task 15 follow-up, "asma
 * tavan"): `floorPolygon` inset inward by `frame.width`, following the room's actual shape —
 * including non-rectangular rooms — rather than a positioned rectangle. `null` when there is no
 * positive opening: `offsetPolygon`'s per-vertex mitre offset moves each vertex based only on its
 * own two adjacent edges, so a border wider than the room's own half-width doesn't collapse to an
 * empty shape — it overshoots past the centre and comes back out the other side as a smaller
 * polygon that still has a positive area, just wound the wrong way along the edges it overshot on.
 * A genuine inward offset keeps every edge parallel to, and pointing the same way as, its source
 * edge (just shifted inward); an edge whose direction has flipped signals an overshoot there.
 */
export function ceilingFrameOpenPolygon(
  floorPolygon: readonly Vec2[],
  frame: CeilingFrame,
): Vec2[] | null {
  const poly = ensureCounterClockwise(floorPolygon);
  const open = offsetPolygon(poly, -frame.width);
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const [sx, sz] = poly[(i + 1) % n]!;
    const [px, pz] = poly[i]!;
    const [ox, oz] = open[(i + 1) % n]!;
    const [ix, iz] = open[i]!;
    const dot = (sx - px) * (ox - ix) + (sz - pz) * (oz - iz);
    if (dot <= 1e-9) return null;
  }
  return open;
}

/**
 * Symmetric to `validateRaisedAreas` (task 03/13): at most one dropped-ceiling rectangle, inside the
 * room, `elevation` (how far it drops) in [0.02, 1.00] m, and at least 1.80 m of headroom under it —
 * against the flat floor, same as a raised floor area's headroom is checked against the flat
 * ceiling. A dropped ceiling area may sit independently of any raised floor area (task 15, decision
 * 3); where the two overlap in plan, though, headroom is checked between them directly (decision 2)
 * rather than each against the room's own flat opposite surface, since that is the real gap there.
 * The whole-room ceiling frame (task 15 follow-up) is validated separately, since it is not one of
 * `room.ceilingAreas` — it has no position/size of its own, only a border width and a drop.
 */
export function validateCeilingAreas(
  room: Pick<
    RoomDocument,
    'floorPolygon' | 'ceilingHeight' | 'ceilingAreas' | 'raisedAreas' | 'ceilingFrame'
  >,
): CeilingAreaIssue[] {
  const issues: CeilingAreaIssue[] = [];
  if (room.ceilingAreas.length > 1) {
    issues.push({
      code: 'TOO_MANY_CEILING_AREAS',
      message: 'Only one dropped ceiling area is supported.',
    });
  }
  for (const area of room.ceilingAreas) {
    const outline = ceilingAreaOutline(area);
    if (area.polygon) {
      const shape = validatePolygon(area.polygon);
      const xs = area.polygon.map(([x]) => x);
      const zs = area.polygon.map(([, z]) => z);
      const minX = Math.min(...xs);
      const minZ = Math.min(...zs);
      // The rectangle fields must be the polygon's bounding box (within 1 mm).
      const boxMismatch =
        Math.abs(area.x - minX) > 0.001 ||
        Math.abs(area.z - minZ) > 0.001 ||
        Math.abs(area.width - (Math.max(...xs) - minX)) > 0.001 ||
        Math.abs(area.depth - (Math.max(...zs) - minZ)) > 0.001;
      if (shape.length > 0 || polygonArea(area.polygon) < MIN_REGION_AREA || boxMismatch) {
        issues.push({
          code: 'CEILING_POLYGON_INVALID',
          message: 'The dropped ceiling outline must be a simple shape of at least 0.05 m² that matches its bounding rectangle.',
          areaId: area.id,
        });
      }
    }
    if (area.split) {
      const length = Math.hypot(area.split.b[0] - area.split.a[0], area.split.b[1] - area.split.a[1]);
      const derived = length < MIN_SPLIT_LENGTH ? null : deriveSplitRegion(room.floorPolygon, area.split);
      if (!derived || !derived.ok) {
        issues.push({
          code: 'CEILING_SPLIT_INVALID',
          message:
            derived && !derived.ok
              ? derived.reason
              : 'The ceiling step line must be at least 0.10 m long.',
          areaId: area.id,
        });
      } else if (
        polygonArea(derived.polygon) < MIN_REGION_AREA ||
        derived.restArea < MIN_REGION_AREA
      ) {
        issues.push({
          code: 'CEILING_SPLIT_INVALID',
          message: 'Both sides of the ceiling step must be at least 0.05 m².',
          areaId: area.id,
        });
      }
    }
    if (!footprintInsidePolygon(outline, room.floorPolygon)) {
      issues.push({
        code: 'CEILING_AREA_OUTSIDE',
        message: 'The dropped ceiling area must lie completely inside the room.',
        areaId: area.id,
      });
    }
    if (area.elevation < 0.02 || area.elevation > 1) {
      issues.push({
        code: 'CEILING_ELEVATION_RANGE',
        message: 'The ceiling drop must be between 0.02 m and 1.00 m.',
        areaId: area.id,
      });
    }
    if (room.ceilingHeight - area.elevation < MIN_HEADROOM - HEADROOM_EPSILON) {
      issues.push({
        code: 'CEILING_HEADROOM',
        message: 'At least 1.80 m of headroom is required under the dropped ceiling.',
        areaId: area.id,
      });
    }
    for (const floor of room.raisedAreas) {
      if (!outlineOverlapsRectangle(outline, floor)) continue;
      if (room.ceilingHeight - area.elevation - floor.elevation < MIN_HEADROOM - HEADROOM_EPSILON) {
        issues.push({
          code: 'CEILING_FLOOR_HEADROOM_CONFLICT',
          message:
            'The raised floor and the dropped ceiling leave less than 1.80 m of headroom where they overlap.',
          areaId: area.id,
        });
      }
    }
  }
  if (room.ceilingFrame) {
    const { width, elevation } = room.ceilingFrame;
    if (elevation < 0.02 || elevation > 1) {
      issues.push({
        code: 'CEILING_FRAME_ELEVATION_RANGE',
        message: 'The ceiling frame drop must be between 0.02 m and 1.00 m.',
      });
    }
    if (room.ceilingHeight - elevation < MIN_HEADROOM - HEADROOM_EPSILON) {
      issues.push({
        code: 'CEILING_FRAME_HEADROOM',
        message: 'At least 1.80 m of headroom is required under the ceiling frame.',
      });
    }
    if (width > 0 && !ceilingFrameOpenPolygon(room.floorPolygon, room.ceilingFrame)) {
      issues.push({
        code: 'CEILING_FRAME_TOO_WIDE',
        message: 'The ceiling frame border must leave an open centre.',
      });
    }
  }
  return issues;
}

/**
 * The local ceiling height at a point: `ceilingHeight` everywhere except under a positioned dropped
 * ceiling area, or under the whole-room ceiling frame's own border — its open centre, the room's
 * `floorPolygon` inset by the frame's width, stays at the full ceiling height (e.g. for a chandelier
 * hung there). A positioned area takes priority over the frame where the two would overlap.
 */
export function ceilingElevationAt(
  room: Pick<RoomDocument, 'ceilingHeight' | 'ceilingAreas' | 'floorPolygon' | 'ceilingFrame'>,
  x: number,
  z: number,
): number {
  for (const area of room.ceilingAreas) {
    // With a polygon the outline alone decides; the rectangle is only its bounding box.
    const under = area.polygon
      ? pointInPolygon([x, z], area.polygon)
      : x >= area.x && x <= area.x + area.width && z >= area.z && z <= area.z + area.depth;
    if (under) return room.ceilingHeight - area.elevation;
  }
  if (room.ceilingFrame) {
    const open = ceilingFrameOpenPolygon(room.floorPolygon, room.ceilingFrame);
    if (!open || !pointInPolygon([x, z], open)) {
      return room.ceilingHeight - room.ceilingFrame.elevation;
    }
  }
  return room.ceilingHeight;
}
