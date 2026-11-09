import { normalizeStairParams, type StairParams, type Vec2 } from '@keyif/scene-schema';
import type { MeshData } from './extrude';
import { radialBalusterCount, STAIR_BALUSTER_NOMINAL_WIDTH } from './stairCompliance';
import { radialInputs, RADIAL_SAMPLE_STEP } from './stairRadial';
import { MeshBuilder } from './meshBuilder';
import type { StairFlight, StairInput, StairLayout } from './stairs';
import type { StairWellGeometry, WellVec3 } from './stairWellGeometry';

/**
 * P3-6e e3a/e3b: railings of a stair (rev 2 R2: flight height vs edge height), newels, the wall handrail, the handrail on
 * a low well wall, and the guard along the upper stairwell opening. Pure; home frame (x, z in metres, y up).
 *
 * Paths (`points` = top of the handrail, in order from the bottom of the stair upward):
 * - A flight side runs along the open edge, `RAILING_INSET` (0.03 m) inward, following the nosing line at the side's
 *   `height` (0.90-1.30, "flight" role). `inner` is the turn side (STRAIGHT: the left of the walking direction); `outer`
 *   the other. `wallSide` LEFT / RIGHT / BOTH (left / right of each flight's walking direction) is against a wall: that
 *   side gets no railing unless its `railings.<side>` is set explicitly in the params.
 * - Over a flat landing the rail bends level at `edgeHeight` ("edge" role) around the landing; over winders the outer side
 *   follows the outer boundary of the fan (inset toward the pivot), the inner side the core / well edge (the chords of the
 *   winders, `RAILING_INSET` outside the core). Heights follow the tread each point stands on.
 * - A LOW_WALL well with `handrailOnTop` gets a handrail on the wall top (the stepped `topPaths`, rail top = wall top +
 *   0.04); a LOW_WALL or FULL well replaces the flights' inner rails (the wall is the barrier).
 * - The wall handrail (LEFT / RIGHT / BOTH, left / right of each flight) runs along the flights at 0.90 m, 0.065 m
 *   inside the wall face, with brackets about every metre. It is a handrail only (not drawn in the plan).
 * - The stairwell guard (e3b): along the opening's edges at the upper floor, `edgeHeight` high, offset 0.03 m onto the
 *   floor; left out along the stair's top edge and wherever an edge lies within 0.05 m of an upper room wall.
 *
 * The guard exists only when `stairwellGuard` is on (default) and the stair has a railing at all: a side railing, or
 * `railings.stairwellGuard === true` set explicitly. A v1 stair, or v2 with NONE everywhere, has no railing mesh. The guard
 * takes the style of the outer side (else the inner side, else BALUSTER at 0.12 m).
 *
 * Styles: BALUSTER = handrail + square balusters (`BALUSTER_WIDTH`, at most `spacing` apart, one per tread at least);
 * GLASS = handrail + a 0.012 m panel; BAR = handrail + 3 horizontal bars + posts every <= 1.2 m. Newels (box 0.09) at the
 * start and / or the turns of a side with a railing, with a flat cap or a ball. The mesh is built lazily (`mesh`).
 */
export const RAILING_INSET = 0.03;
export const HANDRAIL_WIDTH = 0.05;
export const HANDRAIL_THICKNESS = 0.04;
/** Baluster width: the nominal width `stairCompliance` uses for the clear gap (spacing - width). */
export const BALUSTER_WIDTH = STAIR_BALUSTER_NOMINAL_WIDTH;
export const GLASS_THICKNESS = 0.012;
export const NEWEL_SIZE = 0.09;
export const NEWEL_OVERSHOOT = 0.05;
export const NEWEL_BALL_RADIUS = 0.05;
export const WALL_HANDRAIL_HEIGHT = 0.9;
export const WALL_HANDRAIL_GAP = 0.065;
export const BAR_POST_SPACING = 1.2;
export const GUARD_WALL_TOLERANCE = 0.05;
const BAR_SIZE = 0.02;
const EPS = 1e-9;

export type RailingStyle = 'BALUSTER' | 'GLASS' | 'BAR' | 'HANDRAIL';
export type RailingPathKind = 'inner' | 'outer' | 'wall' | 'well' | 'guard';
export type RailingRole = 'flight' | 'edge';

export interface RailingBaluster {
  /** Foot: x, walking surface y, z. */
  foot: WellVec3;
  /** Top of the baluster (underside of the handrail). */
  top: number;
}
export interface RailingNewel {
  /** Foot: x, y, z. */
  foot: WellVec3;
  top: number;
  finial: 'FLAT' | 'BALL';
}
export interface RailingBracket {
  /** The handrail point the bracket holds (top of the rail). */
  at: WellVec3;
  /** Unit plan direction from the rail to the wall. */
  toWall: Vec2;
}
export interface RailingPath {
  kind: RailingPathKind;
  style: RailingStyle;
  /** Baluster spacing (BALUSTER); 1.2 for BAR posts; 0 otherwise. */
  spacing: number;
  /** Top of the handrail, bottom to top of the stair (guard: along the opening). */
  points: WellVec3[];
  /** Walking surface y under the segment that starts at each point (the foot of balusters and glass). */
  surface: number[];
  role: RailingRole[];
  /** Indices of the points where the path turns (landing / winder section corners and ends). */
  turns: number[];
  /** BALUSTER balusters; BAR posts; else empty. */
  balusters: RailingBaluster[];
  /** BAR: the three horizontal bars as polylines of the same length as `points`. */
  bars: WellVec3[][];
  /** The path is a closed loop (a guard around the whole opening). */
  closed: boolean;
}
export interface StairRailingsGeometry {
  paths: RailingPath[];
  newels: RailingNewel[];
  brackets: RailingBracket[];
  /** Everything as one mesh (lazy); null when the paths hold nothing to draw. */
  readonly mesh: MeshData | null;
  /** Plan lines: `lower` (side rails and the low-wall handrail, drawn on the lower level), `upper` (the guard). */
  planLines: { lower: Vec2[][]; upper: Vec2[][] };
  balusterWidth: number;
}

export interface StairRailingsInput {
  layout: StairLayout;
  params: StairInput;
  lowerY: number;
  upperY: number;
  well?: StairWellGeometry | null;
  /** The stairwell opening rings at `upperY` (home frame, counter-clockwise); without them there is no guard. */
  stairwell?: readonly (readonly Vec2[])[];
  /** Wall segments of the upper rooms (home frame, inner faces). */
  upperWalls?: readonly (readonly [Vec2, Vec2])[];
}

type V3 = WellVec3;
const dot2 = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const leftOf = (f: StairFlight): Vec2 => [f.dir[1], -f.dir[0]];
const at2 = (f: StairFlight, u: number, lat: number): Vec2 => [f.start[0] + u * f.dir[0] + lat * f.perp[0], f.start[1] + u * f.dir[1] + lat * f.perp[1]];

class Chain {
  points: V3[] = [];
  surface: number[] = [];
  role: RailingRole[] = [];
  turns: number[] = [];
  add(x: number, y: number, z: number, surf: number, role: RailingRole, turn = false): void {
    const last = this.points[this.points.length - 1];
    if (last && Math.hypot(x - last[0], z - last[2]) < 1e-6 && Math.abs(y - last[1]) < 1e-6) {
      if (turn && !this.turns.includes(this.points.length - 1)) this.turns.push(this.points.length - 1);
      return;
    }
    if (turn) this.turns.push(this.points.length);
    this.points.push([x, y, z]);
    this.surface.push(surf);
    this.role.push(role);
  }
}

/** Nosing line of a flight: (distance along, tread surface y) per riser top, plus the ends of flats. */
function flightLine(f: StairFlight, nosing: number): { u: number; y: number }[] {
  const nos = f.treads.length > 0 ? nosing : 0;
  const items: { u: number; y: number; order: number }[] = f.risers.map((r) => ({ u: r.u - nos, y: r.y1, order: r.u }));
  for (let k = 1; k < f.profile.length; k++) {
    const a = f.profile[k - 1]!;
    const b = f.profile[k]!;
    if (Math.abs(a.y - b.y) < EPS && Math.abs(a.u1 - b.u0) < EPS) {
      items.push({ u: b.u0, y: b.y, order: b.u0 + 1e-7 }, { u: b.u1 - nos, y: b.y, order: b.u1 - 1e-7 });
    }
  }
  return items.sort((p, q) => p.order - q.order);
}

/** Left offset of an open or closed polyline by `d` (mitred; plan, math orientation: left of (dx, dz) is (-dz, dx)). */
function offsetLeft(pts: readonly Vec2[], d: number, closed = false): Vec2[] {
  const p = pts.filter((q, i) => i === 0 || Math.hypot(q[0] - pts[i - 1]![0], q[1] - pts[i - 1]![1]) > 1e-9);
  const n = p.length;
  if (n < 2) return p.map((q) => [q[0], q[1]] as Vec2);
  const normal = (a: Vec2, b: Vec2): Vec2 => {
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [-(b[1] - a[1]) / l, (b[0] - a[0]) / l];
  };
  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const prev = i > 0 ? normal(p[i - 1]!, p[i]!) : closed ? normal(p[n - 1]!, p[0]!) : null;
    const next = i < n - 1 ? normal(p[i]!, p[i + 1]!) : closed ? normal(p[n - 1]!, p[0]!) : null;
    const a = prev ?? next!;
    const b = next ?? prev!;
    const k = 1 + dot2(a, b);
    const v: Vec2 = k < 0.2 ? [a[0], a[1]] : [(a[0] + b[0]) / k, (a[1] + b[1]) / k];
    out.push([p[i]![0] + v[0] * d, p[i]![1] + v[1] * d]);
  }
  return out;
}

const segDistance = (p: Vec2, a: Vec2, b: Vec2): number => {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const l2 = dx * dx + dz * dz;
  const t = l2 < 1e-18 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dz));
};

interface SideStyle {
  kind: 'BALUSTER' | 'GLASS' | 'BAR';
  height: number;
  spacing: number;
}

function fillBalusters(path: RailingPath, spacing: number): void {
  const out: RailingBaluster[] = [];
  const pts = path.points;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const len = Math.hypot(b[0] - a[0], b[2] - a[2]);
    const n = Math.max(1, Math.ceil(len / spacing - 1e-9));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      out.push({ foot: [a[0] + t * (b[0] - a[0]), path.surface[i]!, a[2] + t * (b[2] - a[2])], top: a[1] + t * (b[1] - a[1]) - HANDRAIL_THICKNESS });
    }
  }
  const last = pts[pts.length - 1];
  if (last && !path.closed) out.push({ foot: [last[0], path.surface[pts.length - 1]!, last[2]], top: last[1] - HANDRAIL_THICKNESS });
  path.balusters = out.filter((q) => q.top - q.foot[1] > 0.05);
}

function makePath(kind: RailingPathKind, style: RailingStyle, spacing: number, c: Chain, closed = false): RailingPath {
  const path: RailingPath = { kind, style, spacing: style === 'GLASS' || style === 'HANDRAIL' ? 0 : spacing, points: c.points, surface: c.surface, role: c.role, turns: c.turns, balusters: [], bars: [], closed };
  if (style === 'BALUSTER') fillBalusters(path, spacing);
  if (style === 'BAR') {
    fillBalusters(path, BAR_POST_SPACING);
    path.bars = [0.25, 0.5, 0.75].map((f) =>
      path.points.map((p, i): V3 => {
        const base = path.surface[Math.min(i, path.surface.length - 1)]!;
        return [p[0], base + f * Math.max(0, p[1] - HANDRAIL_THICKNESS - base), p[2]];
      }),
    );
  }
  return path;
}

export function stairRailings(input: StairRailingsInput): StairRailingsGeometry | null {
  const { layout, upperY } = input;
  if (layout.flights.length === 0 && !layout.radial) return null; // P3-6f R7
  const p = normalizeStairParams(input.params as unknown as StairParams);
  const raw = (input.params as { railings?: StairParams['railings'] }).railings;
  const r = p.railings;
  const w = p.width;
  const hw = w / 2;
  const nosing = p.nosing ?? 0;
  const he = r.edgeHeight;
  const [f1, f2] = layout.flights as [StairFlight, StairFlight | undefined];
  const ws = layout.winders;
  const fillWell = p.well?.mode === 'INFILL';

  // Which flight side is which.
  const innerSign1 = f1 && p.type === 'STRAIGHT' ? (dot2(leftOf(f1), f1.perp) > 0 ? 1 : -1) : 1;
  const innerIsLeft = p.type === 'STRAIGHT' || p.turn !== 'RIGHT';
  const wallOn = (left: boolean) => p.wallSide === 'BOTH' || p.wallSide === (left ? 'LEFT' : 'RIGHT');

  const paths: RailingPath[] = [];
  const newels: RailingNewel[] = [];
  const brackets: RailingBracket[] = [];

  const sideStyle = (side: 'inner' | 'outer'): SideStyle | null => {
    const s = r[side];
    if (s.kind === 'NONE') return null;
    if (wallOn(side === 'inner' ? innerIsLeft : !innerIsLeft) && raw?.[side]?.kind === undefined) return null;
    if (side === 'inner' && fillWell && f2) return null; // a low wall or a full infill fills the well: it is the barrier
    return { kind: s.kind, height: s.height, spacing: s.spacing };
  };

  const addFlight = (c: Chain, f: StairFlight, sgn: number, inset: number, h: number): void => {
    for (const q of flightLine(f, nosing)) {
      const [x, z] = at2(f, q.u, sgn * (hw - inset));
      c.add(x, q.y + h, z, q.y, 'flight');
    }
  };

  const sideChain = (side: 'inner' | 'outer', hf: number): Chain => {
    const c = new Chain();
    addFlight(c, f1, side === 'inner' ? innerSign1 : -innerSign1, RAILING_INSET, hf);
    if (!f2) return c;
    const o = RAILING_INSET;
    const uL = f1.risers[f1.risers.length - 1]!.u;
    const rel = (q: Vec2) => ({ u: (q[0] - f1.start[0]) * f1.dir[0] + (q[1] - f1.start[1]) * f1.dir[1], lat: (q[0] - f1.start[0]) * f1.perp[0] + (q[1] - f1.start[1]) * f1.perp[1] });
    const c2 = rel(f2.start);
    const P1 = (u: number, lat: number): Vec2 => at2(f1, u, lat);
    if (ws.length > 0) {
      const pivot = ws[0]!.pivot;
      if (side === 'inner') {
        const radial = (q: Vec2): Vec2 => {
          const dx = q[0] - pivot[0];
          const dz = q[1] - pivot[1];
          const rad = Math.hypot(dx, dz);
          return rad < 1e-9 ? q : [pivot[0] + (dx * (rad + o)) / rad, pivot[1] + (dz * (rad + o)) / rad];
        };
        const mid = (a: Vec2, b: Vec2): Vec2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        const list: { q: Vec2; s: number }[] = [{ q: ws[0]!.inner[0], s: ws[0]!.y }];
        for (const wd of ws) list.push({ q: mid(wd.inner[0], wd.inner[1]), s: wd.y });
        list.push({ q: ws[ws.length - 1]!.inner[1], s: ws[ws.length - 1]!.y });
        list.forEach((e, i) => {
          const [x, z] = radial(e.q);
          c.add(x, e.s + he, z, e.s, 'edge', i === 0 || i === list.length - 1);
        });
      } else {
        const rawPts: { q: Vec2; s: number; corner: boolean }[] = [];
        ws.forEach((wd, j) => {
          wd.outer.forEach((q, k) => {
            if (k === 0 && j > 0) return; // the same point as the previous winder's last
            const last = k === wd.outer.length - 1;
            if (last) rawPts.push({ q, s: j + 1 < ws.length ? ws[j + 1]!.y : f2.risers[0]!.y1, corner: false });
            else rawPts.push({ q, s: wd.y, corner: k > 0 });
          });
        });
        const pts = rawPts.map((e) => e.q);
        const n0: Vec2 = [-(pts[1]![1] - pts[0]![1]), pts[1]![0] - pts[0]![0]];
        const d = dot2(n0, [pivot[0] - pts[0]![0], pivot[1] - pts[0]![1]]) >= 0 ? o : -o;
        const off = offsetLeft(pts, d);
        off.forEach((q, i) => c.add(q[0], rawPts[i]!.s + he, q[1], rawPts[i]!.s, 'edge', i === 0 || i === off.length - 1 || rawPts[i]!.corner));
      }
    } else {
      const mid = layout.landings.find((l) => l.kind === 'MID');
      if (mid) {
        const y = mid.y;
        const depth = Math.max(...mid.polygon.map((q) => rel(q).u)) - uL;
        const add = (u: number, lat: number) => {
          const [x, z] = P1(u, lat);
          c.add(x, y + he, z, y, 'edge', true);
        };
        if (p.type === 'L') {
          if (side === 'inner') {
            add(uL, hw - o);
            add(c2.u - hw + o, hw - o);
          } else {
            add(uL, -(hw - o));
            add(uL + depth - o, -(hw - o));
            add(uL + depth - o, hw - o);
            add(c2.u + hw - o, hw - o);
          }
        } else if (side === 'inner') {
          add(uL + o, hw - o);
          add(uL + o, c2.lat - hw + o);
        } else {
          add(uL, -(hw - o));
          add(uL + depth - o, -(hw - o));
          add(uL + depth - o, c2.lat + hw - o);
          add(uL, c2.lat + hw - o);
        }
      }
    }
    addFlight(c, f2, side === 'inner' ? -1 : 1, RAILING_INSET, hf);
    return c;
  };

  // ---- side rails and newels ----
  const newelAt = r.newel.at;
  const sideStyles: Partial<Record<'inner' | 'outer', SideStyle>> = {};
  const rad = layout.radial ? radialInputs(input.params) : null;
  if (layout.radial && !rad) return null;
  for (const side of ['outer', 'inner'] as const) {
    if (layout.radial) {
      // P3-6f f3: outer helical rail (SPIRAL and HELICAL); an inner rail only for HELICAL; no wall handrail, no well.
      const s = r[side];
      if (s.kind === 'NONE' || (side === 'inner' && layout.radial.kind === 'SPIRAL')) continue;
      const st: SideStyle = { kind: s.kind, height: s.height, spacing: s.spacing };
      sideStyles[side] = st;
      const path = radialRail(layout, rad!, side, st);
      if (!path) continue;
      paths.push(path);
      if (newelAt !== 'NONE') {
        const top = (i: number) => path.points[i]![1] + NEWEL_OVERSHOOT;
        // TURNS has no meaning on a radial stair: it is treated as START. The foot stands on the floor at the first riser.
        newels.push({ foot: [path.points[0]![0], layout.radial.baseY, path.points[0]![2]], top: top(0), finial: r.newel.finial });
      }
      continue;
    }
    const st = sideStyle(side);
    if (!st) continue;
    sideStyles[side] = st;
    const c = sideChain(side, st.height);
    if (c.points.length < 2) continue;
    const path = makePath(side, st.kind, st.spacing, c);
    paths.push(path);
    const top = (i: number) => path.points[i]![1] + NEWEL_OVERSHOOT;
    if (newelAt === 'START' || newelAt === 'START_TURNS')
      newels.push({ foot: [path.points[0]![0], f1.baseY, path.points[0]![2]], top: top(0), finial: r.newel.finial });
    if (newelAt === 'TURNS' || newelAt === 'START_TURNS')
      for (const i of [...new Set(path.turns)].sort((a, b) => a - b)) newels.push({ foot: [path.points[i]![0], path.surface[i]!, path.points[i]![2]], top: top(i), finial: r.newel.finial });
  }

  // ---- handrail on top of a low well wall ----
  const well = input.well ?? null;
  if (well && well.kind === 'LOW_WALL' && well.handrailOnTop) {
    for (const tp of well.topPaths) {
      const c = new Chain();
      for (const q of tp) c.add(q[0], q[1] + HANDRAIL_THICKNESS, q[2], q[1], 'edge');
      if (c.points.length >= 2) paths.push(makePath('well', 'HANDRAIL', 0, c));
    }
  }

  // ---- wall handrail ----
  if (r.wallHandrail !== 'NONE') {
    const sides: ('LEFT' | 'RIGHT')[] = r.wallHandrail === 'BOTH' ? ['LEFT', 'RIGHT'] : [r.wallHandrail];
    for (const f of layout.flights) {
      for (const sd of sides) {
        const sgnLeft = dot2(leftOf(f), f.perp) > 0 ? 1 : -1;
        const sgn = sd === 'LEFT' ? sgnLeft : -sgnLeft;
        const c = new Chain();
        for (const q of flightLine(f, nosing)) {
          const [x, z] = at2(f, q.u, sgn * (hw - WALL_HANDRAIL_GAP));
          c.add(x, q.y + WALL_HANDRAIL_HEIGHT, z, q.y, 'flight');
        }
        if (c.points.length < 2) continue;
        const path = makePath('wall', 'HANDRAIL', 0, c);
        paths.push(path);
        const toWall: Vec2 = [f.perp[0] * sgn, f.perp[1] * sgn];
        let total = 0;
        for (let i = 0; i + 1 < path.points.length; i++) total += Math.hypot(path.points[i + 1]![0] - path.points[i]![0], path.points[i + 1]![2] - path.points[i]![2]);
        const n = Math.max(2, Math.ceil(total / 1.0) + 1);
        for (let k = 0; k < n; k++) {
          let want = (total * k) / (n - 1);
          for (let i = 0; i + 1 < path.points.length; i++) {
            const a = path.points[i]!;
            const b = path.points[i + 1]!;
            const len = Math.hypot(b[0] - a[0], b[2] - a[2]);
            if (want <= len + 1e-9 || i === path.points.length - 2) {
              const t = len < 1e-9 ? 0 : Math.min(1, want / len);
              brackets.push({ at: [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])], toWall });
              break;
            }
            want -= len;
          }
        }
      }
    }
  }

  // ---- stairwell guard (e3b) ----
  const upper: Vec2[][] = [];
  const hasSide = Object.keys(sideStyles).length > 0 || r.inner.kind !== 'NONE' || r.outer.kind !== 'NONE';
  if (r.stairwellGuard && (hasSide || raw?.stairwellGuard === true) && input.stairwell && Number.isFinite(upperY)) {
    const style = sideStyles.outer ?? sideStyles.inner ?? (r.outer.kind !== 'NONE' ? r.outer : r.inner.kind !== 'NONE' ? r.inner : { kind: 'BALUSTER' as const, spacing: 0.12 });
    const guardStyle: 'BALUSTER' | 'GLASS' | 'BAR' = style.kind === 'NONE' ? 'BALUSTER' : style.kind;
    for (const run of guardRuns(input.stairwell, layout.topEdge, input.upperWalls ?? [])) {
      const pts = offsetLeft(run.pts, -RAILING_INSET, run.closed);
      const c = new Chain();
      for (const q of pts) c.add(q[0], upperY + he, q[1], upperY, 'edge');
      if (c.points.length < 2) continue;
      paths.push(makePath('guard', guardStyle, style.spacing, c, run.closed));
      upper.push(c.points.map((q): Vec2 => [q[0], q[2]]));
    }
  }

  if (paths.length === 0) return null;
  const lower = paths
    .filter((q) => q.kind === 'inner' || q.kind === 'outer' || q.kind === 'well')
    .map((q) => q.points.map((v): Vec2 => [v[0], v[2]]).filter((v, i, a) => i === 0 || Math.hypot(v[0] - a[i - 1]![0], v[1] - a[i - 1]![1]) > 1e-9));
  const planUpper = upper.map((l) => l.filter((v, i, a) => i === 0 || Math.hypot(v[0] - a[i - 1]![0], v[1] - a[i - 1]![1]) > 1e-9));
  let cached: MeshData | null | undefined;
  const geometry: StairRailingsGeometry = {
    paths,
    newels,
    brackets,
    get mesh() {
      if (cached === undefined) cached = railingsMesh(paths, newels, brackets);
      return cached;
    },
    planLines: { lower, upper: planUpper },
    balusterWidth: BALUSTER_WIDTH,
  };
  return geometry;
}

/**
 * P3-6f f3: one radial rail. Points at every sampled angle along the arc (outer: radius outerR - 0.03; inner: innerR + 0.03),
 * from the first riser line to the arrival edge; the rail top is `height` above the tread surface at the riser line of the
 * wedge it passes and rises linearly through the wedge to the next (the nosing line). `surface` of a point is the walking
 * surface of the wedge the following segment lies in. Balusters: `radialBalusterCount` per wedge, so that the arc length
 * between them at the rail radius is at most the spacing; the last one stands on the arrival floor.
 */
function radialRail(layout: StairLayout, a: NonNullable<ReturnType<typeof radialInputs>>, side: 'inner' | 'outer', st: SideStyle): RailingPath | null {
  const rd = layout.radial!;
  const n = layout.winders.length;
  if (n < 1) return null;
  const R = side === 'outer' ? rd.outerR - RAILING_INSET : rd.innerR + RAILING_INSET;
  if (!(R > 1e-6)) return null;
  const delta = a.total / n;
  const phiAt = (i: number) => a.start + a.dir * delta * i;
  const pos = (phi: number): [number, number] => [rd.centre[0] + R * Math.cos(phi), rd.centre[1] - R * Math.sin(phi)];
  const ys = layout.winders.map((w) => w.y); // walking surface of wedge i; the last is the arrival floor
  const c = new Chain();
  const wedgeCuts = Math.max(1, Math.ceil(delta / RADIAL_SAMPLE_STEP - 1e-9));
  const balusters: RailingBaluster[] = [];
  const nb = radialBalusterCount(R, delta, st.spacing);
  for (let i = 0; i < n - 1; i++) {
    for (let k = 0; k < wedgeCuts; k++) {
      const t = k / wedgeCuts;
      const [x, z] = pos(phiAt(i) + a.dir * delta * t);
      c.add(x, ys[i]! + (ys[i + 1]! - ys[i]!) * t + st.height, z, ys[i]!, 'flight');
    }
    for (let k = 0; k < nb; k++) {
      const t = k / nb;
      const [x, z] = pos(phiAt(i) + a.dir * delta * t);
      balusters.push({ foot: [x, ys[i]!, z], top: ys[i]! + (ys[i + 1]! - ys[i]!) * t + st.height - HANDRAIL_THICKNESS });
    }
  }
  const [ex, ez] = pos(phiAt(n - 1));
  c.add(ex, ys[n - 1]! + st.height, ez, ys[n - 1]!, 'flight');
  balusters.push({ foot: [ex, ys[n - 1]!, ez], top: ys[n - 1]! + st.height - HANDRAIL_THICKNESS });
  if (c.points.length < 2) return null;
  const path = makePath(side, st.kind, st.spacing, c);
  if (st.kind === 'BALUSTER') path.balusters = balusters.filter((q) => q.top - q.foot[1] > 0.05);
  return path;
}

/** Runs of the opening's edges that need a guard: the ring minus the top edge and the stretches along upper walls. */
function guardRuns(
  rings: readonly (readonly Vec2[])[],
  topEdge: [Vec2, Vec2] | null,
  walls: readonly (readonly [Vec2, Vec2])[],
): { pts: Vec2[]; closed: boolean }[] {
  const out: { pts: Vec2[]; closed: boolean }[] = [];
  const blocked = (m: Vec2): boolean => (topEdge !== null && segDistance(m, topEdge[0], topEdge[1]) <= GUARD_WALL_TOLERANCE) || walls.some((s) => segDistance(m, s[0], s[1]) <= GUARD_WALL_TOLERANCE);
  for (const ring of rings) {
    const n = ring.length;
    if (n < 3) continue;
    const subs: { a: Vec2; b: Vec2; ok: boolean }[] = [];
    for (let i = 0; i < n; i++) {
      const a = ring[i]!;
      const b = ring[(i + 1) % n]!;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const k = Math.max(1, Math.ceil(len / 0.01));
      for (let j = 0; j < k; j++) {
        const p0: Vec2 = [a[0] + ((b[0] - a[0]) * j) / k, a[1] + ((b[1] - a[1]) * j) / k];
        const p1: Vec2 = [a[0] + ((b[0] - a[0]) * (j + 1)) / k, a[1] + ((b[1] - a[1]) * (j + 1)) / k];
        subs.push({ a: p0, b: p1, ok: !blocked([(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2]) });
      }
    }
    if (subs.every((s) => s.ok)) {
      out.push({ pts: simplify([...ring.map((q): Vec2 => [q[0], q[1]]), [ring[0]![0], ring[0]![1]]]), closed: true });
      continue;
    }
    const start = subs.findIndex((s, i) => !s.ok && subs[(i + 1) % subs.length]!.ok);
    if (start < 0) continue;
    let cur: Vec2[] = [];
    for (let k = 1; k <= subs.length; k++) {
      const s = subs[(start + k) % subs.length]!;
      if (s.ok) {
        if (cur.length === 0) cur.push(s.a);
        cur.push(s.b);
      } else if (cur.length > 0) {
        out.push({ pts: simplify(cur), closed: false });
        cur = [];
      }
    }
    if (cur.length > 0) out.push({ pts: simplify(cur), closed: false });
  }
  return out.filter((r) => r.pts.length >= 2);
}

/** Drops collinear interior points. */
function simplify(pts: Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < pts.length; i++) {
    const q = pts[i]!;
    const a = out[out.length - 1];
    const b = pts[i + 1];
    if (a && b) {
      const cr = (q[0] - a[0]) * (b[1] - q[1]) - (q[1] - a[1]) * (b[0] - q[0]);
      const dotp = (q[0] - a[0]) * (b[0] - q[0]) + (q[1] - a[1]) * (b[1] - q[1]);
      if (Math.abs(cr) < 1e-7 && dotp > 0) continue;
    }
    out.push(q);
  }
  return out;
}

// ---- mesh -----------------------------------------------------------------------------------------------------------

const vadd = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const vsub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const vmul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const vdot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vcross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const vnorm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l < 1e-12 ? [0, 0, 0] : [a[0] / l, a[1] / l, a[2] / l];
};

/** A box: centre `c`, orthonormal axes t, s, u with half extents ht, hs, hu. */
function orientedBox(mb: MeshBuilder, c: V3, t: V3, s: V3, u: V3, ht: number, hs: number, hu: number): void {
  if (!(ht > 0 && hs > 0 && hu > 0)) return;
  const axes = [t, s, u];
  const half = [ht, hs, hu];
  for (let k = 0; k < 3; k++) {
    const i = (k + 1) % 3;
    const j = (k + 2) % 3;
    for (const sg of [1, -1]) {
      const centre = vadd(c, vmul(axes[k]!, sg * half[k]!));
      const corner = (a: number, b: number): V3 => vadd(vadd(centre, vmul(axes[i]!, a * half[i]!)), vmul(axes[j]!, b * half[j]!));
      mb.quad(corner(1, 1), corner(-1, 1), corner(-1, -1), corner(1, -1), vmul(axes[k]!, sg));
    }
  }
}

/** A box along the segment a-b, `width` across (horizontal) and `thick` high, top face on the line when `topOnLine`. */
function segmentBox(mb: MeshBuilder, a: V3, b: V3, width: number, thick: number, topOnLine: boolean, extend: number, fallbackSide: V3): V3 {
  const d = vsub(b, a);
  const len = Math.hypot(d[0], d[1], d[2]);
  if (len < 1e-9) return fallbackSide;
  const t = vmul(d, 1 / len);
  let s = vnorm(vcross([0, 1, 0], t));
  if (vdot(s, s) < 0.5) s = fallbackSide;
  let u = vnorm(vcross(t, s));
  if (u[1] < 0) u = vmul(u, -1);
  const vertical = Math.abs(t[1]) > 0.999;
  let c: V3 = vmul(vadd(a, b), 0.5);
  if (topOnLine && !vertical) c = vsub(c, vmul(u, thick / 2));
  orientedBox(mb, c, t, s, u, len / 2 + extend, width / 2, thick / 2);
  return s;
}

function prism(mb: MeshBuilder, f: V3[], b: V3[]): void {
  const all = [...f, ...b];
  const centre = vmul(all.reduce((s, p) => vadd(s, p), [0, 0, 0] as V3), 1 / all.length);
  const hint = (pts: V3[]): V3 => vsub(vmul(pts.reduce((s, p) => vadd(s, p), [0, 0, 0] as V3), 1 / pts.length), centre);
  mb.quad(f[0]!, f[1]!, f[2]!, f[3]!, hint(f));
  mb.quad(b[0]!, b[1]!, b[2]!, b[3]!, hint(b));
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    const side = [f[i]!, f[j]!, b[j]!, b[i]!];
    mb.quad(side[0]!, side[1]!, side[2]!, side[3]!, hint(side));
  }
}

function sphere(mb: MeshBuilder, c: V3, r: number): void {
  const R = 6;
  const S = 8;
  const base = mb.positions.length / 3;
  for (let i = 0; i <= R; i++) {
    const phi = (Math.PI * i) / R;
    for (let j = 0; j <= S; j++) {
      const th = (2 * Math.PI * j) / S;
      const n: V3 = [Math.sin(phi) * Math.cos(th), Math.cos(phi), Math.sin(phi) * Math.sin(th)];
      mb.positions.push(c[0] + r * n[0], c[1] + r * n[1], c[2] + r * n[2]);
      mb.normals.push(n[0], n[1], n[2]);
      mb.uvs.push(j / S, i / R);
    }
  }
  const idx = (i: number, j: number) => base + i * (S + 1) + j;
  for (let i = 0; i < R; i++)
    for (let j = 0; j < S; j++) {
      mb.indices.push(idx(i, j), idx(i, j + 1), idx(i + 1, j));
      mb.indices.push(idx(i, j + 1), idx(i + 1, j + 1), idx(i + 1, j));
    }
}

const UP: V3 = [0, 1, 0];
function uprightBox(mb: MeshBuilder, x: number, z: number, y0: number, y1: number, size: number): void {
  if (!(y1 - y0 > 1e-4)) return;
  orientedBox(mb, [x, (y0 + y1) / 2, z], UP, [1, 0, 0], [0, 0, 1], (y1 - y0) / 2, size / 2, size / 2);
}

function railingsMesh(paths: readonly RailingPath[], newels: readonly RailingNewel[], brackets: readonly RailingBracket[]): MeshData | null {
  const mb = new MeshBuilder();
  for (const path of paths) {
    const pts = path.points;
    let side: V3 = [1, 0, 0];
    const n = pts.length;
    const segs = path.closed ? n : n - 1;
    for (let i = 0; i < segs; i++) {
      const a = pts[i]!;
      const b = pts[(i + 1) % n]!;
      side = segmentBox(mb, a, b, HANDRAIL_WIDTH, HANDRAIL_THICKNESS, true, HANDRAIL_WIDTH / 2, side);
      const len = Math.hypot(b[0] - a[0], b[2] - a[2]);
      if (path.style === 'GLASS' && len > 1e-4) {
        const ta = a[1] - HANDRAIL_THICKNESS;
        const tb = b[1] - HANDRAIL_THICKNESS;
        const base = path.surface[i]!;
        if (Math.min(ta, tb) - base > 0.05) {
          const nrm = vmul(vnorm(vcross([0, 1, 0], [b[0] - a[0], 0, b[2] - a[2]])), GLASS_THICKNESS / 2);
          const quad = (o: V3): V3[] => [vadd([a[0], ta, a[2]], o), vadd([b[0], tb, b[2]], o), vadd([b[0], base, b[2]], o), vadd([a[0], base, a[2]], o)];
          prism(mb, quad(nrm), quad(vmul(nrm, -1)));
        }
      }
    }
    if (path.style === 'BAR') {
      for (const bar of path.bars) {
        let bs: V3 = [1, 0, 0];
        for (let i = 0; i < segs; i++) {
          const a = bar[i]!;
          const b = bar[(i + 1) % n]!;
          if (Math.hypot(b[0] - a[0], b[2] - a[2]) > 1e-4) bs = segmentBox(mb, a, b, BAR_SIZE, BAR_SIZE, false, 0, bs);
        }
      }
    }
    for (const q of path.balusters) uprightBox(mb, q.foot[0], q.foot[2], q.foot[1], q.top, BALUSTER_WIDTH);
  }
  for (const q of newels) {
    uprightBox(mb, q.foot[0], q.foot[2], q.foot[1], q.top, NEWEL_SIZE);
    if (q.finial === 'BALL') sphere(mb, [q.foot[0], q.top + NEWEL_BALL_RADIUS * 0.8, q.foot[2]], NEWEL_BALL_RADIUS);
    else uprightBox(mb, q.foot[0], q.foot[2], q.top, q.top + 0.02, NEWEL_SIZE + 0.02);
  }
  for (const b of brackets) {
    const t: V3 = [b.toWall[0], 0, b.toWall[1]];
    const s: V3 = vnorm(vcross(UP, t));
    const c: V3 = [b.at[0] + t[0] * 0.0325, b.at[1] - HANDRAIL_THICKNESS / 2 - 0.015, b.at[2] + t[2] * 0.0325];
    orientedBox(mb, c, t, s, UP, 0.0325, 0.015, 0.015);
  }
  const mesh = mb.build();
  if (mesh.positions.length === 0 || !mesh.positions.every(Number.isFinite)) return null;
  return mesh;
}
