import { isRadialStairType, type StairParams, type Vec2 } from '@keyif/scene-schema';
import { fitStair, rotateStair, stairFits, stairFootprintCentre, stairWithCentre, type StairPlacement } from './stairDefaults';
import { polygonIntersectionArea } from './stairOverlap';
import { polygonArea } from './polygon';
import { stairLayout } from './stairs';

/**
 * "Alana sığdır" (P3-6k): `fitStair` puts the stair's long axis along the long side of the room's minimum-area rectangle, 0.10 m
 * from one end, centred across. That is the right pose for most stairs, but when it does not fit (a stair that is wider than
 * it is long, a room with a notch, a stair a little longer than the room) it gives up and leaves the stair sticking out.
 *
 * `fitStairBest` keeps that pose when it fits. Otherwise it tries the four headings (the fitted one turned by 0, 90, 180 and
 * 270 degrees) at centres on a grid over the room (nearest to the fitted pose first), and
 *  - returns the nearest pose whose footprint fits the room (`stairFits`), preferring one for which `avoid` is false; else
 *  - the pose with the largest share of its footprint inside the room (`share`), `fits` false.
 * Pure. The grid step grows with the room so the work stays bounded (about 800 candidates).
 */
export interface StairBestPlacement extends StairPlacement {
  /** Share (0..1) of the footprint inside the room polygon. */
  share: number;
}

const MAX_CANDIDATES = 800;
const MIN_STEP = 0.1;

function shareInside(params: StairParams, polygon: readonly Vec2[], lowerY: number, upperY: number): number {
  const fp = stairLayout(params, lowerY, upperY).footprint;
  const area = Math.abs(polygonArea(fp as Vec2[]));
  if (!(area > 1e-9)) return 0;
  return Math.min(1, polygonIntersectionArea(fp, polygon) / area);
}

export function fitStairBest(
  params: StairParams,
  polygon: readonly Vec2[],
  lowerY: number,
  upperY: number,
  avoid?: (candidate: StairParams) => boolean,
): StairBestPlacement {
  const primary = fitStair(params, polygon, lowerY, upperY);
  const primaryParams: StairParams = { ...params, origin: primary.origin, direction: primary.direction };
  const ok = Number.isFinite(lowerY) && Number.isFinite(upperY) && upperY - lowerY >= 0.1;
  const result = (p: StairParams, fits: boolean, share: number): StairBestPlacement => ({ origin: p.origin, direction: p.direction, fits, share });
  if (!ok || polygon.length < 3) return result(primaryParams, primary.fits, primary.fits ? 1 : 0);
  if (primary.fits && !(avoid && avoid(primaryParams))) return result(primaryParams, true, 1);

  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const [x, z] of polygon) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x);
    z0 = Math.min(z0, z); z1 = Math.max(z1, z);
  }
  if (![x0, z0, x1, z1].every(Number.isFinite)) return result(primaryParams, primary.fits, 0);
  const turns = isRadialStairType(params.type) ? [0] : [0, 1, 2, 3];
  const step = Math.max(MIN_STEP, Math.sqrt(((x1 - x0) * (z1 - z0) * turns.length) / MAX_CANDIDATES));
  const from = stairFootprintCentre(primaryParams, lowerY, upperY);
  const poses = turns.map((q) => (q === 0 ? primaryParams : rotateStair(primaryParams, q, lowerY, upperY)));
  const candidates: { pose: StairParams; x: number; z: number; distance: number }[] = [];
  for (const pose of poses) {
    for (let x = x0; x <= x1 + 1e-9; x += step) {
      for (let z = z0; z <= z1 + 1e-9; z += step) candidates.push({ pose, x, z, distance: Math.hypot(x - from[0], z - from[1]) });
    }
  }
  // The fitted pose itself is always a candidate (the grid may not contain its centre): distance 0, so it is tried first.
  candidates.unshift({ pose: primaryParams, x: from[0], z: from[1], distance: 0 });
  candidates.sort((a, b) => a.distance - b.distance);
  const moved = (c: { pose: StairParams; x: number; z: number }) => stairWithCentre(c.pose, [c.x, c.z], lowerY, upperY);

  let fitting: StairParams | null = null;
  let fittingFree: StairParams | null = null;
  let best: { pose: StairParams; share: number } | null = null;
  const fitPoses: StairParams[] = [];
  for (const c of candidates) {
    const p = moved(c);
    if (stairFits(p, polygon, lowerY, upperY)) {
      fitPoses.push(p);
      fitting ??= p;
      if (!avoid || !avoid(p)) { fittingFree = p; break; }
      if (fitPoses.length >= 40) break; // enough crowded alternatives: keep the nearest fit
    }
  }
  const chosen = fittingFree ?? fitting;
  if (chosen) return result(chosen, true, 1);
  for (const c of candidates) {
    const p = moved(c);
    const share = shareInside(p, polygon, lowerY, upperY);
    if (!best || share > best.share + 1e-9) best = { pose: p, share };
  }
  const primaryShare = shareInside(primaryParams, polygon, lowerY, upperY);
  if (best && best.share > primaryShare + 1e-9) return result(best.pose, false, best.share);
  return result(primaryParams, primary.fits, primaryShare);
}
