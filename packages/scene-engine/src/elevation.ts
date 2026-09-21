import { type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { floorElevationAt } from './raisedAreas';
import { pointInPolygon, wallsOf } from './polygon';

const EPSILON = 1e-6;

export interface ElevationCameraOptions {
  fov?: number;
  maxFov?: number;
  /** How much larger than the wall the view is (1.35: the wall fills about three quarters of it). */
  margin?: number;
  boundaryInset?: number;
  /** How far behind the far wall the camera may step back when the room is too shallow to show the wall. */
  maxOutside?: number;
  /** Distance the camera keeps from every wall but the far one it faces away from. */
  wallClearance?: number;
  eyeHeight?: number;
  ceilingClearance?: number;
}

export interface ElevationCamera {
  position: [x: number, y: number, z: number];
  target: [x: number, y: number, z: number];
  fov: number;
  /** Closest the camera may come to the wall's aim point. */
  minDistance: number;
}

/**
 * The starting position of the wall view: an eye-level perspective camera aimed at one wall from the
 * opposite side of the room, far enough back that the whole wall sits comfortably inside the view.
 * It is only a position — from there the 3D camera orbits, pans and zooms freely. The far end of the
 * inward ray is found on the actual polygon, rather than its bounding box, so a concave room's notch
 * still reaches across the room. If the room is too shallow for the wall to fit, the camera steps
 * back out of the room, behind the far wall (which then fades away), up to `maxOutside`; only past
 * that is the field of view widened.
 */
export function elevationCamera(
  room: RoomDocument,
  wallIndex: number,
  aspect: number,
  options: ElevationCameraOptions = {},
): ElevationCamera {
  const wall = wallsOf(room.floorPolygon)[wallIndex];
  if (!wall) throw new RangeError(`Unknown wall index: ${wallIndex}`);
  const baseFov = options.fov ?? 50;
  const maxFov = options.maxFov ?? 70;
  const margin = options.margin ?? 1.35;
  const inset = options.boundaryInset ?? 0.2;
  const maxOutside = options.maxOutside ?? 3;
  const wallClearance = options.wallClearance ?? 0.5;
  const eyeHeight = options.eyeHeight ?? 1.6;
  const ceilingClearance = options.ceilingClearance ?? 0.3;
  const midpoint: Vec2 = [
    (wall.start[0] + wall.end[0]) / 2,
    (wall.start[1] + wall.end[1]) / 2,
  ];
  const targetY = Math.min(1.35, room.ceilingHeight / 2);
  // The camera aims at `targetY`, not at mid-height: on a tall ceiling the part above the aim point
  // is the larger half and is the one that gets cut off.
  const halfHeight = Math.max(targetY, room.ceilingHeight - targetY);
  const neededAtBaseFov = distanceToFit(wall.length / 2, halfHeight, aspect, baseFov, margin);

  // Where the camera stands. Ideally straight out from the wall's middle, as far back as the wall
  // needs. But in a room with an interior corner (an L-shaped room's notch wall that lines up with the
  // middle) that spot can be inside or right up against another wall: a 10 cm wall end 0.4 m from the
  // lens fills the view. So the camera may shift sideways along the wall — a few degrees off square,
  // still aimed at the middle — and stand a little nearer, whichever keeps `wallClearance` from every
  // wall but the far one it has its back to, with the smallest shift and the largest distance.
  interface Placement {
    xz: Vec2;
    distance: number;
    score: number;
  }
  const clearOf = (xz: Vec2, far: Vec2): number => {
    let nearest = Infinity;
    room.floorPolygon.forEach((a, i) => {
      const b = room.floorPolygon[(i + 1) % room.floorPolygon.length]!;
      // The far wall the ray crosses to leave the room is exempt; a wall running along the ray, touching
      // it at a corner, is not — that is the one to keep off.
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const crossing = Math.abs(cross(wall.inwardNormal, [(b[0] - a[0]) / length, (b[1] - a[1]) / length]));
      if (crossing > 0.5 && distanceToSegment(far, a, b) < 1e-6) return;
      nearest = Math.min(nearest, distanceToSegment(xz, a, b));
    });
    return nearest;
  };
  const placeAt = (shift: number): Placement | null => {
    const start: Vec2 = [midpoint[0] + wall.dir[0] * shift, midpoint[1] + wall.dir[1] * shift];
    let far: Vec2;
    try {
      far = rayExit(start, wall.inwardNormal, room.floorPolygon);
    } catch {
      return null;
    }
    const fullDepth = dot([far[0] - start[0], far[1] - start[1]], wall.inwardNormal);
    // Distance from the wall: at least across the room (to just inside the far boundary), more if the
    // wall needs it, but never further behind the far wall than `maxOutside`.
    const standDepth = fullDepth - Math.min(inset, fullDepth / 2);
    const wanted = Math.min(Math.max(standDepth, neededAtBaseFov), standDepth + maxOutside);
    for (let distance = wanted; distance >= standDepth - 1e-9; distance -= 0.2) {
      const at = Math.max(distance, standDepth);
      const xz: Vec2 = [start[0] + wall.inwardNormal[0] * at, start[1] + wall.inwardNormal[1] * at];
      if (clearOf(xz, far) >= wallClearance - 1e-9) {
        // Prefer a far camera; a sideways shift costs half its length in distance.
        return { xz, distance: at, score: at - Math.abs(shift) / 2 };
      }
    }
    return null;
  };
  const shifts = [0, 0.3, -0.3, 0.6, -0.6, 0.9, -0.9].filter((shift) => Math.abs(shift) <= wall.length / 2 - 0.1);
  let placement: Placement | null = null;
  for (const shift of shifts.length > 0 ? shifts : [0]) {
    const candidate = placeAt(shift);
    if (candidate && (!placement || candidate.score > placement.score + 1e-9)) placement = candidate;
  }
  if (!placement) {
    // A corridor too narrow for any clearance: straight out from the middle, across the room.
    const far = rayExit(midpoint, wall.inwardNormal, room.floorPolygon);
    const fullDepth = dot([far[0] - midpoint[0], far[1] - midpoint[1]], wall.inwardNormal);
    const distance = fullDepth - Math.min(inset, fullDepth / 2);
    placement = {
      xz: [midpoint[0] + wall.inwardNormal[0] * distance, midpoint[1] + wall.inwardNormal[1] * distance],
      distance,
      score: distance,
    };
  }
  const { xz: positionXZ, distance } = placement;
  const positionY = Math.min(
    floorElevationAt(room, positionXZ[0], positionXZ[1]) + eyeHeight,
    room.ceilingHeight - ceilingClearance,
  );
  const fov =
    distance >= neededAtBaseFov - EPSILON
      ? baseFov
      : Math.min(maxFov, fovToFit(wall.length / 2, halfHeight, aspect, distance, margin));
  return {
    position: [positionXZ[0], positionY, positionXZ[1]],
    target: [midpoint[0], targetY, midpoint[1]],
    fov,
    minDistance: 0.6,
  };
}

function distanceToFit(
  halfLength: number,
  halfHeight: number,
  aspect: number,
  fov: number,
  margin: number,
): number {
  const halfVertical = (fov * Math.PI) / 360;
  const halfHorizontal = Math.atan(Math.tan(halfVertical) * Math.max(aspect, EPSILON));
  return Math.max(halfLength / Math.tan(halfHorizontal), halfHeight / Math.tan(halfVertical)) * margin;
}

function fovToFit(
  halfLength: number,
  halfHeight: number,
  aspect: number,
  distance: number,
  margin: number,
): number {
  const halfVertical = Math.atan(
    Math.max(halfHeight * margin / distance, halfLength * margin / (distance * Math.max(aspect, EPSILON))),
  );
  return (halfVertical * 360) / Math.PI;
}

/** First boundary crossing after entering the room from a wall midpoint along its inward normal. */
function rayExit(start: Vec2, direction: Vec2, polygon: readonly Vec2[]): Vec2 {
  const distances: number[] = [];
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!;
    const b = polygon[(i + 1) % polygon.length]!;
    const edge: Vec2 = [b[0] - a[0], b[1] - a[1]];
    const denominator = cross(direction, edge);
    if (Math.abs(denominator) <= EPSILON) continue;
    const offset: Vec2 = [a[0] - start[0], a[1] - start[1]];
    const t = cross(offset, edge) / denominator;
    const u = cross(offset, direction) / denominator;
    if (t > EPSILON && u >= -EPSILON && u <= 1 + EPSILON) distances.push(t);
  }
  distances.sort((a, b) => a - b);
  for (const distance of distances) {
    const after: Vec2 = [
      start[0] + direction[0] * (distance + 1e-4),
      start[1] + direction[1] * (distance + 1e-4),
    ];
    if (!pointInPolygon(after, polygon)) {
      return [start[0] + direction[0] * distance, start[1] + direction[1] * distance];
    }
  }
  throw new Error('Elevation camera ray does not leave the room polygon.');
}

function cross(a: Vec2, b: Vec2): number {
  return a[0] * b[1] - a[1] * b[0];
}

/** Shortest distance from a point to the segment a-b. */
function distanceToSegment(point: Vec2, a: Vec2, b: Vec2): number {
  const edge: Vec2 = [b[0] - a[0], b[1] - a[1]];
  const length2 = edge[0] * edge[0] + edge[1] * edge[1];
  const t =
    length2 === 0
      ? 0
      : Math.max(0, Math.min(1, ((point[0] - a[0]) * edge[0] + (point[1] - a[1]) * edge[1]) / length2));
  return Math.hypot(point[0] - (a[0] + edge[0] * t), point[1] - (a[1] + edge[1] * t));
}

function dot(a: Vec2, b: Vec2): number {
  return a[0] * b[0] + a[1] * b[1];
}
