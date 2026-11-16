import { normalizeStairParams, STAIR_TURNED_NECK_WIDTH, type StairParams, type Vec2 } from '@keyif/scene-schema';
import type { MeshData } from './extrude';
import { radialBalusterCount, STAIR_BALUSTER_NOMINAL_WIDTH } from './stairCompliance';
import { radialInputs, RADIAL_SAMPLE_STEP } from './stairRadial';
import { convexBetweenRings, MeshBuilder } from './meshBuilder';
import type { ConvexSolid } from './stairConvexSolids';
import { pointInPolygon } from './polygon';
import type { StairFlight, StairInput, StairLayout } from './stairs';
import { flightNosingLine, nearWallContact, type StairWallContact, type StairWallRange, type StairWallSpan } from './stairWalls';
import { stairWellGeometry, type StairWellGeometry, type WellVec3 } from './stairWellGeometry';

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
 *   0.05, `WELL_TOP_RAIL_THICKNESS`); a LOW_WALL or FULL well replaces the flights' inner rails (the wall is the barrier).
 * - The wall handrail (LEFT / RIGHT / BOTH, left / right of each flight) runs along the flights at 0.90 m, 0.065 m
 *   inside the wall face, with brackets about every metre. It is a handrail only (not drawn in the plan).
 * - The stairwell guard (e3b): along the opening's edges at the upper floor, `edgeHeight` high, offset 0.03 m onto the
 *   floor; left out along the stair's top edge and wherever an edge lies within 0.05 m of an upper room wall.
 *
 * P3-6h (docs/tasks/mobile/P3-6h-stair-feedback.md, h1): `wallContact` (see `stairWalls.ts`) drives the auto-wall: while the
 * params set neither `wallSide` nor `railings.wallHandrail`, a side that stands against a wall gets no railing and no newels
 * there but a wall handrail (reported in `autoWall`). A flight rail whose top end lies within 0.15 m of a guard end rises to
 * the edge height over its last 0.25 m and ends on the guard's end point; a free top end of a stair in a home gets a newel
 * (when newels are on) and no handrail box overhangs at free ends. `upperPolygons` clips the guard to the upper rooms.
 * BALUSTER sides and the guard (`railings.guard.style`) can be TURNED (a lathe profile of 8 segments). The inner handrail is
 * one chain through the winders (or one well handrail).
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
/** Retest: the handrail on top of a low well wall is a 5 x 5 cm section (the other handrails stay 5 x 4 cm), so it reads as a handrail. Pinned equal to `WELL_HANDRAIL_THICKNESS` of stairWellGeometry. */
export const WELL_TOP_RAIL_THICKNESS = 0.05;
/** Baluster width: the nominal width `stairCompliance` uses for the clear gap (spacing - width). */
export const BALUSTER_WIDTH = STAIR_BALUSTER_NOMINAL_WIDTH;
export const GLASS_THICKNESS = 0.012;
export const NEWEL_SIZE = 0.09;
export const NEWEL_OVERSHOOT = 0.05;
export const NEWEL_BALL_RADIUS = 0.05;
export const WALL_HANDRAIL_HEIGHT = 0.9;
export const WALL_HANDRAIL_GAP = 0.065;
/** E22d: an end bracket is at least this far from the end of its handrail (its half width 0.015 plus a margin). */
export const BRACKET_END_MARGIN = 0.025;
export const BAR_POST_SPACING = 1.2;
export const GUARD_WALL_TOLERANCE = 0.05;
/** P3-6h: with the upper room polygons known, guard pieces within this of a wall line are left out (replaces the 5 cm rule). */
export const GUARD_WALL_CLEARANCE = 0.08;
/** P3-6h: a guard piece is kept when its middle is inside, or within this of, an upper room polygon. */
export const GUARD_CLIP_MARGIN = 0.12;
/** P3-6h: a flight rail whose top end lies within this (plan) of a guard end is joined to it. */
export const TOP_JOIN_DISTANCE = 0.3;
/** P3-6h: the join rises over this much of the rail (the gooseneck). */
export const TOP_JOIN_RISE_LENGTH = 0.25;
/** P3-6h: TURNED balusters: neck width (the narrowest part, m) and bulb width (the widest, = BALUSTER_WIDTH). The clear gap of a TURNED railing is spacing - neck. */
export const TURNED_NECK_WIDTH = STAIR_TURNED_NECK_WIDTH;
export const TURNED_BULB_WIDTH = BALUSTER_WIDTH;
/** Radial sectors and profile segments of a TURNED baluster (a lathe profile of at most 8 segments). */
export const TURNED_PROFILE_SEGMENTS = 8;
export const TURNED_SECTORS = 8;
/** P3-6h: a chain segment is sampled in steps of at most this when it is cut by the wall contact (the cut itself is found by bisection). */
const WALL_SPLIT_STEP = 0.05;
const BAR_SIZE = 0.02;
export type RailingStyle = 'BALUSTER' | 'GLASS' | 'BAR' | 'HANDRAIL';
export type BalusterStyle = 'SQUARE' | 'TURNED';

/** Clear gap between neighbouring balusters: spacing minus the baluster's width at its narrowest (TURNED: the neck). */
export function balusterClearGap(spacing: number, style: BalusterStyle): number {
  return spacing - (style === 'TURNED' ? TURNED_NECK_WIDTH : BALUSTER_WIDTH);
}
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
  /** BALUSTER paths: the baluster style (SQUARE for every other style). */
  balusterStyle: BalusterStyle;
  /** The first / last point meets another path (the handrail box overhangs there); false = a free end (no overhang). */
  joinStart: boolean;
  joinEnd: boolean;
  /**
   * P3-6m, wall paths only: whether a wall stands behind the rail (`supported`) and the room walls it stands against (`spans`, when the
   * contact faces carry rooms). A path with a wall contact given but none on its side is unsupported: the classic 3B and the plan skip it.
   */
  wallSupport?: { supported: boolean; spans: StairWallSpan[]; /** The brackets that hold this rail. */ brackets: RailingBracket[] };
}
export interface StairRailingsGeometry {
  paths: RailingPath[];
  newels: RailingNewel[];
  brackets: RailingBracket[];
  /** Everything as one mesh (lazy); null when the paths hold nothing to draw. */
  readonly mesh: MeshData | null;
  /** Plan lines: `lower` (side rails and the low-wall handrail, drawn on the lower level), `upper` (the guard). */
  planLines: { lower: Vec2[][]; upper: Vec2[][]; /** P3-6m: the supported wall handrails, kept apart from the side rails. */ wall: { lower: Vec2[][]; upper: Vec2[][] } };
  balusterWidth: number;
  /**
   * P3-6h: wall sides detected by the wall contact (no side railing there, a wall handrail instead). `left` / `right` are
   * the left / right of the flights' walking direction; `inner` / `outer` the same sides by turn (winders and landings
   * count as `outer`). All false when the auto-wall did not apply (explicit `wallSide` or `wallHandrail`, or no contact).
   */
  autoWall: { left: boolean; right: boolean; inner: boolean; outer: boolean };
  /**
   * P3-6h h1.3: the LOW_WALL well rebuilt with its top end raised to the stairwell guard (see `StairWellGeometry.guardJoin`);
   * the handrail on top follows it. Null when the wall meets no guard (then `input.well` is the well to draw). Consumers draw
   * `wellRaised?.mesh ?? well.mesh`.
   */
  wellRaised: StairWellGeometry | null;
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
  /** P3-6h: the placed upper rooms' floor polygons (home frame); the guard is clipped to them. Absent or empty: no clipping. */
  upperPolygons?: readonly (readonly Vec2[])[];
  /** P3-6h: `stairWallContact` of the stair's lower-level walls. Used only while `wallSide` and `railings.wallHandrail` are both unset. */
  wallContact?: StairWallContact | null;
}

type V3 = WellVec3;
/** Spans of the same room wall merged into one (union of the extents). */
function mergeSpans(spans: readonly StairWallSpan[]): StairWallSpan[] {
  const m = new Map<string, StairWallSpan>();
  for (const sp of spans) {
    const k = `${sp.spaceId}:${sp.wallIndex}`;
    const c = m.get(k);
    if (c) {
      c.u0 = Math.min(c.u0, sp.u0);
      c.u1 = Math.max(c.u1, sp.u1);
    } else m.set(k, { ...sp });
  }
  return [...m.values()];
}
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

const flightLine = flightNosingLine;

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
  baluster: BalusterStyle;
}

function fillBalusters(path: RailingPath, spacing: number): void {
  const out: RailingBaluster[] = [];
  const pts = path.points;
  // E22d: the end balusters of an open path stand half their width in from the path ends, so a stair seated against a wall at its
  // foot or top edge is not entered by a post centred on the edge.
  const inset = path.closed || (path.kind !== 'inner' && path.kind !== 'outer') ? 0 : BALUSTER_WIDTH / 2;
  const at = (a: V3, b: V3, t: number): V3 => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const len = Math.hypot(b[0] - a[0], b[2] - a[2]);
    const n = Math.max(1, Math.ceil(len / spacing - 1e-9));
    for (let k = 0; k < n; k++) {
      const t = i === 0 && k === 0 && len > 4 * inset ? inset / len : k / n;
      const q = at(a, b, t);
      out.push({ foot: [q[0], path.surface[i]!, q[2]], top: q[1] - HANDRAIL_THICKNESS });
    }
  }
  const last = pts[pts.length - 1];
  if (last && !path.closed) {
    const prev = pts[pts.length - 2]!;
    const len = Math.hypot(last[0] - prev[0], last[2] - prev[2]);
    const q = len > 4 * inset ? at(prev, last, 1 - inset / len) : last;
    out.push({ foot: [q[0], path.surface[pts.length - 1]!, q[2]], top: q[1] - HANDRAIL_THICKNESS });
  }
  path.balusters = out.filter((q) => q.top - q.foot[1] > 0.05);
}

/**
 * The chain of a guard along a floor edge: `pts` (plan) moved `setback` toward the floor, i.e. to the right of the direction of a counter-clockwise
 * ring (the opening is on the left), at rail height `floorY + height`. Null when fewer than two distinct points remain.
 */
function edgeChain(pts: readonly Vec2[], closed: boolean, floorY: number, height: number, setback: number): Chain | null {
  const c = new Chain();
  for (const q of offsetLeft(pts, -setback, closed)) c.add(q[0], floorY + height, q[1], floorY, 'edge');
  return c.points.length < 2 ? null : c;
}

function makePath(kind: RailingPathKind, style: RailingStyle, spacing: number, c: Chain, closed = false, baluster: BalusterStyle = 'SQUARE'): RailingPath {
  const path: RailingPath = {
    kind,
    style,
    spacing: style === 'GLASS' || style === 'HANDRAIL' ? 0 : spacing,
    points: c.points,
    surface: c.surface,
    role: c.role,
    turns: c.turns,
    balusters: [],
    bars: [],
    closed,
    balusterStyle: style === 'BALUSTER' ? baluster : 'SQUARE',
    joinStart: false,
    joinEnd: false,
  };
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
  // P3-6h: the auto-wall applies only while the user set neither `wallSide` nor `railings.wallHandrail` (NONE included).
  const contact: StairWallContact | null =
    !layout.radial && input.wallContact && input.wallContact.any && (input.params as { wallSide?: unknown }).wallSide === undefined && raw?.wallHandrail === undefined ? input.wallContact : null;
  const onWallPt = (x: number, z: number): boolean => contact !== null && nearWallContact(contact, [x, z]);

  const paths: RailingPath[] = [];
  const newels: RailingNewel[] = [];
  const brackets: RailingBracket[] = [];

  const sideStyle = (side: 'inner' | 'outer'): SideStyle | null => {
    const s = r[side];
    if (s.kind === 'NONE') return null;
    if (wallOn(side === 'inner' ? innerIsLeft : !innerIsLeft) && raw?.[side]?.kind === undefined) return null;
    if (side === 'inner' && fillWell && f2) return null; // a low wall or a full infill fills the well: it is the barrier
    return { kind: s.kind, height: s.height, spacing: s.spacing, baluster: s.style };
  };

  const addFlight = (c: Chain, f: StairFlight, sgn: number, inset: number, h: number): void => {
    for (const q of flightLine(f, nosing)) {
      const [x, z] = at2(f, q.u, sgn * (hw - inset));
      c.add(x, q.y + h, z, q.y, 'flight');
    }
  };

  const sideChain = (side: 'inner' | 'outer', hf: number, inset: number): Chain => {
    const c = new Chain();
    addFlight(c, f1, side === 'inner' ? innerSign1 : -innerSign1, inset, hf);
    if (!f2) return c;
    const o = inset;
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
    addFlight(c, f2, side === 'inner' ? -1 : 1, inset, hf);
    return c;
  };

  // ---- stairwell guard runs (computed first: the flight rails join them at the top) ----
  const hasSide = r.inner.kind !== 'NONE' || r.outer.kind !== 'NONE';
  const guardChains: { c: Chain; closed: boolean; joinStart: boolean; joinEnd: boolean }[] = [];
  if (r.stairwellGuard && (hasSide || raw?.stairwellGuard === true) && input.stairwell && Number.isFinite(upperY)) {
    const polys = (input.upperPolygons ?? []).filter((q) => q.length >= 3);
    for (const run of guardRuns(input.stairwell, layout.topEdge, input.upperWalls ?? [], polys)) {
      const c = edgeChain(run.pts, run.closed, upperY, he, RAILING_INSET);
      if (!c) continue;
      guardChains.push({ c, closed: run.closed, joinStart: false, joinEnd: false });
    }
  }

  /** P3-6h: the last point of `c` lies within TOP_JOIN_DISTANCE of an open guard end: the rail rises to the edge height over the last 0.25 m and ends on the guard's end point. */
  const joinToGuard = (c: Chain): boolean => {
    const n = c.points.length;
    const E = c.points[n - 1];
    if (!E || n < 2) return false;
    let best: { g: (typeof guardChains)[number]; atEnd: boolean; d: number } | null = null;
    for (const g of guardChains) {
      if (g.closed) continue;
      for (const atEnd of [false, true]) {
        const G = atEnd ? g.c.points[g.c.points.length - 1]! : g.c.points[0]!;
        const d = Math.hypot(G[0] - E[0], G[2] - E[2]);
        if (d <= TOP_JOIN_DISTANCE && (best === null || d < best.d)) best = { g, atEnd, d };
      }
    }
    if (!best) return false;
    const G = best.atEnd ? best.g.c.points[best.g.c.points.length - 1]! : best.g.c.points[0]!;
    // Walk back TOP_JOIN_RISE_LENGTH along the rail (plan length).
    let remain = TOP_JOIN_RISE_LENGTH;
    let idx = 0;
    let P: V3 = c.points[0]!;
    for (let i = n - 1; i > 0; i--) {
      const a = c.points[i - 1]!;
      const b = c.points[i]!;
      const len = Math.hypot(b[0] - a[0], b[2] - a[2]);
      if (len >= remain - 1e-9 && len > 1e-9) {
        const t = 1 - remain / len;
        P = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])];
        idx = i - 1;
        break;
      }
      remain -= len;
      P = a;
      idx = i - 1;
    }
    const keepTurns = c.turns.filter((i) => i <= idx);
    const pts = c.points.slice(0, idx + 1);
    const surface = c.surface.slice(0, idx + 1);
    const role = c.role.slice(0, idx + 1);
    const last = pts[idx]!;
    if (Math.hypot(P[0] - last[0], P[2] - last[2]) > 1e-6 || Math.abs(P[1] - last[1]) > 1e-6) {
      pts.push(P);
      surface.push(c.surface[idx]!);
      role.push(c.role[idx]!);
    }
    if (Math.hypot(G[0] - P[0], G[2] - P[2]) > 1e-6 || Math.abs(G[1] - P[1]) > 1e-6) {
      pts.push([G[0], G[1], G[2]]);
      surface.push(upperY);
      role.push('edge');
    }
    c.points = pts;
    c.surface = surface;
    c.role = role;
    c.turns = keepTurns;
    if (best.atEnd) best.g.joinEnd = true;
    else best.g.joinStart = true;
    return true;
  };

  // A chain cut into the pieces that are not against a wall (the chain itself when there is no auto-wall contact).
  // A segment is judged by sampling it in steps of at most `WALL_SPLIT_STEP` (midpoints), and where the answer changes the
  // exact boundary is found by bisection and becomes a chain point, so a partly walled landing or winder side (a door in the
  // wall, a wall that ends halfway) is a wall handrail on the walled part only and a rail with balusters on the free part only.
  const splitByWall = (c: Chain): { c: Chain; first: boolean; last: boolean }[] => {
    if (contact === null) return [{ c, first: true, last: true }];
    const pts: V3[] = [c.points[0]!];
    const surface: number[] = [c.surface[0]!];
    const role: RailingRole[] = [c.role[0]!];
    const index: number[] = [0]; // original point index -> refined index
    const segWall: boolean[] = [];
    for (let i = 0; i + 1 < c.points.length; i++) {
      const a = c.points[i]!;
      const b = c.points[i + 1]!;
      const len = Math.hypot(b[0] - a[0], b[2] - a[2]);
      const at = (t: number): V3 => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])];
      const wallAt = (t: number) => onWallPt(a[0] + t * (b[0] - a[0]), a[2] + t * (b[2] - a[2]));
      const n = Math.max(1, Math.ceil(len / WALL_SPLIT_STEP - 1e-9));
      let prevT = 0.5 / n;
      let prev = wallAt(prevT);
      let from = 0; // start of the current run (parameter)
      for (let k = 1; k < n; k++) {
        const t = (k + 0.5) / n;
        const w = wallAt(t);
        if (w !== prev) {
          // The change lies between the two sample midpoints: bisect to the boundary.
          let lo = prevT;
          let hi = t;
          for (let it = 0; it < 24; it++) {
            const m = (lo + hi) / 2;
            if (wallAt(m) === prev) lo = m;
            else hi = m;
          }
          const tb = (lo + hi) / 2;
          if (tb > from + 1e-9 && tb < 1 - 1e-9) {
            segWall.push(prev);
            pts.push(at(tb));
            surface.push(c.surface[i]! + tb * (c.surface[i + 1]! - c.surface[i]!));
            role.push(c.role[i + 1]!);
            from = tb;
          }
          prev = w;
        }
        prevT = t;
      }
      segWall.push(prev);
      pts.push(b);
      surface.push(c.surface[i + 1]!);
      role.push(c.role[i + 1]!);
      index.push(pts.length - 1);
    }
    const turns = c.turns.map((i) => index[i]!);
    const out: { c: Chain; first: boolean; last: boolean }[] = [];
    let from = -1;
    const flush = (to: number) => {
      if (from < 0) return;
      const piece = new Chain();
      piece.points = pts.slice(from, to + 1);
      piece.surface = surface.slice(from, to + 1);
      piece.role = role.slice(from, to + 1);
      piece.turns = turns.filter((i) => i >= from && i <= to).map((i) => i - from);
      out.push({ c: piece, first: from === 0, last: to === pts.length - 1 });
      from = -1;
    };
    for (let i = 0; i < segWall.length; i++) {
      if (segWall[i]) flush(i);
      else if (from < 0) from = i;
    }
    flush(pts.length - 1);
    return out;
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
      const st: SideStyle = { kind: s.kind, height: s.height, spacing: s.spacing, baluster: s.style };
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
    // E22d: a post is a box NEWEL_SIZE wide (BALL finial: radius; FLAT cap: NEWEL_SIZE + 0.02), so with newels on, the side chains sit
    // half the post's widest part in from the edge: a post touches a wall the stair is seated against instead of entering it.
    const newelHalf = r.newel.finial === 'BALL' ? NEWEL_BALL_RADIUS : (NEWEL_SIZE + 0.02) / 2;
    const wallPosts = newelAt !== 'NONE';
    const c = sideChain(side, st.height, wallPosts ? Math.max(RAILING_INSET, newelHalf) : RAILING_INSET);
    if (c.points.length < 2) continue;
    // Newels from the whole chain (before it is cut or joined); none where it stands against a wall.
    const newelTop = (i: number) => c.points[i]![1] + NEWEL_OVERSHOOT;
    const addNewel = (i: number, foot: number) => {
      const q0 = c.points[i]!;
      if (onWallPt(q0[0], q0[2])) return;
      let q: V3 = q0;
      const nx = c.points[1];
      if (i === 0 && wallPosts && nx && Math.hypot(nx[0] - q0[0], nx[2] - q0[2]) > 1e-6) {
        // E22d: the foot post stands on the first tread, not half behind the first riser.
        const run = Math.hypot(nx[0] - q0[0], nx[2] - q0[2]);
        q = [q0[0] + ((nx[0] - q0[0]) / run) * newelHalf, q0[1], q0[2] + ((nx[2] - q0[2]) / run) * newelHalf];
      }
      if (newels.some((n) => Math.hypot(n.foot[0] - q[0], n.foot[2] - q[2]) < 1e-6 && Math.abs(n.foot[1] - foot) < 1e-6)) return;
      newels.push({ foot: [q[0], foot, q[2]], top: newelTop(i), finial: r.newel.finial });
    };
    if (newelAt === 'START' || newelAt === 'START_TURNS') addNewel(0, f1.baseY);
    if (newelAt === 'TURNS' || newelAt === 'START_TURNS') for (const i of [...new Set(c.turns)].sort((a, b) => a - b)) addNewel(i, c.surface[i]!);
    const endIdx = c.points.length - 1;
    const endSurface = c.surface[endIdx]!;
    const endPt = c.points[endIdx]!;
    const endTop = endPt[1] + NEWEL_OVERSHOOT;
    for (const piece of splitByWall(c)) {
      let joined = false;
      if (piece.last) joined = joinToGuard(piece.c);
      const path = makePath(side, st.kind, st.spacing, piece.c, false, st.baluster);
      path.joinEnd = joined;
      paths.push(path);
      // P3-6h: a free top end gets a newel (not at a wall, not where it joins the guard). Only when the stairwell is known (a stair in a home): a bare stair keeps the newels it asked for.
      if (piece.last && !joined && newelAt !== 'NONE' && input.stairwell !== undefined && !onWallPt(endPt[0], endPt[2]) && !newels.some((n) => Math.hypot(n.foot[0] - endPt[0], n.foot[2] - endPt[2]) < 1e-6 && Math.abs(n.foot[1] - endSurface) < 1e-6))
      {
        // The free top post stands on the last tread, not half over its edge.
        let ex = endPt[0], ez = endPt[2];
        const pts = piece.c.points;
        const q = pts[pts.length - 2];
        const run = q ? Math.hypot(endPt[0] - q[0], endPt[2] - q[2]) : 0;
        if (wallPosts && q && run > 1e-6) { ex -= ((endPt[0] - q[0]) / run) * newelHalf; ez -= ((endPt[2] - q[2]) / run) * newelHalf; }
        newels.push({ foot: [ex, endSurface, ez], top: endTop, finial: r.newel.finial });
      }
    }
  }

  // ---- handrail on top of a low well wall ----
  let well = input.well ?? null;
  let wellRaised: StairWellGeometry | null = null;
  if (well && well.kind === 'LOW_WALL') {
    // P3-6h h1.3: a wall that ends at a guard end is raised to the guard height there (the same rise as the handrail's).
    const guardEnds: V3[] = guardChains.filter((g) => !g.closed).flatMap((g) => [g.c.points[0]!, g.c.points[g.c.points.length - 1]!]);
    if (guardEnds.length > 0) {
      const raised = stairWellGeometry(layout, input.params, input.lowerY, upperY, { guardEnds });
      if (raised?.guardJoin) {
        well = raised;
        wellRaised = raised;
      }
    }
  }
  if (well && well.kind === 'LOW_WALL' && well.handrailOnTop) {
    for (const tp of well.topPaths) {
      const c = new Chain();
      for (const q of tp) c.add(q[0], q[1] + WELL_TOP_RAIL_THICKNESS, q[2], q[1], 'edge');
      if (c.points.length < 2) continue;
      const joined = joinToGuard(c);
      const path = makePath('well', 'HANDRAIL', 0, c);
      path.joinEnd = joined;
      paths.push(path);
    }
  }

  // ---- wall handrail ----
  const addBrackets = (path: RailingPath, toWallAt: (x: number, z: number) => Vec2): void => {
    let total = 0;
    for (let i = 0; i + 1 < path.points.length; i++) total += Math.hypot(path.points[i + 1]![0] - path.points[i]![0], path.points[i + 1]![2] - path.points[i]![2]);
    const n = Math.max(2, Math.ceil(total / 1.0) + 1);
    const margin = total > 2 * BRACKET_END_MARGIN + 0.05 ? BRACKET_END_MARGIN : 0;
    const pointAt = (distance: number): V3 => {
      let want = distance;
      for (let i = 0; i + 1 < path.points.length; i++) {
        const a = path.points[i]!;
        const b = path.points[i + 1]!;
        const len = Math.hypot(b[0] - a[0], b[2] - a[2]);
        if (want <= len + 1e-9 || i === path.points.length - 2) {
          const t = len < 1e-9 ? 0 : Math.min(1, want / len);
          return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])];
        }
        want -= len;
      }
      return path.points[0]!;
    };
    for (let k = 0; k < n; k++) {
      // E22d: the end brackets stand BRACKET_END_MARGIN in from the rail ends, so a bracket (3 cm wide) never overhangs a path end
      // that stops at a wall, a floor edge or a corner. The wall direction is still taken at the nominal position.
      const nominal = pointAt((total * k) / (n - 1));
      const at = margin > 0 ? pointAt(margin + ((total - 2 * margin) * k) / (n - 1)) : nominal;
      brackets.push({ at, toWall: toWallAt(nominal[0], nominal[2]) });
    }
  };
  // P3-6h: one wall handrail along a contact range (a stretch of the stair edge that stands against a wall).
  const wallRange = (rg: StairWallRange): void => {
    const pts = rg.pts;
    if (pts.length < 2) return;
    const leftN: Vec2 = [-(pts[1]![1] - pts[0]![1]), pts[1]![0] - pts[0]![0]];
    const off = offsetLeft(pts, dot2(leftN, rg.outward[0]!) > 0 ? -WALL_HANDRAIL_GAP : WALL_HANDRAIL_GAP);
    const c = new Chain();
    off.forEach((q, i) => c.add(q[0], rg.surface[i]! + WALL_HANDRAIL_HEIGHT, q[1], rg.surface[i]!, 'flight'));
    if (c.points.length < 2) return;
    const path = makePath('wall', 'HANDRAIL', 0, c);
    const support = { supported: true, spans: mergeSpans(rg.spans ?? []), brackets: [] as RailingBracket[] };
    path.wallSupport = support;
    paths.push(path);
    const before = brackets.length;
    addBrackets(path, (x, z) => {
      let best = 0;
      let bd = Infinity;
      for (let i = 0; i + 1 < pts.length; i++) {
        const d = segDistance([x, z], pts[i]!, pts[i + 1]!);
        if (d < bd - 1e-9) {
          bd = d;
          best = i;
        }
      }
      return rg.outward[best]!;
    });
    support.brackets = brackets.slice(before);
  };
  if (r.wallHandrail !== 'NONE') {
    const sides: ('LEFT' | 'RIGHT')[] = r.wallHandrail === 'BOTH' ? ['LEFT', 'RIGHT'] : [r.wallHandrail];
    layout.flights.forEach((f, fi) => {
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
        // P3-6m: an explicit wall handrail is backed by the contact ranges of its flight side (no contact given: legacy, supported).
        const ranges = input.wallContact ? input.wallContact.flights[fi]?.[sd === 'LEFT' ? 'left' : 'right'] ?? [] : null;
        const support = { supported: ranges === null || ranges.length > 0, spans: mergeSpans((ranges ?? []).flatMap((rg) => rg.spans ?? [])), brackets: [] as RailingBracket[] };
        path.wallSupport = support;
        paths.push(path);
        const toWall: Vec2 = [f.perp[0] * sgn, f.perp[1] * sgn];
        const before = brackets.length;
        addBrackets(path, () => toWall);
        support.brackets = brackets.slice(before);
      }
    });
    // P3-6n: the winders and the landings are the outer side of the stair (the convention of the auto-wall below), so an explicit
    // handrail on that side also runs along their wall ranges, like the auto-wall does. Only where a wall stands behind them.
    if (input.wallContact && !layout.radial && sides.includes(innerIsLeft ? 'RIGHT' : 'LEFT')) {
      for (const rg of [...input.wallContact.winders, ...input.wallContact.landings]) wallRange(rg);
    }
  }

  // P3-6h: auto-wall: a wall handrail along every range of a side that stands against a wall.
  const autoWall = { left: false, right: false, inner: false, outer: false };
  if (contact) {
    for (const f of contact.flights) for (const rg of [...f.left, ...f.right]) wallRange(rg);
    for (const rg of [...contact.winders, ...contact.landings]) wallRange(rg);
    const left = contact.flights.some((f) => f.left.length > 0);
    const right = contact.flights.some((f) => f.right.length > 0);
    autoWall.left = left;
    autoWall.right = right;
    autoWall.inner = innerIsLeft ? left : right;
    autoWall.outer = (innerIsLeft ? right : left) || contact.winders.length > 0 || contact.landings.length > 0;
  }

  // ---- stairwell guard (e3b) ----
  const upper: Vec2[][] = [];
  if (guardChains.length > 0) {
    const style = sideStyles.outer ?? sideStyles.inner ?? (r.outer.kind !== 'NONE' ? r.outer : r.inner.kind !== 'NONE' ? r.inner : { kind: 'BALUSTER' as const, spacing: 0.12 });
    const guardStyle: 'BALUSTER' | 'GLASS' | 'BAR' = style.kind === 'NONE' ? 'BALUSTER' : style.kind;
    for (const g of guardChains) {
      const path = makePath('guard', guardStyle, style.spacing, g.c, g.closed, r.guard.style);
      path.joinStart = g.joinStart;
      path.joinEnd = g.joinEnd;
      paths.push(path);
      upper.push(g.c.points.map((q): Vec2 => [q[0], q[2]]));
    }
  }

  if (paths.length === 0) return null;
  const lower = paths
    .filter((q) => q.kind === 'inner' || q.kind === 'outer' || q.kind === 'well')
    .map((q) => q.points.map((v): Vec2 => [v[0], v[2]]).filter((v, i, a) => i === 0 || Math.hypot(v[0] - a[i - 1]![0], v[1] - a[i - 1]![1]) > 1e-9));
  const wallLines = paths
    .filter((q) => q.kind === 'wall' && q.wallSupport?.supported !== false)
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
    planLines: { lower, upper: planUpper, wall: { lower: wallLines, upper: [] } },
    balusterWidth: BALUSTER_WIDTH,
    autoWall,
    wellRaised,
  };
  return geometry;
}

/** P3-6q S3: one run of a guard along a floor edge (home frame, plan points in order; `closed` = a loop round the opening). */
export interface GuardEdgeRun {
  pts: readonly Vec2[];
  closed?: boolean;
}

/**
 * P3-6q S3: the guard of the stairwell (`stairRailings`' guard path) for any floor edge: for each run a `guard` path `height` high (top of the
 * handrail) on the floor at `floorY`, `setback` metres toward the floor from the edge (the runs go counter-clockwise round the opening, so the
 * floor is on their right), and the one mesh of them (null when nothing is drawn). Style: BAR (rail, three bars, posts every `BAR_POST_SPACING`),
 * or BALUSTER / GLASS with `spacing`. Runs with fewer than two distinct points are left out.
 */
export function guardEdgeRails(
  runs: readonly GuardEdgeRun[],
  floorY: number,
  height: number,
  options: { setback?: number; style?: 'BALUSTER' | 'GLASS' | 'BAR'; spacing?: number; baluster?: BalusterStyle } = {},
): { paths: RailingPath[]; mesh: MeshData | null } {
  const { setback = RAILING_INSET, style = 'BAR', spacing = BAR_POST_SPACING, baluster = 'SQUARE' } = options;
  const paths: RailingPath[] = [];
  for (const run of runs) {
    const closed = run.closed === true;
    const c = edgeChain(run.pts, closed, floorY, height, setback);
    if (c) paths.push(makePath('guard', style, spacing, c, closed, baluster));
  }
  return { paths, mesh: paths.length > 0 ? railingsMesh(paths, [], []) : null };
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
  const path = makePath(side, st.kind, st.spacing, c, false, st.baluster);
  if (st.kind === 'BALUSTER') path.balusters = balusters.filter((q) => q.top - q.foot[1] > 0.05);
  return path;
}

/** Runs of the opening's edges that need a guard: the ring minus the top edge and the stretches along upper walls. */
function guardRuns(
  rings: readonly (readonly Vec2[])[],
  topEdge: [Vec2, Vec2] | null,
  walls: readonly (readonly [Vec2, Vec2])[],
  polygons: readonly (readonly Vec2[])[] = [],
): { pts: Vec2[]; closed: boolean }[] {
  const out: { pts: Vec2[]; closed: boolean }[] = [];
  // P3-6h: with the upper room polygons known, pieces outside every polygon (by more than the margin) are dropped and the wall rule widens to 8 cm.
  const clip = polygons.length > 0;
  const wallTol = clip ? GUARD_WALL_CLEARANCE : GUARD_WALL_TOLERANCE;
  const inRooms = (m: Vec2): boolean =>
    polygons.some((poly) => pointInPolygon(m, poly) || poly.some((a, i) => segDistance(m, a, poly[(i + 1) % poly.length]!) <= GUARD_CLIP_MARGIN));
  const blocked = (m: Vec2): boolean =>
    (topEdge !== null && segDistance(m, topEdge[0], topEdge[1]) <= GUARD_WALL_TOLERANCE) ||
    walls.some((s) => segDistance(m, s[0], s[1]) <= wallTol) ||
    (clip && !inRooms(m));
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
  const vertex = (a: number, b: number, d: number): V3 => vadd(vadd(vadd(c, vmul(t, a * ht)), vmul(s, b * hs)), vmul(u, d * hu));
  mb.solid(convexBetweenRings([vertex(-1, -1, -1), vertex(1, -1, -1), vertex(1, 1, -1), vertex(-1, 1, -1)], [vertex(-1, -1, 1), vertex(1, -1, 1), vertex(1, 1, 1), vertex(-1, 1, 1)]));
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
function segmentBox(mb: MeshBuilder, a: V3, b: V3, width: number, thick: number, topOnLine: boolean, extendA: number, extendB: number, fallbackSide: V3): V3 {
  const d = vsub(b, a);
  const len = Math.hypot(d[0], d[1], d[2]);
  if (len < 1e-9) return fallbackSide;
  const t = vmul(d, 1 / len);
  let s = vnorm(vcross([0, 1, 0], t));
  if (vdot(s, s) < 0.5) s = fallbackSide;
  let u = vnorm(vcross(t, s));
  if (u[1] < 0) u = vmul(u, -1);
  const vertical = Math.abs(t[1]) > 0.999;
  let c: V3 = vadd(vmul(vadd(a, b), 0.5), vmul(t, (extendB - extendA) / 2));
  if (topOnLine && !vertical) c = vsub(c, vmul(u, thick / 2));
  orientedBox(mb, c, t, s, u, len / 2 + (extendA + extendB) / 2, width / 2, thick / 2);
  return s;
}

function prism(mb: MeshBuilder, f: V3[], b: V3[]): void {
  mb.solid(convexBetweenRings(f, b));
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
  const vertices: V3[] = [[c[0], c[1] + r, c[2]]];
  for (let i = 1; i < R; i++) for (let j = 0; j < S; j++) {
    const phi = Math.PI * i / R, th = 2 * Math.PI * j / S;
    vertices.push([c[0] + r * Math.sin(phi) * Math.cos(th), c[1] + r * Math.cos(phi), c[2] + r * Math.sin(phi) * Math.sin(th)]);
  }
  const bottom = vertices.length; vertices.push([c[0], c[1] - r, c[2]]);
  const faces: number[][] = [];
  for (let j = 0; j < S; j++) {
    const next = (j + 1) % S;
    faces.push([0, 1 + j, 1 + next]);
    for (let i = 0; i < R - 2; i++) {
      const a = 1 + i * S + j, b = 1 + i * S + next, d = 1 + (i + 1) * S + j, e = 1 + (i + 1) * S + next;
      faces.push([a, b, d], [b, e, d]);
    }
    faces.push([bottom, 1 + (R - 2) * S + next, 1 + (R - 2) * S + j]);
  }
  mb.solid({ vertices, faces });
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

/**
 * A TURNED baluster: a lathe profile of `TURNED_PROFILE_SEGMENTS` (8) segments (foot, lower bulb, neck, upper bulb, top) around
 * `TURNED_SECTORS` (8) sectors, from `y0` to `y1`. Widest = TURNED_BULB_WIDTH, narrowest = TURNED_NECK_WIDTH. No end caps (the
 * foot stands on the tread, the top sits under the handrail).
 */
const BULB_R = TURNED_BULB_WIDTH / 2;
const NECK_R = TURNED_NECK_WIDTH / 2;
const FOOT_R = BULB_R * 0.7;
/** [height fraction, radius] per profile point (9 points = 8 segments). */
export const TURNED_PROFILE: readonly (readonly [number, number])[] = [
  [0, FOOT_R],
  [0.1, FOOT_R],
  [0.16, BULB_R],
  [0.28, BULB_R],
  [0.38, NECK_R],
  [0.62, NECK_R],
  [0.72, BULB_R],
  [0.9, BULB_R],
  [1, FOOT_R],
];
function turnedBaluster(mb: MeshBuilder, x: number, z: number, y0: number, y1: number): void {
  const h = y1 - y0;
  if (!(h > 1e-4)) return;
  const R = TURNED_PROFILE.length;
  const S = TURNED_SECTORS;
  const ring = ([t, radius]: readonly [number, number]): V3[] => Array.from({ length: S }, (_, j) => [x + radius * Math.cos(2 * Math.PI * j / S), y0 + h * t, z + radius * Math.sin(2 * Math.PI * j / S)]);
  for (let i = 0; i + 1 < R; i++) mb.solid(convexBetweenRings(ring(TURNED_PROFILE[i]!), ring(TURNED_PROFILE[i + 1]!)));
  const base = mb.positions.length / 3;
  for (let i = 0; i < R; i++) {
    const [t, rr] = TURNED_PROFILE[i]!;
    const [ta, ra] = TURNED_PROFILE[Math.max(0, i - 1)]!;
    const [tb, rb] = TURNED_PROFILE[Math.min(R - 1, i + 1)]!;
    // Outward normal of the profile curve (radial, y) = (dy, -dr), normalised.
    const dy = h * (tb - ta);
    const dr = rb - ra;
    const l = Math.hypot(dy, dr) || 1;
    const nr = dy / l;
    const ny = -dr / l;
    for (let j = 0; j <= S; j++) {
      const th = (2 * Math.PI * j) / S;
      mb.positions.push(x + rr * Math.cos(th), y0 + h * t, z + rr * Math.sin(th));
      mb.normals.push(nr * Math.cos(th), ny, nr * Math.sin(th));
      mb.uvs.push(j / S, t);
    }
  }
  const idx = (i: number, j: number) => base + i * (S + 1) + j;
  for (let i = 0; i < R - 1; i++)
    for (let j = 0; j < S; j++) {
      mb.indices.push(idx(i, j), idx(i + 1, j), idx(i, j + 1));
      mb.indices.push(idx(i, j + 1), idx(i + 1, j), idx(i + 1, j + 1));
    }
}

const UP: V3 = [0, 1, 0];
function uprightBox(mb: MeshBuilder, x: number, z: number, y0: number, y1: number, size: number): void {
  if (!(y1 - y0 > 1e-4)) return;
  orientedBox(mb, [x, (y0 + y1) / 2, z], UP, [1, 0, 0], [0, 0, 1], (y1 - y0) / 2, size / 2, size / 2);
}

export function railingsMesh(paths: readonly RailingPath[], newels: readonly RailingNewel[], brackets: readonly RailingBracket[], solids?: ConvexSolid[]): MeshData | null {
  const mb = new MeshBuilder(solids);
  for (const path of paths) {
    const pts = path.points;
    let side: V3 = [1, 0, 0];
    const n = pts.length;
    const segs = path.closed ? n : n - 1;
    for (let i = 0; i < segs; i++) {
      const a = pts[i]!;
      const b = pts[(i + 1) % n]!;
      // The handrail box overhangs at the joints between segments; a free end of the path does not overhang (P3-6h).
      const overhang = HANDRAIL_WIDTH / 2;
      let eA = path.closed || i > 0 || path.joinStart ? overhang : 0;
      let eB = path.closed || i < segs - 1 || path.joinEnd ? overhang : 0;
      if (path.kind === 'wall') {
        // E22d: the free end of a wall handrail is cut plumb. The oblique end cap would otherwise push its lower corner
        // `HANDRAIL_THICKNESS * tan(slope)` past the path end, into the wall or floor edge it stops at.
        const run = Math.hypot(b[0] - a[0], b[2] - a[2]);
        const rise = b[1] - a[1];
        if (run > 1e-6) {
          if (eB === 0 && rise > 0) eB = -(HANDRAIL_THICKNESS * rise) / run;
          if (eA === 0 && rise < 0) eA = (HANDRAIL_THICKNESS * rise) / run;
        }
      }
      side = segmentBox(mb, a, b, HANDRAIL_WIDTH, path.kind === 'well' ? WELL_TOP_RAIL_THICKNESS : HANDRAIL_THICKNESS, true, eA, eB, side);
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
          if (Math.hypot(b[0] - a[0], b[2] - a[2]) > 1e-4) bs = segmentBox(mb, a, b, BAR_SIZE, BAR_SIZE, false, 0, 0, bs);
        }
      }
    }
    for (const q of path.balusters) {
      if (path.balusterStyle === 'TURNED') turnedBaluster(mb, q.foot[0], q.foot[2], q.foot[1], q.top);
      else uprightBox(mb, q.foot[0], q.foot[2], q.foot[1], q.top, BALUSTER_WIDTH);
    }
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
