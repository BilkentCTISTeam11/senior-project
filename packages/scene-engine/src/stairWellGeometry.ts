import type { StairWell, Vec2 } from '@keyif/scene-schema';
import type { MeshData } from './extrude';
import { ensureCounterClockwise } from './polygon';
import { convexBetweenRings, MeshBuilder } from './meshBuilder';
import type { ConvexSolid } from './stairConvexSolids';
import type { StairFlight, StairInput, StairLayout } from './stairs';

/**
 * P3-6e e2b: the well between the two flights of a U stair (rev 2 R7, R8, R10): the region, and per mode a column, a low
 * wall or a full infill. Pure; home frame (x, z in metres, y up). Only U stairs with a gap between the flights have a well.
 *
 * Region: the gap strip between the flights over the span where both run side by side (from the flights' overlap to the
 * turn), plus, with winders, the core the winders fan around (the polygon through the winders' inner chords; it is convex
 * and closes the strip at the turn). With a flat landing the strip ends where the landing begins.
 *
 * Modes (`params.well`, default OPEN = nothing):
 * - COLUMN: a column (square box or 16-segment cylinder) centred in the strip (flat landing: mid-span; winders: on the
 *   pivot, the turn centre), from the lower floor to the upper floor `upperY` (it passes through the opening).
 * - INFILL LOW_WALL: the well filled with a wall from the lower floor up to a top that follows the nosing line plus
 *   `height`. Each flight's half of the gap steps with that flight (a flight's nosing line differs from the other
 *   flight's at the same distance along the stair, so the two halves are two parapets); the winder core steps with the
 *   winders (walking surface plus `height`, no nosing). `topPaths` are the stepped centre lines of the wall top for the
 *   railing part: with winders one continuous path (flight 1, around the core, flight 2), with a landing two paths.
 * - INFILL FULL: solid from the lower floor to `upperY`; `exclude` is the region, which stairwellOpening takes out of
 *   the opening.
 *
 * `structuralNote` (R10) is true for COLUMN and FULL: a structural engineer should check them.
 */
export type WellVec3 = [number, number, number];
export type StairWellKind = 'OPEN' | 'COLUMN' | 'LOW_WALL' | 'FULL';

export interface StairWellGeometry {
  kind: StairWellKind;
  /** Unclipped modeled volumes belonging to this stair. */
  solids: ConvexSolid[];
  /** The well region, counter-clockwise (plan). */
  region: Vec2[];
  /** Gap between the flights, m. */
  gap: number;
  /** Rings the stairwell opening must exclude (FULL only; else empty). */
  exclude: Vec2[][];
  /** Plan outline: the column ring, or the well region for LOW_WALL / FULL; empty for OPEN. */
  outline: Vec2[][];
  /** Mesh of the column / wall / solid, null for OPEN. */
  mesh: MeshData | null;
  /** LOW_WALL: stepped centre line(s) of the wall top (x, y, z). Empty otherwise. */
  topPaths: WellVec3[][];
  /** LOW_WALL: a handrail goes on top of the wall (the railing part draws it along `topPaths`). */
  handrailOnTop: boolean;
  /** COLUMN: centre, shape and size. */
  /** COLUMN: centre, shape, size built (`size`), size asked for (`requested`; larger when the column had to be clamped to fit the winders' core) and whether the square is turned 45 degrees. */
  column: { center: Vec2; shape: 'SQUARE' | 'ROUND'; size: number; requested: number; clamped: boolean; rotated: boolean } | null;
  /** R10: a structural engineer's opinion is wanted (COLUMN, FULL). */
  structuralNote: boolean;
  /**
   * P3-6h h1.3: LOW_WALL only. Set when the top end of the wall meets the stairwell guard (an open guard end within
   * `WELL_TOP_JOIN_DISTANCE` of it, passed in `options.guardEnds`): the wall top then rises over the last
   * `WELL_TOP_JOIN_RISE_LENGTH` to the guard height (minus the handrail's thickness when the handrail goes on top, so the rail
   * top ends on the guard's end point). `raise` is the largest rise over the stepped top, m. Null otherwise.
   */
  guardJoin: { guardEnd: WellVec3; raise: number } | null;
}

/**
 * Optional context for `stairWellGeometry`. `guardEnds` are the open ends (x, y, z; y = the guard's rail top, `upperY +
 * edgeHeight`) of the stairwell guard; without them (no guard) the low wall is unchanged. `stairRailings` computes them.
 */
export interface StairWellOptions {
  guardEnds?: readonly WellVec3[];
}

/** Same values as `TOP_JOIN_DISTANCE` / `TOP_JOIN_RISE_LENGTH` / `HANDRAIL_THICKNESS` in stairRailings (a test pins them; stairRailings imports this module's types only, so they cannot be imported here without a cycle). */
export const WELL_TOP_JOIN_DISTANCE = 0.3;
export const WELL_TOP_JOIN_RISE_LENGTH = 0.25;
export const WELL_HANDRAIL_THICKNESS = 0.05;

export const COLUMN_SEGMENTS = 16;
const DEFAULT_LOW_WALL = 0.9;
const EPS = 1e-9;

interface Frame {
  f1: StairFlight;
  f2: StairFlight;
  uL: number;
  u0: number;
  gap: number;
  hw: number;
  at: (u: number, lat: number) => Vec2;
}

function frameOf(layout: StairLayout, width: number): Frame | null {
  if (layout.flights.length !== 2) return null;
  const [f1, f2] = layout.flights as [StairFlight, StairFlight];
  if (f1.dir[0] * f2.dir[0] + f1.dir[1] * f2.dir[1] > -0.999) return null; // U: the flights run opposite ways
  const dx = f2.start[0] - f1.start[0];
  const dz = f2.start[1] - f1.start[1];
  const gap = dx * f1.perp[0] + dz * f1.perp[1] - width;
  const r1 = f1.risers[f1.risers.length - 1];
  const r2 = f2.risers[f2.risers.length - 1];
  if (!r1 || !r2 || !(gap > 1e-6)) return null;
  const uL = r1.u;
  const u0 = Math.max(0, uL - r2.u);
  if (!(uL - u0 > 1e-6)) return null;
  const hw = width / 2;
  const at = (u: number, lat: number): Vec2 => [f1.start[0] + u * f1.dir[0] + lat * f1.perp[0], f1.start[1] + u * f1.dir[1] + lat * f1.perp[1]];
  return { f1, f2, uL, u0, gap, hw, at };
}

/** Surface height of a flight at distance u along it, nosing included (the highest covering step), or null. */
function surface(f: StairFlight, u: number, nosing: number): number | null {
  let y: number | null = null;
  for (const s of f.profile) if (u >= s.u0 - nosing - EPS && u <= s.u1 + EPS && (y === null || s.y > y)) y = s.y;
  return y;
}

/** A prism over a convex plan polygon with a sloped top (`topY` per vertex, coplanar) and a flat bottom at `bottomY`. */
function rampSlab(mb: MeshBuilder, poly: readonly Vec2[], topY: (p: Vec2) => number, bottomY: number): void {
  const T = poly.map((p): [number, number, number] => [p[0], topY(p), p[1]]);
  const B = poly.map((p): [number, number, number] => [p[0], bottomY, p[1]]);
  mb.solid(convexBetweenRings(B, T));
  const cx = poly.reduce((a, p) => a + p[0], 0) / poly.length;
  const cz = poly.reduce((a, p) => a + p[1], 0) / poly.length;
  mb.quad(T[0]!, T[1]!, T[2]!, T[3]!, [0, 1, 0]);
  mb.quad(B[0]!, B[1]!, B[2]!, B[3]!, [0, -1, 0]);
  for (let i = 0; i < poly.length; i++) {
    const j = (i + 1) % poly.length;
    mb.quad(T[i]!, T[j]!, B[j]!, B[i]!, [(poly[i]![0] + poly[j]![0]) / 2 - cx, 0, (poly[i]![1] + poly[j]![1]) / 2 - cz]);
  }
}

export function mergeMeshes(parts: readonly MeshData[]): MeshData {
  let nv = 0;
  let ni = 0;
  for (const p of parts) {
    nv += p.positions.length / 3;
    ni += p.indices.length;
  }
  const positions = new Float32Array(nv * 3);
  const normals = new Float32Array(nv * 3);
  const uvs = new Float32Array(nv * 2);
  const indices = new Uint32Array(ni);
  let vo = 0;
  let io = 0;
  for (const p of parts) {
    positions.set(p.positions, vo * 3);
    normals.set(p.normals, vo * 3);
    uvs.set(p.uvs, vo * 2);
    for (let i = 0; i < p.indices.length; i++) indices[io + i] = p.indices[i]! + vo;
    vo += p.positions.length / 3;
    io += p.indices.length;
  }
  return { positions, normals, uvs, indices };
}

/**
 * The well of a U stair. Null when the layout is not a U with a gap (the schema allows `well` only there). OPEN returns
 * the region and nothing else. `lowerY` is the floor the column / wall / solid stands on, `upperY` the upper floor.
 */
export function stairWellGeometry(layout: StairLayout, params: StairInput, lowerY: number, upperY: number, options: StairWellOptions = {}): StairWellGeometry | null {
  if (params.type !== 'U') return null;
  const fr = frameOf(layout, params.width);
  if (!fr) return null;
  const { f1, f2, uL, u0, gap, hw, at } = fr;
  const nosing = params.nosing ?? 0;
  const winders = layout.winders;
  // Region: strip (+ the core polygon with winders), closed with the strip's far end.
  const ring: Vec2[] = [at(u0, hw)];
  if (winders.length > 0) {
    ring.push(winders[0]!.inner[0]);
    for (const wd of winders) ring.push(wd.inner[1]);
  } else ring.push(at(uL, hw), at(uL, hw + gap));
  ring.push(at(u0, hw + gap));
  const region = ensureCounterClockwise(ring);
  const w: StairWell = params.well ?? { mode: 'OPEN' };
  const base: StairWellGeometry = {
    kind: 'OPEN', solids: [], region, gap, exclude: [], outline: [], mesh: null, topPaths: [], handrailOnTop: false, column: null, structuralNote: false, guardJoin: null,
  };
  if (!Number.isFinite(lowerY) || !Number.isFinite(upperY) || upperY <= lowerY) return base;

  if (w.mode === 'COLUMN') {
    const shape = w.column?.shape ?? 'SQUARE';
    const requested = w.column?.size ?? Math.min(0.2, gap * 0.8);
    const center = winders.length > 0 ? winders[0]!.pivot : at((u0 + uL) / 2, hw + gap / 2);
    let r = requested / 2;
    let rotated = false;
    let clamped = false;
    if (winders.length > 0) {
      // With winders the column stands on the pivot and must not poke into the winder treads: it has to stay inside the
      // core polygon (nearest chord at `apo`, corners at most `rho` = gap / 2 away, which is also the lateral limit).
      const rho = gap / 2;
      let apo = rho;
      for (const wd of winders) {
        const [a, b] = wd.inner;
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len > 1e-9) apo = Math.min(apo, Math.abs((b[0] - a[0]) * (a[1] - center[1]) - (b[1] - a[1]) * (a[0] - center[0])) / len);
      }
      if (shape === 'ROUND') {
        if (r > apo) { r = apo; clamped = true; }
      } else if (r * Math.SQRT2 > apo + EPS) {
        // Turn the square 45 degrees (a diagonal along the strip); its corners then reach r * sqrt 2 <= rho.
        rotated = true;
        if (r * Math.SQRT2 > rho) { r = rho / Math.SQRT2; clamped = true; }
      }
    }
    let e1: Vec2 = f1.dir;
    let e2: Vec2 = f1.perp;
    if (rotated) {
      e1 = [(f1.dir[0] + f1.perp[0]) / Math.SQRT2, (f1.dir[1] + f1.perp[1]) / Math.SQRT2];
      e2 = [(f1.perp[0] - f1.dir[0]) / Math.SQRT2, (f1.perp[1] - f1.dir[1]) / Math.SQRT2];
    }
    const pts: Vec2[] =
      shape === 'ROUND'
        ? Array.from({ length: COLUMN_SEGMENTS }, (_, i) => {
            const a = (2 * Math.PI * i) / COLUMN_SEGMENTS;
            return [center[0] + r * Math.cos(a), center[1] + r * Math.sin(a)] as Vec2;
          })
        : ([[-r, -r], [r, -r], [r, r], [-r, r]] as const).map(([a, b]) => [center[0] + a * e1[0] + b * e2[0], center[1] + a * e1[1] + b * e2[1]] as Vec2);
    const ccw = ensureCounterClockwise(pts);
    const mb = new MeshBuilder(base.solids);
    mb.convexSlab(ccw, upperY, upperY - lowerY);
    return { ...base, kind: 'COLUMN', mesh: mb.build(), outline: [ccw], column: { center, shape, size: 2 * r, requested, clamped, rotated }, structuralNote: true };
  }

  if (w.mode === 'INFILL' && w.infill?.kind === 'FULL') {
    const mb = new MeshBuilder(base.solids);
    // E23: the top is capped at the upper floor height. It is coplanar with the upper floor, but the opening excludes the well
    // (`exclude` below), so the floor ends at the well edge and the cap fills the hole: no z-fighting, no see-through top.
    mb.convexSlab(region, upperY, upperY - lowerY, true);
    return { ...base, kind: 'FULL', mesh: mb.build(), outline: [region], exclude: [region], structuralNote: true };
  }

  if (w.mode === 'INFILL' && w.infill?.kind === 'LOW_WALL') {
    const h = w.infill.height ?? DEFAULT_LOW_WALL;
    const mb = new MeshBuilder(base.solids);
    // Breakpoints along the strip, from both flights' steps (in world u along flight 1).
    const cuts = new Set<number>([u0, uL]);
    for (const s of f1.profile) for (const u of [s.u0 - nosing, s.u1]) if (u > u0 + EPS && u < uL - EPS) cuts.add(u);
    for (const s of f2.profile) for (const u of [uL - s.u1, uL - s.u0 + nosing]) if (u > u0 + EPS && u < uL - EPS) cuts.add(u);
    const half = gap / 2;
    // P3-6h h1.3: where the wall's top end meets an open end of the stairwell guard, the top of flight 2's half rises over the
    // last WELL_TOP_JOIN_RISE_LENGTH to the guard height, so the wall (and the handrail on it) ends at the guard instead of
    // being cut off below it. The end of the wall top path is flight 2's half at u0.
    const endPt = at(u0, hw + (3 * gap) / 4);
    let joinEnd: WellVec3 | null = null;
    let joinD = Infinity;
    for (const g of options.guardEnds ?? []) {
      const d = Math.hypot(g[0] - endPt[0], g[2] - endPt[1]);
      if (d <= WELL_TOP_JOIN_DISTANCE + EPS && d < joinD) {
        joinEnd = g;
        joinD = d;
      }
    }
    const run = Math.min(WELL_TOP_JOIN_RISE_LENGTH, uL - u0);
    if (joinEnd && run > 1e-6) cuts.add(u0 + run);
    const us = [...cuts].sort((a, b) => a - b).filter((u, i, arr) => i === 0 || u - arr[i - 1]! > 1e-7);
    const rect = (ua: number, ub: number, la: number, lb: number): Vec2[] => ensureCounterClockwise([at(ua, la), at(ub, la), at(ub, lb), at(ua, lb)]);
    const stepY = { f1: [] as number[], f2: [] as number[] };
    for (let i = 0; i + 1 < us.length; i++) {
      const mid = (us[i]! + us[i + 1]!) / 2;
      stepY.f1.push((surface(f1, mid, nosing) ?? lowerY) + h);
      stepY.f2.push((surface(f2, uL - mid, nosing) ?? lowerY) + h);
    }
    let guardJoin: StairWellGeometry['guardJoin'] = null;
    let rampOf: ((u: number) => number) | null = null;
    if (joinEnd && run > 1e-6) {
      // Wall top at the rise's start: the stepped top where the handrail's rise begins (the interval holding u0 + run).
      let iP = 0;
      while (iP + 1 < stepY.f2.length && us[iP + 1]! < u0 + run - 1e-7) iP++;
      const yP = stepY.f2[iP]!;
      const target = joinEnd[1] - (w.infill.handrailOnTop === true ? WELL_HANDRAIL_THICKNESS : 0);
      const raise = target - yP;
      if (raise > 1e-6) {
        rampOf = (u) => yP + raise * (1 - Math.min(1, Math.max(0, (u - u0) / run)));
        let maxRaise = 0;
        for (let i = 0; i + 1 < us.length; i++) if (us[i + 1]! <= u0 + run + 1e-7) maxRaise = Math.max(maxRaise, target - stepY.f2[i]!);
        guardJoin = { guardEnd: joinEnd, raise: Math.max(raise, maxRaise) };
      }
    }
    for (let i = 0; i + 1 < us.length; i++) {
      const ua = us[i]!;
      const ub = us[i + 1]!;
      const y1 = stepY.f1[i]!;
      const y2 = stepY.f2[i]!;
      if (rampOf && ub <= u0 + run + 1e-7) {
        const alongU = (p: Vec2): number => (p[0] - f1.start[0]) * f1.dir[0] + (p[1] - f1.start[1]) * f1.dir[1];
        mb.convexSlab(rect(ua, ub, hw, hw + half), y1, y1 - lowerY);
        rampSlab(mb, rect(ua, ub, hw + half, hw + gap), (p) => rampOf!(alongU(p)), lowerY);
      } else if (Math.abs(y1 - y2) < EPS) mb.convexSlab(rect(ua, ub, hw, hw + gap), y1, y1 - lowerY);
      else {
        mb.convexSlab(rect(ua, ub, hw, hw + half), y1, y1 - lowerY);
        mb.convexSlab(rect(ua, ub, hw + half, hw + gap), y2, y2 - lowerY);
      }
    }
    // Stepped centre line of one half: u runs from `from` to `to` through the intervals.
    const stepped = (lat: number, ys: number[], reverse: boolean): WellVec3[] => {
      const pts: WellVec3[] = [];
      const order = reverse ? [...ys.keys()].reverse() : [...ys.keys()];
      for (const i of order) {
        const [a, b] = reverse ? [us[i + 1]!, us[i]!] : [us[i]!, us[i + 1]!];
        const pa = at(a, lat);
        const pb = at(b, lat);
        const last = pts[pts.length - 1];
        if (last && Math.abs(last[1] - ys[i]!) > EPS) pts.push([last[0], ys[i]!, last[2]]);
        else if (!last) pts.push([pa[0], ys[i]!, pa[1]]);
        pts.push([pb[0], ys[i]!, pb[1]]);
      }
      return pts;
    };
    const path1 = stepped(hw + gap / 4, stepY.f1, false);
    const path2 = stepped(hw + (3 * gap) / 4, stepY.f2, true);
    let topPaths: WellVec3[][];
    if (winders.length > 0) {
      const core: WellVec3[] = [];
      for (const wd of winders) {
        const y = wd.y + h;
        const a: Vec2 = [(wd.pivot[0] + wd.inner[0][0]) / 2, (wd.pivot[1] + wd.inner[0][1]) / 2];
        const b: Vec2 = [(wd.pivot[0] + wd.inner[1][0]) / 2, (wd.pivot[1] + wd.inner[1][1]) / 2];
        core.push([a[0], y, a[1]], [b[0], y, b[1]]);
        // The core's own wedge: pivot, the two chord ends, from the lower floor to the top.
        mb.convexSlab(ensureCounterClockwise([wd.pivot, wd.inner[0], wd.inner[1]]), y, y - lowerY);
      }
      // Flight 1's centre line ends on the core path's first point (angle 0) and the core path ends on flight 2's first point
      // (angle pi), same plan position, so the joins are vertical steps only.
      const path = [...path1, ...core, ...path2];
      topPaths = [path.filter((p, i) => i === 0 || p[0] !== path[i - 1]![0] || p[1] !== path[i - 1]![1] || p[2] !== path[i - 1]![2])];
    } else topPaths = [path1, path2];
    return { ...base, kind: 'LOW_WALL', mesh: mb.build(), outline: [region], topPaths, handrailOnTop: w.infill.handrailOnTop === true, guardJoin };
  }
  return base;
}
