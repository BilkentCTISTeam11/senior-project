import { rotateY, type Vec2 } from '@keyif/scene-schema';
import { isDollhouseDrawable, type DollhouseSpace } from './homeDollhouse';
import { OVERLAP_SHARE, type HomePlanConnection, type HomePlanLevel } from './homePlan';
import {
  applyPlacementDraft,
  placementPivot,
  placementShift,
  placementStairRewrites,
  placementToHome,
  rotateAbout,
  type PlacementDraft,
  type PlacementPose,
} from './placementDraft';
import { PLACEMENT_DOOR_ACROSS_MAX, PLACEMENT_DOOR_MATCH, placementDoorSegments, type PlacementDoorSegment } from './placementSnap';
import { ensureCounterClockwise, polygonArea, signedArea, wallsOf, type WallSegment } from './polygon';
import {
  SHARED_D_FLAG_MAX,
  SHARED_D_HINT_MAX,
  SHARED_D_MAX,
  SHARED_D_VARY_MAX,
  SHARED_MIN_OVERLAP,
  SHARED_MIN_OVERLAP_RATIO,
  SHARED_PARALLEL_DEG,
  sharedWalls,
} from './sharedWalls';
import { polygonIntersectionArea, stairOverlapEntry, stairOverlaps, type StairOverlapEntry, type StairOverlapHit } from './stairOverlap';

/**
 * P3-3d-5 (docs/tasks/mobile/P3-3d-manual-placement.md section 7), "Kaymalari duzelt": a PROPOSAL that brings the walls of
 * separately scanned neighbouring rooms into the shared-wall band by moving the rooms as little as possible. Pure and
 * deterministic (every iteration runs over id-sorted rooms and key-sorted pairs); nothing is saved here, the caller lays the
 * returned draft over the plan and the user reviews it.
 *
 * Model (home frame, metres, per solved level):
 * - Unknowns per free room: a translation (tx, tz) and a rotation phi about the room's centroid (`placementPivot`, moving with
 *   the room), |phi| <= `PLACEMENT_ALIGN_MAX_ROTATION_DEG`. Fixed rooms have no unknowns: the draft's rooms (the user placed them),
 *   `options.pinned`, rooms with `captureManaged === false` (placed by hand earlier), rooms held back for a stair, and, on a level
 *   where the user pinned or moved nobody (draft / pinned), the room with the largest floor area.
 * - Wall pairs are found like `sharedWalls` (anti-parallel, overlapping by min(0.6 m, half the shorter wall)) but parallel within
 *   `PLACEMENT_ALIGN_SEARCH_PARALLEL_DEG` (5 degrees). Same level only. The stations are the two ends of the overlap on the
 *   lower-id room's wall, fixed at the poses the call starts from. With the inner-face distance d of the pair:
 *     - mean d up to 0.30 m, no end under -0.30 m: constrained, d within [0.11, 0.29] at both ends and the ends within 0.07 m;
 *     - mean d over 0.30 m up to 0.50 m (thick-wall hint): not brought into the band, only kept from crossing (d >= 0.11);
 *       residual `THICK`;
 *     - an end under -0.30 m with the walls lying over each other (nested scans), and any two rooms whose floors overlap by more
 *       than `OVERLAP_SHARE` of the smaller (no wall constraint between such rooms): not constrained, residual `NESTED`.
 * - DOOR connections whose door centres are matched at the start (`PLACEMENT_DOOR_MATCH`, parallel within 3 degrees) must stay
 *   matched (a constraint, not part of the objective).
 * - Objective: least squares of the movement, metres^2 for the translation plus `ROTATION_WEIGHT * phi^2` for the rotation (1
 *   degree weighs like 5 cm). Solved by re-linearised dual coordinate ascent (Hildreth, i.e. projected Gauss-Seidel on the
 *   constraint rows): at most `PLACEMENT_ALIGN_MAX_SWEEPS` sweeps per linearisation, a few linearisations. No dependency.
 * - Conflicts: when the constraints cannot all hold (pinned rooms, rotation limit, a notch) the least evidenced violated one (a
 *   door counts 1 m, a wall its overlap) is given up and the rest solved again; what ends outside the band is a residual
 *   `UNSOLVABLE`.
 * - Stairs ride their LOWER space (`applyPlacementDraft`). A proposal that makes a stair overlap another stair, or whose re-based
 *   params would be invalid, is not offered for that room: it stays put, is listed in `blocked`, and the rest is solved again.
 */

export const PLACEMENT_ALIGN_MAX_ROTATION_DEG = 3;
export const PLACEMENT_ALIGN_SEARCH_PARALLEL_DEG = 5;
/** The band the solver aims for; `sharedWalls` accepts 0.10 to 0.30, the margin keeps rounding from flagging a wall. */
export const PLACEMENT_ALIGN_BAND_MIN = 0.11;
export const PLACEMENT_ALIGN_BAND_MAX = 0.29;
/** Both ends of a constrained pair may differ by this much (`sharedWalls` merges up to 0.08 m). */
export const PLACEMENT_ALIGN_VARY_MAX = 0.07;
export const PLACEMENT_ALIGN_MAX_SWEEPS = 200;
/** Linearisations per solve. */
export const PLACEMENT_ALIGN_MAX_LINEARISATIONS = 6;
/** A room that moves less than this (m) and turns less than `PLACEMENT_ALIGN_MIN_TURN_DEG` is left out of the proposal. */
export const PLACEMENT_ALIGN_MIN_MOVE = 0.001;
export const PLACEMENT_ALIGN_MIN_TURN_DEG = 0.01;

/** Cost of a rotation of 1 rad against 1 m of translation, squared. */
const ROTATION_WEIGHT = 9;
const DEG = Math.PI / 180;
const SIN_SEARCH = Math.sin(PLACEMENT_ALIGN_SEARCH_PARALLEL_DEG * DEG);
const SIN_PARALLEL = Math.sin(SHARED_PARALLEL_DEG * DEG);
const DOOR_BOUND = PLACEMENT_DOOR_MATCH - 0.0005;
/** What a result may be off its bound before the constraint counts as unsolved (metres). */
const TOL_WALL = 0.005;
const TOL_DOOR = 0.0004;
const MAX_TRANSLATION = 1.5;
const EPS = 1e-3;

export interface PlacementAlignSpace extends DollhouseSpace {
  /** false = the room was placed by hand earlier: it counts as the user's and stays where it is. Absent = true. */
  captureManaged?: boolean;
}

export interface PlacementAlignInput {
  levels: readonly HomePlanLevel[];
  spaces: readonly PlacementAlignSpace[];
  connections: readonly HomePlanConnection[];
}

export interface PlacementAlignOptions {
  /** Spaces the user pinned: they never move. */
  pinned?: readonly string[];
  /** Solve only these levels (default: every level of the home). */
  levelIds?: readonly string[];
  /** Rotation limit per room, degrees (default 3). */
  maxRotationDeg?: number;
}

export interface PlacementAlignMove {
  spaceId: string;
  /** Home-frame shift of the room's centroid, metres (x right, z down on the plan), measured from where the draft had the room. */
  dx: number;
  dz: number;
  /** Counter-clockwise on the plan, degrees. */
  dRotationDeg: number;
}

export interface PlacementAlignStats {
  /** Same-level wall pairs whose inner faces cross or touch (`sharedWalls` CROSSING notes). */
  crossings: number;
  /** Same-level shared walls drawn as placement-flagged (inner-face distance 0.05 to 0.10 m). */
  flagged: number;
  /** Same-level room pairs whose floors overlap by more than `OVERLAP_SHARE` of the smaller one (nested scans). */
  overlaps: number;
}

export type PlacementAlignResidualReason = 'NESTED' | 'THICK' | 'UNSOLVABLE' | 'DOOR_OFFSET';

export interface PlacementAlignResidual {
  /**
   * Wall pair: `${spaceAId}:${wallA}|${spaceBId}:${wallB}` (A has the smaller space id; the `SharedWallBody.id` form).
   * Room overlap (reason NESTED, no walls): `${spaceAId}|${spaceBId}`. Door (reason DOOR_OFFSET): `door:${connectionId}`.
   */
  pairKey: string;
  /** The two spaces involved (A, B). */
  spaceIds: [string, string];
  /** Wall pair only: the two wall indexes (as in `sharedWalls`), else null. */
  wallIndexes: [number, number] | null;
  /**
   * After the proposal: the wall pair's mean inner-face distance in metres (negative = the faces cross); for DOOR_OFFSET the
   * door centres' offset along the wall; null for a room overlap.
   */
  d: number | null;
  /**
   * NESTED: rooms scanned inside each other (or walls lying over each other by more than 30 cm), not touched. THICK: a gap over
   * 30 cm (thick wall, shaft, void), not touched. UNSOLVABLE: a pair the solver could not bring into the band. DOOR_OFFSET: two
   * doors that were lined up (within 2 cm) and no longer are.
   */
  reason: PlacementAlignResidualReason;
}

export interface PlacementAlignBlocked {
  spaceId: string;
  /** The stair connection that would overlap another stair (or whose re-based params would be invalid) if this room moved. */
  connectionId: string;
}

export interface PlacementAlignResult {
  /** The user's draft plus the proposed poses (only rooms that move); give it to `applyPlacementDraft`. Equal to the input draft when nothing moves. */
  draft: PlacementDraft;
  /** The rooms the proposal moves, sorted by space id. */
  moves: PlacementAlignMove[];
  /** Rooms that did not move by rule (draft, pinned, hand-placed, held back, the anchor of a level), sorted. */
  fixedSpaceIds: string[];
  before: PlacementAlignStats;
  after: PlacementAlignStats;
  /** Sorted by `pairKey`, then reason. */
  residual: PlacementAlignResidual[];
  /** Rooms held back because their stair would overlap another stair; sorted. */
  blocked: PlacementAlignBlocked[];
}

// ───────────────────────── frames ─────────────────────────

interface Room {
  id: string;
  space: PlacementAlignSpace;
  levelId: string;
  /** Counter-clockwise room-local polygon (the frame of `sharedWalls`). */
  local: Vec2[];
  walls: WallSegment[];
  pose0: PlacementPose;
  /** Home-frame pivot (centroid) at the starting pose. */
  c0: Vec2;
  /** Room-local pivot (`placementPivot` of the stored polygon, as the UI uses). */
  pivot: Vec2;
  area: number;
  fixed: boolean;
  /** First unknown of the room (3: tx, tz, phi); -1 for a fixed room. */
  v: number;
}

const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const at = (o: Vec2, d: Vec2, t: number): Vec2 => [o[0] + d[0] * t, o[1] + d[1] * t];
const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function roomOf(space: PlacementAlignSpace): Room | null {
  const ccw = ensureCounterClockwise(space.room.floorPolygon.map((p) => [p[0], p[1]] as Vec2));
  if (Math.abs(signedArea(ccw)) < 1e-4) return null;
  const walls = wallsOf(ccw);
  if (walls.some((w) => !Number.isFinite(w.length) || w.length <= 0)) return null;
  const pose0 = { x: space.x, z: space.z, rotationY: space.rotationY };
  const pivot = placementPivot(ccw);
  return { id: space.id, space, levelId: space.levelId, local: ccw, walls, pose0, c0: placementToHome(pose0, pivot), pivot, area: polygonArea(ccw), fixed: false, v: -1 };
}

/** The rooms `sharedWalls` would consider on the solved levels, id-sorted. */
function roomsOf(input: PlacementAlignInput, levelIds: ReadonlySet<string>): Room[] {
  return input.spaces
    .filter((s) => levelIds.has(s.levelId) && isDollhouseDrawable(s, input.levels) && s.kind !== 'OUTDOOR' && s.roomType !== 'OUTDOOR')
    .map(roomOf)
    .filter((r): r is Room => r !== null)
    .sort((p, q) => byId(p.id, q.id));
}

/** Pose of a free room under the unknowns `x`: turned by phi about its pivot, then moved by (tx, tz). */
function poseUnder(r: Room, x: ArrayLike<number>): PlacementPose {
  if (r.v < 0) return r.pose0;
  const turned = rotateAbout(r.pose0, r.c0, x[r.v + 2]!);
  return { x: turned.x + x[r.v]!, z: turned.z + x[r.v + 1]!, rotationY: turned.rotationY };
}

const homePolygon = (r: Room, pose: PlacementPose): Vec2[] => r.local.map((p) => placementToHome(pose, p));

const boxOf = (poly: readonly Vec2[]): [number, number, number, number] => {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const [x, z] of poly) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  }
  return [x0, z0, x1, z1];
};
const boxesNear = (a: readonly number[], b: readonly number[], pad: number) => a[0]! - pad <= b[2]! && b[0]! - pad <= a[2]! && a[1]! - pad <= b[3]! && b[1]! - pad <= a[3]!;

// ───────────────────────── wall pairs ─────────────────────────

type PairKind = 'band' | 'thick' | 'nested';

interface Pair {
  key: string;
  a: Room;
  b: Room;
  wa: number;
  wb: number;
  kind: PairKind;
  overlap: number;
  /** Start of A's wall and its direction, room-local; the stations are `lo` and `hi` metres along it. */
  aStart: Vec2;
  aDir: Vec2;
  lo: number;
  hi: number;
  /** Start and inward normal of B's wall, room-local. */
  bStart: Vec2;
  bNormal: Vec2;
}

/** Inner-face distance of the pair at station `u` on A's wall (positive = apart), for the two rooms' poses. */
function pairDistance(p: Pair, u: number, poseA: PlacementPose, poseB: PlacementPose): number {
  const pa = placementToHome(poseA, at(p.aStart, p.aDir, u));
  const pb = placementToHome(poseB, p.bStart);
  const bn = rotateY(p.bNormal, poseB.rotationY);
  return -dot(sub(pa, pb), [bn[0], bn[1]]);
}

/** Wall pairs between the rooms of ONE level (id-sorted) at their starting poses. Room pairs that are nested get no wall pairs. */
function findPairs(rooms: readonly Room[]): Pair[] {
  const pairs: Pair[] = [];
  const homes = rooms.map((r) => {
    const poly = homePolygon(r, r.pose0);
    return { poly, walls: wallsOf(poly), box: boxOf(poly) };
  });
  for (let i = 0; i < rooms.length; i++) {
    for (let j = i + 1; j < rooms.length; j++) {
      const a = rooms[i]!, b = rooms[j]!;
      const ha = homes[i]!, hb = homes[j]!;
      if (!boxesNear(ha.box, hb.box, SHARED_D_HINT_MAX + EPS)) continue;
      const smaller = Math.min(a.area, b.area);
      if (smaller > 0 && polygonIntersectionArea(ha.poly, hb.poly) > OVERLAP_SHARE * smaller) continue; // nested scans
      for (const wa of ha.walls) {
        for (const wb of hb.walls) {
          const cross = wa.dir[0] * wb.dir[1] - wa.dir[1] * wb.dir[0];
          if (dot(wa.dir, wb.dir) > 0 || Math.abs(cross) > SIN_SEARCH) continue;
          const s0 = dot(sub(wb.start, wa.start), wa.dir);
          const s1 = dot(sub(wb.end, wa.start), wa.dir);
          const lo = Math.max(0, Math.min(s0, s1));
          const hi = Math.min(wa.length, Math.max(s0, s1));
          const overlap = hi - lo;
          if (overlap < Math.min(SHARED_MIN_OVERLAP, SHARED_MIN_OVERLAP_RATIO * Math.min(wa.length, wb.length)) - EPS) continue;
          const dAt = (u: number) => -dot(sub(at(wa.start, wa.dir, u), wb.start), wb.inwardNormal);
          const dLo = dAt(lo), dHi = dAt(hi);
          const dMin = Math.min(dLo, dHi), dMax = Math.max(dLo, dHi);
          const mean = (dLo + dHi) / 2;
          if (dMin < -SHARED_D_HINT_MAX || dMax > SHARED_D_HINT_MAX + EPS) continue; // unrelated geometry
          let kind: PairKind;
          if (dMin < -SHARED_D_MAX) {
            if (!(dMax - dMin <= SHARED_D_VARY_MAX + EPS || dMax < 0.05)) continue; // walls that merely cross at an angle
            kind = 'nested';
          } else if (mean > SHARED_D_MAX + EPS) kind = 'thick';
          else kind = 'band';
          const la = a.walls[wa.index]!, lb = b.walls[wb.index]!;
          pairs.push({
            key: `${a.id}:${wa.index}|${b.id}:${wb.index}`,
            a, b, wa: wa.index, wb: wb.index, kind, overlap,
            aStart: la.start, aDir: la.dir, lo, hi,
            bStart: lb.start, bNormal: lb.inwardNormal,
          });
        }
      }
    }
  }
  return pairs;
}

// ───────────────────────── doors ─────────────────────────

interface DoorLink {
  key: string;
  a: Room;
  b: Room;
  own: PlacementDoorSegment;
  theirs: PlacementDoorSegment;
}

/** Offset of the other door's centre from this one along this door's wall, for the two rooms' poses. */
function doorAlong(d: DoorLink, poseA: PlacementPose, poseB: PlacementPose): number {
  const oa = placementToHome(poseA, d.own.a), ob = placementToHome(poseA, d.own.b);
  const len = Math.hypot(ob[0] - oa[0], ob[1] - oa[1]);
  const dir: Vec2 = len > 0 ? [(ob[0] - oa[0]) / len, (ob[1] - oa[1]) / len] : [1, 0];
  return dot(sub(placementToHome(poseB, d.theirs.centre), placementToHome(poseA, d.own.centre)), dir);
}

/** DOOR connections between two rooms of the solve whose doors are matched, and could line up, at the starting poses. */
function matchedDoors(connections: readonly HomePlanConnection[], byRoom: ReadonlyMap<string, Room>): DoorLink[] {
  const out: DoorLink[] = [];
  const cache = new Map<string, Map<string, PlacementDoorSegment>>();
  const segs = (r: Room) => {
    let m = cache.get(r.id);
    if (!m) cache.set(r.id, (m = placementDoorSegments(r.space.room)));
    return m;
  };
  for (const c of connections) {
    if (c.kind !== 'DOOR' || c.stale || c.spaceBId === null || c.openingAId === null || c.openingBId === null) continue;
    const a = byRoom.get(c.spaceAId), b = byRoom.get(c.spaceBId);
    if (!a || !b || a.levelId !== b.levelId) continue;
    const own = segs(a).get(c.openingAId), theirs = segs(b).get(c.openingBId);
    if (!own || !theirs) continue;
    const oa = placementToHome(a.pose0, own.a), ob = placementToHome(a.pose0, own.b);
    const ta = placementToHome(b.pose0, theirs.a), tb = placementToHome(b.pose0, theirs.b);
    const len = Math.hypot(ob[0] - oa[0], ob[1] - oa[1]), tlen = Math.hypot(tb[0] - ta[0], tb[1] - ta[1]);
    if (!(len > 0) || !(tlen > 0)) continue;
    const dir: Vec2 = [(ob[0] - oa[0]) / len, (ob[1] - oa[1]) / len];
    const tdir: Vec2 = [(tb[0] - ta[0]) / tlen, (tb[1] - ta[1]) / tlen];
    const link: DoorLink = { key: `door:${c.id}`, a, b, own, theirs };
    const delta = sub(placementToHome(b.pose0, theirs.centre), placementToHome(a.pose0, own.centre));
    const across = dot(delta, [-dir[1], dir[0]]);
    if (Math.abs(dir[0] * tdir[1] - dir[1] * tdir[0]) > SIN_PARALLEL || Math.abs(across) > PLACEMENT_DOOR_ACROSS_MAX) continue;
    if (Math.abs(dot(delta, dir)) > PLACEMENT_DOOR_MATCH) continue;
    out.push(link);
  }
  return out.sort((p, q) => byId(p.key, q.key));
}

// ───────────────────────── constraint rows and the solver ─────────────────────────

/** A constraint `lo <= fn(x) <= hi` over the unknowns `vars`. `group` is the pair or door it belongs to. */
interface Row {
  group: string;
  vars: number[];
  fn: (x: Float64Array) => number;
  lo: number;
  hi: number;
  tol: number;
}

const H = 1e-6;

function gradientOf(fn: (x: Float64Array) => number, vars: readonly number[], x: Float64Array): number[] {
  return vars.map((v) => {
    const keep = x[v]!;
    x[v] = keep + H;
    const up = fn(x);
    x[v] = keep - H;
    const down = fn(x);
    x[v] = keep;
    return (up - down) / (2 * H);
  });
}

interface Inequality {
  vars: number[];
  a: number[];
  rhs: number;
  q: number;
}

/**
 * Minimises sum(y^2 / winv) / 2 over the stacked unknowns y (the TOTAL movement) subject to the rows linearised at `x` and the
 * rotation limits, by dual coordinate ascent. `lambda` carries over between linearisations (same rows, same order) as a warm start.
 */
function solveStep(rows: readonly Row[], x: Float64Array, winv: Float64Array, phiMax: number, lambda: { v: Float64Array | null }): Float64Array {
  const ineq: Inequality[] = [];
  const push = (vars: number[], a: number[], rhs: number) => {
    let q = 0;
    for (let i = 0; i < vars.length; i++) q += a[i]! * a[i]! * winv[vars[i]!]!;
    ineq.push({ vars, a, rhs, q });
  };
  for (const row of rows) {
    const g = gradientOf(row.fn, row.vars, x);
    const val = row.fn(x);
    let ax = 0;
    for (let i = 0; i < g.length; i++) ax += g[i]! * x[row.vars[i]!]!;
    if (Number.isFinite(row.hi)) push(row.vars, g, row.hi - val + ax);
    if (Number.isFinite(row.lo)) push(row.vars, g.map((c) => -c), -(row.lo - val + ax));
  }
  for (let v = 2; v < x.length; v += 3) {
    push([v], [1], phiMax);
    push([v], [-1], phiMax);
  }
  const lam = lambda.v && lambda.v.length === ineq.length ? lambda.v : new Float64Array(ineq.length);
  const y = new Float64Array(x.length);
  for (let k = 0; k < ineq.length; k++) {
    const c = ineq[k]!;
    if (lam[k] === 0) continue;
    for (let i = 0; i < c.vars.length; i++) y[c.vars[i]!]! -= winv[c.vars[i]!]! * c.a[i]! * lam[k]!;
  }
  for (let sweep = 0; sweep < PLACEMENT_ALIGN_MAX_SWEEPS; sweep++) {
    let change = 0;
    for (let k = 0; k < ineq.length; k++) {
      const c = ineq[k]!;
      if (c.q < 1e-14) continue;
      let s = -c.rhs;
      for (let i = 0; i < c.vars.length; i++) s += c.a[i]! * y[c.vars[i]!]!;
      const next = Math.max(0, lam[k]! + s / c.q);
      const delta = next - lam[k]!;
      if (delta === 0) continue;
      lam[k] = next;
      for (let i = 0; i < c.vars.length; i++) y[c.vars[i]!]! -= winv[c.vars[i]!]! * c.a[i]! * delta;
      change = Math.max(change, Math.abs(delta) * Math.sqrt(c.q));
    }
    if (change < 1e-10) break;
  }
  lambda.v = lam;
  for (let v = 0; v < y.length; v++) {
    const limit = v % 3 === 2 ? phiMax : MAX_TRANSLATION;
    y[v] = Math.max(-limit, Math.min(limit, y[v]!));
  }
  return y;
}

function solve(rows: readonly Row[], n: number, winv: Float64Array, phiMax: number): Float64Array {
  let x: Float64Array = new Float64Array(3 * n);
  if (rows.length === 0) return x;
  const lambda: { v: Float64Array | null } = { v: null };
  for (let it = 0; it < PLACEMENT_ALIGN_MAX_LINEARISATIONS; it++) {
    const y = solveStep(rows, x, winv, phiMax, lambda);
    let step = 0;
    for (let v = 0; v < y.length; v++) step = Math.max(step, Math.abs(y[v]! - x[v]!) * (v % 3 === 2 ? 3 : 1));
    x = y;
    if (step < 1e-7) break;
  }
  return x;
}

/** The groups whose rows are off their bounds by more than their tolerance at `x`. */
function violatedGroups(rows: readonly Row[], x: Float64Array): Set<string> {
  const out = new Set<string>();
  for (const row of rows) {
    const v = row.fn(x);
    if (Math.max(row.lo - v, v - row.hi, 0) > row.tol) out.add(row.group);
  }
  return out;
}

interface Group {
  key: string;
  /** The evidence behind the constraint (metres); the smallest violated group is given up first. */
  weight: number;
  rows: Row[];
}

/** Builds the rows of the pairs and doors, solves, gives up conflicting groups until the rest hold. Returns the unknowns. */
function solveRooms(pairs: readonly Pair[], doors: readonly DoorLink[], n: number, phiMax: number): Float64Array {
  if (n === 0) return new Float64Array(0);
  const winv = new Float64Array(3 * n);
  for (let i = 0; i < n; i++) {
    winv[3 * i] = 1;
    winv[3 * i + 1] = 1;
    winv[3 * i + 2] = 1 / ROTATION_WEIGHT;
  }
  const varsOf = (a: Room, b: Room) => [...(a.v >= 0 ? [a.v, a.v + 1, a.v + 2] : []), ...(b.v >= 0 ? [b.v, b.v + 1, b.v + 2] : [])];
  const groups: Group[] = [];
  for (const p of pairs) {
    const vars = varsOf(p.a, p.b);
    if (vars.length === 0 || p.kind === 'nested') continue; // both fixed: nothing to solve (a residual if outside the band)
    const dAt = (u: number) => (x: Float64Array) => pairDistance(p, u, poseUnder(p.a, x), poseUnder(p.b, x));
    const dLo = dAt(p.lo), dHi = dAt(p.hi);
    const rows: Row[] = [
      { group: p.key, vars, fn: dLo, lo: PLACEMENT_ALIGN_BAND_MIN, hi: p.kind === 'band' ? PLACEMENT_ALIGN_BAND_MAX : Infinity, tol: TOL_WALL },
      { group: p.key, vars, fn: dHi, lo: PLACEMENT_ALIGN_BAND_MIN, hi: p.kind === 'band' ? PLACEMENT_ALIGN_BAND_MAX : Infinity, tol: TOL_WALL },
    ];
    if (p.kind === 'band') rows.push({ group: p.key, vars, fn: (x) => dLo(x) - dHi(x), lo: -PLACEMENT_ALIGN_VARY_MAX, hi: PLACEMENT_ALIGN_VARY_MAX, tol: TOL_WALL });
    groups.push({ key: p.key, weight: p.overlap, rows });
  }
  for (const d of doors) {
    const vars = varsOf(d.a, d.b);
    if (vars.length === 0) continue;
    const fn = (x: Float64Array) => doorAlong(d, poseUnder(d.a, x), poseUnder(d.b, x));
    groups.push({ key: d.key, weight: 1, rows: [{ group: d.key, vars, fn, lo: -DOOR_BOUND, hi: DOOR_BOUND, tol: TOL_DOOR }] });
  }
  let active = groups;
  for (;;) {
    const rows = active.flatMap((g) => g.rows);
    const x = solve(rows, n, winv, phiMax);
    const violated = violatedGroups(rows, x);
    if (violated.size === 0) return x;
    const victim = active.filter((g) => violated.has(g.key)).sort((p, q) => p.weight - q.weight || byId(p.key, q.key))[0]!;
    active = active.filter((g) => g !== victim);
    if (active.length === 0) return new Float64Array(3 * n);
  }
}

// ───────────────────────── stats and stairs ─────────────────────────

function roomOverlaps(input: PlacementAlignInput, levelIds: ReadonlySet<string>): string[] {
  const rooms = roomsOf(input, levelIds);
  const homes = rooms.map((r) => {
    const poly = homePolygon(r, r.pose0);
    return { poly, box: boxOf(poly) };
  });
  const out: string[] = [];
  for (let i = 0; i < rooms.length; i++) {
    for (let j = i + 1; j < rooms.length; j++) {
      const a = rooms[i]!, b = rooms[j]!;
      if (a.levelId !== b.levelId || !boxesNear(homes[i]!.box, homes[j]!.box, 0)) continue;
      const smaller = Math.min(a.area, b.area);
      if (smaller > 0 && polygonIntersectionArea(homes[i]!.poly, homes[j]!.poly) > OVERLAP_SHARE * smaller) out.push(`${a.id}|${b.id}`);
    }
  }
  return out;
}

function statsOf(input: PlacementAlignInput, levelIds: ReadonlySet<string>): PlacementAlignStats {
  const level = new Map(input.spaces.map((s) => [s.id, s.levelId]));
  const solved = (a: string, b: string) => level.get(a) === level.get(b) && levelIds.has(level.get(a) ?? '');
  const sw = sharedWalls(input);
  return {
    crossings: sw.notes.filter((n) => n.kind === 'CROSSING' && solved(n.a.spaceId, n.b.spaceId)).length,
    flagged: sw.bodies.filter((b) => b.placementFlag && solved(b.a.spaceId, b.b.spaceId)).length,
    overlaps: roomOverlaps(input, levelIds).length,
  };
}

function stairHitsOf(input: PlacementAlignInput): Map<string, StairOverlapHit> {
  const entries: StairOverlapEntry[] = [];
  for (const c of input.connections) {
    if (c.kind !== 'STAIR') continue;
    const e = stairOverlapEntry(input, c);
    if (e) entries.push(e);
  }
  return stairOverlaps(entries);
}

/** The lower rooms of stairs that `trial` (laid over `working`) would make overlap another stair, or invalidate. */
function badStairRooms(working: PlacementAlignInput, trial: PlacementDraft, before: ReadonlyMap<string, StairOverlapHit>): PlacementAlignBlocked[] {
  const lowerOf = new Map<string, string>();
  for (const c of working.connections) if (c.kind === 'STAIR') lowerOf.set(c.id, c.spaceAId);
  if (lowerOf.size === 0) return [];
  const { rewrites, invalid } = placementStairRewrites(working.spaces, trial, working.connections);
  const rewritten = new Set(rewrites.map((r) => r.connectionId));
  const out = new Map<string, PlacementAlignBlocked>();
  for (const id of invalid) out.set(lowerOf.get(id)!, { spaceId: lowerOf.get(id)!, connectionId: id });
  if (rewritten.size > 0) {
    const after = stairHitsOf(applyPlacementDraft(working, trial));
    for (const [id, hit] of [...after.entries()].sort((p, q) => byId(p[0], q[0]))) {
      const prior = before.get(id);
      if (prior && prior.otherId === hit.otherId && hit.area <= prior.area + 1e-6) continue; // as it was
      for (const sid of [id, hit.otherId]) {
        const lower = lowerOf.get(sid);
        if (lower !== undefined && rewritten.has(sid) && !out.has(lower)) out.set(lower, { spaceId: lower, connectionId: sid });
      }
    }
  }
  return [...out.values()].sort((p, q) => byId(p.spaceId, q.spaceId));
}

// ───────────────────────── the proposal ─────────────────────────

/**
 * Proposes a draft that brings the shared walls of neighbouring rooms into the band with the least movement. `draft` is what the
 * user already has: it is laid over `input` first and its rooms stay where they are. See the module comment for the rules.
 */
export function proposeAlignment(input: PlacementAlignInput, draft: PlacementDraft = {}, options: PlacementAlignOptions = {}): PlacementAlignResult {
  const working = applyPlacementDraft(input, draft);
  const levelFilter = options.levelIds ? new Set(options.levelIds) : null;
  const levelIds = new Set(working.levels.filter((l) => !levelFilter || levelFilter.has(l.id)).map((l) => l.id));
  const phiMax = Math.max(0, options.maxRotationDeg ?? PLACEMENT_ALIGN_MAX_ROTATION_DEG) * DEG;
  const before = statsOf(working, levelIds);

  const rooms = roomsOf(working, levelIds);
  const byRoom = new Map(rooms.map((r) => [r.id, r]));
  const levels = [...new Set(rooms.map((r) => r.levelId))].sort(byId);
  const pairs = levels.flatMap((l) => findPairs(rooms.filter((r) => r.levelId === l))).sort((p, q) => byId(p.key, q.key));
  const doors = matchedDoors(working.connections, byRoom);

  const pinned = new Set(options.pinned ?? []);
  const userMoved = new Set(Object.keys(draft));
  const stairsBefore = working.connections.some((c) => c.kind === 'STAIR') ? stairHitsOf(working) : new Map<string, StairOverlapHit>();
  const blocked = new Map<string, PlacementAlignBlocked>();
  let kept = new Map<string, PlacementPose>();
  // Each round holds back at least one more lower space of a stair connection (a finite set), so the loop ends.
  for (;;) {
    // Fixed rooms; on a level where the user pinned or moved nobody, the largest room is the anchor.
    const userLevels = new Set(rooms.filter((r) => pinned.has(r.id) || userMoved.has(r.id)).map((r) => r.levelId));
    const anchor = new Map<string, Room>();
    for (const r of rooms) {
      if (userLevels.has(r.levelId)) continue;
      const cur = anchor.get(r.levelId);
      if (!cur || r.area > cur.area + 1e-9) anchor.set(r.levelId, r);
    }
    let n = 0;
    for (const r of rooms) {
      r.fixed = pinned.has(r.id) || userMoved.has(r.id) || blocked.has(r.id) || r.space.captureManaged === false || anchor.get(r.levelId) === r;
      r.v = r.fixed ? -1 : 3 * n++;
    }
    const x = solveRooms(pairs, doors, n, phiMax);
    kept = new Map();
    for (const r of rooms) {
      if (r.v < 0) continue;
      const pose = poseUnder(r, x);
      const shift = placementShift(r.pose0, pose, r.pivot);
      if (Math.hypot(shift.dx, shift.dz) < PLACEMENT_ALIGN_MIN_MOVE && Math.abs(shift.rotationDeg) < PLACEMENT_ALIGN_MIN_TURN_DEG) continue;
      kept.set(r.id, pose);
    }
    // Stairs ride their lower room: what would make stairs overlap, or invalidate a stair, is not offered.
    const trial: Record<string, PlacementPose> = { ...draft };
    for (const [id, pose] of kept) trial[id] = pose;
    const bad = badStairRooms(working, trial, stairsBefore).filter((b) => !blocked.has(b.spaceId));
    if (bad.length === 0) break;
    for (const b of bad) blocked.set(b.spaceId, b);
  }

  const proposal: Record<string, PlacementPose> = { ...draft };
  const moves: PlacementAlignMove[] = [];
  for (const r of rooms) {
    const pose = kept.get(r.id);
    if (!pose) continue;
    proposal[r.id] = pose;
    const shift = placementShift(r.pose0, pose, r.pivot);
    moves.push({ spaceId: r.id, dx: shift.dx, dz: shift.dz, dRotationDeg: shift.rotationDeg });
  }
  const proposed = moves.length > 0 ? applyPlacementDraft(input, proposal) : working;
  const finalPose = (r: Room) => kept.get(r.id) ?? r.pose0;

  // Residuals, measured at the poses the proposal gives.
  const residual: PlacementAlignResidual[] = [];
  const nestedSpaces = new Set<string>();
  for (const p of pairs) {
    const pa = finalPose(p.a), pb = finalPose(p.b);
    const dLo = pairDistance(p, p.lo, pa, pb), dHi = pairDistance(p, p.hi, pa, pb);
    const d = (dLo + dHi) / 2;
    const item = (reason: PlacementAlignResidualReason): PlacementAlignResidual => ({ pairKey: p.key, spaceIds: [p.a.id, p.b.id], wallIndexes: [p.wa, p.wb], d, reason });
    if (p.kind === 'nested') {
      residual.push(item('NESTED'));
      nestedSpaces.add(`${p.a.id}|${p.b.id}`);
    } else if (p.kind === 'thick') residual.push(item('THICK'));
    else if (Math.min(dLo, dHi) < SHARED_D_FLAG_MAX - 1e-6 || Math.max(dLo, dHi) > SHARED_D_MAX + 1e-6 || Math.abs(dLo - dHi) > SHARED_D_VARY_MAX + 1e-6) residual.push(item('UNSOLVABLE'));
  }
  for (const key of roomOverlaps(proposed, levelIds)) {
    if (nestedSpaces.has(key)) continue;
    const [a, b] = key.split('|') as [string, string];
    residual.push({ pairKey: key, spaceIds: [a, b], wallIndexes: null, d: null, reason: 'NESTED' });
  }
  for (const door of doors) {
    const along = doorAlong(door, finalPose(door.a), finalPose(door.b));
    if (Math.abs(along) > PLACEMENT_DOOR_MATCH + 1e-6) residual.push({ pairKey: door.key, spaceIds: [door.a.id, door.b.id], wallIndexes: null, d: along, reason: 'DOOR_OFFSET' });
  }
  residual.sort((p, q) => byId(p.pairKey, q.pairKey) || byId(p.reason, q.reason));

  return {
    draft: moves.length > 0 ? proposal : { ...draft },
    moves,
    fixedSpaceIds: rooms.filter((r) => r.fixed).map((r) => r.id),
    before,
    after: moves.length > 0 ? statsOf(proposed, levelIds) : before,
    residual,
    blocked: [...blocked.values()].sort((p, q) => byId(p.spaceId, q.spaceId)),
  };
}
