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
 *   the room), |phi| <= `PLACEMENT_ALIGN_MAX_ROTATION_DEG`. Only three kinds of room have no unknowns (hard-fixed): the rooms in
 *   `options.pinned`, rooms held back for a stair, and, on a level where nobody is pinned, the room with the largest floor area
 *   (the anchor). Everything else may move, including the rooms already in the draft (moved by hand or proposed earlier) and the
 *   rooms with `captureManaged === false` (placed by hand earlier): those carry a heavy movement weight
 *   (`PLACEMENT_ALIGN_HAND_WEIGHT` times the normal cost), so the solver prefers to move the others but still moves them when the
 *   walls need it. Pressing again after a manual tweak therefore solves around the tweak instead of ignoring it.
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
 *   constraint rows): at most `sweepsFor(rooms)` sweeps per linearisation, a few linearisations. No dependency.
 * - Cost: the free rooms are split into connected components (rooms linked by a wall pair or a door, hard-fixed rooms cut the
 *   graph) and each component is solved on its own, in order of its smallest room id. Giving up a conflicting group re-solves the
 *   component warm (same multipliers, same linearisation point); at most `PLACEMENT_ALIGN_MAX_DROPS` groups are given up one at a
 *   time, after that every violated group of the round is given up at once and the next solve is accepted as it is.
 * - Conflicts: when the constraints of a component cannot all hold (fixed rooms, rotation limit, a notch) the least evidenced
 *   violated group (a door counts 1 m, a wall its overlap) is given up and the rest solved again. A wall pair given up is
 *   classified by solving it alone: still violated alone = the movement limit (translation clamp `MAX_TRANSLATION` or the rotation
 *   limit) is the reason (`LIMIT`); satisfied alone = it conflicts with other constraints or the room shapes (`UNSOLVABLE`). A pair
 *   outside the band whose two rooms are both hard-fixed is `BOTH_FIXED`. A pair outside the band that was never given up (the
 *   bulk round after the drop budget) is `UNSOLVABLE` unless it was classified `LIMIT` the same way.
 * - Stairs ride their LOWER space (`applyPlacementDraft`). A proposal that makes a stair overlap another stair, or whose re-based
 *   params would be invalid, is not offered for that room: it stays put (hard-fixed from then on), is listed in `blocked`, and the
 *   rest is solved again (only the components that held that room).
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
/** A room already in the draft, or placed by hand earlier, costs this many times more to move than a free one. */
export const PLACEMENT_ALIGN_HAND_WEIGHT = 25;
/** Conflicting groups given up one at a time per component; then all the violated ones at once. */
export const PLACEMENT_ALIGN_MAX_DROPS = 40;
/** Inequality visits (sweeps x inequalities) one component may spend in the main solve before it gives up all violated groups at once. */
export const PLACEMENT_ALIGN_WORK_BUDGET = 30_000_000;
/** A proposed move over this many metres at the centroid, or this many degrees, is marked "check it" by the clients. */
export const ALIGN_BIG_MOVE_M = 0.15;
export const ALIGN_BIG_TURN_DEG = 1;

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
  /** false = the room was placed by hand earlier: it moves only at `PLACEMENT_ALIGN_HAND_WEIGHT` times the cost. Absent = true. */
  captureManaged?: boolean;
}

export interface PlacementAlignInput {
  levels: readonly HomePlanLevel[];
  spaces: readonly PlacementAlignSpace[];
  connections: readonly HomePlanConnection[];
}

export interface PlacementAlignOptions {
  /** Spaces the user pinned: the only rooms (besides the anchor of a level with no pinned room) that never move. */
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

export type PlacementAlignResidualReason = 'NESTED' | 'THICK' | 'UNSOLVABLE' | 'BOTH_FIXED' | 'LIMIT' | 'DOOR_OFFSET';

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
   * 30 cm (thick wall, shaft, void), not touched. UNSOLVABLE: a pair that could be brought into the band on its own but not
   * together with the other constraints (a notch, the room shape). BOTH_FIXED: both rooms are hard-fixed (pinned, the anchor, held
   * back for a stair), so nothing can move. LIMIT: the shift (over 1.5 m) or the turn (over the limit) it needs is out of range.
   * DOOR_OFFSET: two doors that were lined up (within 2 cm) and no longer are.
   */
  reason: PlacementAlignResidualReason;
}

export interface PlacementAlignBlocked {
  spaceId: string;
  /** The stair connection that would overlap another stair (or whose re-based params would be invalid) if this room moved. */
  connectionId: string;
}

export interface PlacementAlignResult {
  /** The user's draft plus the proposed poses (only rooms that move); give it to `applyPlacementDraft`. Equal to the (finite part of the) input draft when nothing moves. */
  draft: PlacementDraft;
  /** The rooms the proposal moves, sorted by space id. */
  moves: PlacementAlignMove[];
  /** Rooms that had no unknowns (pinned, held back for a stair, the anchor of a level with no pinned room), sorted. */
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
  /** Hard-fixed: no unknowns. */
  fixed: boolean;
  /** In the draft or placed by hand earlier: movable, at `PLACEMENT_ALIGN_HAND_WEIGHT` times the cost. */
  hand: boolean;
  /** First unknown of the room inside its component (3: tx, tz, phi); -1 for a fixed room. Set when the component is solved. */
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
  return { id: space.id, space, levelId: space.levelId, local: ccw, walls, pose0, c0: placementToHome(pose0, pivot), pivot, area: polygonArea(ccw), fixed: false, hand: false, v: -1 };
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

/** A slot that takes part in no sweep (an inactive row, an unbounded side): keeps the multipliers aligned between solves. */
const STUB: Inequality = { vars: [], a: [], rhs: 0, q: 0 };

/** Sweeps per linearisation for a component of `rooms` rooms: long chains of rooms need more sweeps to carry a correction along. */
const sweepsFor = (rooms: number) => Math.min(PLACEMENT_ALIGN_MAX_SWEEPS * 6, PLACEMENT_ALIGN_MAX_SWEEPS + 8 * rooms);

interface Warm {
  /** The linearisation point the next solve starts from. */
  x: Float64Array;
  /** The multipliers of the inequalities, slot per row side and per rotation limit (stable between solves). */
  lambda: Float64Array | null;
  /** Inequality visits the component may still spend on sweeps (`PLACEMENT_ALIGN_WORK_BUDGET`); sweeps stop when it is used up. */
  work: { left: number };
}

/**
 * Minimises sum(y^2 / winv) / 2 over the stacked unknowns y (the TOTAL movement) subject to the active rows linearised at `x` and the
 * rotation limits, by dual coordinate ascent. `warm.lambda` carries over (same rows, same slots) as a warm start.
 */
function solveStep(rows: readonly Row[], active: ReadonlySet<string>, x: Float64Array, winv: Float64Array, phiMax: number, sweeps: number, warm: Warm): Float64Array {
  const ineq: Inequality[] = [];
  const used = new Set<number>();
  const push = (vars: number[], a: number[], rhs: number) => {
    let q = 0;
    for (let i = 0; i < vars.length; i++) q += a[i]! * a[i]! * winv[vars[i]!]!;
    ineq.push({ vars, a, rhs, q });
  };
  for (const row of rows) {
    if (!active.has(row.group)) {
      ineq.push(STUB, STUB);
      continue;
    }
    for (const v of row.vars) used.add(v);
    const g = gradientOf(row.fn, row.vars, x);
    const val = row.fn(x);
    let ax = 0;
    for (let i = 0; i < g.length; i++) ax += g[i]! * x[row.vars[i]!]!;
    if (Number.isFinite(row.hi)) push(row.vars, g, row.hi - val + ax);
    else ineq.push(STUB);
    if (Number.isFinite(row.lo)) push(row.vars, g.map((c) => -c), -(row.lo - val + ax));
    else ineq.push(STUB);
  }
  for (let v = 2; v < x.length; v += 3) {
    if (used.has(v)) {
      push([v], [1], phiMax);
      push([v], [-1], phiMax);
    } else ineq.push(STUB, STUB);
  }
  const lam = warm.lambda && warm.lambda.length === ineq.length ? warm.lambda : new Float64Array(ineq.length);
  const y = new Float64Array(x.length);
  for (let k = 0; k < ineq.length; k++) {
    const c = ineq[k]!;
    if (lam[k] === 0) continue;
    for (let i = 0; i < c.vars.length; i++) y[c.vars[i]!]! -= winv[c.vars[i]!]! * c.a[i]! * lam[k]!;
  }
  for (let sweep = 0; sweep < sweeps && warm.work.left > 0; sweep++) {
    warm.work.left -= ineq.length;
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
  warm.lambda = lam;
  for (let v = 0; v < y.length; v++) {
    const limit = v % 3 === 2 ? phiMax : MAX_TRANSLATION;
    y[v] = Math.max(-limit, Math.min(limit, y[v]!));
  }
  return y;
}

/** Re-linearises a few times from `warm.x`; leaves the result in `warm.x`. */
function solveActive(rows: readonly Row[], active: ReadonlySet<string>, winv: Float64Array, phiMax: number, sweeps: number, warm: Warm): Float64Array {
  let x = warm.x;
  for (let it = 0; it < PLACEMENT_ALIGN_MAX_LINEARISATIONS; it++) {
    const y = solveStep(rows, active, x, winv, phiMax, sweeps, warm);
    let step = 0;
    for (let v = 0; v < y.length; v++) step = Math.max(step, Math.abs(y[v]! - x[v]!) * (v % 3 === 2 ? 3 : 1));
    x = y;
    if (step < 1e-7) break;
  }
  warm.x = x;
  return x;
}

/** The active groups whose rows are off their bounds by more than their tolerance at `x`. */
function violatedGroups(rows: readonly Row[], active: ReadonlySet<string>, x: Float64Array): Set<string> {
  const out = new Set<string>();
  for (const row of rows) {
    if (!active.has(row.group)) continue;
    const v = row.fn(x);
    if (Math.max(row.lo - v, v - row.hi, 0) > row.tol) out.add(row.group);
  }
  return out;
}

interface Group {
  key: string;
  /** The evidence behind the constraint (metres); the smallest violated group is given up first. */
  weight: number;
  /** A wall pair (classified when it is given up) or a door. */
  wall: boolean;
  rows: Row[];
}

/** A pair or a door before it has unknowns: `rows` builds its constraint rows over the unknowns `vars` of its free rooms. */
interface Spec {
  key: string;
  weight: number;
  wall: boolean;
  a: Room;
  b: Room;
  rows: (vars: number[]) => Row[];
}

type GivenUp = 'LIMIT' | 'UNSOLVABLE';

interface ComponentResult {
  /** The pose of each free room of the component. */
  poses: Map<string, PlacementPose>;
  /** Wall pairs given up, with the reason. */
  givenUp: Map<string, GivenUp>;
}

function specsOf(pairs: readonly Pair[], doors: readonly DoorLink[]): Spec[] {
  const out: Spec[] = [];
  for (const p of pairs) {
    if (p.kind === 'nested') continue; // not constrained (a residual)
    out.push({
      key: p.key, weight: p.overlap, wall: true, a: p.a, b: p.b,
      rows: (vars) => {
        const dAt = (u: number) => (x: Float64Array) => pairDistance(p, u, poseUnder(p.a, x), poseUnder(p.b, x));
        const dLo = dAt(p.lo), dHi = dAt(p.hi);
        const hi = p.kind === 'band' ? PLACEMENT_ALIGN_BAND_MAX : Infinity;
        const rows: Row[] = [
          { group: p.key, vars, fn: dLo, lo: PLACEMENT_ALIGN_BAND_MIN, hi, tol: TOL_WALL },
          { group: p.key, vars, fn: dHi, lo: PLACEMENT_ALIGN_BAND_MIN, hi, tol: TOL_WALL },
        ];
        if (p.kind === 'band') rows.push({ group: p.key, vars, fn: (x) => dLo(x) - dHi(x), lo: -PLACEMENT_ALIGN_VARY_MAX, hi: PLACEMENT_ALIGN_VARY_MAX, tol: TOL_WALL });
        return rows;
      },
    });
  }
  for (const d of doors) {
    out.push({
      key: d.key, weight: 1, wall: false, a: d.a, b: d.b,
      rows: (vars) => [{ group: d.key, vars, fn: (x) => doorAlong(d, poseUnder(d.a, x), poseUnder(d.b, x)), lo: -DOOR_BOUND, hi: DOOR_BOUND, tol: TOL_DOOR }],
    });
  }
  return out;
}

/**
 * Solves one connected component of free rooms (`rooms`, id-sorted; gets its unknowns numbered here) under its pairs and doors,
 * giving up conflicting groups until the rest hold (see the module comment). Returns the poses and why pairs were given up.
 */
function solveComponent(rooms: readonly Room[], specs: readonly Spec[], phiMax: number): ComponentResult {
  rooms.forEach((r, i) => { r.v = 3 * i; });
  const n = rooms.length;
  const winv = new Float64Array(3 * n);
  rooms.forEach((r, i) => {
    const w = r.hand ? 1 / PLACEMENT_ALIGN_HAND_WEIGHT : 1;
    winv[3 * i] = w;
    winv[3 * i + 1] = w;
    winv[3 * i + 2] = w / ROTATION_WEIGHT;
  });
  const varsOf = (a: Room, b: Room) => [...(a.v >= 0 ? [a.v, a.v + 1, a.v + 2] : []), ...(b.v >= 0 ? [b.v, b.v + 1, b.v + 2] : [])];
  const groups: Group[] = [];
  for (const s of specs) {
    const vars = varsOf(s.a, s.b);
    if (vars.length > 0) groups.push({ key: s.key, weight: s.weight, wall: s.wall, rows: s.rows(vars) });
  }
  const rows = groups.flatMap((g) => g.rows);
  const sweeps = sweepsFor(n);
  const active = new Set(groups.map((g) => g.key));
  const givenUp = new Map<string, GivenUp>();
  const warm: Warm = { x: new Float64Array(3 * n), lambda: null, work: { left: PLACEMENT_ALIGN_WORK_BUDGET } };

  // Alone: still violated = the movement limits are the reason; satisfied = a conflict with the other constraints.
  const classify = (g: Group): GivenUp => {
    const alone = new Set([g.key]);
    const x = solveActive(g.rows, alone, winv, phiMax, sweeps, { x: new Float64Array(3 * n), lambda: null, work: { left: PLACEMENT_ALIGN_WORK_BUDGET } });
    return violatedGroups(g.rows, alone, x).size > 0 ? 'LIMIT' : 'UNSOLVABLE';
  };

  let x = solveActive(rows, active, winv, phiMax, sweeps, warm);
  let drops = 0;
  for (;;) {
    const violated = violatedGroups(rows, active, x);
    if (violated.size === 0) break;
    const bulk = drops >= PLACEMENT_ALIGN_MAX_DROPS || warm.work.left <= 0;
    const candidates = groups.filter((g) => violated.has(g.key)).sort((p, q) => p.weight - q.weight || byId(p.key, q.key));
    const victims = bulk ? candidates : candidates.slice(0, 1);
    for (const g of victims) {
      active.delete(g.key);
      if (g.wall) givenUp.set(g.key, classify(g));
    }
    drops += victims.length;
    if (warm.lambda) {
      // The slots of the given-up rows stay (stubs from now on); their multipliers must not linger.
      rows.forEach((row, i) => { if (!active.has(row.group)) { warm.lambda![2 * i] = 0; warm.lambda![2 * i + 1] = 0; } });
    }
    x = solveActive(rows, active, winv, phiMax, sweeps, warm);
    if (bulk) break; // accepted as it is: what is still off shows as a residual
  }
  const poses = new Map<string, PlacementPose>();
  for (const r of rooms) poses.set(r.id, poseUnder(r, x));
  return { poses, givenUp };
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

const finitePose = (p: PlacementPose | undefined): p is PlacementPose => !!p && Number.isFinite(p.x) && Number.isFinite(p.z) && Number.isFinite(p.rotationY);

/** Connected components of the free rooms: rooms linked by a pair or a door with two free ends. Id-ordered by their smallest room. */
function componentsOf(rooms: readonly Room[], specs: readonly Spec[]): { rooms: Room[]; specs: Spec[] }[] {
  const free = rooms.filter((r) => !r.fixed);
  const index = new Map(free.map((r, i) => [r.id, i]));
  const parent = free.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  for (const s of specs) {
    const ia = index.get(s.a.id), ib = index.get(s.b.id);
    if (ia === undefined || ib === undefined) continue;
    const ra = find(ia), rb = find(ib);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb); // the smaller index (the smaller id) stays the root
  }
  const byRoot = new Map<number, { rooms: Room[]; specs: Spec[] }>();
  free.forEach((r, i) => {
    const root = find(i);
    let c = byRoot.get(root);
    if (!c) byRoot.set(root, (c = { rooms: [], specs: [] }));
    c.rooms.push(r);
  });
  for (const s of specs) {
    const i = index.get(s.a.id) ?? index.get(s.b.id);
    if (i !== undefined) byRoot.get(find(i))!.specs.push(s);
  }
  return [...byRoot.values()].filter((c) => c.specs.length > 0);
}

/**
 * Proposes a draft that brings the shared walls of neighbouring rooms into the band with the least movement. `draft` is what the
 * user already has: it is laid over `input` first; its rooms are movable at a heavy cost, pinned rooms are not (see the module
 * comment for the rules). Draft entries with a non-finite number are dropped.
 */
export function proposeAlignment(input: PlacementAlignInput, rawDraft: PlacementDraft = {}, options: PlacementAlignOptions = {}): PlacementAlignResult {
  const draft: Record<string, PlacementPose> = {};
  for (const [id, pose] of Object.entries(rawDraft)) if (finitePose(pose)) draft[id] = pose;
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
  const specs = specsOf(pairs, doors);

  const pinned = new Set(options.pinned ?? []);
  for (const r of rooms) r.hand = r.id in draft || r.space.captureManaged === false;
  // A level where nobody is pinned is anchored by its largest room.
  const pinnedLevels = new Set(rooms.filter((r) => pinned.has(r.id)).map((r) => r.levelId));
  const anchor = new Map<string, Room>();
  for (const r of rooms) {
    if (pinnedLevels.has(r.levelId)) continue;
    const cur = anchor.get(r.levelId);
    if (!cur || r.area > cur.area + 1e-9) anchor.set(r.levelId, r);
  }
  const stairsBefore = working.connections.some((c) => c.kind === 'STAIR') ? stairHitsOf(working) : new Map<string, StairOverlapHit>();
  const blocked = new Map<string, PlacementAlignBlocked>();
  const solved = new Map<string, ComponentResult>(); // by the ids of a component: a stair round re-solves only what changed
  let kept = new Map<string, PlacementPose>();
  let givenUp: Map<string, GivenUp>;
  // Each round holds back at least one more lower space of a stair connection (a finite set), so the loop ends.
  for (;;) {
    for (const r of rooms) {
      r.fixed = pinned.has(r.id) || blocked.has(r.id) || anchor.get(r.levelId) === r;
      r.v = -1;
    }
    kept = new Map();
    givenUp = new Map();
    for (const c of componentsOf(rooms, specs)) {
      const key = c.rooms.map((r) => r.id).join('|');
      let result = solved.get(key);
      if (!result) solved.set(key, (result = solveComponent(c.rooms, c.specs, phiMax)));
      for (const [id, why] of result.givenUp) givenUp.set(id, why);
      for (const r of c.rooms) {
        const pose = result.poses.get(r.id)!;
        const shift = placementShift(r.pose0, pose, r.pivot);
        if (Math.hypot(shift.dx, shift.dz) < PLACEMENT_ALIGN_MIN_MOVE && Math.abs(shift.rotationDeg) < PLACEMENT_ALIGN_MIN_TURN_DEG) continue;
        kept.set(r.id, pose);
      }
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
    else if (Math.min(dLo, dHi) < SHARED_D_FLAG_MAX - 1e-6 || Math.max(dLo, dHi) > SHARED_D_MAX + 1e-6 || Math.abs(dLo - dHi) > SHARED_D_VARY_MAX + 1e-6) {
      residual.push(item(p.a.fixed && p.b.fixed ? 'BOTH_FIXED' : (givenUp.get(p.key) ?? 'UNSOLVABLE')));
    }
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
