import { HOME_MAX_OFFSET, isRadialStairType, radialDerived, rotateY, type StairParams, type StairRadial, type Vec2 } from '@keyif/scene-schema';
import { minAreaRect, pointInPolygon } from './polygon';
import { stairLayout } from './stairs';

/**
 * P3-6c c1: default stair params and placement helpers (pure, home frame, metres). Direction convention: the walking
 * direction is rotateY([1, 0], direction) = [cos, -sin]; a positive quarter turn therefore turns the stair
 * counter-clockwise on a plan drawn with x to the right and z down.
 */
export type StairType = StairParams['type'];

export const STAIR_TARGET_RISE = 0.175;
export const STAIR_DEFAULT_TREAD = 0.27;
export const STAIR_DEFAULT_WIDTH = 0.9;
export const STAIR_FIT_INSET = 0.1;
export const STAIR_FIT_TOLERANCE = 0.02;
export const STAIR_MIN_RISERS = 2;
export const STAIR_MAX_RISERS = 40;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const clampInt = (v: number, lo: number, hi: number) => clamp(Math.round(v), lo, hi);

export interface StairPlacement {
  origin: [number, number];
  direction: number;
  fits: boolean;
}

/**
 * Fresh params for `type` over a floor-height difference `rise`. `keep` carries what survives a type switch: width,
 * riser count, tread depth, origin, direction, turn, flightSplit, landingDepth and the optional detail fields. `steps`
 * are never carried (switching to L/U drops them; a new STRAIGHT starts uniform). STRAIGHT has no L/U fields.
 */
export function defaultStairParams(type: StairType, rise: number, keep: Partial<StairParams> = {}): StairParams {
  if (type === 'SPIRAL' || type === 'HELICAL') return defaultRadialStairParams(type, rise, keep);
  const width = clamp(keep.width ?? STAIR_DEFAULT_WIDTH, 0.5, 3);
  const fromRise = Number.isFinite(rise) && rise > 0 ? Math.round(rise / STAIR_TARGET_RISE) : 16;
  const n = clampInt(keep.riserCount ?? fromRise, STAIR_MIN_RISERS, STAIR_MAX_RISERS);
  const p: StairParams = {
    version: 1,
    type,
    origin: keep.origin ? [keep.origin[0], keep.origin[1]] : [0, 0],
    direction: keep.direction ?? 0,
    width,
    riserCount: n,
    treadDepth: clamp(keep.treadDepth ?? STAIR_DEFAULT_TREAD, 0.15, 0.5),
  };
  if (type !== 'STRAIGHT') {
    p.turn = keep.turn ?? 'LEFT';
    p.flightSplit = clampInt(keep.flightSplit ?? n / 2, 1, n - 1);
    p.landingDepth = clamp(keep.landingDepth ?? width, 0.5, 3);
    p.flightGap = clamp(keep.flightGap ?? 0.1, 0, 0.5);
  }
  for (const k of ['bottomLanding', 'topLanding', 'nosing', 'openRisers', 'wallSide'] as const) {
    if (keep[k] !== undefined) (p as Record<string, unknown>)[k] = keep[k];
  }
  return p;
}

/** P3-6f radial defaults: SPIRAL outer 0.80 / pole 0.06 / 360 deg, HELICAL outer 1.0 / inner 0.30 / 270 deg; CCW. */
export const RADIAL_DEFAULTS: Record<'SPIRAL' | 'HELICAL', StairRadial> = {
  SPIRAL: { outerRadius: 0.8, innerRadius: 0.06, totalAngle: 360, rotation: 'CCW' },
  HELICAL: { outerRadius: 1.0, innerRadius: 0.3, totalAngle: 270, rotation: 'CCW' },
};

/** Fresh radial params. `origin` is the centre, `direction` the start angle. `keep.radial` is only used for the same type. */
function defaultRadialStairParams(type: 'SPIRAL' | 'HELICAL', rise: number, keep: Partial<StairParams>): StairParams {
  const fromRise = Number.isFinite(rise) && rise > 0 ? Math.round(rise / STAIR_TARGET_RISE) : 16;
  const n = clampInt(keep.riserCount ?? fromRise, STAIR_MIN_RISERS, STAIR_MAX_RISERS);
  const radial: StairRadial = keep.type === type && keep.radial ? { ...keep.radial } : { ...RADIAL_DEFAULTS[type] };
  const d = radialDerived(radial, n);
  return {
    version: 3,
    type,
    origin: keep.origin ? [keep.origin[0], keep.origin[1]] : [0, 0],
    direction: keep.direction ?? 0,
    width: d.width,
    riserCount: n,
    treadDepth: d.treadDepth,
    radial,
  };
}

/** The radial params with `width` and `treadDepth` re-derived from the geometry (they are inert; see `radialDerived`). */
export function withRadialDerived(p: StairParams): StairParams {
  if (!isRadialStairType(p.type) || !p.radial) return p;
  const d = radialDerived(p.radial, p.riserCount);
  return { ...p, width: d.width, treadDepth: d.treadDepth };
}

/** Outer circle of a radial stair, sampled every 7.5 degrees (counter-clockwise); f2 replaces it with the real footprint. */
export function radialDisc(p: StairParams): Vec2[] {
  if (!p.radial) return [];
  const out: Vec2[] = [];
  for (let i = 0; i < 48; i++) {
    const a = (i * 7.5 * Math.PI) / 180;
    out.push([p.origin[0] + p.radial.outerRadius * Math.cos(a), p.origin[1] + p.radial.outerRadius * Math.sin(a)]);
  }
  return out;
}

// ---- footprint helpers ---------------------------------------------------------------------------------------------

/** Layout at origin [0, 0], direction 0: the footprint is axis-aligned, so its bounds are its oriented bounds. */
function localFootprint(params: StairParams, lowerY: number, upperY: number): Vec2[] {
  const at0: StairParams = { ...params, origin: [0, 0], direction: 0 };
  const ok = Number.isFinite(lowerY) && Number.isFinite(upperY) && upperY - lowerY >= 0.1;
  // The footprint never depends on the rise itself (only on goings and landings), so an invalid rise falls back to a nominal one.
  return stairLayout(at0, ok ? lowerY : 0, ok ? upperY : 1).footprint;
}

interface LocalBounds {
  /** Centre in the stair's own frame (u along walking, l toward the turn side / +perp). */
  centre: Vec2;
  length: number;
  width: number;
}
function localBounds(params: StairParams, lowerY: number, upperY: number): LocalBounds {
  const fp = localFootprint(params, lowerY, upperY);
  if (fp.length === 0) return { centre: [0, 0], length: 0, width: 0 };
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of fp) {
    x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]);
    z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]);
  }
  return { centre: [(x0 + x1) / 2, (z0 + z1) / 2], length: x1 - x0, width: z1 - z0 };
}

/** Centre of the footprint's oriented bounds in the home frame. */
export function stairFootprintCentre(params: StairParams, lowerY: number, upperY: number): Vec2 {
  if (isRadialStairType(params.type)) return [params.origin[0], params.origin[1]]; // the disc is centred on the origin
  const b = localBounds(params, lowerY, upperY);
  const r = rotateY(b.centre, params.direction);
  return [params.origin[0] + r[0], params.origin[1] + r[1]];
}

const clampOrigin = (v: number) => clamp(v, -HOME_MAX_OFFSET, HOME_MAX_OFFSET);
const wrapAngle = (a: number): number => {
  let w = a % (2 * Math.PI);
  if (w > Math.PI) w -= 2 * Math.PI;
  else if (w <= -Math.PI) w += 2 * Math.PI;
  return Math.abs(w) < 1e-12 ? 0 : w;
};

/** Moves the footprint centre to `centre`, keeping everything else. */
export function stairWithCentre(params: StairParams, centre: Vec2, lowerY: number, upperY: number): StairParams {
  const c = stairFootprintCentre(params, lowerY, upperY);
  return { ...params, origin: [clampOrigin(params.origin[0] + centre[0] - c[0]), clampOrigin(params.origin[1] + centre[1] - c[1])] };
}

// ---- fit -----------------------------------------------------------------------------------------------------------

function distToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const l2 = dx * dx + dz * dz;
  const t = l2 === 0 ? 0 : clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2, 0, 1);
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dz));
}

/** Inside the polygon, or within `tol` of its boundary. */
export function pointInOrNearPolygon(p: Vec2, polygon: readonly Vec2[], tol = STAIR_FIT_TOLERANCE): boolean {
  if (polygon.length < 3) return false;
  if (pointInPolygon(p, polygon)) return true;
  for (let i = 0; i < polygon.length; i++) if (distToSegment(p, polygon[i]!, polygon[(i + 1) % polygon.length]!) <= tol) return true;
  return false;
}

/** Every vertex and every edge midpoint (a sampled test: a concave notch narrower than half an edge could slip through) of the footprint lies inside (or within 0.02 m of) the polygon. */
export function stairFits(params: StairParams, polygon: readonly Vec2[], lowerY: number, upperY: number): boolean {
  if (polygon.length < 3) return false;
  const ok = Number.isFinite(lowerY) && Number.isFinite(upperY) && upperY - lowerY >= 0.1;
  const fp = isRadialStairType(params.type) ? radialDisc(params) : stairLayout(params, ok ? lowerY : 0, ok ? upperY : 1).footprint;
  if (fp.length < 3) return false;
  for (let i = 0; i < fp.length; i++) {
    const a = fp[i]!;
    const b = fp[(i + 1) % fp.length]!;
    if (!pointInOrNearPolygon(a, polygon) || !pointInOrNearPolygon([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], polygon)) return false;
  }
  return true;
}

/**
 * Places the stair in `polygon` (home frame): along the long axis of its minimum-area rectangle, the footprint's start
 * 0.10 m from one short side (centred on the rectangle when the stair is longer than the rectangle allows), centred
 * across. Works on the footprint, not the origin. `fits` per `stairFits`.
 */
export function fitStair(params: StairParams, polygon: readonly Vec2[], lowerY: number, upperY: number): StairPlacement {
  if (isRadialStairType(params.type)) return fitRadial(params, polygon, lowerY, upperY);
  const rect = minAreaRect(polygon);
  const b = localBounds(params, lowerY, upperY);
  if (rect.length === 0 || b.length === 0) return { origin: [params.origin[0], params.origin[1]], direction: params.direction, fits: false };
  const direction = rect.angle === 0 ? 0 : -rect.angle;
  const axis: Vec2 = [Math.cos(rect.angle), Math.sin(rect.angle)];
  const shift = Math.max(0, rect.length / 2 - STAIR_FIT_INSET - b.length / 2);
  const centre: Vec2 = [rect.centre[0] - axis[0] * shift, rect.centre[1] - axis[1] * shift];
  const r = rotateY(b.centre, direction);
  const placed: StairParams = { ...params, direction, origin: [clampOrigin(centre[0] - r[0]), clampOrigin(centre[1] - r[1])] };
  return { origin: placed.origin, direction, fits: stairFits(placed, polygon, lowerY, upperY) };
}

/** Radial: centres the disc on the polygon's minimum-area rectangle (or its vertex mean when that fits and the rectangle centre does not). */
function fitRadial(params: StairParams, polygon: readonly Vec2[], lowerY: number, upperY: number): StairPlacement {
  const keepAs = (c: Vec2): StairPlacement => {
    const origin: [number, number] = [clampOrigin(c[0]), clampOrigin(c[1])];
    return { origin, direction: params.direction, fits: stairFits({ ...params, origin }, polygon, lowerY, upperY) };
  };
  const rect = minAreaRect(polygon);
  if (rect.length === 0) return { origin: [params.origin[0], params.origin[1]], direction: params.direction, fits: false };
  const a = keepAs(rect.centre);
  if (a.fits) return a;
  const mean: Vec2 = [polygon.reduce((s, q) => s + q[0], 0) / polygon.length, polygon.reduce((s, q) => s + q[1], 0) / polygon.length];
  const b = keepAs(mean);
  return b.fits ? b : a;
}

// ---- edits ---------------------------------------------------------------------------------------------------------

export function nudgeStair(params: StairParams, dx: number, dz: number): StairParams {
  return { ...params, origin: [clampOrigin(params.origin[0] + dx), clampOrigin(params.origin[1] + dz)] };
}

/** Rotates about the footprint centre by `quarterTurns` × π/2 (positive = counter-clockwise on screen). */
export function rotateStair(params: StairParams, quarterTurns: number, lowerY: number, upperY: number): StairParams {
  // P3-6f R10: a radial stair turns its start angle about the centre in 15 degree steps.
  if (isRadialStairType(params.type)) return { ...params, direction: wrapAngle(params.direction + quarterTurns * (Math.PI / 12)) };
  const c = stairFootprintCentre(params, lowerY, upperY);
  const delta = quarterTurns * (Math.PI / 2);
  const o = rotateY([params.origin[0] - c[0], params.origin[1] - c[1]], delta);
  return { ...params, direction: wrapAngle(params.direction + delta), origin: [clampOrigin(c[0] + o[0]), clampOrigin(c[1] + o[1])] };
}

/** Mirrors the turn of an L or U stair, keeping the footprint centre; STRAIGHT comes back unchanged. */
export function flipTurn(params: StairParams, lowerY: number, upperY: number): StairParams {
  if (params.type === 'STRAIGHT') return params;
  if (isRadialStairType(params.type)) return params.radial ? { ...params, radial: { ...params.radial, rotation: params.radial.rotation === 'CW' ? 'CCW' : 'CW' } } : params;
  const c = stairFootprintCentre(params, lowerY, upperY);
  return stairWithCentre({ ...params, turn: params.turn === 'RIGHT' ? 'LEFT' : 'RIGHT' }, c, lowerY, upperY);
}
