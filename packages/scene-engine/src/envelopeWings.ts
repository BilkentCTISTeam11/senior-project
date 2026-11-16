import type { Vec2 } from '@keyif/scene-schema';
import { ringIsSimple, pointInPoly } from './envelopeGeometry';
import {
  ENVELOPE_STEP_MIN,
  ENVELOPE_ROOF_THICKNESS,
  ENVELOPE_WINGS_MAX,
  ENVELOPE_WING_ANGLE_TOL,
  ENVELOPE_WING_MIN_WIDTH,
  type RoofCell,
  type RoofCrease,
  type RoofWing,
  type WingRefusal,
} from './envelopeTypes';
import { polyArea, simplifyRing, type MultiPoly2, type Poly2 } from './offsetRing';
import { signedArea } from './polygon';

/**
 * P3-9 S1b: a gable or a hip on a NOTCHED rectilinear plan (L, T, U, Z, stepped...) by splitting the roof patch into rectangular wings.
 *
 * Method (all in the "local" frame: the home frame rotated so the plan's walls run along u and v):
 * 1. Rectify: the patch ring, simplified at 0.08 m (the engine's step threshold), must have every edge within 4 degrees of one pair of
 *    perpendicular axes (the length-weighted dominant angle); the edges are snapped onto that grid (nearby coordinates within 3 cm merged) and the
 *    snapped polygon must stay within 0.15 m of the simplified ring. The roof is built over the snapped polygon P (so over a plan that is a degree
 *    or two off the grid it is rectified, within that distance).
 * 2. Decompose: the compressed grid of the polygon's coordinates gives its cells; every MAXIMAL rectangle of cells is a candidate wing; the wings are
 *    a minimum cover of the cells by candidates (exact search, at most `ENVELOPE_WINGS_MAX`); among covers of that size the one whose narrowest wing is
 *    widest, then whose larger wings are larger, wins. A wing narrower than `ENVELOPE_WING_MIN_WIDTH` is refused. The main wing is the largest.
 * 3. Each wing has its own ridge along its long axis (the main wing's axis for a square one) at the SAME eave height; a gable wing's roof is
 *    `eave + tan(pitch) * (half span - |across|)` (the minimum of its two side planes), a hip wing's the minimum of its four side planes.
 * 4. The roof is the UPPER ENVELOPE of the wings, h = max over the wings of their roofs (the union of the wing solids: the standard result for
 *    intersecting gables), with two rules: (a) the eave overhang `o` grows each wing's rectangle on every side but, inside the plan, a wing only
 *    reaches as far as its own rectangle (so an overhang never props a gable end over a neighbouring slope); outside the plan every wing's grown
 *    rectangle counts, which gives the L-infinity offset of the plan: continuous around convex corners, mitred (a valley through the corner) at
 *    reflex ones; (b) GABLE only: a wing that crosses a higher or equal (by area) wing at right angles and does not protrude past it on one side
 *    is cut at the dominant wing's ridge on that side (a lower leg dies into the main slope instead of poking its gable end out of the far eave).
 *    A hip needs neither: every hipped wing is at eave height on all four sides.
 * 5. The envelope is evaluated exactly: the grid cells (of every wing's grown rectangle, the plan's vertices and the ridge lines) are split by
 *    the lines where any two of their planes are equal, the active plane of each piece is the one of the winner at its centroid, pieces with the
 *    same plane are merged (edge cancellation), the faces get the vertices their neighbours have on their edges (no T-junction) and the points
 *    where a step between two faces becomes as high as the slab is thick (so the mesh can close the step).
 *
 * Limits: the plan is rectified (up to 0.15 m); a patch with a hole, a plan off the grid by more than 4 degrees, more than six wings, or a wing
 * narrower than 1.5 m is refused (the caller falls back to FLAT and names the limit). A square wing follows the main wing's ridge axis (a plan
 * made only of squares follows the u axis of the rectified frame, which is not rotation-invariant). An overhang wider than half of a notch closes
 * the notch and leaves an open pocket in the footprint (a hole of `grown`, rimmed like the outline), not a gap in a face. Where two wings step, the
 * steps are the union of their solids (a gable end standing over a lower slope, closed by a wall); no flashing or gutter is modelled. A plan whose
 * grid exceeds 3000 cells is refused as DEGENERATE. Checked on random unions of rectangles (the committed fuzz test runs 180 plans; a one-off run of about 1800 found and fixed five
 * closure bugs): closed solids, no throw; not checked against a real roof drawing.
 */

type Rect = [number, number, number, number]; // u0, u1, v0, v1

export interface WingedInput {
  /** The patch rings (outer first); more than one ring is a hole and is refused. */
  polygon: Poly2;
  eave: number;
  /** tan(pitch). */
  tan: number;
  overhang: number;
  hip: boolean;
  /** `settings.ridge === 'SHORT'`: the ridge along the short axis (gable only). */
  ridgeShort: boolean;
}

export type WingedResult =
  | { ok: true; wings: RoofWing[]; cells: RoofCell[]; grown: MultiPoly2; ridgeY: number; ridgeLine: [Vec2, Vec2]; creases: RoofCrease[];
      /** Which rectified plan the roof was built over (see `Rectified.plan`). */
      plan: 'PUSHED' | 'MEAN' }
  | { ok: false; refusal: WingRefusal };

const EPS = 1e-9;
/** Plan coordinates within this of each other (m) are one grid line. */
const CLUSTER = 0.03;
/** The snapped polygon stays within this of the simplified patch ring (m). */
const SNAP_DEVIATION = 0.15;
/** A wing whose sides differ by less than this (m) is square: its ridge follows the main wing's. */
const SQUARE_TIE = 0.05;
/** A wing protrudes past a dominant wing's across extent by more than this (m). */
const PROTRUDE = 0.05;
const MAX_VERTICES = 48;
const MAX_COVERS = 4000;
/** The envelope grid (lines in u x lines in v) the roof is evaluated on; more is refused (never reached by six wings of a plausible plan). */
const MAX_GRID = 3000;
/**
 * Plan points closer than `POOL` (m) are one vertex (the mesh snaps positions to 10 micrometres anyway); a vertex within `COLLINEAR` of the line through
 * its neighbours is on that line, and one within `2 * POOL` of an end of an edge is that end. All far below anything a scan can resolve.
 */
const POOL = 2e-5;
const COLLINEAR = 1e-4;

const refuse = (refusal: WingRefusal): WingedResult => ({ ok: false, refusal });

// ───────────────────────────── 1. rectify ─────────────────────────────

export interface Rectified {
  theta: number;
  /** The polygon the roof is built over, in the local frame, counter-clockwise, no collinear vertices: the pushed plan or, over the cap, the mean plan. */
  poly: Vec2[];
  /** The mean-snapped plan that decided acceptance. */
  meanPoly: Vec2[];
  /** `PUSHED`: every line pushed out so the scanned ring is inside (no dip under the eave); `MEAN`: a push over `SNAP_DEVIATION`, the mean plan is used. */
  plan: 'PUSHED' | 'MEAN';
}

const toLocal = (p: Vec2, c: number, s: number): Vec2 => [p[0] * c + p[1] * s, -p[0] * s + p[1] * c];
const toHome = (p: Vec2, c: number, s: number): Vec2 => [p[0] * c - p[1] * s, p[0] * s + p[1] * c];

function distToRing(p: Vec2, ring: readonly Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!, b = ring[(i + 1) % ring.length]!;
    const dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz;
    const k = l2 === 0 ? 0 : Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2));
    best = Math.min(best, Math.hypot(p[0] - (a[0] + k * dx), p[1] - (a[1] + k * dz)));
  }
  return best;
}

/** @internal exported for the engine's tests (not part of the package API). */
export function rectify(ring: readonly Vec2[]): Rectified | WingRefusal {
  const cls = simplifyRing(ring, ENVELOPE_STEP_MIN, 3);
  if (cls.length < 4) return 'NOT_RECTILINEAR';
  if (cls.length > MAX_VERTICES) return 'TOO_MANY_WINGS';
  const n = cls.length;
  let sc = 0, ss = 0;
  for (let i = 0; i < n; i++) {
    const a = cls[i]!, b = cls[(i + 1) % n]!;
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    sc += l * Math.cos(4 * ang);
    ss += l * Math.sin(4 * ang);
  }
  const theta = Math.hypot(sc, ss) < 1e-9 ? 0 : Math.atan2(ss, sc) / 4;
  const c = Math.cos(theta), s = Math.sin(theta);
  let pts = cls.map((p) => toLocal(p, c, s));
  const orientOf = (a: Vec2, b: Vec2): 'H' | 'V' | null => {
    const du = b[0] - a[0], dv = b[1] - a[1];
    if (Math.hypot(du, dv) < 1e-9) return null;
    const ang = Math.atan2(dv, du);
    const k = Math.round(ang / (Math.PI / 2));
    if (Math.abs(ang - k * (Math.PI / 2)) > ENVELOPE_WING_ANGLE_TOL) return null;
    return Math.abs(k) % 2 === 0 ? 'H' : 'V';
  };
  // merge consecutive edges of the same orientation (a kink within the tolerance) by dropping the vertex between them
  for (let guard = 0; guard < 4 * n + 8; guard++) {
    const m = pts.length;
    if (m < 4) return 'NOT_RECTILINEAR';
    const o = pts.map((p, i) => orientOf(p, pts[(i + 1) % m]!));
    if (o.some((x) => x === null)) return 'NOT_RECTILINEAR';
    const at = o.findIndex((x, i) => x === o[(i + m - 1) % m]);
    if (at < 0) break;
    pts = pts.filter((_, i) => i !== at);
  }
  const m = pts.length;
  if (m < 4 || m % 2 !== 0) return 'NOT_RECTILINEAR';
  const orient = pts.map((p, i) => orientOf(p, pts[(i + 1) % m]!));
  if (orient.some((x, i) => x === null || x === orient[(i + 1) % m])) return 'NOT_RECTILINEAR';
  // Outward means away from the interior (counter-clockwise: the interior is on the left of an edge), so an H edge running +u faces -v and a V edge
  // running +v faces +u.
  const outward = pts.map((p, i) => {
    const q = pts[(i + 1) % m]!;
    return orient[i] === 'H' ? (q[0] > p[0] ? -1 : 1) : q[1] > p[1] ? 1 : -1;
  });
  // The line each edge lies on: H edge -> a v, V edge -> a u. MEAN: the mean of the edge's two ends (the plan that DECIDES accept / refuse, as it
  // always did). OUTERMOST: the outermost coordinate of the two ends: a scanned edge a degree off the grid has one end beyond its mean line, in the
  // overhang zone, where the roof falls away to the drip edge, up to 3 cm UNDER the eave over the patch itself.
  const computeLines = (outermost: boolean): number[] => {
    const lineOf = pts.map((p, i) => {
      const q = pts[(i + 1) % m]!;
      const k = orient[i] === 'H' ? 1 : 0;
      if (!outermost) return (p[k]! + q[k]!) / 2;
      return outward[i]! > 0 ? Math.max(p[k]!, q[k]!) : Math.min(p[k]!, q[k]!);
    });
    // merge lines within CLUSTER (separately for u and v lines); OUTERMOST: a cluster whose edges all face the same way takes its outermost line,
    // a mixed one (two walls facing each other within 3 cm: a sliver notch) the mean
    const merge = (kind: 'H' | 'V') => {
      const idx = lineOf.map((_, i) => i).filter((i) => orient[i] === kind).sort((x, y) => lineOf[x]! - lineOf[y]!);
      let start = 0;
      for (let k = 1; k <= idx.length; k++) {
        if (k === idx.length || lineOf[idx[k]!]! - lineOf[idx[k - 1]!]! > CLUSTER) {
          const group = idx.slice(start, k);
          const mean = group.reduce((a, i) => a + lineOf[i]!, 0) / group.length;
          const dir = outward[group[0]!]!;
          const same = group.every((i) => outward[i] === dir);
          const to = outermost && same ? (dir > 0 ? Math.max : Math.min)(...group.map((i) => lineOf[i]!)) : mean;
          for (const i of group) lineOf[i] = to;
          start = k;
        }
      }
    };
    merge('H');
    merge('V');
    return lineOf;
  };
  const build = (lineOf: readonly number[]): Vec2[] | null => {
    let snapped: Vec2[] = pts.map((_, i) => {
      const prev = (i + m - 1) % m;
      return orient[i] === 'H' ? [lineOf[prev]!, lineOf[i]!] : [lineOf[i]!, lineOf[prev]!];
    });
    // drop repeated and collinear vertices (a jog that the merge closed)
    for (let guard = 0; guard < 4 * m; guard++) {
      const k = snapped.length;
      if (k < 4) return null;
      const at = snapped.findIndex((p, i) => {
        const a = snapped[(i + k - 1) % k]!, b = snapped[(i + 1) % k]!;
        return Math.hypot(p[0] - a[0], p[1] - a[1]) < 1e-9 || Math.abs((p[0] - a[0]) * (b[1] - p[1]) - (p[1] - a[1]) * (b[0] - p[0])) < 1e-9;
      });
      if (at < 0) break;
      snapped = snapped.filter((_, i) => i !== at);
    }
    return snapped;
  };
  const sound = (pl: Vec2[] | null): pl is Vec2[] => !!pl && pl.length >= 4 && pl.length % 2 === 0 && signedArea(pl) > 1e-6 && ringIsSimple(pl);

  // 1. The MEAN-snapped plan DECIDES: accepted or refused exactly as before the roof was kept above its eave.
  const meanLines = computeLines(false);
  const meanPlan = build(meanLines);
  if (!meanPlan) return 'NOT_RECTILINEAR';
  if (meanPlan.length < 4 || meanPlan.length % 2 !== 0) return 'NOT_RECTILINEAR';
  if (!(signedArea(meanPlan) > 1e-6) || !ringIsSimple(meanPlan)) return 'NOT_RECTILINEAR';
  // the snapped plan stays close to the real one
  const local = cls.map((p) => toLocal(p, c, s));
  if (local.some((p) => distToRing(p, meanPlan) > SNAP_DEVIATION)) return 'NOT_RECTILINEAR';
  const ratio = polyArea([meanPlan]) / Math.max(1e-9, Math.abs(signedArea(local)));
  if (!(ratio > 0.9 && ratio < 1.1)) return 'NOT_RECTILINEAR';

  // 2. For an accepted plan the roof is built on the plan pushed OUT so the scanned ring lies inside it (no dip under the eave), unless that moves
  // a line more than SNAP_DEVIATION beyond its mean line: then the mean plan is used and the small dip accepted.
  const lineOf = computeLines(true);
  let pushed = build(lineOf);
  // The SCANNED ring (before simplifying: a step the simplification dropped, a kink vertex the merge dropped) must lie inside the pushed plan too:
  // a vertex that does not pushes the line of the snapped edge nearest to it (the whole cluster on that line, facing the same way) out to it.
  const scanned = ring.map((p) => toLocal(p, c, s));
  for (let guard = 0; pushed && guard < 4 * scanned.length + 8; guard++) {
    const sn: Vec2[] = pushed;
    let worst: { p: Vec2; d: number } | null = null;
    for (const p of scanned) {
      if (pointInPoly(p, [sn])) continue;
      const d = distToRing(p, sn);
      if (d > 1e-4 && (!worst || d > worst.d)) worst = { p, d };
    }
    if (!worst) break;
    // the nearest edge of the snapped plan
    let best = { e: 0, d: Infinity };
    sn.forEach((a, e) => {
      const b = sn[(e + 1) % sn.length]!;
      const d = distToRing(worst!.p, [a, b, a]);
      if (d < best.d) best = { e, d };
    });
    const a = sn[best.e]!, b = sn[(best.e + 1) % sn.length]!;
    const kind: 'H' | 'V' = Math.abs(b[0] - a[0]) > Math.abs(b[1] - a[1]) ? 'H' : 'V';
    const k = kind === 'H' ? 1 : 0;
    const dir = kind === 'H' ? (b[0] > a[0] ? -1 : 1) : b[1] > a[1] ? 1 : -1;
    const at = a[k]!;
    const to = dir > 0 ? Math.max(at, worst.p[k]!) : Math.min(at, worst.p[k]!);
    if (to === at) break;
    for (let i = 0; i < m; i++) if (orient[i] === kind && outward[i] === dir && Math.abs(lineOf[i]! - at) < 1e-9) lineOf[i] = to;
    const next = build(lineOf);
    if (!next) break;
    pushed = next;
  }
  const moved = lineOf.reduce((mx, l, i) => Math.max(mx, Math.abs(l - meanLines[i]!)), 0);
  if (sound(pushed) && moved <= SNAP_DEVIATION + 1e-9) return { theta, poly: pushed, meanPoly: meanPlan, plan: 'PUSHED' };
  return { theta, poly: meanPlan, meanPoly: meanPlan, plan: 'MEAN' };
}

// ───────────────────────────── 2. decompose ─────────────────────────────

const sortedUnique = (vals: readonly number[]): number[] => {
  const s = [...vals].sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of s) if (out.length === 0 || v - out[out.length - 1]! > EPS) out.push(v);
  return out;
};

/** The wings: a minimum cover of the plan by maximal rectangles, or a refusal. */
function decompose(poly: readonly Vec2[]): Rect[] | WingRefusal {
  const us = sortedUnique(poly.map((p) => p[0]));
  const vs = sortedUnique(poly.map((p) => p[1]));
  const nu = us.length - 1, nv = vs.length - 1;
  if (nu < 1 || nv < 1) return 'NOT_RECTILINEAR';
  const inside: boolean[][] = Array.from({ length: nu }, (_, i) => Array.from({ length: nv }, (_, j) => pointInPoly([(us[i]! + us[i + 1]!) / 2, (vs[j]! + vs[j + 1]!) / 2], [poly as Vec2[]])));
  const pre: number[][] = Array.from({ length: nu + 1 }, () => new Array<number>(nv + 1).fill(0));
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) pre[i + 1]![j + 1] = pre[i]![j + 1]! + pre[i + 1]![j]! - pre[i]![j]! + (inside[i]![j] ? 1 : 0);
  const count = (i0: number, i1: number, j0: number, j1: number) => pre[i1 + 1]![j1 + 1]! - pre[i0]![j1 + 1]! - pre[i1 + 1]![j0]! + pre[i0]![j0]!;
  const full = (i0: number, i1: number, j0: number, j1: number) => count(i0, i1, j0, j1) === (i1 - i0 + 1) * (j1 - j0 + 1);
  const cands: { i0: number; i1: number; j0: number; j1: number }[] = [];
  for (let i0 = 0; i0 < nu; i0++) for (let i1 = i0; i1 < nu; i1++) for (let j0 = 0; j0 < nv; j0++) for (let j1 = j0; j1 < nv; j1++) {
    if (!full(i0, i1, j0, j1)) continue;
    if (i0 > 0 && full(i0 - 1, i0 - 1, j0, j1)) continue;
    if (i1 < nu - 1 && full(i1 + 1, i1 + 1, j0, j1)) continue;
    if (j0 > 0 && full(i0, i1, j0 - 1, j0 - 1)) continue;
    if (j1 < nv - 1 && full(i0, i1, j1 + 1, j1 + 1)) continue;
    cands.push({ i0, i1, j0, j1 });
  }
  const rectOf = (c: (typeof cands)[number]): Rect => [us[c.i0]!, us[c.i1 + 1]!, vs[c.j0]!, vs[c.j1 + 1]!];
  cands.sort((a, b) => {
    const ra = rectOf(a), rb = rectOf(b);
    return (rb[1] - rb[0]) * (rb[3] - rb[2]) - (ra[1] - ra[0]) * (ra[3] - ra[2]) || ra[0] - rb[0] || ra[2] - rb[2] || ra[1] - rb[1] || ra[3] - rb[3];
  });
  const cellId = (i: number, j: number) => i * nv + j;
  const cells: number[] = [];
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) if (inside[i]![j]) cells.push(cellId(i, j));
  const covering: number[][] = new Array(nu * nv).fill(0).map(() => []);
  cands.forEach((c, k) => {
    for (let i = c.i0; i <= c.i1; i++) for (let j = c.j0; j <= c.j1; j++) covering[cellId(i, j)]!.push(k);
  });
  // iterative deepening: the smallest k with a cover, all covers of that size (bounded)
  for (let k = 1; k <= ENVELOPE_WINGS_MAX; k++) {
    const found = new Map<string, number[]>();
    const covered = new Int32Array(nu * nv);
    const chosen: number[] = [];
    let nodes = 0;
    const dfs = (): void => {
      if (found.size >= MAX_COVERS || ++nodes > 200_000) return;
      const next = cells.find((id) => covered[id] === 0);
      if (next === undefined) {
        const key = [...chosen].sort((a, b) => a - b).join(',');
        if (!found.has(key)) found.set(key, [...chosen]);
        return;
      }
      if (chosen.length === k) return;
      for (const r of covering[next]!) {
        const c = cands[r]!;
        chosen.push(r);
        for (let i = c.i0; i <= c.i1; i++) for (let j = c.j0; j <= c.j1; j++) covered[cellId(i, j)]!++;
        dfs();
        for (let i = c.i0; i <= c.i1; i++) for (let j = c.j0; j <= c.j1; j++) covered[cellId(i, j)]!--;
        chosen.pop();
      }
    };
    dfs();
    if (found.size === 0) continue;
    let best: { rects: Rect[]; min: number; areas: number[] } | null = null;
    for (const cover of found.values()) {
      const rects = cover.map((r) => rectOf(cands[r]!));
      const min = Math.min(...rects.map((r) => Math.min(r[1] - r[0], r[3] - r[2])));
      const areas = rects.map((r) => (r[1] - r[0]) * (r[3] - r[2])).sort((a, b) => b - a);
      const sorted = [...rects].sort((a, b) => a[0] - b[0] || a[2] - b[2] || a[1] - b[1] || a[3] - b[3]);
      const cur = { rects: sorted, min, areas };
      if (!best) {
        best = cur;
        continue;
      }
      let better = false;
      if (Math.abs(cur.min - best.min) > 1e-6) better = cur.min > best.min;
      else {
        for (let q = 0; q < cur.areas.length; q++) {
          if (Math.abs(cur.areas[q]! - best.areas[q]!) > 1e-6) {
            better = cur.areas[q]! > best.areas[q]!;
            break;
          }
          if (q === cur.areas.length - 1) {
            const ca = cur.rects.flat().join(','), ba = best.rects.flat().join(',');
            better = ca < ba;
          }
        }
      }
      if (better) best = cur;
    }
    if (best!.min < ENVELOPE_WING_MIN_WIDTH - 1e-9) return 'WING_TOO_NARROW';
    return best!.rects;
  }
  return 'TOO_MANY_WINGS';
}

// ───────────────────────────── 3. wings and planes ─────────────────────────────

/** `h = c + pu * u + pv * v` in the local frame. */
type LPlane = readonly [number, number, number];

interface Wing {
  rect: Rect;
  axis: 'u' | 'v';
  /** Planes whose minimum is the wing's roof. */
  planes: LPlane[];
  half: number;
  ridgeH: number;
  area: number;
  main: boolean;
  /** The cut: this wing is absent beyond `centre` on the `side` of the dominant wing `by`. */
  cuts: { by: number; axis: 'u' | 'v'; centre: number; side: 'low' | 'high' }[];
}

const sidePlanes = (r: Rect, eave: number, tan: number, which: ('u0' | 'u1' | 'v0' | 'v1')[]): LPlane[] =>
  which.map((w): LPlane => {
    switch (w) {
      case 'u0': return [tan, 0, eave - tan * r[0]];
      case 'u1': return [-tan, 0, eave + tan * r[1]];
      case 'v0': return [0, tan, eave - tan * r[2]];
      default: return [0, -tan, eave + tan * r[3]];
    }
  });

function makeWings(rects: Rect[], i: WingedInput): Wing[] {
  const ordered = [...rects].sort((a, b) => (b[1] - b[0]) * (b[3] - b[2]) - (a[1] - a[0]) * (a[3] - a[2]) || a[0] - b[0] || a[2] - b[2]);
  const longAxis = (r: Rect): 'u' | 'v' | null => (r[1] - r[0] > r[3] - r[2] + SQUARE_TIE ? 'u' : r[3] - r[2] > r[1] - r[0] + SQUARE_TIE ? 'v' : null);
  // the main wing's axis; a square main wing follows the long axis of the whole plan (as the single gable does), else u
  const all: Rect = [Math.min(...ordered.map((r) => r[0])), Math.max(...ordered.map((r) => r[1])), Math.min(...ordered.map((r) => r[2])), Math.max(...ordered.map((r) => r[3]))];
  const mainAxis = longAxis(ordered[0]!) ?? longAxis(all) ?? 'u';
  const flip = (a: 'u' | 'v'): 'u' | 'v' => (i.ridgeShort ? (a === 'u' ? 'v' : 'u') : a);
  const wings: Wing[] = ordered.map((r, k) => {
    const axis = flip(longAxis(r) ?? mainAxis);
    const du = r[1] - r[0], dv = r[3] - r[2];
    const across = axis === 'u' ? dv : du;
    const half = i.hip ? Math.min(du, dv) / 2 : across / 2;
    const planes = i.hip ? sidePlanes(r, i.eave, i.tan, ['u0', 'u1', 'v0', 'v1']) : sidePlanes(r, i.eave, i.tan, axis === 'u' ? ['v0', 'v1'] : ['u0', 'u1']);
    return { rect: r, axis, planes, half, ridgeH: i.eave + half * i.tan, area: du * dv, main: k === 0, cuts: [] };
  });
  if (!i.hip) {
    // dominance: higher ridge first, then the larger wing
    const rank = wings.map((_, k) => k).sort((a, b) => wings[b]!.ridgeH - wings[a]!.ridgeH > 1e-9 ? 1 : wings[a]!.ridgeH - wings[b]!.ridgeH > 1e-9 ? -1 : wings[b]!.area - wings[a]!.area || a - b);
    const order = new Map(rank.map((k, pos) => [k, pos]));
    for (let jx = 0; jx < wings.length; jx++) for (let ix = 0; ix < wings.length; ix++) {
      if (ix === jx || (order.get(ix) ?? 0) > (order.get(jx) ?? 0)) continue;
      const di = wings[ix]!, dj = wings[jx]!;
      if (di.axis === dj.axis) continue; // parallel wings: no cut, a gable end may stand over the other slope
      const overlap = Math.min(di.rect[1], dj.rect[1]) - Math.max(di.rect[0], dj.rect[0]) > EPS && Math.min(di.rect[3], dj.rect[3]) - Math.max(di.rect[2], dj.rect[2]) > EPS;
      if (!overlap) continue;
      // the dominant wing's across axis is the subordinate wing's ridge axis
      const ca = di.axis === 'u' ? 'v' : 'u';
      const [ic0, ic1] = ca === 'u' ? [di.rect[0], di.rect[1]] : [di.rect[2], di.rect[3]];
      const [jc0, jc1] = ca === 'u' ? [dj.rect[0], dj.rect[1]] : [dj.rect[2], dj.rect[3]];
      const low = jc0 < ic0 - PROTRUDE, high = jc1 > ic1 + PROTRUDE;
      if (low === high) continue; // protrudes on both sides (a cross) or none: no cut
      dj.cuts.push({ by: ix, axis: ca, centre: (ic0 + ic1) / 2, side: high ? 'low' : 'high' });
    }
  }
  return wings;
}

// ───────────────────────────── 4. the grid and the envelope ─────────────────────────────

const inRect = (u: number, v: number, r: Rect, d = 0) => u >= r[0] - d && u <= r[1] + d && v >= r[2] - d && v <= r[3] + d;
const planeKey = (p: LPlane) => `${Math.round(p[0] * 1e9)},${Math.round(p[1] * 1e9)},${Math.round(p[2] * 1e9)}`;

/** `ring` clipped to the side of the line `a u + b v + c` that `keep` (+1: >= 0, -1: <= 0) names. Convex in, convex out. */
function clipLine(ring: readonly Vec2[], a: number, b: number, c: number, keep: 1 | -1): Vec2[] {
  const out: Vec2[] = [];
  const f = (p: Vec2) => keep * (a * p[0] + b * p[1] + c);
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!, q = ring[(i + 1) % ring.length]!;
    const fp = f(p), fq = f(q);
    if (fp >= -1e-12) out.push(p);
    if ((fp > 1e-12 && fq < -1e-12) || (fp < -1e-12 && fq > 1e-12)) {
      const k = fp / (fp - fq);
      out.push([p[0] + k * (q[0] - p[0]), p[1] + k * (q[1] - p[1])]);
    }
  }
  return out;
}

interface Piece {
  ring: Vec2[];
  plane: LPlane;
}

/** Vertices of the local frame, identified within `POOL` m. */
class Pool {
  pts: Vec2[] = [];
  private map = new Map<string, number>();
  id(p: Vec2): number {
    const gx = Math.round(p[0] / (2 * POOL)), gz = Math.round(p[1] / (2 * POOL));
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const k = this.map.get(`${gx + dx},${gz + dz}`);
      if (k !== undefined && Math.hypot(this.pts[k]![0] - p[0], this.pts[k]![1] - p[1]) < POOL) return k;
    }
    const id = this.pts.length;
    this.pts.push([p[0], p[1]]);
    this.map.set(`${gx},${gz}`, id);
    return id;
  }
}

/** Traces the boundary rings of a set of faces (each a ring of vertex ids, region on the left) by cancelling shared edges. Counter-clockwise rings first, clockwise ones are holes. */
function boundaryRings(faces: readonly number[][], pts: readonly Vec2[]): number[][] {
  // a multiset: two faces may both have the same directed edge (a sliver over a real face); each opposite pair cancels once
  const count = new Map<string, number>();
  const ends = new Map<string, [number, number]>();
  for (const f of faces) for (let i = 0; i < f.length; i++) {
    const a = f[i]!, b = f[(i + 1) % f.length]!;
    if (a === b) continue;
    const rev = `${b}>${a}`;
    if ((count.get(rev) ?? 0) > 0) count.set(rev, count.get(rev)! - 1);
    else {
      count.set(`${a}>${b}`, (count.get(`${a}>${b}`) ?? 0) + 1);
      ends.set(`${a}>${b}`, [a, b]);
    }
  }
  const edges = new Map<string, [number, number]>();
  for (const [k, c] of count) if (c > 0) edges.set(k, ends.get(k)!);
  const out = new Map<number, [number, number][]>();
  for (const e of edges.values()) out.set(e[0], [...(out.get(e[0]) ?? []), e]);
  const used = new Set<string>();
  const rings: number[][] = [];
  for (const e0 of edges.values()) {
    if (used.has(`${e0[0]}>${e0[1]}`)) continue;
    const ring: number[] = [];
    let e = e0;
    for (let guard = 0; guard < edges.size + 2; guard++) {
      used.add(`${e[0]}>${e[1]}`);
      ring.push(e[0]);
      const cand = (out.get(e[1]) ?? []).filter((x) => !used.has(`${x[0]}>${x[1]}`) || (x[0] === e0[0] && x[1] === e0[1]));
      if (cand.length === 0) break;
      if (cand.length === 1) e = cand[0]!;
      else {
        // a pinch: take the outgoing edge that turns most to the left, so touching regions stay separate simple rings
        const din: Vec2 = [pts[e[1]]![0] - pts[e[0]]![0], pts[e[1]]![1] - pts[e[0]]![1]];
        let best = cand[0]!, bestAng = -Infinity;
        for (const x of cand) {
          const d: Vec2 = [pts[x[1]]![0] - pts[x[0]]![0], pts[x[1]]![1] - pts[x[0]]![1]];
          const ang = Math.atan2(din[0] * d[1] - din[1] * d[0], din[0] * d[0] + din[1] * d[1]);
          if (ang > bestAng) { bestAng = ang; best = x; }
        }
        e = best;
      }
      if (e[0] === e0[0] && e[1] === e0[1]) break;
    }
    if (ring.length >= 3) rings.push(...splitPinches(ring));
  }
  return rings;
}

/** A ring that visits a vertex twice (a hole touching the outline, or two regions meeting at a point) as separate simple rings. */
function splitPinches(ring: readonly number[]): number[][] {
  const out: number[][] = [];
  const stack: number[] = [];
  const at = new Map<number, number>();
  for (const id of ring) {
    const k = at.get(id);
    if (k === undefined) {
      at.set(id, stack.length);
      stack.push(id);
      continue;
    }
    const loop = stack.splice(k);
    for (const v of loop) at.delete(v);
    if (loop.length >= 3) out.push(loop);
    at.set(id, stack.length);
    stack.push(id);
  }
  if (stack.length >= 3) out.push(stack);
  return out;
}

const area2 = (ring: readonly number[], pts: readonly Vec2[]) => ring.reduce((a, id, i) => {
  const p = pts[id]!, q = pts[ring[(i + 1) % ring.length]!]!;
  return a + p[0] * q[1] - q[0] * p[1];
}, 0);

/** Drops vertices that lie on the straight line between their neighbours. */
function dropCollinear(ring: readonly number[], pts: readonly Vec2[]): number[] {
  let cur = [...ring];
  for (let pass = 0; pass < ring.length; pass++) {
    const n = cur.length;
    const at = cur.findIndex((id, i) => {
      const a = pts[cur[(i + n - 1) % n]!]!, p = pts[id]!, b = pts[cur[(i + 1) % n]!]!;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      // within the pool's merge distance of the line a-b, going on (not a spike back)
      return len > 1e-9 && Math.abs((p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0])) / len < COLLINEAR && (p[0] - a[0]) * (b[0] - p[0]) + (p[1] - a[1]) * (b[1] - p[1]) > 0;
    });
    if (at < 0 || n <= 3) break;
    cur = cur.filter((_, i) => i !== at);
  }
  return cur;
}

/** Inserts into every ring, on each of its edges, the vertices of any ring that lie on that edge (within `COLLINEAR`), in order along the edge. Mutates the rings. */
function splitAtVertices(rings: number[][], pts: readonly Vec2[]): void {
  const allIds = [...new Set(rings.flat())];
  rings.forEach((ring, ri) => {
    const out: number[] = [];
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!, b = ring[(i + 1) % ring.length]!;
      out.push(a);
      const pa = pts[a]!, pb = pts[b]!;
      const dx = pb[0] - pa[0], dz = pb[1] - pa[1], l2 = dx * dx + dz * dz;
      if (l2 < 1e-18) continue;
      const hits: [number, number][] = [];
      for (const q of allIds) {
        if (q === a || q === b) continue;
        const pq = pts[q]!;
        const k = ((pq[0] - pa[0]) * dx + (pq[1] - pa[1]) * dz) / l2;
        if (k <= 1e-9 || k >= 1 - 1e-9) continue;
        if (Math.hypot(pq[0] - pa[0], pq[1] - pa[1]) < 2 * POOL || Math.hypot(pq[0] - pb[0], pq[1] - pb[1]) < 2 * POOL) continue; // an end of the edge
        if (Math.hypot(pq[0] - (pa[0] + k * dx), pq[1] - (pa[1] + k * dz)) < COLLINEAR) hits.push([k, q]);
      }
      hits.sort((x, y) => x[0] - y[0]);
      for (const [, q] of hits) out.push(q);
    }
    rings[ri] = out;
  });
}

export function buildWingedRoof(input: WingedInput): WingedResult {
  if (input.polygon.length === 0) return refuse('DEGENERATE');
  if (input.polygon.length > 1) return refuse('HOLES');
  const outer = input.polygon[0]!;
  let rf = rectify(outer);
  if (typeof rf === 'string') return refuse(rf);
  // accept / refuse is decided on the mean plan; the pushed plan is used only if it decomposes too
  const meanDec = decompose(rf.meanPoly);
  if (typeof meanDec === 'string') return refuse(meanDec);
  let dec = meanDec;
  if (rf.plan === 'PUSHED') {
    const pd = decompose(rf.poly);
    if (typeof pd === 'string') rf = { ...rf, poly: rf.meanPoly, plan: 'MEAN' };
    else dec = pd;
  }
  const wings = makeWings(dec, input);
  const o = input.overhang;
  const poly = rf.poly;
  const inP = (u: number, v: number) => pointInPoly([u, v], [poly]);

  // grid lines: the plan's vertices, every wing's grown rectangle and its centre lines
  const us0 = sortedUnique([...poly.map((p) => p[0]), ...wings.flatMap((w) => [w.rect[0] - o, w.rect[1] + o, (w.rect[0] + w.rect[1]) / 2])]);
  const vs0 = sortedUnique([...poly.map((p) => p[1]), ...wings.flatMap((w) => [w.rect[2] - o, w.rect[3] + o, (w.rect[2] + w.rect[3]) / 2])]);
  if (us0.length * vs0.length > MAX_GRID) return refuse('DEGENERATE');
  const us = us0, vs = vs0;

  const base = (w: Wing, u: number, v: number, inside: boolean) => inRect(u, v, w.rect) || (!inside && inRect(u, v, w.rect, o));
  const pieces: Piece[] = [];
  for (let i = 0; i + 1 < us.length; i++) for (let j = 0; j + 1 < vs.length; j++) {
    const u0 = us[i]!, u1 = us[i + 1]!, v0 = vs[j]!, v1 = vs[j + 1]!;
    if (u1 - u0 < 1e-7 || v1 - v0 < 1e-7) continue;
    const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
    const inside = inP(cu, cv);
    const active = wings.filter((w) => {
      if (!base(w, cu, cv, inside)) return false;
      for (const cut of w.cuts) {
        const d = wings[cut.by]!;
        if (!base(d, cu, cv, inside)) continue;
        const x = cut.axis === 'u' ? cu : cv;
        if (cut.side === 'low' ? x < cut.centre - EPS : x > cut.centre + EPS) return false;
      }
      return true;
    });
    if (active.length === 0) {
      if (inside) return refuse('DEGENERATE');
      continue;
    }
    // every plane of the active wings, deduplicated
    const planes = new Map<string, LPlane>();
    for (const w of active) for (const p of w.planes) if (!planes.has(planeKey(p))) planes.set(planeKey(p), p);
    // the lines where two of them are equal split the cell
    const lines = new Map<string, [number, number, number]>();
    const list = [...planes.values()];
    for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
      let lu = list[a]![0] - list[b]![0], lv = list[a]![1] - list[b]![1], lc = list[a]![2] - list[b]![2];
      const l = Math.hypot(lu, lv);
      if (l < 1e-12) continue;
      lu /= l; lv /= l; lc /= l;
      if (lu < -1e-12 || (Math.abs(lu) <= 1e-12 && lv < 0)) { lu = -lu; lv = -lv; lc = -lc; }
      lines.set(`${Math.round(lu * 1e9)},${Math.round(lv * 1e9)},${Math.round(lc * 1e8)}`, [lu, lv, lc]);
    }
    let parts: Vec2[][] = [[[u0, v0], [u1, v0], [u1, v1], [u0, v1]]];
    for (const [lu, lv, lc] of lines.values()) {
      const next: Vec2[][] = [];
      for (const ring of parts) {
        const f = ring.map((p) => lu * p[0] + lv * p[1] + lc);
        if (!(Math.max(...f) > 1e-9 && Math.min(...f) < -1e-9)) { next.push(ring); continue; }
        for (const keep of [1, -1] as const) {
          const r = clipLine(ring, lu, lv, lc, keep);
          if (r.length >= 3 && Math.abs(signedArea(r)) > 1e-10) next.push(r);
        }
      }
      parts = next;
    }
    for (const ring of parts) {
      const c: Vec2 = [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
      let bestH = -Infinity, bestP: LPlane | null = null;
      for (const w of active) {
        let hw = Infinity, pw: LPlane | null = null;
        for (const p of w.planes) {
          const h = p[2] + p[0] * c[0] + p[1] * c[1];
          if (h < hw - 1e-12) { hw = h; pw = p; }
        }
        if (hw > bestH + 1e-12) { bestH = hw; bestP = pw; }
      }
      if (!bestP) return refuse('DEGENERATE');
      pieces.push({ ring, plane: bestP });
    }
  }
  if (pieces.length === 0) return refuse('DEGENERATE');

  // merge the pieces of one plane: first every piece takes the vertices its neighbours have on its edges, so shared boundaries cancel exactly
  const pool = new Pool();
  // (a piece that collapses to a line or a point once its vertices are merged is dropped)
  const kept: { plane: LPlane; ring: number[] }[] = [];
  for (const p of pieces) {
    const ring: number[] = [];
    for (const q of p.ring) {
      const id = pool.id(q);
      if (ring[ring.length - 1] !== id) ring.push(id);
    }
    if (ring.length > 1 && ring[0] === ring[ring.length - 1]) ring.pop();
    if (ring.length >= 3 && area2(ring, pool.pts) > 1e-9) kept.push({ plane: p.plane, ring });
  }
  const pieceRings = kept.map((k) => k.ring);
  splitAtVertices(pieceRings, pool.pts);
  const groups = new Map<string, { plane: LPlane; faces: number[][] }>();
  kept.forEach((p, i) => {
    const k = planeKey(p.plane);
    const g = groups.get(k) ?? { plane: p.plane, faces: [] };
    g.faces.push(pieceRings[i]!);
    groups.set(k, g);
  });
  let faces: { ring: number[]; plane: LPlane }[] = [];
  for (const g of groups.values()) {
    const rings = boundaryRings(g.faces, pool.pts);
    if (rings.length > 0 && rings.every((r) => area2(r, pool.pts) > 0)) for (const r of rings) faces.push({ ring: dropCollinear(r, pool.pts), plane: g.plane });
    else for (const f of g.faces) faces.push({ ring: dropCollinear(f, pool.pts), plane: g.plane }); // a hole: keep the convex pieces
  }
  faces = faces.filter((f) => f.ring.length >= 3 && area2(f.ring, pool.pts) > 1e-10);

  // the footprint (the union of the faces)
  const gr = boundaryRings(faces.map((f) => f.ring), pool.pts);
  const grown: MultiPoly2 = [];
  for (const r of gr) {
    if (area2(r, pool.pts) <= 0) continue;
    const ring = dropCollinear(r, pool.pts).map((id) => pool.pts[id]!);
    const holes = gr.filter((h) => area2(h, pool.pts) < 0 && pointInPoly(pool.pts[h[0]!]!, [ring])).map((h) => dropCollinear(h, pool.pts).map((id) => pool.pts[id]!));
    grown.push([ring, ...holes].map((x) => x.map(([a, b]) => toHome([a, b], Math.cos(rf.theta), Math.sin(rf.theta)))));
  }

  // T-junctions: every vertex of any face that lies on another face's edge becomes a vertex of that face
  const rings0 = faces.map((f) => f.ring);
  splitAtVertices(rings0, pool.pts);
  faces.forEach((f, i) => (f.ring = rings0[i]!));

  // steps: where two faces differ in height along a shared edge, both get a vertex where the difference is zero (the heights swap) and where it
  // equals the slab thickness (the faces that close the step change kind there), so every piece of the edge has one kind of step
  const T = ENVELOPE_ROOF_THICKNESS;
  const hOf = (pl: LPlane, id: number) => pl[2] + pl[0] * pool.pts[id]![0] + pl[1] * pool.pts[id]![1];
  const edgeOwner = new Map<string, { f: number; at: number }>();
  faces.forEach((f, fi) => f.ring.forEach((a, i) => edgeOwner.set(`${a}>${f.ring[(i + 1) % f.ring.length]}`, { f: fi, at: i })));
  const inserts = new Map<number, { at: number; id: number; t: number }[]>();
  for (const [key, own] of edgeOwner) {
    const [a, b] = key.split('>').map(Number) as [number, number];
    if (a > b) continue;
    const opp = edgeOwner.get(`${b}>${a}`);
    if (!opp) continue;
    const L = faces[own.f]!, R = faces[opp.f]!;
    const dp = hOf(L.plane, a) - hOf(R.plane, a), dq = hOf(L.plane, b) - hOf(R.plane, b);
    if (Math.abs(dp) < 1e-9 && Math.abs(dq) < 1e-9) continue;
    if (Math.abs(dq - dp) < 1e-12) continue;
    const cuts: number[] = [];
    for (const target of [0, T, -T]) {
      const s = (target - dp) / (dq - dp);
      if (s > 1e-6 && s < 1 - 1e-6 && cuts.every((c) => Math.abs(c - s) > 1e-6)) cuts.push(s);
    }
    const pa = pool.pts[a]!, pb = pool.pts[b]!;
    for (const s of cuts) {
      const id = pool.id([pa[0] + s * (pb[0] - pa[0]), pa[1] + s * (pb[1] - pa[1])]);
      inserts.set(own.f, [...(inserts.get(own.f) ?? []), { at: own.at, id, t: s }]);
      inserts.set(opp.f, [...(inserts.get(opp.f) ?? []), { at: opp.at, id, t: 1 - s }]);
    }
  }
  for (const [fi, list] of inserts) {
    const f = faces[fi]!;
    const ring: number[] = [];
    f.ring.forEach((id, i) => {
      ring.push(id);
      for (const x of list.filter((y) => y.at === i).sort((p, q) => p.t - q.t)) ring.push(x.id);
    });
    f.ring = ring;
  }

  // creases: shared edges whose heights agree at both ends
  const edgeOwner2 = new Map<string, { f: number }>();
  faces.forEach((f, fi) => f.ring.forEach((a, i) => edgeOwner2.set(`${a}>${f.ring[(i + 1) % f.ring.length]}`, { f: fi })));
  const raw: { kind: 'RIDGE' | 'VALLEY'; a: Vec2; b: Vec2 }[] = [];
  for (const [key, own] of edgeOwner2) {
    const [a, b] = key.split('>').map(Number) as [number, number];
    if (a > b) continue;
    const opp = edgeOwner2.get(`${b}>${a}`);
    if (!opp) continue;
    const L = faces[own.f]!, R = faces[opp.f]!;
    if (planeKey(L.plane) === planeKey(R.plane)) continue;
    if (Math.abs(hOf(L.plane, a) - hOf(R.plane, a)) > 1e-6 || Math.abs(hOf(L.plane, b) - hOf(R.plane, b)) > 1e-6) continue;
    const pa = pool.pts[a]!, pb = pool.pts[b]!;
    const l = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
    const nl: Vec2 = [-(pb[1] - pa[1]) / l, (pb[0] - pa[0]) / l]; // into the face on the left of a->b
    const m: Vec2 = [(pa[0] + pb[0]) / 2 + nl[0] * 1e-3, (pa[1] + pb[1]) / 2 + nl[1] * 1e-3];
    const hl = L.plane[2] + L.plane[0] * m[0] + L.plane[1] * m[1], hr = R.plane[2] + R.plane[0] * m[0] + R.plane[1] * m[1];
    raw.push({ kind: hr > hl ? 'RIDGE' : 'VALLEY', a: pa, b: pb }); // the other face's plane carried over this one is above it: a convex crease
  }
  const creases = mergeCreases(raw, rf.theta);

  // output in the home frame
  const c = Math.cos(rf.theta), s = Math.sin(rf.theta);
  const home = (p: Vec2) => toHome(p, c, s);
  const cells: RoofCell[] = faces.map((f) => {
    const [pu, pv, pc] = f.plane;
    // h = pc + pu*u + pv*v with u = x c + z s, v = -x s + z c
    return { ring: f.ring.map((id) => home(pool.pts[id]!)), holes: [], plane: [pu * c - pv * s, pu * s + pv * c, pc] };
  });
  const outWings: RoofWing[] = wings.map((w) => {
    const [u0, u1, v0, v1] = w.rect;
    const axisH: Vec2 = w.axis === 'u' ? home([1, 0]) : home([0, 1]);
    const length = w.axis === 'u' ? u1 - u0 : v1 - v0;
    const width = w.axis === 'u' ? v1 - v0 : u1 - u0;
    const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
    let ridge: [Vec2, Vec2];
    if (input.hip) {
      const hl = Math.max(0, length - width) / 2;
      ridge = w.axis === 'u' ? [home([cu - hl, cv]), home([cu + hl, cv])] : [home([cu, cv - hl]), home([cu, cv + hl])];
    } else {
      ridge = w.axis === 'u' ? [home([u0, cv]), home([u1, cv])] : [home([cu, v0]), home([cu, v1])];
    }
    return { rect: [home([u0, v0]), home([u1, v0]), home([u1, v1]), home([u0, v1])], axis: axisH, length, width, halfSpan: w.half, ridgeY: w.ridgeH, ridge, main: w.main };
  });
  const ridgeY = Math.max(...outWings.map((w) => w.ridgeY));
  if (!Number.isFinite(ridgeY) || cells.some((cl) => !cl.plane.every(Number.isFinite) || cl.ring.some((p) => !Number.isFinite(p[0]) || !Number.isFinite(p[1])))) return refuse('DEGENERATE');
  // the ridge line goes with ridgeY: the highest wing's (the main wing's when they tie)
  const highest = outWings.reduce((best, w) => (w.ridgeY > best.ridgeY + 1e-9 ? w : best), outWings[0]!);
  return { ok: true, wings: outWings, cells, grown, ridgeY, ridgeLine: highest.ridge, creases, plan: rf.plan };
}

/** Merges collinear, touching creases of one kind into maximal segments (home frame), sorted. */
function mergeCreases(raw: readonly { kind: 'RIDGE' | 'VALLEY'; a: Vec2; b: Vec2 }[], theta: number): RoofCrease[] {
  const c = Math.cos(theta), s = Math.sin(theta);
  type Seg = { kind: 'RIDGE' | 'VALLEY'; a: Vec2; b: Vec2 };
  const groups = new Map<string, Seg[]>();
  for (const r of raw) {
    let dx = r.b[0] - r.a[0], dz = r.b[1] - r.a[1];
    const l = Math.hypot(dx, dz);
    if (l < 1e-9) continue;
    dx /= l; dz /= l;
    if (dx < -1e-9 || (Math.abs(dx) <= 1e-9 && dz < 0)) { dx = -dx; dz = -dz; }
    const off = -dz * r.a[0] + dx * r.a[1];
    const key = `${r.kind}|${Math.round(dx * 1e6)}|${Math.round(dz * 1e6)}|${Math.round(off * 1e5)}`;
    const seg: Seg = (r.b[0] - r.a[0]) * dx + (r.b[1] - r.a[1]) * dz >= 0 ? r : { kind: r.kind, a: r.b, b: r.a };
    groups.set(key, [...(groups.get(key) ?? []), seg]);
  }
  const out: RoofCrease[] = [];
  for (const segs of groups.values()) {
    const d: Vec2 = (() => {
      const f = segs[0]!;
      const l = Math.hypot(f.b[0] - f.a[0], f.b[1] - f.a[1]);
      return [(f.b[0] - f.a[0]) / l, (f.b[1] - f.a[1]) / l];
    })();
    const t = (p: Vec2) => p[0] * d[0] + p[1] * d[1];
    const sorted = [...segs].sort((x, y) => t(x.a) - t(y.a));
    let cur = { kind: sorted[0]!.kind, a: sorted[0]!.a, b: sorted[0]!.b };
    for (const sg of sorted.slice(1)) {
      if (t(sg.a) <= t(cur.b) + 1e-6) {
        if (t(sg.b) > t(cur.b)) cur.b = sg.b;
      } else {
        out.push(cur);
        cur = { kind: sg.kind, a: sg.a, b: sg.b };
      }
    }
    out.push(cur);
  }
  const home = (p: Vec2): Vec2 => toHome(p, c, s);
  return out.map((x) => ({ kind: x.kind, a: home(x.a), b: home(x.b) })).sort((p, q) => (p.kind < q.kind ? -1 : p.kind > q.kind ? 1 : 0) || p.a[0] - q.a[0] || p.a[1] - q.a[1] || p.b[0] - q.b[0] || p.b[1] - q.b[1]);
}
