import { rotateY, type StairParams, type Vec2 } from '@keyif/scene-schema';
import type { MeshData } from './extrude';
import { ensureCounterClockwise } from './polygon';
import { buildWinders, winderPlan, type StairWinder } from './stairWinders';

/**
 * P3-6 a2: parametric stair geometry in the home frame (x, z in metres; y up).
 *
 * Frame: `origin` is the centre of the first riser's face on the lower floor; the walking direction of the first
 * flight is `rotateY([1, 0], direction)` (0 rad walks toward +X). `bottomLanding` extends backwards from the origin.
 * LEFT / RIGHT are seen in plan with x to the right and z down (the left of walking direction d = [dx, dz] is
 * [dz, -dx]). Treads = risers - 1 per flight: the last riser of a flight lands on the next floor or landing.
 */
export interface StairStepInput {
  rise: number;
  /** Going of the tread after this riser; ignored (and may be absent) on the last step. */
  going?: number;
  flatAfter?: number;
}

/** The schema's `StairParams`, with the last step's going / flatAfter optional. */
export type StairInput = Omit<StairParams, 'steps'> & { steps?: readonly StairStepInput[] };

export interface StairRiser {
  y0: number;
  y1: number;
  /** Distance along the flight from its start. */
  u: number;
  /** Centre of the riser's face in plan. */
  at: Vec2;
}
export interface StairTread {
  /** Rectangle, counter-clockwise, nosing included at the front. */
  polygon: Vec2[];
  y: number;
  /** Distance along the flight from its start to the riser in front of / the next riser behind the tread (no nosing). */
  u0: number;
  u1: number;
}
export interface StairFlight {
  start: Vec2;
  /** Unit walking direction. */
  dir: Vec2;
  /** Unit lateral direction. */
  perp: Vec2;
  /** Height the solid stringer sides reach down to (the lower floor). */
  baseY: number;
  risers: StairRiser[];
  treads: StairTread[];
  /** Treads and flats in order along the flight (no nosing) with their top height; used for the stringers. */
  profile: { u0: number; u1: number; y: number }[];
}
/** P3-6e: winders replace the quarter-turn landings (see `stairWinders.ts`). */
export type { StairWinder };
export type StairLandingKind = 'BOTTOM' | 'MID' | 'FLAT' | 'TOP';
export interface StairLanding {
  polygon: Vec2[];
  y: number;
  kind: StairLandingKind;
}
export interface StairLayout {
  flights: StairFlight[];
  landings: StairLanding[];
  /** Plan outline (counter-clockwise) of everything, bottom and top landings included. */
  footprint: Vec2[];
  /** Polyline from the bottom of the stair to its top along the walking line. */
  arrow: Vec2[];
  /** The edge where the stair meets the upper floor (last riser face across the width). */
  topEdge: [Vec2, Vec2] | null;
  /** Every riser's rise, flight by flight (winder risers in between). */
  rises: number[];
  /** P3-6e: pie-shaped winder treads in walking order; empty without winders (then L/U have a MID landing). */
  winders: StairWinder[];
}

export type StairWarningCode =
  | 'RISER_HIGH'
  | 'RISER_LOW'
  | 'TREAD_SHORT'
  | 'BLONDEL'
  | 'WIDTH_NARROW'
  | 'RISER_UNEVEN'
  | 'RISER_COUNT'
  | 'RISE_INVALID'
  /** P3-6e: a winder's narrow end (chord at the core) is under 0.10 m (value = m). */
  | 'WINDER_NARROW'
  /** P3-6e: a winder's going on the walking line is under 0.27 m (value = m). */
  | 'WINDER_GOING'
  /** P3-6e R10: an INFILL FULL or a COLUMN in the well; a structural engineer should be consulted (value unused, 0). */
  /** P3-6e: landing.kind is WINDERS but the risers do not fit (the stair falls back to a flat landing); value = the risers needed. */
  | 'WINDERS_UNFIT'
  | 'STRUCTURAL_NOTE'
  /** P3-6d: the derived stairwell opening overlaps a wall body or structure of an upper room (value = m²); a structural engineer must check. */
  | 'STAIRWELL_UNDER_WALL';
export interface StairWarning {
  code: StairWarningCode;
  value: number;
}

interface FlightSpec {
  rises: number[];
  /** Going of the tread after riser i (length = rises - 1). */
  goings: number[];
  /** Flat run after tread i (length = rises - 1). */
  flats: number[];
}

const EPS = 1e-9;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function resolveFlights(p: StairInput, lowerY: number, upperY: number): FlightSpec[] {
  if (p.type === 'STRAIGHT' && p.steps && p.steps.length > 0) {
    const n = p.steps.length;
    return [
      {
        rises: p.steps.map((s) => s.rise),
        goings: p.steps.slice(0, n - 1).map((s) => s.going ?? 0.25),
        flats: p.steps.slice(0, n - 1).map((s) => s.flatAfter ?? 0),
      },
    ];
  }
  const n = Math.max(1, Math.round(p.riserCount));
  const rise = (upperY - lowerY) / n;
  const wp = winderPlan(p);
  const flight = (count: number): FlightSpec => ({
    rises: Array<number>(count).fill(rise),
    goings: Array<number>(Math.max(0, count - 1)).fill(p.treadDepth),
    flats: Array<number>(Math.max(0, count - 1)).fill(0),
  });
  if (p.type === 'STRAIGHT' || n < 2) return [flight(n)];
  // Winders: flight 1 has one riser more than its n1 (the shared first-winder riser); see stairWinders.ts.
  if (wp) return [flight(wp.n1 + 1), flight(wp.n2)];
  const split = clamp(Math.round(p.flightSplit ?? n / 2), 1, n - 1);
  return [flight(split), flight(n - split)];
}

type Pt = (u: number, l: number) => Vec2;

function frame(start: Vec2, dir: Vec2, perp: Vec2): Pt {
  return (u, l) => [start[0] + u * dir[0] + l * perp[0], start[1] + u * dir[1] + l * perp[1]];
}

function rectPoly(pt: Pt, u0: number, u1: number, l0: number, l1: number): Vec2[] {
  return ensureCounterClockwise([pt(u0, l0), pt(u1, l0), pt(u1, l1), pt(u0, l1)]);
}

/** Drops repeated and collinear vertices. */
function cleanPoly(poly: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const q of poly) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(q[0] - last[0], q[1] - last[1]) > 1e-9) out.push(q);
  }
  if (out.length > 1 && Math.hypot(out[0]![0] - out[out.length - 1]![0], out[0]![1] - out[out.length - 1]![1]) <= 1e-9) out.pop();
  let changed = true;
  while (changed && out.length > 3) {
    changed = false;
    for (let i = 0; i < out.length; i++) {
      const a = out[(i + out.length - 1) % out.length]!;
      const b = out[i]!;
      const c = out[(i + 1) % out.length]!;
      const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      if (Math.abs(cross) < 1e-9) {
        out.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return out;
}

interface BuiltFlight {
  flight: StairFlight;
  flats: StairLanding[];
  /** Distance of the last riser from the flight start. */
  endU: number;
  endY: number;
}

function buildFlight(
  start: Vec2,
  dir: Vec2,
  perp: Vec2,
  y0: number,
  spec: FlightSpec,
  width: number,
  nosing: number,
): BuiltFlight {
  const pt = frame(start, dir, perp);
  const hw = width / 2;
  const risers: StairRiser[] = [];
  const treads: StairTread[] = [];
  const profile: StairFlight['profile'] = [];
  const flats: StairLanding[] = [];
  let u = 0;
  let y = y0;
  const n = spec.rises.length;
  for (let i = 0; i < n; i++) {
    const rise = spec.rises[i]!;
    risers.push({ y0: y, y1: y + rise, u, at: pt(u, 0) });
    y += rise;
    if (i === n - 1) break;
    const going = spec.goings[i]!;
    treads.push({ polygon: rectPoly(pt, u - nosing, u + going, -hw, hw), y, u0: u, u1: u + going });
    profile.push({ u0: u, u1: u + going, y });
    u += going;
    const flat = spec.flats[i]!;
    if (flat > 0) {
      flats.push({ polygon: rectPoly(pt, u, u + flat, -hw, hw), y, kind: 'FLAT' });
      profile.push({ u0: u, u1: u + flat, y });
      u += flat;
    }
  }
  return { flight: { start, dir, perp, baseY: y0, risers, treads, profile }, flats, endU: u, endY: y };
}

const MIN_RISE = 0.1;
const validRise = (lowerY: number, upperY: number): boolean => Number.isFinite(lowerY) && Number.isFinite(upperY) && upperY - lowerY >= MIN_RISE;

/** An invalid level difference (below 0.10 m or not finite) gives an empty layout; `stairWarnings` reports RISE_INVALID. */
export function stairLayout(params: StairInput, lowerY: number, upperY: number): StairLayout {
  if (!validRise(lowerY, upperY)) return { flights: [], landings: [], footprint: [], arrow: [], topEdge: null, rises: [], winders: [] };
  const specs = resolveFlights(params, lowerY, upperY);
  const w = params.width;
  const hw = w / 2;
  const nosing = params.nosing ?? 0;
  const bl = params.bottomLanding ?? 0;
  const tl = params.topLanding ?? 0;
  const origin: Vec2 = [params.origin[0], params.origin[1]];
  const d = rotateY([1, 0], params.direction);
  const left: Vec2 = [d[1], -d[0]];
  const turnSide: Vec2 = params.turn === 'RIGHT' ? [-left[0], -left[1]] : left;
  const pt1 = frame(origin, d, turnSide); // positive lat = the turn side
  const landings: StairLanding[] = [];
  const flights: StairFlight[] = [];
  const wp = winderPlan(params);
  const riseEach = (upperY - lowerY) / Math.max(1, Math.round(params.riserCount));
  let winders: StairWinder[] = [];

  const b1 = buildFlight(origin, d, turnSide, lowerY, specs[0]!, w, nosing);
  flights.push(b1.flight);
  const a1 = -Math.max(bl, b1.flight.treads.length > 0 ? nosing : 0); // the first tread's nosing overhangs the origin
  if (bl > 0) landings.push({ polygon: rectPoly(pt1, -bl, 0, -hw, hw), y: lowerY, kind: 'BOTTOM' });
  landings.push(...b1.flats);

  let footprint: Vec2[];
  let arrow: Vec2[];
  let topEdgeAt: Pt;
  let topEdgeU: number;

  if (specs.length === 1) {
    if (tl > 0) landings.push({ polygon: rectPoly(pt1, b1.endU, b1.endU + tl, -hw, hw), y: b1.endY, kind: 'TOP' });
    footprint = rectPoly(pt1, a1, b1.endU + tl, -hw, hw);
    arrow = [pt1(-bl, 0), pt1(b1.endU, 0)];
    topEdgeAt = pt1;
    topEdgeU = b1.endU;
  } else {
    const wGap = Math.max(params.flightGap ?? 0.3, 0.2); // U winders: default well 0.30 (narrow end >= 0.10 with 2 winders per quarter), at least 0.20
    const depth = wp ? (params.type === 'L' ? w : w + wGap / 2) : Math.max(params.landingDepth ?? w, w); // never narrower than the flights
    const uL = b1.endU;
    const uM = uL + depth / 2;
    let midY = b1.endY;
    let arc: Vec2[] = [];
    if (wp && params.type === 'L') {
      const r = buildWinders({
        pivot: pt1(uL, hw), eIn: [-turnSide[0], -turnSide[1]], eOut: d, sMin: 0, sMax: w, tMax: w,
        perQuarter: wp.perQuarter, quarters: 1, rho: params.landing?.innerRadius ?? 0.15, // The walking line sits half-way across the flight width measured from the core, never inside the core.
        walkRadius: Math.max(w / 2, (params.landing?.innerRadius ?? 0.15) + (w - (params.landing?.innerRadius ?? 0.15)) / 2), y0: b1.endY, rise: riseEach,
      });
      winders = r.winders;
      arc = r.arc;
      midY = winders[winders.length - 1]!.y;
    }
    if (params.type === 'L') {
      if (!wp) landings.push({ polygon: rectPoly(pt1, uL, uL + depth, -hw, hw), y: midY, kind: 'MID' });
      const start2 = pt1(uM, hw);
      const b2 = buildFlight(start2, turnSide, d, midY, specs[1]!, w, nosing);
      b2.flight.baseY = lowerY;
      flights.push(b2.flight);
      landings.push(...b2.flats);
      if (tl > 0) {
        const pt2 = frame(start2, turnSide, d);
        landings.push({ polygon: rectPoly(pt2, b2.endU, b2.endU + tl, -hw, hw), y: b2.endY, kind: 'TOP' });
      }
      const len2 = b2.endU + tl;
      // Flight 1 + landing, with flight 2 stacked on its turn-side edge.
      const b1u = uL + depth;
      const a2 = uM - hw;
      const b2u = uM + hw;
      footprint = ensureCounterClockwise(
        cleanPoly([
          pt1(a1, -hw), pt1(b1u, -hw), pt1(b1u, hw), pt1(b2u, hw), pt1(b2u, hw + len2), pt1(a2, hw + len2), pt1(a2, hw), pt1(a1, hw),
        ]),
      );
      arrow = wp ? [pt1(-bl, 0), ...arc, pt1(uM, hw + b2.endU)] : [pt1(-bl, 0), pt1(uM, 0), pt1(uM, hw + b2.endU)];
      topEdgeAt = frame(start2, turnSide, d);
      topEdgeU = b2.endU;
    } else {
      const gap = wp ? wGap : params.flightGap ?? 0.1;
      const latFar = hw + gap + w; // = 3w/2 + gap
      if (wp) {
        const S = w + gap / 2;
        const r = buildWinders({
          pivot: pt1(uL, hw + gap / 2), eIn: [-turnSide[0], -turnSide[1]], eOut: d, sMin: -S, sMax: S, tMax: S,
          perQuarter: wp.perQuarter, quarters: 2, rho: gap / 2, walkRadius: gap / 2 + w / 2, y0: b1.endY, rise: riseEach,
        });
        winders = r.winders;
        arc = r.arc;
        midY = winders[winders.length - 1]!.y;
      } else landings.push({ polygon: rectPoly(pt1, uL, uL + depth, -hw, latFar), y: midY, kind: 'MID' });
      const lat2 = w + gap;
      const start2 = pt1(uL, lat2);
      const dir2: Vec2 = [-d[0], -d[1]];
      const b2 = buildFlight(start2, dir2, turnSide, midY, specs[1]!, w, nosing);
      b2.flight.baseY = lowerY;
      flights.push(b2.flight);
      landings.push(...b2.flats);
      if (tl > 0) {
        const pt2 = frame(start2, dir2, turnSide);
        landings.push({ polygon: rectPoly(pt2, b2.endU, b2.endU + tl, -hw, hw), y: b2.endY, kind: 'TOP' });
      }
      const a2 = uL - b2.endU - tl;
      footprint = ensureCounterClockwise(
        cleanPoly([
          pt1(a1, -hw), pt1(uL + depth, -hw), pt1(uL + depth, latFar), pt1(a2, latFar), pt1(a2, hw + gap), pt1(uL, hw + gap), pt1(uL, hw), pt1(a1, hw),
        ]),
      );
      arrow = wp
        ? [pt1(-bl, 0), ...arc, pt1(uL - b2.endU, lat2)]
        : [pt1(-bl, 0), pt1(uL + depth / 2, 0), pt1(uL + depth / 2, lat2), pt1(uL - b2.endU, lat2)];
      topEdgeAt = frame(start2, dir2, turnSide);
      topEdgeU = b2.endU;
    }
  }
  const topEdge: [Vec2, Vec2] | null = [topEdgeAt(topEdgeU, -hw), topEdgeAt(topEdgeU, hw)];
  const rises = wp ? [...specs[0]!.rises, ...Array<number>(wp.count - 1).fill(riseEach), ...specs[1]!.rises] : specs.flatMap((s) => s.rises);
  return { flights, landings, footprint, arrow, topEdge, rises, winders };
}

/** True when the params ask for a well mode that needs a structural note (COLUMN or INFILL FULL) on a U stair with a gap. */
export function wellNeedsStructuralNote(p: Pick<StairInput, 'type' | 'flightGap' | 'well'>): boolean {
  const w = p.well;
  if (!w || p.type !== 'U' || (p.flightGap ?? 0.1) <= 0) return false;
  return w.mode === 'COLUMN' || (w.mode === 'INFILL' && w.infill?.kind === 'FULL');
}

/**
 * Comfort guides, not regulation. Stricter residential limits (PAIY: e.g. riser <= 0.18 m, tread >= 0.28 m, clear
 * width >= 0.90 m inside dwellings) are added in the architecture phase (P3-00 section 4) as a separate rule set.
 * No HEADROOM: the stairwell opening is derived from the stair (P3-6d), so clearance cannot go wrong; it only applies to
 * a future user override of the opening. `STAIRWELL_UNDER_WALL` is added by `homeStairs`, which knows the upper rooms.
 */
export function stairWarnings(params: StairInput, lowerY: number, upperY: number): StairWarning[] {
  if (!validRise(lowerY, upperY)) return [{ code: 'RISE_INVALID', value: upperY - lowerY }];
  const specs = resolveFlights(params, lowerY, upperY);
  const out: StairWarning[] = [];
  const wp = winderPlan(params);
  if (!wp && params.type !== 'STRAIGHT' && params.landing?.kind === 'WINDERS') {
    const per = Math.min(4, Math.max(2, Math.round(params.landing.winderCount ?? 2)));
    out.push({ code: 'WINDERS_UNFIT', value: per * (params.type === 'L' ? 1 : 2) + 2 });
  }
  const rises = specs.flatMap((s) => s.rises);
  // The risers between the winders (the first winder's riser is flight 1's last one).
  if (wp) rises.push(...Array<number>(wp.count - 1).fill((upperY - lowerY) / Math.max(1, Math.round(params.riserCount))));
  const goings = specs.flatMap((s) => s.goings);
  const maxRise = Math.max(...rises);
  const minRise = Math.min(...rises);
  if (maxRise > 0.2 + EPS) out.push({ code: 'RISER_HIGH', value: maxRise });
  if (minRise < 0.13 - EPS) out.push({ code: 'RISER_LOW', value: minRise });
  if (goings.length > 0) {
    const minGoing = Math.min(...goings);
    if (minGoing < 0.25 - EPS) out.push({ code: 'TREAD_SHORT', value: minGoing });
  }

  // Blondel per run (steps with no flat between them); a run needs at least one tread directly followed by a riser.
  let worst: number | null = null;
  let worstDev = 0;
  const consider = (rs: number[], gs: number[]) => {
    if (gs.length === 0) return;
    const v = 2 * (rs.reduce((a, b) => a + b, 0) / rs.length) + gs.reduce((a, b) => a + b, 0) / gs.length;
    const dev = v < 0.6 ? 0.6 - v : v > 0.66 ? v - 0.66 : 0;
    if (dev > EPS && dev > worstDev) {
      worst = v;
      worstDev = dev;
    }
  };
  // A step (riser + the tread after it) with a flat after it is left out of a run, rise and going alike; the last riser has no tread.
  for (const s of specs) {
    let rs: number[] = [];
    let gs: number[] = [];
    for (let i = 0; i < s.rises.length - 1; i++) {
      if (s.flats[i]! > 0) {
        consider(rs, gs);
        rs = [];
        gs = [];
      } else {
        rs.push(s.rises[i]!);
        gs.push(s.goings[i]!);
      }
    }
    consider(rs, gs);
  }
  if (worst !== null) out.push({ code: 'BLONDEL', value: worst });

  if (params.width < 0.8 - EPS) out.push({ code: 'WIDTH_NARROW', value: params.width });
  const spread = Math.max(...specs.map((s) => Math.max(...s.rises) - Math.min(...s.rises)));
  if (spread > 0.01 + EPS) out.push({ code: 'RISER_UNEVEN', value: spread });
  const sum = rises.reduce((a, b) => a + b, 0);
  if (Math.abs(sum - (upperY - lowerY)) > 0.05 + EPS) out.push({ code: 'RISER_COUNT', value: sum });
  if (wp) {
    const ws = stairLayout(params, lowerY, upperY).winders;
    if (ws.length > 0) {
      const narrow = Math.min(...ws.map((x) => x.narrowEnd));
      if (narrow < 0.1 - EPS) out.push({ code: 'WINDER_NARROW', value: narrow });
      const going = Math.min(...ws.map((x) => x.walkingGoing));
      if (going < 0.27 - EPS) out.push({ code: 'WINDER_GOING', value: going });
    }
  }
  if (wellNeedsStructuralNote(params)) out.push({ code: 'STRUCTURAL_NOTE', value: 0 });
  return out;
}

// ---- mesh ----------------------------------------------------------------------------------------------------------

const TREAD_THICKNESS = 0.04; // open-riser treads are slabs this thick
const LANDING_THICKNESS = 0.15;

type V3 = [number, number, number];

export class MeshBuilder {
  positions: number[] = [];
  normals: number[] = [];
  uvs: number[] = [];
  indices: number[] = [];

  /** A planar quad; corners in any order around the quad, flipped to face `hint`. */
  quad(a: V3, b: V3, c: V3, d: V3, hint: V3): void {
    let n = cross(sub(b, a), sub(d, a));
    let pts = [a, b, c, d];
    if (dot(n, hint) < 0) {
      pts = [a, d, c, b];
      n = [-n[0], -n[1], -n[2]];
    }
    const len = Math.hypot(n[0], n[1], n[2]) || 1;
    const nn: V3 = [n[0] / len, n[1] / len, n[2] / len];
    const base = this.positions.length / 3;
    for (const p of pts) {
      this.positions.push(p[0], p[1], p[2]);
      this.normals.push(nn[0], nn[1], nn[2]);
      if (Math.abs(nn[1]) > 0.5) this.uvs.push(p[0], p[2]);
      else if (Math.abs(nn[0]) > Math.abs(nn[2])) this.uvs.push(p[2], p[1]);
      else this.uvs.push(p[0], p[1]);
    }
    this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  /** Rectangle polygon (4 plan points) as a slab: top at y, bottom at y - thickness (0 = top face only). */
  slab(poly: readonly Vec2[], y: number, thickness: number): void {
    const top = poly.map((p): V3 => [p[0], y, p[1]]);
    if (poly.length !== 4) return this.convexSlab(poly, y, thickness);
    this.quad(top[0]!, top[1]!, top[2]!, top[3]!, [0, 1, 0]);
    if (thickness <= 0) return;
    const yb = y - thickness;
    const bot = poly.map((p): V3 => [p[0], yb, p[1]]);
    this.quad(bot[0]!, bot[1]!, bot[2]!, bot[3]!, [0, -1, 0]);
    const cx = poly.reduce((s, p) => s + p[0], 0) / poly.length;
    const cz = poly.reduce((s, p) => s + p[1], 0) / poly.length;
    for (let i = 0; i < poly.length; i++) {
      const j = (i + 1) % poly.length;
      const mx = (poly[i]![0] + poly[j]![0]) / 2 - cx;
      const mz = (poly[i]![1] + poly[j]![1]) / 2 - cz;
      this.quad(top[i]!, top[j]!, bot[j]!, bot[i]!, [mx, 0, mz]);
    }
  }

  /** A convex polygon (any vertex count) as a slab, fan-triangulated; top at y, bottom at y - thickness (0 = top only). */
  convexSlab(poly: readonly Vec2[], y: number, thickness: number): void {
    const fan = (yy: number, up: boolean) => {
      const base = this.positions.length / 3;
      for (const p of poly) {
        this.positions.push(p[0], yy, p[1]);
        this.normals.push(0, up ? 1 : -1, 0);
        this.uvs.push(p[0], p[1]);
      }
      for (let i = 1; i < poly.length - 1; i++) {
        // The polygon is counter-clockwise in (x, z); that faces down in y-up, so the top face reverses the fan.
        if (up) this.indices.push(base, base + i + 1, base + i);
        else this.indices.push(base, base + i, base + i + 1);
      }
    };
    fan(y, true);
    if (thickness <= 0) return;
    fan(y - thickness, false);
    const cx = poly.reduce((s, p) => s + p[0], 0) / poly.length;
    const cz = poly.reduce((s, p) => s + p[1], 0) / poly.length;
    for (let i = 0; i < poly.length; i++) {
      const j = (i + 1) % poly.length;
      this.quad([poly[i]![0], y, poly[i]![1]], [poly[j]![0], y, poly[j]![1]], [poly[j]![0], y - thickness, poly[j]![1]], [poly[i]![0], y - thickness, poly[i]![1]], [(poly[i]![0] + poly[j]![0]) / 2 - cx, 0, (poly[i]![1] + poly[j]![1]) / 2 - cz]);
    }
  }

  build(): MeshData {
    return {
      positions: new Float32Array(this.positions),
      normals: new Float32Array(this.normals),
      uvs: new Float32Array(this.uvs),
      indices: new Uint32Array(this.indices),
    };
  }
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * Treads, risers (omitted when `openRisers`), the two solid stringer sides of every flight (from the flight's start
 * height up to the tread line) and the landings as slabs. Bottom and top landings, and flats, sit on a floor, so they
 * are top faces only; the mid landing of L/U stairs is a 0.15 m slab. Open-riser treads are 0.04 m slabs.
 */
export function stairMesh(layout: StairLayout, params: Pick<StairInput, 'width' | 'openRisers'>): MeshData {
  const m = new MeshBuilder();
  const hw = params.width / 2;
  const open = params.openRisers === true;
  for (const f of layout.flights) {
    const pt = frame(f.start, f.dir, f.perp);
    const at = (u: number, l: number, y: number): V3 => {
      const p = pt(u, l);
      return [p[0], y, p[1]];
    };
    for (const t of f.treads) m.slab(t.polygon, t.y, open ? TREAD_THICKNESS : 0);
    if (!open) {
      const back: V3 = [-f.dir[0], 0, -f.dir[1]];
      for (let i = 0; i < f.risers.length; i++) {
        const r = f.risers[i]!;
        const u = r.u;
        m.quad(at(u, -hw, r.y0), at(u, hw, r.y0), at(u, hw, r.y1), at(u, -hw, r.y1), back);
      }
    }
    const base = f.baseY;
    for (const seg of f.profile) {
      for (const side of [-1, 1]) {
        const l = side * hw;
        m.quad(at(seg.u0, l, base), at(seg.u1, l, base), at(seg.u1, l, seg.y), at(seg.u0, l, seg.y), [f.perp[0] * side, 0, f.perp[1] * side]);
      }
    }
  }
  // Winders: tread (a slab when open), the riser in front (the first one is flight 1's last riser), outer side faces down to
  // the lower floor and the inner (core) face.
  const base0 = layout.flights[0]?.baseY ?? 0;
  layout.winders.forEach((wd, j) => {
    m.slab(wd.polygon, wd.y, open ? TREAD_THICKNESS : 0);
    const cx = wd.polygon.reduce((s, p) => s + p[0], 0) / wd.polygon.length;
    const cz = wd.polygon.reduce((s, p) => s + p[1], 0) / wd.polygon.length;
    const v = (p: Vec2, y: number): V3 => [p[0], y, p[1]];
    if (!open && j > 0) {
      const [a, b] = wd.riser;
      const rise = wd.y - layout.winders[j - 1]!.y;
      const pc = layout.winders[j - 1]!.polygon;
      const px = pc.reduce((s, p) => s + p[0], 0) / pc.length;
      const pz = pc.reduce((s, p) => s + p[1], 0) / pc.length;
      m.quad(v(a, wd.y - rise), v(b, wd.y - rise), v(b, wd.y), v(a, wd.y), [px - cx, 0, pz - cz]);
    }
    for (let i = 0; i + 1 < wd.outer.length; i++) {
      const a = wd.outer[i]!;
      const b = wd.outer[i + 1]!;
      m.quad(v(a, base0), v(b, base0), v(b, wd.y), v(a, wd.y), [(a[0] + b[0]) / 2 - cx, 0, (a[1] + b[1]) / 2 - cz]);
    }
    // Open risers: only the outer stringer cheek stays solid (the loop above). The core face is left out, so an open L
    // shows its core shaft (the pivot post and the gaps between the slab treads) instead of a boarded wall; closed
    // risers keep the boarded core.
    const [ia, ib] = wd.inner;
    if (!open) m.quad(v(ia, base0), v(ib, base0), v(ib, wd.y), v(ia, wd.y), [wd.pivot[0] - cx, 0, wd.pivot[1] - cz]);
  });
  for (const l of layout.landings) m.slab(l.polygon, l.y, l.kind === 'MID' ? LANDING_THICKNESS : 0);
  return m.build();
}
