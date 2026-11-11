import { isRadialStairType, type StairParams, type Vec2 } from '@keyif/scene-schema';
import { fitStair, stairFits, stairFootprintCentre, stairWithCentre, type StairPlacement } from './stairDefaults';
import { polygonIntersectionArea } from './stairOverlap';
import { polygonArea } from './polygon';
import { stairLayout } from './stairs';

export interface StairBestPlacement extends StairPlacement { share: number }
/** Upper bound on analytic wall translations; grid fallback has its own bounded budget. */
export const STAIR_WALL_FIT_MAX_CANDIDATES = 2000;
const GRID_BUDGET = 800;

export function fitStairBest(params: StairParams, polygon: readonly Vec2[], lowerY: number, upperY: number, avoid?: (candidate: StairParams) => boolean): StairBestPlacement {
  const result = (p: StairParams, fits: boolean, share: number): StairBestPlacement => ({ origin: p.origin, direction: p.direction, fits, share });
  if (!Number.isFinite(lowerY) || !Number.isFinite(upperY) || upperY - lowerY < 0.1 || polygon.length < 3) return result(params, false, 0);
  const share = (p: StairParams) => {
    const fp = stairLayout(p, lowerY, upperY).footprint;
    const area = Math.abs(polygonArea(fp));
    return area > 1e-9 ? Math.min(1, polygonIntersectionArea(fp, polygon) / area) : 0;
  };
  const valid = (p: StairParams) => stairFits(p, polygon, lowerY, upperY) && share(p) >= 1 - 1e-7 && !avoid?.(p);
  const primary = fitStair(params, polygon, lowerY, upperY);
  const primaryParams = { ...params, origin: primary.origin, direction: primary.direction };
  if (isRadialStairType(params.type) && valid(primaryParams)) return result(primaryParams, true, 1);
  const headings = [params.direction];
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!, b = polygon[(i + 1) % polygon.length]!;
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-8) continue;
    const angle = -Math.atan2(b[1] - a[1], b[0] - a[0]);
    for (let q = 0; q < 4; q++) {
      const h = angle + q * Math.PI / 2;
      if (!headings.some((v) => Math.abs(Math.atan2(Math.sin(v - h), Math.cos(v - h))) < 1e-7)) headings.push(h);
    }
  }
  const originalCentre = stairFootprintCentre(params, lowerY, upperY);
  let best: { pose: StairParams; distance: number; side: boolean; kept: boolean } | undefined;
  let count = 0;
  if (!isRadialStairType(params.type)) for (const heading of headings) {
    const pose = stairWithCentre({ ...params, direction: heading }, originalCentre, lowerY, upperY);
    const layout = stairLayout(pose, lowerY, upperY);
    const fp = layout.footprint;
    for (let wi = 0; wi < polygon.length && count < STAIR_WALL_FIT_MAX_CANDIDATES; wi++) {
      const a = polygon[wi]!, b = polygon[(wi + 1) % polygon.length]!;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-8) continue;
      const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
      for (let fi = 0; fi < fp.length && count < STAIR_WALL_FIT_MAX_CANDIDATES; fi++) {
        const c = fp[fi]!, d = fp[(fi + 1) % fp.length]!;
        const fl = Math.hypot(d[0] - c[0], d[1] - c[1]);
        if (fl < 1e-8 || Math.abs((d[0] - c[0]) * uz - (d[1] - c[1]) * ux) > fl * 1e-6) continue;
        // Only a footprint edge coincident with a flight's lateral side is side seating.
        // Terminal edges and landing-only edges remain lower-ranked candidates.
        const side = layout.flights.some((flight) => {
          if (Math.abs(flight.dir[0] * uz - flight.dir[1] * ux) > 1e-6 || !flight.profile.length) return false;
          const lateral = (c[0] - flight.start[0]) * flight.perp[0] + (c[1] - flight.start[1]) * flight.perp[1];
          if (Math.abs(Math.abs(lateral) - params.width / 2) > 1e-6) return false;
          const project = (point: Vec2) => (point[0] - flight.start[0]) * flight.dir[0] + (point[1] - flight.start[1]) * flight.dir[1];
          const start = flight.profile[0]!.u0, end = flight.profile[flight.profile.length - 1]!.u1;
          return Math.min(end, Math.max(project(c), project(d))) - Math.max(start, Math.min(project(c), project(d))) > 0.01;
        });
        const normal = (a[0] - c[0]) * -uz + (a[1] - c[1]) * ux;
        const ac = (a[0] - c[0]) * ux + (a[1] - c[1]) * uz;
        const ad = (a[0] - d[0]) * ux + (a[1] - d[1]) * uz;
        const shifts = [0, ac, ad, ac + len, ad + len];
        for (const along of shifts) {
          if (++count > STAIR_WALL_FIT_MAX_CANDIDATES) break;
          const cAlong = -ac + along, dAlong = -ad + along;
          if (Math.min(len, Math.max(cAlong, dAlong)) - Math.max(0, Math.min(cAlong, dAlong)) < 0.01) continue;
          const p = { ...pose, origin: [pose.origin[0] - uz * normal + ux * along, pose.origin[1] + ux * normal + uz * along] as Vec2 };
          if (!valid(p)) continue;
          const centre = stairFootprintCentre(p, lowerY, upperY);
          const distance = Math.hypot(centre[0] - originalCentre[0], centre[1] - originalCentre[1]) + Math.abs(Math.atan2(Math.sin(heading - params.direction), Math.cos(heading - params.direction))) * 1e-4;
          // Order: flight-side contact first, then the heading the stair already has (a valid current heading is retained), then the
          // smallest move. Mirror/rotated seats of equal rank never beat the owner's heading.
          const kept = Math.abs(Math.atan2(Math.sin(heading - params.direction), Math.cos(heading - params.direction))) < 1e-7;
          if (!best || (side && !best.side) || (side === best.side && kept && !best.kept) || (side === best.side && kept === best.kept && distance < best.distance - 1e-8)) best = { pose: p, distance, side, kept };
        }
      }
    }
  }
  if (best) return result(best.distance < 1e-8 ? params : best.pose, true, 1);
  if (valid(params)) return result(params, true, 1);
  if (valid(primaryParams)) return result(primaryParams, true, 1);
  const xs = polygon.map((p) => p[0]), zs = polygon.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
  const turns = isRadialStairType(params.type) ? [primaryParams.direction] : headings.slice(0, 4);
  const step = Math.max(0.1, Math.sqrt(((x1 - x0) * (z1 - z0) * turns.length) / GRID_BUDGET));
  if (!Number.isFinite(step) || step <= 0) return result(params, false, 0);
  let nearest: { pose: StairParams; distance: number } | undefined;
  let partial = { pose: params, share: share(params) };
  let gridCount = 0;
  for (const direction of turns) for (let x = x0; x <= x1 + 1e-9; x += step) for (let z = z0; z <= z1 + 1e-9; z += step) {
    if (++gridCount > GRID_BUDGET * 2) break;
    const p = stairWithCentre({ ...params, direction }, [x, z], lowerY, upperY);
    const inside = share(p);
    if (inside > partial.share) partial = { pose: p, share: inside };
    if (!stairFits(p, polygon, lowerY, upperY) || inside < 1 - 1e-7 || avoid?.(p)) continue;
    const distance = Math.hypot(x - originalCentre[0], z - originalCentre[1]);
    if (!nearest || distance < nearest.distance) nearest = { pose: p, distance };
  }
  return nearest ? result(nearest.pose, true, 1) : result(partial.pose, false, partial.share);
}
