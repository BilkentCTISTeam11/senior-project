import type { StairEditorContext } from './stairEditor';
import { stairSpaceFloorY, stairSpacePolygon } from './stairEditor';

/**
 * P3-6g R2: a stable camera frame for a stair, from its lower and upper spaces (footprints and floor heights) only.
 * It does not depend on the stair params, so editing the stair never moves the camera; it changes only when the space
 * pair (or the home) changes. Home frame, metres.
 */
export interface StairFocus {
  target: { x: number; y: number; z: number };
  radius: number;
}

const MIN_RADIUS = 2.5;

export function stairFocus(
  input: StairEditorContext,
  connection: { spaceAId: string | null; spaceBId: string | null },
): StairFocus | null {
  const lowerPoly = stairSpacePolygon(input, connection.spaceAId);
  const lowerY = stairSpaceFloorY(input, connection.spaceAId);
  if (!lowerPoly || lowerY === null) return null;
  const upperPoly = stairSpacePolygon(input, connection.spaceBId);
  const upperY = stairSpaceFloorY(input, connection.spaceBId);
  const pts = [...lowerPoly, ...(upperPoly ?? [])];
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]);
    z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]);
  }
  const topY = upperY !== null && upperY > lowerY ? upperY : lowerY + 2.4;
  const dx = x1 - x0, dz = z1 - z0, dy = topY - lowerY;
  return {
    target: { x: (x0 + x1) / 2, y: (lowerY + topY) / 2, z: (z0 + z1) / 2 },
    radius: Math.max(MIN_RADIUS, Math.hypot(dx, dy, dz) / 2),
  };
}

/**
 * P3-6h: the same frame for one room (the lower or the upper space of a stair): its polygon and floor height, a room
 * height of 2.4 m. Null when the space is unknown, has no polygon or no finite floor height.
 */
export function spaceFocus(input: StairEditorContext, spaceId: string | null): StairFocus | null {
  const poly = stairSpacePolygon(input, spaceId);
  const floorY = stairSpaceFloorY(input, spaceId);
  if (!poly || floorY === null) return null;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of poly) {
    x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]);
    z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]);
  }
  const dx = x1 - x0, dz = z1 - z0, dy = 2.4;
  return {
    target: { x: (x0 + x1) / 2, y: floorY + dy / 2, z: (z0 + z1) / 2 },
    radius: Math.max(MIN_RADIUS, Math.hypot(dx, dy, dz) / 2),
  };
}
