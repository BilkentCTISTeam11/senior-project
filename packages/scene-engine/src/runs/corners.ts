/**
 * CV3-03 §5.3 — corners between runs of one kind on two room walls that share a vertex: linked (`corners`) and implicit
 * (unlinked runs that both reach the vertex, resolved as plain butt joints). Every offset is an exact separating-axis
 * sweep on envelope boxes, so it holds at any angle; the closed forms of §5.3 are its test oracle at ok angles.
 */
import type { RoomDocument, Vec2 } from '@keyif/scene-schema';
import { wallsOf, type WallSegment } from '../polygon';
import { BLIND_PART_W } from '../carcass/constants';
import { BLIND_PULL_MIN, CORNER_ANGLE_TOL, IMPLICIT_CORNER_REACH, RUN_EPS, SWEEP_FAR } from './constants';
import { alongInterval, fixedSideOf } from './frame';
import { sweepClear } from './sweep';
import type { CornerResolution, CornerStatus, CornerType, RunLayout, RunMember, RunSide } from './types';

const CORNER_FAMILY = new Set(['BASE_CORNER_L', 'BASE_CORNER_BLIND', 'WALL_CORNER', 'STORAGE_CORNER']);

export const isCornerModule = (m: Pick<RunMember, 'moduleType'>): boolean => m.moduleType !== null && CORNER_FAMILY.has(m.moduleType);
/** An L corner module: the kitchen ones and (CV3-09 §4.6) the storage corner, all at the run's start with leg B along the corner wall. */
export const isLCorner = (m: Pick<RunMember, 'moduleType'>): boolean =>
  m.moduleType === 'BASE_CORNER_L' || m.moduleType === 'WALL_CORNER' || m.moduleType === 'STORAGE_CORNER';
/** A blind corner's blind side (`blindSide`, default `L` as in the carcass options). */
export const blindSideOf = (m: Pick<RunMember, 'item'>): 'L' | 'R' => (m.item.config?.options?.blindSide === 'R' ? 'R' : 'L');
/** The wall end a corner or blind module's corner is on: L and WALL_CORNER at the local −X end (the wall start). */
export const cornerSideOf = (m: Pick<RunMember, 'moduleType' | 'item'>): RunSide | null =>
  isLCorner(m) ? 'start' : m.moduleType === 'BASE_CORNER_BLIND' ? (blindSideOf(m) === 'L' ? 'start' : 'end') : null;

/** The member nearest a wall end of a framed run and its distance from that end (null without members). */
export function endMember(layout: RunLayout, side: RunSide): { member: RunMember; distance: number } | null {
  const frame = layout.frame;
  if (!frame) return null;
  let best: { member: RunMember; distance: number } | null = null;
  for (const member of layout.members) {
    const [a0, a1] = alongInterval(frame, member.t0, member.t1);
    const distance = side === 'start' ? a0 : frame.wallLength - a1;
    if (!best || distance < best.distance) best = { member, distance };
  }
  return best;
}

const add = (p: Vec2, u: Vec2, s: number, n: Vec2, d: number): Vec2 => [p[0] + u[0] * s + n[0] * d, p[1] + u[1] * s + n[1] * d];
/** A box from a vertex: `s0..s1` along `u`, `d0..d1` along `n`. */
const box = (v: Vec2, u: Vec2, n: Vec2, s0: number, s1: number, d0: number, d1: number): Vec2[] => [
  add(v, u, s0, n, d0), add(v, u, s1, n, d0), add(v, u, s1, n, d1), add(v, u, s0, n, d1),
];

interface Pair { P: RunLayout; Q: RunLayout; vertex: number; linked: boolean }

/** Attached, supported runs on room walls: the only ones that take part in corners (I7). */
const cornerCapable = (l: RunLayout) => l.frame !== null && l.frame.roomWallIndex !== null;

/**
 * Every linked, implicit and broken (`not-adjacent`) corner. Also fills each run's `cornerLimits` for the editing
 * operations. Runs on interior faces, detached runs and pairs of different kinds are left to the structural rules.
 */
export function resolveCorners(room: Pick<RoomDocument, 'floorPolygon'>, layouts: ReadonlyMap<string, RunLayout>): CornerResolution[] {
  const polygon = room.floorPolygon;
  const walls = wallsOf(polygon);
  const n = walls.length;
  const out: CornerResolution[] = [];
  const pairs = new Map<string, Pair>();
  const linkedAt = new Set<string>();

  for (const layout of layouts.values()) {
    if (!cornerCapable(layout)) continue;
    const i = layout.frame!.roomWallIndex!;
    for (const side of ['start', 'end'] as const) {
      const partnerId = layout.run.corners?.[side];
      if (partnerId === undefined || partnerId === layout.run.id) continue;
      linkedAt.add(`${layout.run.id}|${side}`);
      const partner = layouts.get(partnerId);
      if (!partner || partner.run.kind !== layout.run.kind || 'structureId' in partner.run.wall) continue;
      if (side === fixedSideOf(layout.run) && layout.run.inset > 0) continue; // CORNER_INVALID (structural)
      const partnerSide = side === 'start' ? 'end' : 'start';
      if (partnerSide === fixedSideOf(partner.run) && partner.run.inset > 0 && partner.run.corners?.[partnerSide] === layout.run.id) continue;
      if (!cornerCapable(partner)) continue;
      const vertex = side === 'start' ? i : (i + 1) % n;
      const expected = side === 'start' ? (i - 1 + n) % n : (i + 1) % n;
      if (partner.frame!.roomWallIndex !== expected) {
        if (side !== fixedSideOf(layout.run))
          out.push(broken(vertex, side === 'start' ? [partnerId, layout.run.id] : [layout.run.id, partnerId], layout.run.id, partnerId));
        continue;
      }
      const [P, Q] = side === 'end' ? [layout, partner] : [partner, layout];
      const key = `${P.run.id}|${Q.run.id}|${vertex}`;
      if (!pairs.has(key)) pairs.set(key, { P, Q, vertex, linked: true });
    }
  }

  // Implicit corners (M3c): unlinked runs of one kind on the two walls of a vertex, both reaching it.
  const byWall = new Map<number, RunLayout[]>();
  for (const layout of layouts.values())
    if (cornerCapable(layout)) byWall.set(layout.frame!.roomWallIndex!, [...(byWall.get(layout.frame!.roomWallIndex!) ?? []), layout]);
  for (let vertex = 0; vertex < n; vertex++) {
    const before = byWall.get((vertex - 1 + n) % n) ?? [];
    const after = byWall.get(vertex) ?? [];
    for (const P of before)
      for (const Q of after) {
        if (P === Q || P.run.kind !== Q.run.kind) continue;
        if (linkedAt.has(`${P.run.id}|end`) || linkedAt.has(`${Q.run.id}|start`)) continue;
        const p = endMember(P, 'end');
        const q = endMember(Q, 'start');
        if (!p || !q || p.distance > IMPLICIT_CORNER_REACH || q.distance > IMPLICIT_CORNER_REACH) continue;
        const key = `${P.run.id}|${Q.run.id}|${vertex}`;
        if (!pairs.has(key)) pairs.set(key, { P, Q, vertex, linked: false });
      }
  }

  for (const pair of pairs.values()) out.push(resolvePair(polygon, walls, pair));
  for (const c of out) if (c.checked) applyLimits(layouts, c);
  return out;
}

/** A linked free end whose partner is no longer on the adjacent wall; `owner` is the run whose entry broke. */
function broken(vertex: number, runs: [string, string], owner: string, joiner: string): CornerResolution {
  return {
    vertex, runs, linked: true, status: 'not-adjacent', angleDeg: 0, owner, joiner, type: 'NONE',
    ownerOffsetMin: 0, joinerReserve: 0, checked: false,
  };
}

function resolvePair(polygon: readonly Vec2[], walls: ReturnType<typeof wallsOf>, { P, Q, vertex, linked }: Pair): CornerResolution {
  const { v, wp, wq, angleDeg, status } = cornerVertex(polygon, vertex, walls);
  const base: CornerResolution = {
    vertex, runs: [P.run.id, Q.run.id], linked, status, angleDeg, owner: Q.run.id, joiner: P.run.id, type: 'NONE',
    ownerOffsetMin: 0, joinerReserve: 0, checked: false,
  };
  const p = endMember(P, 'end');
  const q = endMember(Q, 'start');
  if (!p || !q) return base;
  const qCorner = (isLCorner(q.member) || (q.member.moduleType === 'BASE_CORNER_BLIND' && blindSideOf(q.member) === 'L'));
  const pCorner = p.member.moduleType === 'BASE_CORNER_BLIND' && blindSideOf(p.member) === 'R';
  const modules = [p.member, q.member].filter(isCornerModule).map((m) => m.item.id);
  if (status !== 'ok') {
    if (modules.length) return { ...base, cornerModuleIds: modules };
    if (status === 'reflex') return base;
  }
  // Corner modules without a link are misplaced, both sides holding one is a conflict: both are structural issues.
  if (!linked && modules.length) return base;
  if (status === 'ok' && qCorner && pCorner) return base;

  const type: CornerType = status !== 'ok' ? 'NONE' : qCorner ? (isLCorner(q.member) ? 'L' : 'BLIND') : pCorner ? 'BLIND' : 'NONE';
  const assign = (ownerIsQ: boolean): CornerResolution => {
    const [o, j] = ownerIsQ ? [q, p] : [p, q];
    const offsets = cornerOffsets(v, wp, wq, ownerIsQ, type, o.member, j.member);
    return {
      ...base,
      owner: ownerIsQ ? Q.run.id : P.run.id,
      joiner: ownerIsQ ? P.run.id : Q.run.id,
      type,
      ownerOffsetMin: offsets.ownerOffsetMin,
      joinerReserve: offsets.joinerReserve,
      ownerItemId: o.member.item.id,
      joinerItemId: j.member.item.id,
      ownerOffset: o.distance,
      joinerOffset: j.distance,
      ownerWallMin: offsets.ownerWallMin,
      ownerCoveredTo: offsets.ownerCoveredTo,
      checked: true,
    };
  };
  if (type !== 'NONE') return assign(!(pCorner && !qCorner));
  // Review M4: a plain butt joint may run either way: Q into the corner (P butting against Q's front) or the mirror.
  // Keep the assignment that clears (Q first on a tie); when neither does, the one with the smaller overlap.
  const shortfall = (c: CornerResolution) =>
    Math.max(0, c.ownerOffsetMin - c.ownerOffset!, c.joinerReserve - c.joinerOffset!);
  const qOwns = assign(true);
  const pOwns = assign(false);
  const sq = shortfall(qOwns), sp = shortfall(pOwns);
  return sq <= RUN_EPS || !(sp < sq - RUN_EPS) ? qOwns : pOwns;
}

/** The two end modules' plan sizes that a corner's offsets depend on. */
export interface CornerLeg { width: number; depth: number }

/**
 * The offsets of one corner assignment (owner Q or P), from the vertex `v`, the walls `wp` (ending at `v`) and `wq`
 * (starting there) and the owner's and joiner's end modules. Shared by `resolvePair` and `planCorner` (CV3-05a §4.2).
 */
export function cornerOffsets(
  v: Vec2,
  wp: Pick<WallSegment, 'dir' | 'inwardNormal'>,
  wq: Pick<WallSegment, 'dir' | 'inwardNormal'>,
  ownerIsQ: boolean,
  type: CornerType,
  o: CornerLeg,
  j: CornerLeg,
): { ownerOffsetMin: number; joinerReserve: number; ownerWallMin: number; ownerCoveredTo: number } {
  const uP: Vec2 = [-wp.dir[0], -wp.dir[1]];
  const uQ: Vec2 = wq.dir;
  const [uo, uj] = ownerIsQ ? [uQ, uP] : [uP, uQ];
  const [no, nj] = ownerIsQ ? [wq.inwardNormal, wp.inwardNormal] : [wp.inwardNormal, wq.inwardNormal];
  const wo = o.width, d_o = o.depth, wj = j.width, dj = j.depth;
  const R = SWEEP_FAR;
  // The joiner wall's outside, and the band from it to the joiner's front plane (its envelope includes the fronts).
  const jOutside = box(v, uj, nj, -R, R, -R, 0);
  const jBand = box(v, uj, nj, -R, R, 0, dj);
  const ownerFront: Vec2[] = [add(v, uo, 0, no, d_o), add(v, uo, wo, no, d_o)];
  const wallMin = sweepClear(jOutside, box(v, uo, no, 0, wo, 0, d_o), uo);
  const coveredTo = sweepClear(jBand, ownerFront, uo);
  const ownerOffsetMin = type === 'BLIND' ? Math.max(wallMin, coveredTo + BLIND_PULL_MIN - BLIND_PART_W) : wallMin;
  // The joiner clears the owner run's whole band along its wall (conservative; exactly the §5.3 closed forms at ok angles).
  const joinerReserve = sweepClear(box(v, uo, no, -R, R, 0, d_o), box(v, uj, nj, 0, wj, 0, dj), uj);
  return { ownerOffsetMin, joinerReserve, ownerWallMin: wallMin, ownerCoveredTo: coveredTo };
}

/** A room vertex's angle and status as the corner rules read it (`reflex` by the polygon winding, as `resolvePair`). */
export function cornerVertex(
  polygon: readonly Vec2[],
  vertex: number,
  walls: readonly WallSegment[] = wallsOf(polygon),
): { v: Vec2; wp: WallSegment; wq: WallSegment; angleDeg: number; status: Exclude<CornerStatus, 'not-adjacent'> } {
  const n = walls.length;
  const wp = walls[(vertex - 1 + n) % n]!;
  const wq = walls[vertex]!;
  const uP: Vec2 = [-wp.dir[0], -wp.dir[1]];
  const cos = Math.max(-1, Math.min(1, uP[0] * wq.dir[0] + uP[1] * wq.dir[1]));
  const angleDeg = (Math.acos(cos) * 180) / Math.PI;
  const cross = wp.dir[0] * wq.dir[1] - wp.dir[1] * wq.dir[0];
  const status = cross <= 0 ? 'reflex' : Math.abs(angleDeg - 90) <= CORNER_ANGLE_TOL ? 'ok' : 'angle';
  return { v: polygon[vertex]!, wp, wq, angleDeg, status };
}

/**
 * R2 (05a1a re-check): how far a module of `depth` must keep from the wall end at `side` of room wall `wallIndex` so its
 * box clears the adjacent wall (the `ownerWallMin` sweep): 0 at 90° and more, about 1 cm at 89° and 3 cm at 87°. 0 at
 * a reflex vertex. The planner keeps wall-closed ends this far out, and the run parts call such an end closed.
 */
export function wallEndClearance(polygon: readonly Vec2[], wallIndex: number, side: RunSide, depth: number): number {
  const n = polygon.length;
  const c = cornerVertex(polygon, side === 'start' ? wallIndex : (wallIndex + 1) % n);
  if (c.status === 'reflex' || c.angleDeg >= 90 - 1e-9) return 0;
  const leg = { width: 0.6, depth };
  return cornerOffsets(c.v, c.wp, c.wq, side === 'start', 'NONE', leg, leg).ownerWallMin;
}

/** CV3-05a §4.2: a corner choice: the module type and the run that owns the corner (P ends at the vertex, Q starts there). */
export interface CornerChoice { type: CornerType; owner: 'P' | 'Q' }

/** §4.2 pinned end-module sizes of a planned corner (the Renoda line). */
export const PLANNED_CORNER_LEGS: Readonly<Record<'BASE' | 'WALL', Readonly<Record<CornerType | 'joiner', CornerLeg>>>> = {
  BASE: { L: { width: 0.9, depth: 0.9 }, BLIND: { width: 1.0, depth: 0.6 }, NONE: { width: 0.6, depth: 0.6 }, joiner: { width: 0.6, depth: 0.6 } },
  WALL: { L: { width: 0.6, depth: 0.6 }, BLIND: { width: 0.6, depth: 0.35 }, NONE: { width: 0.6, depth: 0.35 }, joiner: { width: 0.6, depth: 0.35 } },
};

/**
 * CV3-05a §4.2 (M7): the owner minimum and the joiner reserve of a forced corner assignment at `vertex`, measured from
 * the vertex along each wall. The same sweep as `resolvePair` (no behaviour change; the corner goldens pin it). `type` L
 * on a WALL run means the WALL_CORNER module. `ends` default to the pinned line sizes.
 */
export function planCorner(
  room: Pick<RoomDocument, 'floorPolygon'>,
  vertex: number,
  kind: 'BASE' | 'WALL',
  choice: CornerChoice,
  ends?: { owner?: CornerLeg; joiner?: CornerLeg },
): { ownerOffsetMin: number; joinerReserve: number; angleDeg: number; status: Exclude<CornerStatus, 'not-adjacent'> } {
  const c = cornerVertex(room.floorPolygon, vertex);
  const legs = PLANNED_CORNER_LEGS[kind];
  const o = ends?.owner ?? legs[choice.type];
  const j = ends?.joiner ?? legs.joiner;
  const offsets = cornerOffsets(c.v, c.wp, c.wq, choice.owner === 'Q', choice.type, o, j);
  return { ownerOffsetMin: offsets.ownerOffsetMin, joinerReserve: offsets.joinerReserve, angleDeg: c.angleDeg, status: c.status };
}

/** The editing limits of a checked corner, in each run's own `t`. */
function applyLimits(layouts: ReadonlyMap<string, RunLayout>, c: CornerResolution): void {
  for (const [runId, minimum] of [[c.owner, c.ownerOffsetMin], [c.joiner, c.joinerReserve]] as const) {
    const layout = layouts.get(runId);
    if (!layout?.frame || !Number.isFinite(minimum)) continue;
    const side: RunSide = runId === c.runs[1] ? 'start' : 'end';
    if (side === fixedSideOf(layout.run)) layout.cornerLimits.fixed = minimum - layout.run.inset;
    else layout.cornerLimits.free = layout.frame.wallLength - layout.run.inset - minimum;
  }
}
