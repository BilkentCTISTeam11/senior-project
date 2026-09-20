import { type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { floorElevationAt } from './raisedAreas';
import { pointInPolygon, wallsOf } from './polygon';

const EPSILON = 1e-6;

export interface ElevationCameraOptions {
  fov?: number;
  maxFov?: number;
  margin?: number;
  boundaryInset?: number;
  eyeHeight?: number;
  ceilingClearance?: number;
}

export interface ElevationCamera {
  position: [x: number, y: number, z: number];
  target: [x: number, y: number, z: number];
  fov: number;
  minDistance: number;
  maxDistance: number;
}

/**
 * Static, eye-level perspective camera aimed at one wall from the opposite side of the room.
 * The inward ray is intersected with the actual polygon, rather than its bounding box, so a
 * concave room's notch still produces an inside camera position.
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
  const margin = options.margin ?? 1.1;
  const inset = options.boundaryInset ?? 0.2;
  const eyeHeight = options.eyeHeight ?? 1.6;
  const ceilingClearance = options.ceilingClearance ?? 0.3;
  const midpoint: Vec2 = [
    (wall.start[0] + wall.end[0]) / 2,
    (wall.start[1] + wall.end[1]) / 2,
  ];
  const farBoundary = rayExit(midpoint, wall.inwardNormal, room.floorPolygon);
  const fullDepth = dot([farBoundary[0] - midpoint[0], farBoundary[1] - midpoint[1]], wall.inwardNormal);
  const availableDepth = Math.max(EPSILON, fullDepth - inset);
  const positionXZ: Vec2 = [
    farBoundary[0] - wall.inwardNormal[0] * Math.min(inset, fullDepth / 2),
    farBoundary[1] - wall.inwardNormal[1] * Math.min(inset, fullDepth / 2),
  ];
  const targetY = Math.min(1.35, room.ceilingHeight / 2);
  const positionY = Math.min(
    floorElevationAt(room, positionXZ[0], positionXZ[1]) + eyeHeight,
    room.ceilingHeight - ceilingClearance,
  );
  // The camera aims at `targetY`, not at mid-height: on a tall ceiling the part above the aim point
  // is the larger half and is the one that gets cut off.
  const halfHeight = Math.max(targetY, room.ceilingHeight - targetY);
  const neededAtBaseFov = distanceToFit(
    wall.length / 2,
    halfHeight,
    aspect,
    baseFov,
    margin,
  );
  const fov =
    availableDepth >= neededAtBaseFov
      ? baseFov
      : Math.min(
          maxFov,
          fovToFit(wall.length / 2, halfHeight, aspect, availableDepth, margin),
        );
  const maxDistance = Math.hypot(availableDepth, positionY - targetY);
  return {
    position: [positionXZ[0], positionY, positionXZ[1]],
    target: [midpoint[0], targetY, midpoint[1]],
    fov,
    minDistance: 0.6,
    maxDistance,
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

function dot(a: Vec2, b: Vec2): number {
  return a[0] * b[0] + a[1] * b[1];
}
