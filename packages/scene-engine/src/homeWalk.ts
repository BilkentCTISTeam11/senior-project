import { homeToSpace, isEntranceOpening, rotateY, spaceToHome, type Vec2 } from '@keyif/scene-schema';
import { isGardenSpace, isOutdoorSpace } from './outdoorSpaces';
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
  segmentOutsidePolygonDeep,
  segmentsCross,
  segmentTouchesSegment,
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
  HOME_WALK_OVERLAP_DEPTH,
  HOME_WALK_OVERLAP_MIN_AREA,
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
import { ceilingElevationAt } from './ceilingAreas';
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
    // P3-2m: a garden is not walkable yet (owner 2026-11-16): no walk room, no surface, no portal to it.
    if (isGardenSpace(s)) continue;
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
      outdoor: isOutdoorSpace(s),
      polygon,
      box: boxOf(polygon),
      baseY: elevationOf.get(s.levelId)! + s.elevation,
      ceilingHeight: s.room.ceilingHeight,
      pose: { x: s.x, z: s.z, rotationY: s.rotationY, elevation: s.elevation },
      raisedAreas: s.room.raisedAreas ?? [],
      ...((s.room.ceilingAreas?.length ?? 0) > 0 || s.room.ceilingFrame
        ? { ceiling: { floorPolygon: local, ceilingHeight: s.room.ceilingHeight, ceilingAreas: [...(s.room.ceilingAreas ?? [])], ...(s.room.ceilingFrame ? { ceilingFrame: s.room.ceilingFrame } : {}) } }
        : {}),
      localPolygon: local,
      openings: s.room.openings,
      obstacles,
      holes: [],
    };
    ctxs.push({ room, space: s, walls: wallsOf(polygon) });
  }

  const diagnostics: WalkDiagnostic[] = [];
  // Rooms of one level that overlap: shared floor where their heights agree (the walls of each inside the other are not solid).
  const overlapPartners = new Map<string, WalkRoom[]>();
  for (let i = 0; i < ctxs.length; i++) {
    for (let j = i + 1; j < ctxs.length; j++) {
      const a = ctxs[i]!.room;
      const b = ctxs[j]!.room;
      if (a.levelId !== b.levelId) continue;
      const area = overlapArea(a, b);
      if (area <= HOME_WALK_OVERLAP_MIN_AREA) continue;
      diagnostics.push({ code: 'ROOMS_OVERLAP', spaceId: a.spaceId, otherSpaceId: b.spaceId, value: area });
      if (Math.abs(a.baseY - b.baseY) > HOME_WALK_STEP_UP + 1e-9) continue;
      (overlapPartners.get(a.spaceId) ?? overlapPartners.set(a.spaceId, []).get(a.spaceId)!).push(b);
      (overlapPartners.get(b.spaceId) ?? overlapPartners.set(b.spaceId, []).get(b.spaceId)!).push(a);
    }
  }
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
      topEdge: hs.layout.topEdge ? [[hs.layout.topEdge[0][0], hs.layout.topEdge[0][1]], [hs.layout.topEdge[1][0], hs.layout.topEdge[1][1]]] : null,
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
      const exitSign = ws.topEdge ? exitSideOf(ws) : 0;
      for (const ring of rings) holes.push({ kind: 'STAIRWELL', sourceId: ws.connectionId, ring: ring.map((p): Vec2 => [p[0], p[1]]), box: boxOf(ring), exempt: te ? [[te[0][0], te[0][1]], [te[1][0], te[1][1]]] : null, exitSign });
    }
    for (const v of voids) {
      if (v.levelId !== room.levelId) continue;
      for (const c of v.cuts) {
        if (c.spaceId !== room.spaceId) continue;
        for (const ring of c.rings) holes.push({ kind: 'VOID', sourceId: v.id, ring: ring.map((p): Vec2 => [p[0], p[1]]), box: boxOf(ring), exempt: null, exitSign: 0 });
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
        if (ring === room.polygon) for (const o of overlapPartners.get(room.spaceId) ?? []) parts = parts.flatMap(([a, b]) => segmentOutsidePolygonDeep(a, b, o.polygon, HOME_WALK_OVERLAP_DEPTH));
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

  const walk: HomeWalk = { levels, rooms: ctxs.map((c) => c.room), portals, stairs, lifts, entrances, blockers, diagnostics };
  indexOf(walk);
  return walk;
}

/** The side of a stair's top edge that leads off the stair (+1 / -1 as the sign of `cross(b - a, p - a)`): opposite to the piece that ends on the edge. */
function exitSideOf(st: WalkStair): 1 | -1 {
  const [a, b] = st.topEdge!;
  const cross = (p: Vec2): number => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
  const touching = st.pieces.filter((pc) => ringEdgeDistance(a, pc.poly) < 0.02 && ringEdgeDistance(b, pc.poly) < 0.02);
  const body = touching.length > 0 ? touching.flatMap((pc) => pc.poly) : st.footprint;
  let sum = 0;
  for (const v of body) sum += cross(v);
  return sum > 0 ? -1 : 1;
}

/** The overlap area (m2) of two rooms' floors, by a fixed grid over the common bounding box (deterministic; cells of at most 5 cm). */
function overlapArea(a: WalkRoom, b: WalkRoom): number {
  const x0 = Math.max(a.box.x0, b.box.x0);
  const x1 = Math.min(a.box.x1, b.box.x1);
  const z0 = Math.max(a.box.z0, b.box.z0);
  const z1 = Math.min(a.box.z1, b.box.z1);
  if (x1 <= x0 || z1 <= z0) return 0;
  const cell = Math.max(0.05, Math.sqrt(((x1 - x0) * (z1 - z0)) / 40000));
  let n = 0;
  for (let x = x0 + cell / 2; x < x1; x += cell) {
    for (let z = z0 + cell / 2; z < z1; z += cell) {
      const p: Vec2 = [x, z];
      if (pointInPolygon(p, a.polygon) && pointInPolygon(p, b.polygon)) n++;
    }
  }
  return n * cell * cell;
}

// ───────────────────────────── indexes ─────────────────────────────

/** Lookups built once per walk (in `buildHomeWalk`; lazily for a walk object that was copied). */
interface WalkIndex {
  roomById: Map<string, WalkRoom>;
  roomsByLevel: Map<string, WalkRoom[]>;
  obstacleBoxes: Map<WalkRoom, Box[]>;
  stairById: Map<string, WalkStair>;
  stairsByLower: Map<string, WalkStair[]>;
  portalById: Map<string, WalkPortal>;
}
const indexes = new WeakMap<HomeWalk, WalkIndex>();

function indexOf(walk: HomeWalk): WalkIndex {
  const have = indexes.get(walk);
  if (have) return have;
  const ix: WalkIndex = { roomById: new Map(), roomsByLevel: new Map(), obstacleBoxes: new Map(), stairById: new Map(), stairsByLower: new Map(), portalById: new Map() };
  for (const r of walk.rooms) {
    ix.roomById.set(r.spaceId, r);
    (ix.roomsByLevel.get(r.levelId) ?? ix.roomsByLevel.set(r.levelId, []).get(r.levelId)!).push(r);
    ix.obstacleBoxes.set(r, r.obstacles.map((o) => boxOf(o.outline)));
  }
  for (const s of walk.stairs) {
    ix.stairById.set(s.connectionId, s);
    (ix.stairsByLower.get(s.lowerLevelId) ?? ix.stairsByLower.set(s.lowerLevelId, []).get(s.lowerLevelId)!).push(s);
  }
  for (const q of walk.portals) ix.portalById.set(`portal:${q.id}`, q);
  indexes.set(walk, ix);
  return ix;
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

/** The home-frame height of the ceiling over `p`: the room's own, lowered under a dropped ceiling area or the ceiling frame. */
const ceilTopAt = (r: WalkRoom, p: Vec2): number => {
  if (!r.ceiling) return r.baseY + r.ceilingHeight;
  const [lx, lz] = homeToSpace(r.pose, p);
  return r.baseY + ceilingElevationAt(r.ceiling, lx, lz);
};

/** The exemption around the top edge holds on the exit side of the edge only (the open well beside a U stair's flights is no way off the stair). */
function exitSideOk(h: WalkHole, p: Vec2): boolean {
  const [a, b] = h.exempt!;
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (h.exitSign === 0 || l < 1e-9) return true;
  return h.exitSign * (((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / l) >= -1e-6;
}

function holeBlocks(h: WalkHole, p: Vec2): boolean {
  if (!inBox(h.box, p, HOME_WALK_HOLE_CLEAR)) return false;
  const blocked = strictlyInsideRing(p, h.ring) || ringEdgeDistance(p, h.ring) < HOME_WALK_HOLE_CLEAR - 1e-9;
  if (!blocked) return false;
  if (h.exempt && distancePointToSegment(p, h.exempt[0], h.exempt[1]) <= HOME_WALK_TOP_EXEMPT && exitSideOk(h, p)) return false;
  return true;
}

/** On the lower floor the stair footprint (and the clearance around it) is a wall where the stair is not within STEP_UP of the floor height `y`. */
function stairWalled(ix: WalkIndex, levelId: string, p: Vec2, y: number): boolean {
  for (const s of ix.stairsByLower.get(levelId) ?? []) {
    if (!inBox(s.footprintBox, p, HOME_WALK_RADIUS)) continue;
    if (!(pointInPolygon(p, s.footprint) || ringEdgeDistance(p, s.footprint) < HOME_WALK_RADIUS)) continue;
    const low = stairLowestNear(s, p, HOME_WALK_RADIUS);
    if (low !== null && low - y >= HOME_WALK_STEP_UP - 1e-6) return true;
  }
  return false;
}

/**
 * The floor above a flight is no place to stand over the flight itself (the top-edge zone is exempt from the stairwell hole only so that the way off
 * the stair stays open): over the pieces of a stair that ends on this room's level the walker is on the stair, so the sides of the flight stay walls.
 */
function overFlight(ix: WalkIndex, r: WalkRoom, p: Vec2, y: number): boolean {
  for (const h of r.holes) {
    if (h.kind !== 'STAIRWELL' || h.exempt === null || !inBox(h.box, p, 0.01)) continue;
    const st = ix.stairById.get(h.sourceId);
    if (st && stairHeightAt(st, p, y) !== null) return true;
  }
  return false;
}

/** The room of `levelId` the point stands in (the one whose floor is nearest `y` among overlapping ones), or null. */
function roomAtLevel(ix: WalkIndex, levelId: string, p: Vec2, y: number): WalkRoom | null {
  let best: WalkRoom | null = null;
  for (const r of ix.roomsByLevel.get(levelId) ?? []) {
    if (!inBox(r.box, p, 0.05) || !(pointInPolygon(p, r.polygon) || ringEdgeDistance(p, r.polygon) < 0.02)) continue;
    if (best === null || Math.abs(r.baseY - y) < Math.abs(best.baseY - y) - 1e-9) best = r;
  }
  return best;
}

function candidatesAt(walk: HomeWalk, p: Vec2, yRef: number): Cand[] {
  const out: Cand[] = [];
  const ix = indexOf(walk);
  let order = 0;
  for (const r of walk.rooms) {
    if (!inBox(r.box, p, 1e-6) || !pointInPolygon(p, r.polygon)) continue;
    const boxes = ix.obstacleBoxes.get(r)!;
    if (r.obstacles.some((o, i) => inBox(boxes[i]!, p, 1e-6) && pointInPolygon(p, o.outline))) continue;
    if (r.holes.some((h) => holeBlocks(h, p))) continue;
    const y = floorY(r, p);
    if (overFlight(ix, r, p, y)) continue;
    if (stairWalled(ix, r.levelId, p, y)) continue;
    out.push({ id: `room:${r.spaceId}`, kind: 'ROOM', y, spaceId: r.spaceId, levelId: r.levelId, levelIds: [r.levelId], stairId: null, ceilTop: ceilTopAt(r, p), order: order++ });
  }
  for (const q of walk.portals) {
    if (!inBox(q.box, p, 1e-6) || !insideRing(p, q.quad, 1e-6)) continue;
    const s = Math.max(0, Math.min(1, dot(sub(p, q.start), q.dir) / q.length));
    const y = q.yA + (q.yB - q.yA) * s;
    const a = ix.roomById.get(q.spaceAId)!;
    const b = ix.roomById.get(q.spaceBId)!;
    // The corridor obeys the rules of the floors it joins: no standing over a stairwell or a void, nor inside a stair footprint.
    if (a.holes.some((h) => holeBlocks(h, p)) || (b !== a && b.holes.some((h) => holeBlocks(h, p)))) continue;
    if (q.levelIds.some((lv) => stairWalled(ix, lv, p, y))) continue;
    const at = s < 0.5 ? a : b;
    out.push({ id: `portal:${q.id}`, kind: 'PORTAL', y, spaceId: at.spaceId, levelId: at.levelId, levelIds: q.levelIds, stairId: null, ceilTop: Math.min(ceilTopAt(a, p), ceilTopAt(b, p)), order: order++ });
  }
  for (const st of walk.stairs) {
    const y = stairHeightAt(st, p, yRef);
    if (y === null) continue;
    // The pieces must stand inside a room of the lower or the upper level (a part that sticks out of the rooms is not entered).
    if (!walk.rooms.some((r) => (r.levelId === st.lowerLevelId || r.levelId === st.upperLevelId) && inBox(r.box, p, 0.05) && (pointInPolygon(p, r.polygon) || ringEdgeDistance(p, r.polygon) < 0.02))) continue;
    const upperHalf = y >= (st.lowerY + st.upperY) / 2;
    const levelId = upperHalf ? st.upperLevelId : st.lowerLevelId;
    // The room the walker stands in on that level (not the connection's room, which may be another one of a nested or overlapping pair).
    const host = roomAtLevel(ix, levelId, p, y) ?? ix.roomById.get(upperHalf ? st.upperSpaceId : st.lowerSpaceId)!;
    out.push({
      id: `stair:${st.connectionId}`,
      kind: 'STAIR',
      y,
      spaceId: host.spaceId,
      levelId,
      levelIds: [levelId],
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
    const q = indexOf(walk).portalById.get(pose.surfaceId);
    if (q) return q.levelIds;
  }
  return pose.levelId ? [pose.levelId] : [];
}

/**
 * The sides of a flight are walls except its top edge: the walker leaves the stair for the floor above (and boards it from there) only across the
 * stair's `topEdge`, never sideways through the drawn guard. The bottom is not restricted (the entry and the bottom treads drop to the floor).
 */
function topEdgeRule(walk: HomeWalk, from: WalkPose, to: Vec2, c: Cand): boolean {
  const ix = indexOf(walk);
  let st: WalkStair | undefined;
  if (from.surface === 'STAIR' && from.stairId !== null) {
    if (c.kind === 'STAIR') return true;
    st = ix.stairById.get(from.stairId);
    if (!st || !st.topEdge || !c.levelIds.includes(st.upperLevelId)) return true;
  } else if (c.kind === 'STAIR' && c.stairId !== null) {
    st = ix.stairById.get(c.stairId);
    if (!st || !st.topEdge || from.levelId !== st.upperLevelId) return true;
    if (stairHeightAt(st, [from.x, from.z], from.y) !== null) return true; // already on the flight's footprint
  } else return true;
  return segmentTouchesSegment([from.x, from.z], to, st.topEdge[0], st.topEdge[1]);
}

function tryMove(walk: HomeWalk, from: WalkPose, to: Vec2): WalkPose | null {
  const c = resolve(walk, to, from.y, from.surfaceId, (x) => topEdgeRule(walk, from, to, x));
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
    for (const r of indexOf(walk).roomsByLevel.get(lv) ?? []) {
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
  // Each distinct edge direction (up to sign) is one slide; they are tried by progress, the first that works wins (ties: the first edge met).
  const slides: { to: Vec2; progress: number }[] = [];
  const seen = new Set<string>();
  for (const dir of nearbyDirections(walk, from)) {
    const along = dx * dir[0] + dz * dir[1];
    if (Math.abs(along) < 1e-9) continue;
    const progress = (along * along) / wanted;
    if (progress <= 1e-12) continue;
    const sx = dir[0] < 0 || (dir[0] === 0 && dir[1] < 0) ? -dir[0] : dir[0];
    const sz = dir[0] < 0 || (dir[0] === 0 && dir[1] < 0) ? -dir[1] : dir[1];
    const key = `${Math.round(sx * 1e7)},${Math.round(sz * 1e7)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    slides.push({ to: [from.x + dir[0] * along, from.z + dir[1] * along], progress });
  }
  slides.sort((a, b) => b.progress - a.progress);
  for (const sl of slides) {
    const moved = tryMove(walk, from, sl.to);
    if (moved) return moved;
  }
  return from;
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
