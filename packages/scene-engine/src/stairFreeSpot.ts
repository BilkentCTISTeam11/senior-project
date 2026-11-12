import type { StairParams, Vec2 } from '@keyif/scene-schema';
import { rotateStair, stairFits, stairFootprintCentre, stairWithCentre } from './stairDefaults';

/**
 * P3-6k: a pose for a NEW stair that does not hit another stair. `start` is the usual fitted pose; when `overlaps` says it
 * hits one, the stair is tried in the other three quarter turns and at centres on a 0.25 m grid over the lower space,
 * nearest to the start pose first, each only when the footprint fits the lower polygon. Null when nothing is free (the
 * caller keeps `start`; the editor then shows the overlap error). Pure; `overlaps` is the caller's own test.
 */
export const FREE_SPOT_STEP = 0.25;
/** Upper bound on `overlaps` calls (each clips polygons); a crowded room gives up instead of stalling the editor. */
export const FREE_SPOT_MAX_TESTS = 400;
/** Upper bound on grid candidates looked at (each needs a layout for the fit test). */
export const FREE_SPOT_MAX_FITS = 1500;

export function findFreeStairPose(
  start: StairParams,
  polygon: readonly Vec2[],
  lowerY: number,
  upperY: number,
  overlaps: (candidate: StairParams) => boolean,
): StairParams | null {
  if (polygon.length < 3 || !(upperY - lowerY >= 0.1)) return null;
  if (!overlaps(start)) return start;
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const [x, z] of polygon) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x);
    z0 = Math.min(z0, z); z1 = Math.max(z1, z);
  }
  if (![x0, z0, x1, z1].every(Number.isFinite)) return null;
  const from = stairFootprintCentre(start, lowerY, upperY);
  const radial = start.type === 'SPIRAL' || start.type === 'HELICAL';
  const turns = radial ? [0] : [0, 1, 2, 3];
  const poses = turns.map((q) => (q === 0 ? start : rotateStair(start, q, lowerY, upperY)));
  const candidates: { pose: StairParams; x: number; z: number; distance: number }[] = [];
  for (const pose of poses) {
    for (let x = x0; x <= x1 + 1e-9; x += FREE_SPOT_STEP) {
      for (let z = z0; z <= z1 + 1e-9; z += FREE_SPOT_STEP) candidates.push({ pose, x, z, distance: Math.hypot(x - from[0], z - from[1]) });
    }
  }
  candidates.sort((a, b) => a.distance - b.distance);
  let fits = 0;
  let tests = 0;
  for (const c of candidates) {
    if (++fits > FREE_SPOT_MAX_FITS) break;
    const moved = stairWithCentre(c.pose, [c.x, c.z], lowerY, upperY);
    if (!stairFits(moved, polygon, lowerY, upperY)) continue;
    if (++tests > FREE_SPOT_MAX_TESTS) break;
    if (!overlaps(moved)) return moved;
  }
  return null;
}
