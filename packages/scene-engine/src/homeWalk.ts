import { homeToSpace, isEntranceOpening, rotateY, spaceToHome, type Vec2 } from '@keyif/scene-schema';
import { isDollhouseDrawable, type DollhouseInput, type DollhouseSpace } from './homeDollhouse';
import { homeStairs, type HomeStair } from './homeStairs';
import { spaceVoids } from './homeVoids';
import {
  boxOf,
  dot,
  inBox,
  insideRing,
  lerp,
  ringEdgeDistance,
  segmentOutsideConvex,
  segmentsCross,
  strictlyInsideRing,
  sub,
  unit,
  type Box,
} from './homeWalkMath';
import { buildPortals, type RoomCtx } from './homeWalkPortals';
import { stairHeightAt, stairLowestNear, stairPieces } from './homeWalkStairs';
import {
  HOME_WALK_CEILING_GAP,
  HOME_WALK_EYE_HEIGHT,
  HOME_WALK_HOLE_CLEAR,
  HOME_WALK_RADIUS,
  HOME_WALK_STEP_UP,
  HOME_WALK_SUBSTEP,
  HOME_WALK_TOP_EXEMPT,
  type BuildHomeWalkOptions,
  type HomeWalk,
  type WalkDiagnostic,
  type WalkHole,
  type WalkLift,
  type WalkObstacle,
  type WalkPortal,
  type WalkPose,
  type WalkRoom,
  type WalkSegment,
  type WalkSpawn,
  type WalkStair,
  type WalkSurfaceKind,
} from './homeWalkTypes';
import { distancePointToSegment } from './geometry';
import { ensureCounterClockwise, pointInPolygon, polygonArea, wallsOf } from './polygon';
import { floorElevationAt } from './raisedAreas';
import { sharedWalls } from './sharedWalls';
import { stairwellOpening } from './stairwell';
import { isHangingWall, structureCorners } from './structures';
import { walkthroughSpawn } from './walkthrough';
import type { HomePlanConnection } from './homePlan';

export * from './homeWalkTypes';

/**
 * P3-7 S11b + S11c: the pure multi-room walk engine (home frame, metres, no three.js). See `docs/tasks/mobile/P3-7-S11-villa-walk.md` (Rev 2) and the
 * header of `homeWalkPortals.ts` for the portals.
 *
 * Model. The walker is a point with a clearance `HOME_WALK_RADIUS` from every solid segment. The WALKABLE SURFACES are: each placed room's polygon
 * (unshrunk, minus its stairwell and void holes), the corridor quads of the portals, and the pieces of the stairs (flight ramps, landings, winders).
 * Each surface has a height. At a point several surfaces may overlap (a floor under a stair, a floor above it); the walker stands on the one whose height
 * is closest to its own and within `HOME_WALK_STEP_UP` of it, and keeps its current surface when two lie within 1 cm. Level change is therefore
 * height continuity, never a teleport. Special edges are not needed: a stair side, a stairwell and a void edge are where no surface within STEP_UP
 * exists. The two exceptions are made explicit: on the lower floor the stair footprint (plus the clearance) is a wall except where the stair is within
 * STEP_UP of the floor (the entry and the bottom two treads, so stepping off them drops to the floor), and the floor above stays walkable within
 * `HOME_WALK_TOP_EXEMPT` of the stair's top edge (the way off the stair).
 */

const SAME_SURFACE_DY = 0.01;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// ───────────────────────────── build ─────────────────────────────

const segOf = (a: Vec2, b: Vec2): WalkSegment => ({ a, b, box: boxOf([a, b]) });

/** Builds the walk data of a home. Pure and deterministic (the result never depends on the order of `input.spaces`); memoise it on `home.updatedAt`. */
export function buildHomeWalk(input: DollhouseInput, opts: BuildHomeWalkOptions = {}): HomeWalk {
  const levels = [...input.levels].filter((l) => Number.isFinite(l.elevation)).sort((a, b) => a.elevation - b.elevation || a.sortOrder - b.sortOrder || cmp(a.id, b.id)).map((l) => ({ id: l.id, elevation: l.elevation, sortOrder: l.sortOrder }));
  const elevationOf = new Map(levels.map((l) => [l.id, l.elevation]));
  const spaces = [...input.spaces].sort((a, b) => cmp(a.id, b.id));

  const ctxs: RoomCtx[] = [];
  for (const s of spaces) {
    if (!isDollhouseDrawable(s, input.levels)) continue;
    const local = ensureCounterClockwise(s.room.floorPolygon.map((p) => [p[0], p[1]] as Vec2));
    const polygon = local.map((p): Vec2 => {
      const h = spaceToHome(s, 0, p);
      return [h.x, h.z];
    });
    if (polygonArea(polygon) < 1e-4) continue;
    const obstacles: WalkObstacle[] = (s.room.structures ?? [])
      .filter((st) => !isHangingWall(st))
      .map((st) => ({
        wall: st.kind === 'WALL',
        outline: structureCorners(st).map((p): Vec2 => {
          const h = spaceToHome(s, 0, p);
          return [h.x, h.z];
        }),
      }));
    const room: WalkRoom = {
      spaceId: s.id,
      roomId: s.room.id,
      name: s.room.name,
      levelId: s.levelId,
      outdoor: s.kind === 'OUTDOOR' || s.roomType === 'OUTDOOR',
      polygon,
      box: boxOf(polygon),
      baseY: elevationOf.get(s.levelId)! + s.elevation,
      ceilingHeight: s.room.ceilingHeight,
      pose: { x: s.x, z: s.z, rotationY: s.rotationY, elevation: s.elevation },
      raisedAreas: s.room.raisedAreas ?? [],
      localPolygon: local,
      openings: s.room.openings,
      obstacles,
      holes: [],
    };
    ctxs.push({ room, space: s, walls: wallsOf(polygon) });
  }

  const diagnostics: WalkDiagnostic[] = [];
  const shared = sharedWalls(input);
  const { portals, diagnostics: portalDiagnostics } = buildPortals(ctxs, input, shared);
  diagnostics.push(...portalDiagnostics);

  // Stairs (a RAMP connection is walked like a stair when it carries stair params).
  const rampIds = new Set(input.connections.filter((c) => c.kind === 'RAMP').map((c) => c.id));
  const stairConnections: HomePlanConnection[] = input.connections.map((c) => (c.kind === 'RAMP' ? { ...c, kind: 'STAIR' } : c));
  const homeStairList: HomeStair[] = homeStairs({ levels: input.levels, spaces: input.spaces, connections: stairConnections }, (sp) => isDollhouseDrawable(sp as DollhouseSpace, input.levels));
  const stairs: WalkStair[] = [];
  const stairSources: { walk: WalkStair; home: HomeStair }[] = [];
  const roomOf = new Map(ctxs.map((c) => [c.room.spaceId, c.room]));
  for (const hs of homeStairList.sort((a, b) => cmp(a.connectionId, b.connectionId))) {
    const ramp = rampIds.has(hs.connectionId);
    if (!hs.layout || !hs.params || hs.lowerSpaceId === null || hs.upperSpaceId === null || hs.lowerLevelId === null || hs.upperLevelId === null || hs.lowerY === null || hs.upperY === null) {
      diagnostics.push({ code: ramp ? 'RAMP_NO_GEOMETRY' : 'STAIR_NO_LAYOUT', connectionId: hs.connectionId, ...(hs.lowerSpaceId ? { spaceId: hs.lowerSpaceId } : {}), ...(hs.upperSpaceId ? { otherSpaceId: hs.upperSpaceId } : {}) });
      continue;
    }
    const upper = roomOf.get(hs.upperSpaceId);
    const lower = roomOf.get(hs.lowerSpaceId);
    if (!upper || !lower) {
      diagnostics.push({ code: ramp ? 'RAMP_NO_GEOMETRY' : 'STAIR_NO_LAYOUT', connectionId: hs.connectionId });
      continue;
    }
    const pieces = stairPieces(hs.connectionId, hs.layout, hs.params.width, hs.params.nosing ?? 0);
    if (pieces.length === 0) {
      diagnostics.push({ code: ramp ? 'RAMP_NO_GEOMETRY' : 'STAIR_NO_LAYOUT', connectionId: hs.connectionId, spaceId: hs.lowerSpaceId });
      continue;
    }
    const footprint = hs.layout.footprint.map((p): Vec2 => [p[0], p[1]]);
    const allBox = boxOf([...pieces.flatMap((p) => p.poly), ...footprint]);
    const ws: WalkStair = {
      connectionId: hs.connectionId,
      kind: ramp ? 'RAMP' : 'STAIR',
      lowerSpaceId: hs.lowerSpaceId,
      upperSpaceId: hs.upperSpaceId,
      lowerLevelId: hs.lowerLevelId,
      upperLevelId: hs.upperLevelId,
      lowerY: hs.lowerY,
      upperY: hs.upperY,
      upperCeiling: upper.ceilingHeight,
      pieces,
      footprint,
      footprintBox: boxOf(footprint),
      box: allBox,
    };
    stairs.push(ws);
    stairSources.push({ walk: ws, home: hs });
    // The part of the footprint outside every room of the lower level is not entered.
    let worst = 0;
    for (const v of footprint) {
      let d = Infinity;
      for (const c of ctxs) if (c.room.levelId === hs.lowerLevelId) d = Math.min(d, pointInPolygon(v, c.room.polygon) ? 0 : ringEdgeDistance(v, c.room.polygon));
      worst = Math.max(worst, d === Infinity ? 0 : d);
    }
    if (worst > 0.02) diagnostics.push({ code: 'STAIR_OUTSIDE_LOWER_ROOM', connectionId: hs.connectionId, spaceId: hs.lowerSpaceId, value: worst });
  }

  // Lifts: data only (the web offers a "go to level" button); no portal.
  const lifts: WalkLift[] = [];
  for (const c of [...input.connections].filter((x) => x.kind === 'LIFT').sort((a, b) => cmp(a.id, b.id))) {
    const a = roomOf.get(c.spaceAId);
    const b = c.spaceBId === null ? undefined : roomOf.get(c.spaceBId);
    if (!a || !b || a.levelId === b.levelId) {
      diagnostics.push({ code: 'LIFT_NO_SPACES', connectionId: c.id, spaceId: c.spaceAId, ...(c.spaceBId ? { otherSpaceId: c.spaceBId } : {}) });
      continue;
    }
    const [lo, hi] = a.baseY <= b.baseY ? [a, b] : [b, a];
    lifts.push({ connectionId: c.id, lowerSpaceId: lo.spaceId, upperSpaceId: hi.spaceId, lowerLevelId: lo.levelId, upperLevelId: hi.levelId });
  }

  // Holes: the stairwell rings and the gallery void cuts on the floors above.
  const voids = opts.voids ?? spaceVoids(input).voids;
  for (const { room } of ctxs) {
    const holes: WalkHole[] = [];
    for (const { walk: ws, home: hs } of stairSources) {
      if (ws.upperLevelId !== room.levelId) continue;
      const rings = room.baseY === hs.upperY ? hs.stairwell : stairwellOpening(hs.layout!, room.baseY, { exclude: hs.well?.exclude ?? [] });
      const te = hs.layout!.topEdge;
      for (const ring of rings) holes.push({ kind: 'STAIRWELL', sourceId: ws.connectionId, ring: ring.map((p): Vec2 => [p[0], p[1]]), box: boxOf(ring), exempt: te ? [[te[0][0], te[0][1]], [te[1][0], te[1][1]]] : null });
    }
    for (const v of voids) {
      if (v.levelId !== room.levelId) continue;
      for (const c of v.cuts) {
        if (c.spaceId !== room.spaceId) continue;
        for (const ring of c.rings) holes.push({ kind: 'VOID', sourceId: v.id, ring: ring.map((p): Vec2 => [p[0], p[1]]), box: boxOf(ring), exempt: null });
      }
    }
    room.holes = holes;
  }

  // Solid segments per level: the wall edges of every room minus the portal corridors, and the obstacle outlines (an interior wall minus its gaps).
  const blockers: Record<string, WalkSegment[]> = {};
  const push = (levelId: string, a: Vec2, b: Vec2) => {
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) return;
    (blockers[levelId] ??= []).push(segOf(a, b));
  };
  const cutBy = (levelId: string): WalkPortal[] => portals.filter((p) => p.levelIds.includes(levelId));
  for (const { room } of ctxs) {
    const quads = cutBy(room.levelId);
    const edges = (ring: readonly Vec2[], cut: boolean) => {
      for (let i = 0; i < ring.length; i++) {
        let parts: [Vec2, Vec2][] = [[ring[i]!, ring[(i + 1) % ring.length]!]];
        if (cut) for (const q of quads) parts = parts.flatMap(([a, b]) => segmentOutsideConvex(a, b, q.quad));
        for (const [a, b] of parts) push(room.levelId, a, b);
      }
    };
    edges(room.polygon, true);
    for (const o of room.obstacles) edges(o.outline, o.wall);
  }

  const entrances = [...input.connections]
    .filter((c) => c.spaceBId === null && (c.kind === undefined || c.kind === 'DOOR' || c.kind === 'OPENING') && roomOf.has(c.spaceAId))
    .sort((a, b) => cmp(a.id, b.id))
    .map((c) => ({ connectionId: c.id, spaceId: c.spaceAId, openingId: c.openingAId }));

  return { levels, rooms: ctxs.map((c) => c.room), portals, stairs, lifts, entrances, blockers, diagnostics };
}

// ───────────────────────────── probe ─────────────────────────────

interface Cand {
  id: string;
  kind: WalkSurfaceKind;
  y: number;
  spaceId: string;
  levelId: string;
  /** Levels whose solid segments apply. */
  levelIds: string[];
  stairId: string | null;
  ceilTop: number;
  order: number;
}

const floorY = (r: WalkRoom, p: Vec2): number => {
  if (r.raisedAreas.length === 0) return r.baseY;
  const [lx, lz] = homeToSpace(r.pose, p);
  return r.baseY + floorElevationAt({ raisedAreas: r.raisedAreas as never }, lx, lz);
};

function holeBlocks(h: WalkHole, p: Vec2): boolean {
  if (!inBox(h.box, p, HOME_WALK_HOLE_CLEAR)) return false;
  const blocked = strictlyInsideRing(p, h.ring) || ringEdgeDistance(p, h.ring) < HOME_WALK_HOLE_CLEAR - 1e-9;
  if (!blocked) return false;
  if (h.exempt && distancePointToSegment(p, h.exempt[0], h.exempt[1]) <= HOME_WALK_TOP_EXEMPT) return false;
  return true;
}

function candidatesAt(walk: HomeWalk, p: Vec2, yRef: number): Cand[] {
  const out: Cand[] = [];
  let order = 0;
  const roomById = new Map<string, WalkRoom>();
  for (const r of walk.rooms) roomById.set(r.spaceId, r);
  for (const r of walk.rooms) {
    if (!inBox(r.box, p, 1e-6) || !pointInPolygon(p, r.polygon)) continue;
    if (r.obstacles.some((o) => inBox(boxOf(o.outline), p, 1e-6) && pointInPolygon(p, o.outline))) continue;
    if (r.holes.some((h) => holeBlocks(h, p))) continue;
    const y = floorY(r, p);
    // On the lower floor the stair footprint (and the clearance around it) is a wall where the stair is not within STEP_UP of the floor.
    let walled = false;
    for (const s of walk.stairs) {
      if (s.lowerLevelId !== r.levelId || !inBox(s.footprintBox, p, HOME_WALK_RADIUS)) continue;
      if (!(pointInPolygon(p, s.footprint) || ringEdgeDistance(p, s.footprint) < HOME_WALK_RADIUS)) continue;
      const low = stairLowestNear(s, p, HOME_WALK_RADIUS);
      if (low !== null && low - y >= HOME_WALK_STEP_UP - 1e-6) {
        walled = true;
        break;
      }
    }
    if (walled) continue;
    out.push({ id: `room:${r.spaceId}`, kind: 'ROOM', y, spaceId: r.spaceId, levelId: r.levelId, levelIds: [r.levelId], stairId: null, ceilTop: r.baseY + r.ceilingHeight, order: order++ });
  }
  for (const q of walk.portals) {
    if (!inBox(q.box, p, 1e-6) || !insideRing(p, q.quad, 1e-6)) continue;
    const s = Math.max(0, Math.min(1, dot(sub(p, q.start), q.dir) / q.length));
    const y = q.yA + (q.yB - q.yA) * s;
    const a = roomById.get(q.spaceAId)!;
    const b = roomById.get(q.spaceBId)!;
    const at = s < 0.5 ? a : b;
    out.push({ id: `portal:${q.id}`, kind: 'PORTAL', y, spaceId: at.spaceId, levelId: at.levelId, levelIds: q.levelIds, stairId: null, ceilTop: Math.min(a.baseY + a.ceilingHeight, b.baseY + b.ceilingHeight), order: order++ });
  }
  for (const st of walk.stairs) {
    const y = stairHeightAt(st, p, yRef);
    if (y === null) continue;
    // The pieces must stand inside a room of the lower or the upper level (a part that sticks out of the rooms is not entered).
    if (!walk.rooms.some((r) => (r.levelId === st.lowerLevelId || r.levelId === st.upperLevelId) && inBox(r.box, p, 0.05) && (pointInPolygon(p, r.polygon) || ringEdgeDistance(p, r.polygon) < 0.02))) continue;
    const upperHalf = y >= (st.lowerY + st.upperY) / 2;
    out.push({
      id: `stair:${st.connectionId}`,
      kind: 'STAIR',
      y,
      spaceId: upperHalf ? st.upperSpaceId : st.lowerSpaceId,
      levelId: upperHalf ? st.upperLevelId : st.lowerLevelId,
      levelIds: [upperHalf ? st.upperLevelId : st.lowerLevelId],
      stairId: st.connectionId,
      ceilTop: st.upperY + st.upperCeiling,
      order: order++,
    });
  }
  return out;
}

/** True when the point keeps the walker's radius from every solid segment of the levels. */
function clearOfBlockers(walk: HomeWalk, levelIds: readonly string[], p: Vec2): boolean {
  const r = HOME_WALK_RADIUS;
  for (const lv of levelIds) {
    const segs = walk.blockers[lv];
    if (!segs) continue;
    for (const s of segs) {
      if (p[0] < s.box.x0 - r || p[0] > s.box.x1 + r || p[1] < s.box.z0 - r || p[1] > s.box.z1 + r) continue;
      if (distancePointToSegment(p, s.a, s.b) < r - 1e-9) return false;
    }
  }
  return true;
}

function crossesBlockers(walk: HomeWalk, levelIds: readonly string[], a: Vec2, b: Vec2): boolean {
  const box = boxOf([a, b]);
  for (const lv of levelIds) {
    const segs = walk.blockers[lv];
    if (!segs) continue;
    for (const s of segs) {
      if (s.box.x1 < box.x0 || s.box.x0 > box.x1 || s.box.z1 < box.z0 || s.box.z0 > box.z1) continue;
      if (segmentsCross(a, b, s.a, s.b)) return true;
    }
  }
  return false;
}

/** A stair or a portal is the surface inside its own outline, ahead of the floors it crosses (the floor under a flight is no place to stand). */
const PRIORITY: Record<WalkSurfaceKind, number> = { STAIR: 0, PORTAL: 1, ROOM: 2 };

/** The surface the walker stands on at `p`, or null. `only` restricts the surfaces (the spawn asks for one room). */
function resolve(walk: HomeWalk, p: Vec2, yRef: number, prefer: string | null, only?: (c: Cand) => boolean): Cand | null {
  const cands = candidatesAt(walk, p, yRef).filter((c) => Math.abs(c.y - yRef) <= HOME_WALK_STEP_UP + 1e-9 && (!only || only(c)));
  const dy = (c: Cand) => Math.abs(c.y - yRef);
  while (cands.length > 0) {
    let bi = 0;
    for (let i = 1; i < cands.length; i++) {
      const a = cands[i]!;
      const b = cands[bi]!;
      if (PRIORITY[a.kind] < PRIORITY[b.kind] || (PRIORITY[a.kind] === PRIORITY[b.kind] && (dy(a) < dy(b) - 1e-12 || (Math.abs(dy(a) - dy(b)) <= 1e-12 && a.order < b.order)))) bi = i;
    }
    let pick = bi;
    if (prefer !== null) {
      const pi = cands.findIndex((c) => c.id === prefer);
      if (pi >= 0 && PRIORITY[cands[pi]!.kind] === PRIORITY[cands[bi]!.kind] && dy(cands[pi]!) <= dy(cands[bi]!) + SAME_SURFACE_DY) pick = pi;
    }
    const c = cands[pick]!;
    if (clearOfBlockers(walk, c.levelIds, p)) return c;
    cands.splice(pick, 1);
  }
  return null;
}

const poseOf = (c: Cand, p: Vec2): WalkPose => ({
  x: p[0],
  z: p[1],
  y: c.y,
  eye: Math.min(c.y + HOME_WALK_EYE_HEIGHT, c.ceilTop - HOME_WALK_CEILING_GAP),
  spaceId: c.spaceId,
  levelId: c.levelId,
  stairId: c.stairId,
  surface: c.kind,
  surfaceId: c.id,
});

/** The pose at a point for a walker whose height is `yRef` (null when there is no walkable surface within STEP_UP, or the walker would be inside a wall). */
export function homeWalkProbe(walk: HomeWalk, point: Vec2, yRef: number, preferSurfaceId: string | null = null): WalkPose | null {
  const c = resolve(walk, point, yRef, preferSurfaceId);
  return c ? poseOf(c, point) : null;
}

// ───────────────────────────── step ─────────────────────────────

/** Levels whose segments matter for a pose (a portal touches two). */
function levelsOfPose(walk: HomeWalk, pose: WalkPose): string[] {
  if (pose.surface === 'PORTAL') {
    const q = walk.portals.find((x) => `portal:${x.id}` === pose.surfaceId);
    if (q) return q.levelIds;
  }
  return pose.levelId ? [pose.levelId] : [];
}

function tryMove(walk: HomeWalk, from: WalkPose, to: Vec2): WalkPose | null {
  const c = resolve(walk, to, from.y, from.surfaceId);
  if (!c) return null;
  const levels = [...new Set([...levelsOfPose(walk, from), ...c.levelIds])];
  if (crossesBlockers(walk, levels, [from.x, from.z], to)) return null;
  return poseOf(c, to);
}

/** Edge directions of the solids near a pose (walls, columns, hole edges, stair footprints): what the walker may slide along. */
function nearbyDirections(walk: HomeWalk, from: WalkPose): Vec2[] {
  const reach = 1.0;
  const p: Vec2 = [from.x, from.z];
  const dirs: Vec2[] = [];
  const addEdge = (a: Vec2, b: Vec2) => {
    const d = unit(sub(b, a));
    if (d) dirs.push(d);
  };
  for (const lv of levelsOfPose(walk, from)) {
    for (const s of walk.blockers[lv] ?? []) {
      if (p[0] < s.box.x0 - reach || p[0] > s.box.x1 + reach || p[1] < s.box.z0 - reach || p[1] > s.box.z1 + reach) continue;
      addEdge(s.a, s.b);
    }
    for (const r of walk.rooms) {
      if (r.levelId !== lv) continue;
      for (const h of r.holes) {
        if (!inBox(h.box, p, reach)) continue;
        for (let i = 0; i < h.ring.length; i++) addEdge(h.ring[i]!, h.ring[(i + 1) % h.ring.length]!);
      }
    }
    for (const s of walk.stairs) {
      if (s.lowerLevelId !== lv || !inBox(s.footprintBox, p, reach)) continue;
      for (let i = 0; i < s.footprint.length; i++) addEdge(s.footprint[i]!, s.footprint[(i + 1) % s.footprint.length]!);
    }
  }
  for (const s of walk.stairs) {
    if (!inBox(s.box, p, reach)) continue;
    for (const piece of s.pieces) for (let i = 0; i < piece.poly.length; i++) addEdge(piece.poly[i]!, piece.poly[(i + 1) % piece.poly.length]!);
  }
  return dirs;
}

function stepOnce(walk: HomeWalk, from: WalkPose, to: Vec2): WalkPose {
  const direct = tryMove(walk, from, to);
  if (direct) return direct;
  const dx = to[0] - from.x;
  const dz = to[1] - from.z;
  const wanted = Math.hypot(dx, dz);
  if (wanted < 1e-9) return from;
  let best: WalkPose | null = null;
  let bestProgress = 1e-12;
  for (const dir of nearbyDirections(walk, from)) {
    const along = dx * dir[0] + dz * dir[1];
    if (Math.abs(along) < 1e-9) continue;
    const progress = (along * along) / wanted;
    if (progress <= bestProgress) continue;
    const moved = tryMove(walk, from, [from.x + dir[0] * along, from.z + dir[1] * along]);
    if (!moved) continue;
    best = moved;
    bestProgress = progress;
  }
  return best ?? from;
}

/**
 * One walking move from `from` towards `to` (home frame). Returns the next pose; `from` itself when blocked; never throws. A long move is split into
 * sub-steps of at most `HOME_WALK_SUBSTEP`, each of which slides along a wall it runs into, so a thin wall cannot be tunnelled.
 */
export function stepHomeWalk(walk: HomeWalk, from: WalkPose, to: Vec2): WalkPose {
  if (!Number.isFinite(to[0]) || !Number.isFinite(to[1])) return from;
  const dist = Math.hypot(to[0] - from.x, to[1] - from.z);
  const n = Math.max(1, Math.ceil(dist / HOME_WALK_SUBSTEP));
  let cur = from;
  for (let i = 1; i <= n; i++) {
    const target = lerp([from.x, from.z], to, i / n);
    const next = stepOnce(walk, cur, target);
    if (next === cur) break;
    cur = next;
  }
  return cur;
}

// ───────────────────────────── spawn ─────────────────────────────

const GRID = 0.25;

const centroidOf = (poly: readonly Vec2[]): Vec2 => {
  const b = boxOf(poly);
  return [(b.x0 + b.x1) / 2, (b.z0 + b.z1) / 2];
};

/** A valid pose of `room` near `preferred`: the preferred point itself, else the nearest valid point of a 0.25 m grid over the polygon. */
function validNear(walk: HomeWalk, room: WalkRoom, preferred: Vec2): WalkPose | null {
  // Valid = the walker would stand on this room's own floor there (not on a stair's first treads, not in a corridor, not on another room's floor).
  const own = (p: Vec2): Cand | null => {
    const c = resolve(walk, p, room.baseY, null);
    return c && c.kind === 'ROOM' && c.spaceId === room.spaceId ? c : null;
  };
  const direct = own(preferred);
  if (direct) return poseOf(direct, preferred);
  const b: Box = room.box;
  let best: { c: Cand; p: Vec2; d: number } | null = null;
  for (let x = b.x0 + GRID / 2; x <= b.x1; x += GRID) {
    for (let z = b.z0 + GRID / 2; z <= b.z1; z += GRID) {
      const p: Vec2 = [x, z];
      const d = Math.hypot(x - preferred[0], z - preferred[1]);
      if (best && d >= best.d - 1e-12) continue;
      const c = own(p);
      if (c) best = { c, p, d };
    }
  }
  return best ? poseOf(best.c, best.p) : null;
}

const lookFrom = (p: Vec2, room: WalkRoom, fallback: Vec2): Vec2 => unit(sub(centroidOf(room.polygon), p)) ?? fallback;

function spawnIn(walk: HomeWalk, room: WalkRoom): WalkSpawn | null {
  const sp = walkthroughSpawn(room.localPolygon, room.openings);
  const h = spaceToHome(room.pose, 0, sp.position);
  const pose = validNear(walk, room, [h.x, h.z]);
  if (!pose) return null;
  const look = rotateY(sp.look, room.pose.rotationY) as Vec2;
  return { ...pose, look: lookFrom([pose.x, pose.z], room, look) };
}

/** Just inside a door of a room (0.6 m along the inward normal of its wall), or null. */
function insideDoor(room: WalkRoom, openingId: string | null): Vec2 | null {
  const walls = wallsOf(room.polygon);
  const o = openingId === null ? room.openings.find((x) => isEntranceOpening(x)) : room.openings.find((x) => x.id === openingId);
  const w = o && walls[o.wallIndex];
  if (!o || !w) return null;
  const mid = o.offset + o.width / 2;
  return [w.start[0] + w.dir[0] * mid + w.inwardNormal[0] * 0.6, w.start[1] + w.dir[1] * mid + w.inwardNormal[1] * 0.6];
}

/**
 * Where a walk starts. With `spaceId`: that room (the point just inside its first door, else its middle), falling back to a search over its polygon
 * and then to the other rooms in floor order. Without: the entrance of the home (a connection to the outside on the lowest level, else the first
 * entrance door there), else the largest room of the lowest level, then the other rooms. Every candidate is validated like `stepHomeWalk`
 * (columns, stair footprint, voids, walls); null when no room has a valid spot.
 */
export function homeWalkSpawn(walk: HomeWalk, opts: { spaceId?: string } = {}): WalkSpawn | null {
  const lowest = walk.rooms.length > 0 ? Math.min(...walk.rooms.map((r) => r.baseY)) : 0;
  const order = [...walk.rooms].sort((a, b) => a.baseY - b.baseY || polygonArea(b.polygon) - polygonArea(a.polygon) || cmp(a.spaceId, b.spaceId));
  const first = opts.spaceId ? walk.rooms.find((r) => r.spaceId === opts.spaceId) : undefined;
  const tries: WalkRoom[] = [];
  if (first) tries.push(first);
  else {
    // The entrance: a connection to the outside on a ground-floor room, else the first entrance door of the ground floor.
    for (const e of walk.entrances) {
      const r = walk.rooms.find((x) => x.spaceId === e.spaceId && x.baseY <= lowest + 0.3);
      if (!r) continue;
      const at = insideDoor(r, e.openingId);
      const pose = at ? validNear(walk, r, at) : null;
      if (pose) return { ...pose, look: lookFrom([pose.x, pose.z], r, [1, 0]) };
    }
    for (const r of [...walk.rooms].sort((a, b) => cmp(a.spaceId, b.spaceId))) {
      if (r.baseY > lowest + 0.3) continue;
      const at = insideDoor(r, null);
      const pose = at ? validNear(walk, r, at) : null;
      if (pose) return { ...pose, look: lookFrom([pose.x, pose.z], r, [1, 0]) };
    }
  }
  for (const r of order) if (r !== first) tries.push(r);
  for (const r of tries) {
    const s = spawnIn(walk, r);
    if (s) return s;
  }
  return null;
}

/** The lifts that start or end in a room: a "go to level" button for each (`homeWalkSpawn(walk, { spaceId: toSpaceId })` puts the walker there). */
export function homeWalkLiftsFrom(walk: HomeWalk, spaceId: string): { connectionId: string; toSpaceId: string; toLevelId: string }[] {
  const out: { connectionId: string; toSpaceId: string; toLevelId: string }[] = [];
  for (const l of walk.lifts) {
    if (l.lowerSpaceId === spaceId) out.push({ connectionId: l.connectionId, toSpaceId: l.upperSpaceId, toLevelId: l.upperLevelId });
    else if (l.upperSpaceId === spaceId) out.push({ connectionId: l.connectionId, toSpaceId: l.lowerSpaceId, toLevelId: l.lowerLevelId });
  }
  return out;
}
