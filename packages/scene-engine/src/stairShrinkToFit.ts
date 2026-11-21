import { isRadialStairType, StairParamsSchema, type StairParams, type Vec2 } from '@keyif/scene-schema';
import { pointInOrNearPolygon, stairFits, stairFootprintCentre, STAIR_FIT_TOLERANCE } from './stairDefaults';
import { fitStairBest } from './stairFitBest';
import { polygonArea } from './polygon';
import { stairLayout } from './stairs';

/**
 * P3-6l: "shrink to fit". A stair suggested from the scan (or any stair) that does not fit its hall, but whose best placement
 * is nearly inside (a few cm over), is tried again a little narrower and with slightly shorter treads, with the flight split
 * and the winder count moved within a plausible range, each variant placed with `fitStairBest`. The first variant that fits wins.
 * Order: the width cut is the outer loop (the least cut first), then the tread cut, then the winder count, then the split, so the
 * width is kept as long as possible, then the tread. A width or tread that is already at or below its floor is never raised.
 * A variant is placed by sliding its footprint (the four headings) over the hall on a fine grid and taking the fit nearest to
 * where the unshrunk stair stood (the heading of the scan first); `fitStairBest` is only used to decide whether a shrink is worth
 * trying (its best placement is nearly inside), because its coarse grid is too slow to run for every variant. Pure.
 */

/** The best placement of the unshrunk stair must be at least this share inside the hall for a shrink to be tried. */
export const STAIR_SHRINK_MIN_SHARE = 0.85;
/** The width is cut by at most this much, m ... */
export const STAIR_SHRINK_WIDTH_MAX_CUT = 0.15;
/** ... and never below this width, m. */
export const STAIR_SHRINK_WIDTH_FLOOR = 0.8;
export const STAIR_SHRINK_WIDTH_STEP = 0.05;
/** The tread depth is cut down to this, m, never below. */
export const STAIR_SHRINK_TREAD_FLOOR = 0.22;
export const STAIR_SHRINK_TREAD_STEP = 0.02;
/** The flight split moves by at most this many risers either way. */
export const STAIR_SHRINK_SPLIT_SPAN = 2;
/** The winder count (per quarter turn) moves by at most this many either way (within 2..4). */
export const STAIR_SHRINK_WINDER_SPAN = 1;
/** Step of the translation grid a variant is slid over the hall with, m (the fit tolerance); coarser for a very large hall. */
export const STAIR_SHRINK_GRID_STEP = 0.02;
const MAX_GRID_POINTS = 4000;
const AVOID_BUDGET = 40;
/**
 * Work budget: at most this many variants are slid over the hall before the shrink gives up with null. A slide is cheap (about
 * 0.03 ms on the test halls, more for a big hall or footprint); the costly part is the share check up front (`fitStairBest`),
 * so this is a guard, not the saving. The loops below try at most 4 widths x 4 treads x 3 winder counts x 5 splits = 240 variants;
 * the order is the preference, so the cut-off only drops the most-cut ones.
 */
export const STAIR_SHRINK_MAX_VARIANTS = 120;
/** Results are kept for this many (stair, hall) pairs, so the same suggestion read again (a re-render, a second reading) is free. */
const CACHE_SIZE = 32;
const cache = new Map<string, StairShrinkResult | null>();

export interface StairShrinkResult {
  /** The shrunk stair with its fitted origin and direction (same frame as the input). */
  params: StairParams;
  widthReduced: boolean;
  treadReduced: boolean;
  /** Only the flight split moved (no dimension was cut). */
  splitChanged: boolean;
  winderCountChanged: boolean;
}

export interface StairFitOrShrinkResult extends StairShrinkResult {
  /** The stair with the fitted origin / direction; when `fits` is false it is the unshrunk stair at its best partial placement. */
  fits: boolean;
  share: number;
}

/**
 * "Alana sığdır" with the shrink fallback: the stair as it is placed with `fitStairBest`; when it does not fit, the least-cut variant
 * (flight split and winder count first, then tread, then width: see `shrinkStairToFit`) that fits. `avoid` refuses a candidate
 * pose (another stair, a solid conflict). Pure.
 */
export function fitStairOrShrink(params: StairParams, polygon: readonly Vec2[], lowerY: number, upperY: number, avoid?: (candidate: StairParams) => boolean): StairFitOrShrinkResult {
  const best = fitStairBest(params, polygon, lowerY, upperY, avoid);
  const placed = { ...params, origin: best.origin, direction: best.direction };
  const none = { widthReduced: false, treadReduced: false, splitChanged: false, winderCountChanged: false };
  if (best.fits) return { params: placed, fits: true, share: 1, ...none };
  const shrunk = shrinkStairToFit(params, polygon, lowerY, upperY, STAIR_SHRINK_MAX_VARIANTS, avoid);
  if (shrunk) return { ...shrunk, fits: true, share: 1 };
  return { params: placed, fits: false, share: best.share, ...none };
}

const cm = (v: number) => Math.round(v * 100) / 100;

/** `start`, then `start - step` ... down to `floor` (inclusive); just `[start]` when it is already at or below the floor. */
function descending(start: number, step: number, floor: number): number[] {
  const out = [start];
  if (start <= floor + 1e-9) return out;
  for (let v = start - step; v > floor + 1e-9; v -= step) out.push(cm(v));
  out.push(cm(floor));
  return out;
}

/** `centre` first, then the values around it by distance (nearer first, the smaller of a pair first), within [lo, hi]. */
function around(centre: number, span: number, lo: number, hi: number): number[] {
  const out: number[] = [];
  for (let d = 0; d <= span; d++) for (const v of d === 0 ? [centre] : [centre - d, centre + d]) if (v >= lo && v <= hi) out.push(v);
  return out;
}

/** The variant slid over the polygon: the heading and translation nearest to `from` (heading 0 first) at which every vertex and edge midpoint is inside. */
function placeBySliding(p: StairParams, polygon: readonly Vec2[], lowerY: number, upperY: number, hall: { x0: number; x1: number; z0: number; z1: number }, from: Vec2, avoid?: (candidate: StairParams) => boolean): StairParams | null {
  for (let q = 0; q < 4; q++) {
    const direction = p.direction + (q * Math.PI) / 2;
    const fp = stairLayout({ ...p, origin: [0, 0], direction }, lowerY, upperY).footprint;
    if (fp.length < 3) return null;
    let fx0 = Infinity, fx1 = -Infinity, fz0 = Infinity, fz1 = -Infinity;
    for (const [x, z] of fp) {
      fx0 = Math.min(fx0, x); fx1 = Math.max(fx1, x);
      fz0 = Math.min(fz0, z); fz1 = Math.max(fz1, z);
    }
    const tol = STAIR_FIT_TOLERANCE;
    const tx0 = hall.x0 - fx0 - tol, tx1 = hall.x1 - fx1 + tol, tz0 = hall.z0 - fz0 - tol, tz1 = hall.z1 - fz1 + tol;
    if (tx1 < tx0 || tz1 < tz0) continue; // the footprint is bigger than the hall's bounds at this heading
    const pts: Vec2[] = [];
    for (let i = 0; i < fp.length; i++) {
      const a = fp[i]!, b = fp[(i + 1) % fp.length]!;
      pts.push([a[0], a[1]], [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
    }
    const step = Math.max(STAIR_SHRINK_GRID_STEP, Math.sqrt(((tx1 - tx0) * (tz1 - tz0)) / MAX_GRID_POINTS));
    const cx = (fx0 + fx1) / 2, cz = (fz0 + fz1) / 2;
    let found: { t: Vec2; d: number } | null = null;
    // Without `avoid` only the nearest inside translation is kept; with it (overlap / solid refusal) the inside translations are
    // ranked by distance and tested in that order, at most AVOID_BUDGET of them per heading.
    const inside: { t: Vec2; d: number }[] = [];
    for (let tx = tx0; tx <= tx1 + 1e-9; tx += step) {
      for (let tz = tz0; tz <= tz1 + 1e-9; tz += step) {
        const d = Math.hypot(cx + tx - from[0], cz + tz - from[1]);
        if (!avoid && found && d >= found.d) continue;
        if (pts.every((v) => pointInOrNearPolygon([v[0] + tx, v[1] + tz], polygon))) {
          if (avoid) inside.push({ t: [tx, tz], d });
          else found = { t: [tx, tz], d };
        }
      }
    }
    const poses = avoid ? inside.sort((a, b) => a.d - b.d) : found ? [found] : [];
    let tested = 0;
    for (const c of poses) {
      const placed: StairParams = { ...p, direction, origin: [Math.round(c.t[0] * 1e4) / 1e4, Math.round(c.t[1] * 1e4) / 1e4] };
      if (!stairFits(placed, polygon, lowerY, upperY)) continue;
      if (avoid) {
        if (++tested > AVOID_BUDGET) break;
        if (avoid(placed)) continue;
      }
      return placed;
    }
  }
  return null;
}

/** `maxVariants`: the work budget (variants slid over the hall); the default is `STAIR_SHRINK_MAX_VARIANTS`. */
export function shrinkStairToFit(params: StairParams, polygon: readonly Vec2[], lowerY: number, upperY: number, maxVariants: number = STAIR_SHRINK_MAX_VARIANTS, avoid?: (candidate: StairParams) => boolean): StairShrinkResult | null {
  if (isRadialStairType(params.type) || polygon.length < 3 || !(upperY - lowerY >= 0.1)) return null;
  if (avoid) return shrinkUncached(params, polygon, lowerY, upperY, maxVariants, avoid); // a callback cannot be part of the cache key
  const key = JSON.stringify([params, polygon, lowerY, upperY, maxVariants]);
  if (cache.has(key)) {
    const hit = cache.get(key)!;
    cache.delete(key); // least recently used goes first
    cache.set(key, hit);
    return hit;
  }
  const result = shrinkUncached(params, polygon, lowerY, upperY, maxVariants);
  cache.set(key, result);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return result;
}

function shrinkUncached(params: StairParams, polygon: readonly Vec2[], lowerY: number, upperY: number, maxVariants: number, avoid?: (candidate: StairParams) => boolean): StairShrinkResult | null {
  const best = fitStairBest(params, polygon, lowerY, upperY, avoid);
  if (best.fits || best.share < STAIR_SHRINK_MIN_SHARE) return null;

  const hallArea = Math.abs(polygonArea(polygon as Vec2[]));
  const hall = { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity };
  for (const [x, z] of polygon) {
    hall.x0 = Math.min(hall.x0, x); hall.x1 = Math.max(hall.x1, x);
    hall.z0 = Math.min(hall.z0, z); hall.z1 = Math.max(hall.z1, z);
  }
  const from = stairFootprintCentre(params, lowerY, upperY);
  const widths = descending(params.width, STAIR_SHRINK_WIDTH_STEP, Math.max(STAIR_SHRINK_WIDTH_FLOOR, params.width - STAIR_SHRINK_WIDTH_MAX_CUT));
  const treads = descending(params.treadDepth, STAIR_SHRINK_TREAD_STEP, STAIR_SHRINK_TREAD_FLOOR);
  const turning = params.type !== 'STRAIGHT';
  const winders = turning && params.landing?.kind === 'WINDERS';
  const baseWinders = Math.min(4, Math.max(2, Math.round(params.landing?.winderCount ?? 2)));
  const winderCounts = winders ? around(baseWinders, STAIR_SHRINK_WINDER_SPAN, 2, 4) : [baseWinders];
  const baseSplit = Math.round(params.flightSplit ?? params.riserCount / 2);
  let variants = 0;

  for (const width of widths) {
    for (const treadDepth of treads) {
      for (const winderCount of winderCounts) {
        const flightCount = turning ? params.riserCount - (winders ? winderCount * (params.type === 'U' ? 2 : 1) : 0) : params.riserCount;
        if (turning && flightCount < 3) continue;
        const splits = turning ? around(Math.min(Math.max(baseSplit, 1), flightCount - 1), STAIR_SHRINK_SPLIT_SPAN, 1, flightCount - 1) : [undefined];
        for (const flightSplit of splits) {
          if (width === params.width && treadDepth === params.treadDepth && winderCount === baseWinders && (flightSplit === undefined || flightSplit === baseSplit)) continue; // the stair as it is
          let candidate: StairParams = { ...params, width, treadDepth };
          if (flightSplit !== undefined) candidate = { ...candidate, flightSplit };
          if (winders && params.landing) candidate = { ...candidate, landing: { ...params.landing, winderCount } };
          if (turning && params.landingDepth !== undefined && Math.abs(params.landingDepth - params.width) < 1e-9) candidate = { ...candidate, landingDepth: Math.max(0.5, width) }; // a landing as deep as the stair is wide stays so
          const parsed = StairParamsSchema.safeParse(candidate);
          if (!parsed.success) continue;
          if (Math.abs(polygonArea(stairLayout(parsed.data, lowerY, upperY).footprint as Vec2[])) > hallArea) continue; // cannot fit whatever the pose
          if (variants >= maxVariants) return null; // out of budget
          variants += 1;
          const placed = placeBySliding(parsed.data, polygon, lowerY, upperY, hall, from, avoid);
          if (placed) return { params: placed, widthReduced: width < params.width - 1e-9, treadReduced: treadDepth < params.treadDepth - 1e-9, splitChanged: flightSplit !== undefined && flightSplit !== baseSplit, winderCountChanged: winderCount !== baseWinders };
        }
      }
    }
  }
  return null;
}
