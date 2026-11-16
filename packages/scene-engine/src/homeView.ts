import { spaceToHome, type Vec2 } from '@keyif/scene-schema';
import type { HomePlanInput, PlanBounds } from './homePlan';

/**
 * Plan aligned to the walls (P3-6h): a home captured off axis (say 16 degrees) looks slanted on the 2D plan and its arrow
 * buttons move along the screen axes, crooked against the walls. `homeViewAngle` finds the dominant wall direction of the placed
 * rooms; the plan and the 3B default camera then turn by it so the walls are horizontal and vertical on screen.
 *
 * Convention: a view angle `a` (radians) rotates the home frame about its origin to the SCREEN frame,
 * `screen = rotate(home, a)` with `rotate([x, z], a) = [x cos a - z sin a, x sin a + z cos a]`. Home x is right and home z is
 * down on the plan, so a positive angle turns the drawing clockwise. A home whose walls run at +16 degrees therefore has view
 * angle -16 degrees. Moving along the screen means rotating by the negative angle: `home = rotate(screen, -a)`.
 * Pure; shared by the web and the phone.
 */

/** A rotation closer to zero than this (1 degree) is not worth turning the plan for: it reads as straight. */
export const VIEW_ANGLE_DEADBAND = Math.PI / 180;

/** Rotates a point about the origin by `angle` radians (see the convention above). */
export function rotatePlanPoint(p: readonly [number, number], angle: number): Vec2 {
  if (angle === 0) return [p[0], p[1]];
  const c = Math.cos(angle), s = Math.sin(angle);
  return [p[0] * c - p[1] * s, p[0] * s + p[1] * c];
}

/** Bounds, in the view frame, of home-frame points turned by `angle`; null for no points. */
export function viewBoundsOf(points: readonly (readonly [number, number])[], angle: number): PlanBounds | null {
  if (points.length === 0) return null;
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const p of points) {
    const [x, z] = rotatePlanPoint(p, angle);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, minZ, maxX, maxZ };
}

/** An angle brought into (-pi/4, pi/4], the range of a quarter-turn symmetric direction. */
export function normaliseQuarterAngle(angle: number): number {
  const quarter = Math.PI / 2;
  let a = angle - Math.round(angle / quarter) * quarter; // [-pi/4, pi/4]
  if (a <= -Math.PI / 4 + 1e-12) a += quarter; // -pi/4 and below belong to the other end of the range
  return a;
}

/**
 * The rotation (radians, in (-45, 45] degrees) that makes the dominant wall direction of the placed rooms axis-aligned on screen,
 * or 0 when it is within 1 degree, when there are no placed rooms or when no direction dominates (a 45 degree split).
 *
 * Every edge of a placed, valid room outline counts, weighted by its length. Wall directions repeat every 90 degrees, so each
 * edge angle `t` votes with the vector `(cos 4t, sin 4t)`: edges that are 0, 90, 180 or 270 degrees apart add up and an
 * L-shaped or rotated-rectangle home gives one clear direction. `levelId` limits the vote to one level; with none, every level
 * votes (the whole home turns the same way on every level).
 */
export function homeViewAngle(input: HomePlanInput, levelId?: string): number {
  const rings: (readonly (readonly [number, number])[])[] = [];
  for (const s of input.spaces) {
    if (!s.placed || s.room.invalid) continue;
    if (levelId !== undefined && s.levelId !== levelId) continue;
    const poly = s.room.floorPolygon;
    if (poly.length < 3) continue;
    if (!poly.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])) || ![s.x, s.z, s.rotationY].every(Number.isFinite)) continue;
    rings.push(poly.map((p) => { const h = spaceToHome(s, 0, p); return [h.x, h.z] as const; }));
  }
  return ringsViewAngle(rings);
}

/**
 * The same vote as `homeViewAngle` over rings that are ALREADY in the home frame (P3-8a Rev 3: the building API holds
 * `homeFramePolygons(rows)`, not a `HomePlanInput`). Rings with fewer than 3 points or a non-finite coordinate are skipped.
 * `homeViewAngle` is this function over the placed rooms' polygons, so the two cannot drift apart.
 */
export function ringsViewAngle(rings: readonly (readonly (readonly [number, number])[])[]): number {
  let sx = 0, sy = 0, total = 0;
  for (const pts of rings) {
    if (pts.length < 3 || !pts.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))) continue;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]!, b = pts[(i + 1) % pts.length]!;
      const dx = b[0] - a[0], dz = b[1] - a[1];
      const len = Math.hypot(dx, dz);
      if (!(len > 1e-9)) continue;
      const t = Math.atan2(dz, dx);
      sx += len * Math.cos(4 * t);
      sy += len * Math.sin(4 * t);
      total += len;
    }
  }
  // No vote, or a perfect 45 degree tie (the votes cancel): keep the plan as it is.
  if (!(total > 0) || Math.hypot(sx, sy) < 1e-6 * total) return 0;
  const wall = Math.atan2(sy, sx) / 4; // dominant wall direction, (-45, 45] degrees
  const angle = normaliseQuarterAngle(-wall);
  return Math.abs(angle) < VIEW_ANGLE_DEADBAND ? 0 : angle;
}
