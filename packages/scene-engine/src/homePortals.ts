import type { Vec2 } from '@keyif/scene-schema';
import type { HomeWalk, WalkPortal, WalkStair } from './homeWalkTypes';
import type { Box } from './homeWalkMath';

/**
 * P3-7 S7 / S11e: portal culling for the home walk (pure, home frame, no three.js). Docs: P3-7-home-wide-design.md section 7.3 and
 * P3-7-S11-villa-walk.md section 8, specialised to a moving camera inside a villa. The walk draws only what a person standing at `pose`
 * and looking along `view` can see through the openings the engine already built (`HomeWalk.portals`, `HomeWalk.stairs`).
 *
 *  R1  The room the walker stands in (F) is always drawn; on a stair both ends of the stair are (the walker is between two floors).
 *  R2  Adjacency = the walk's portals between two different rooms (door, cased opening, shared-wall gap, near-door), on one level or joining
 *      two (a split level, a step into a room): the room behind is drawn from its own level. A gap in one room's own interior wall joins no
 *      rooms. Unplaced / undrawable rooms are not in the walk, so they never appear (R6). A balcony (an outdoor room) is a room like the others.
 *  R3  A portal lets its far room be drawn when it is an OPENING (`WalkPortal.kind`; without a kind: at least `OPEN_PLAN_MIN_WIDTH` wide):
 *      always; a DOOR when the camera is within `NEAR_PORTAL` of it (a turn would pop it in) or its quad lies in the view wedge (a closed
 *      door behind the walker shows nothing).
 *  R4  Depth 1 only, except a chain of OPENING portals (open plan), which goes on to depth 2.
 *  R5  Another level through a stair whose lower or upper room is drawn and whose body is in the view wedge or near (the room at the
 *      other end of the stair is a candidate too), and always while the walker is on the stair. Stairs of a neighbour room count.
 *  R5b Double-height voids (the gallery cut of `HomeWalk.rooms[].holes`, kind VOID): from the gallery the tall room below, from the tall room
 *      the gallery above, when the void is in the view wedge or near (standing under or beside it is near). Depth 1 only.
 *  R7  At most `maxFull` (3) rooms fully drawn: F first, then rooms in the view wedge before the rest, each group nearest first (a room
 *      seen straight ahead, also through two aligned openings, beats one behind the walker); the walk draws no proxies (a closed house
 *      shows nothing through its walls, unlike the overview). `opts.hold` rooms (the grace of `walkVisibleSetHeld`) come on top of the cap.
 *  R8  The budget of R7 wins over R2-R5.
 *
 * Without a `view` (a pose not yet known) every portal counts as in view: the set is the topological one.
 */

/** A portal at least this wide (m) is an open-plan opening, not a door. */
export const OPEN_PLAN_MIN_WIDTH = 1.5;
/** A portal whose aperture is this close to the camera (m) counts as in view whatever the heading. */
export const NEAR_PORTAL = 1.5;
/** Rooms fully drawn at most (R7). */
export const MAX_FULL_ROOMS = 3;
/** Default half angle (rad) of the view wedge: a 120 degree wedge, wider than any phone's horizontal field of view. */
export const DEFAULT_VIEW_HALF_ANGLE = Math.PI / 3;

export interface PortalView {
  /** The camera in the home frame. */
  x: number;
  z: number;
  /** The camera's yaw (three.js `rotation.y`, 0 looks down -Z): the floor heading is `(-sin yaw, -cos yaw)`. */
  yaw: number;
  /** Half angle (rad) of the view wedge; default `DEFAULT_VIEW_HALF_ANGLE`. */
  halfAngle?: number;
}

export interface PortalPose {
  x: number;
  z: number;
  spaceId: string | null;
  levelId: string | null;
  stairId: string | null;
}

export interface PortalOptions {
  /** R7; default `MAX_FULL_ROOMS`. */
  maxFull?: number;
  /** Rooms kept drawn on top of the cap (the grace of `walkVisibleSetHeld`); unknown ids are ignored. */
  hold?: readonly string[];
}

export interface WalkVisibleSet {
  /** The rooms (space ids) drawn fully, the walker's first. */
  full: string[];
  /** The stairs (connection ids) whose meshes are drawn. */
  stairs: string[];
  /** The levels the drawn rooms are on. */
  levels: string[];
}

const wrap = (a: number): number => {
  let r = a;
  while (r > Math.PI) r -= 2 * Math.PI;
  while (r <= -Math.PI) r += 2 * Math.PI;
  return r;
};

const dist = (view: { x: number; z: number }, p: Vec2): number => Math.hypot(p[0] - view.x, p[1] - view.z);

const boxDistance = (view: { x: number; z: number }, b: Box): number => {
  const dx = Math.max(b.x0 - view.x, 0, view.x - b.x1);
  const dz = Math.max(b.z0 - view.z, 0, view.z - b.z1);
  return Math.hypot(dx, dz);
};

/** Whether any part of the ring lies in the wedge. */
function ringInWedge(view: PortalView, ring: readonly Vec2[]): boolean {
  const half = view.halfAngle ?? DEFAULT_VIEW_HALF_ANGLE;
  const heading = Math.atan2(-Math.cos(view.yaw), -Math.sin(view.yaw)); // the floor direction (-sin, -cos) as an angle from +x towards +z
  let left = false;
  let right = false;
  for (const p of ring) {
    const a = wrap(Math.atan2(p[1] - view.z, p[0] - view.x) - heading);
    if (Math.abs(a) <= half) return true;
    if (Math.abs(a) < Math.PI / 2) {
      if (a > 0) left = true;
      else right = true;
    }
  }
  // Both ends beyond the wedge on opposite sides, still ahead of the walker: the aperture spans the heading.
  return left && right;
}

/** Whether any part of the polygon lies in the wedge (or the camera is next to it). Conservative: it errs on the side of drawing. */
const polygonInView = (view: PortalView, ring: readonly Vec2[], box: Box): boolean => boxDistance(view, box) < NEAR_PORTAL || ringInWedge(view, ring);

const stairRing = (stair: WalkStair): readonly Vec2[] => (stair.footprint.length > 0 ? stair.footprint : stair.pieces.flatMap((p) => p.poly));

/** An edge of the room graph: a portal, or a double-height void joining the gallery above with the tall room below. */
interface Link {
  a: string;
  b: string;
  /** Always open: an OPENING portal (it shows the far room whatever the heading, and chains). */
  open: boolean;
  ring: readonly Vec2[];
  box: Box;
  centre: Vec2;
}
interface Index {
  roomById: Map<string, HomeWalk['rooms'][number]>;
  links: Link[];
  byRoom: Map<string, Link[]>;
}

/** Unknown kind (a hand-built portal): the width decides, as before the kind existed. */
const isOpenPortal = (p: WalkPortal): boolean => (p.kind ? p.kind === 'OPENING' : p.width >= OPEN_PLAN_MIN_WIDTH);

const boxCentre = (b: Box): Vec2 => [(b.x0 + b.x1) / 2, (b.z0 + b.z1) / 2];

/** A void hole's `sourceId` is `SPACE:${tallSpaceId}:${upperLevelId}` (`homeVoids`): the tall room it opens over. */
function tallRoomOf(sourceId: string, upperLevelId: string): string | null {
  const suffix = `:${upperLevelId}`;
  return sourceId.startsWith('SPACE:') && sourceId.endsWith(suffix) ? sourceId.slice(6, sourceId.length - suffix.length) : null;
}

/** The double-height voids of a walk as room pairs: `upperSpaceId` is the gallery room whose floor is cut, `lowerSpaceId` the tall room. */
export interface WalkVoidLink {
  upperSpaceId: string;
  lowerSpaceId: string;
  ring: readonly Vec2[];
  box: Box;
}
const voidCache = new WeakMap<HomeWalk, WalkVoidLink[]>();
export function walkVoidLinks(walk: HomeWalk): WalkVoidLink[] {
  const hit = voidCache.get(walk);
  if (hit) return hit;
  const ids = new Set(walk.rooms.map((r) => r.spaceId));
  const out: WalkVoidLink[] = [];
  for (const r of walk.rooms) {
    for (const h of r.holes) {
      if (h.kind !== 'VOID') continue;
      const tall = tallRoomOf(h.sourceId, r.levelId);
      if (tall && tall !== r.spaceId && ids.has(tall)) out.push({ upperSpaceId: r.spaceId, lowerSpaceId: tall, ring: h.ring, box: h.box });
    }
  }
  voidCache.set(walk, out);
  return out;
}

const indexCache = new WeakMap<HomeWalk, Index>();
function indexOf(walk: HomeWalk): Index {
  const hit = indexCache.get(walk);
  if (hit) return hit;
  const roomById = new Map(walk.rooms.map((r) => [r.spaceId, r]));
  const links: Link[] = [];
  for (const p of walk.portals) {
    if (p.spaceAId === p.spaceBId) continue; // a gap in one room's own wall
    links.push({ a: p.spaceAId, b: p.spaceBId, open: isOpenPortal(p), ring: p.quad, box: p.box, centre: p.centre });
  }
  for (const v of walkVoidLinks(walk)) links.push({ a: v.upperSpaceId, b: v.lowerSpaceId, open: false, ring: v.ring, box: v.box, centre: boxCentre(v.box) });
  const byRoom = new Map<string, Link[]>();
  for (const l of links) {
    for (const id of [l.a, l.b]) {
      const list = byRoom.get(id);
      if (list) list.push(l);
      else byRoom.set(id, [l]);
    }
  }
  const made = { roomById, links, byRoom };
  indexCache.set(walk, made);
  return made;
}

/** Candidate rooms: in the wedge first (a room looked at), then nearest to the way in. */
interface Found {
  id: string;
  wedge: boolean;
  d: number;
}
const better = (x: Found, y: Found): boolean => (x.wedge !== y.wedge ? x.wedge : x.d < y.d - 1e-9);

export function walkVisibleSet(walk: HomeWalk, pose: PortalPose, view?: PortalView, opts: PortalOptions = {}): WalkVisibleSet {
  const maxFull = Math.max(1, opts.maxFull ?? MAX_FULL_ROOMS);
  const { roomById, byRoom } = indexOf(walk);
  const onStair = pose.stairId ? walk.stairs.find((s) => s.connectionId === pose.stairId) : undefined;

  // R1: the walker's room(s).
  const seeds: string[] = [];
  const addSeed = (id: string | null) => { if (id && roomById.has(id) && !seeds.includes(id)) seeds.push(id); };
  addSeed(pose.spaceId);
  if (onStair) { addSeed(onStair.lowerSpaceId); addSeed(onStair.upperSpaceId); }
  if (seeds.length === 0) {
    // No room under the walker (an unknown pose): the topological fallback is the whole level, so nothing vanishes.
    const level = pose.levelId;
    const all = walk.rooms.filter((r) => r.levelId === level).map((r) => r.spaceId);
    return { full: all, stairs: [], levels: level ? [level] : [] };
  }

  // R2-R5b: links, depth 1 (depth 2 along OPENING portals).
  const found = new Map<string, Found>(seeds.map((id) => [id, { id, wedge: true, d: -1 }]));
  const offer = (c: Found): boolean => {
    const old = found.get(c.id);
    if (!old) { found.set(c.id, c); return true; }
    if (!seeds.includes(c.id) && better(c, old)) found.set(c.id, c);
    return false;
  };
  const viaOpen = new Set<string>();
  let frontier = [...seeds];
  for (let depth = 1; depth <= 2 && frontier.length > 0; depth++) {
    const next: string[] = [];
    for (const from of frontier) {
      if (depth === 2 && !viaOpen.has(from)) continue; // R4: only a chain of open portals goes on
      for (const l of byRoom.get(from) ?? []) {
        const to = l.a === from ? l.b : l.a;
        if (!roomById.has(to) || seeds.includes(to)) continue;
        if (depth === 2 && !l.open) continue;
        if (view && !l.open && !polygonInView(view, l.ring, l.box)) continue; // R3
        const isNew = offer({ id: to, wedge: view ? ringInWedge(view, l.ring) : true, d: view ? dist(view, l.centre) : 0 });
        if (l.open) viaOpen.add(to);
        if (isNew) next.push(to);
      }
    }
    frontier = next;
  }

  // R5: stairs of any room found so far (the walker's and the neighbours'): the room at the other end is a candidate.
  const stairs = new Set<string>();
  for (const s of walk.stairs) {
    const ends = [s.lowerSpaceId, s.upperSpaceId];
    if (!ends.some((id) => found.has(id))) continue;
    const here = onStair?.connectionId === s.connectionId;
    if (!here && view && !(boxDistance(view, s.box) < NEAR_PORTAL || ringInWedge(view, stairRing(s)))) continue;
    stairs.add(s.connectionId);
    const wedge = view ? ringInWedge(view, stairRing(s)) : true;
    for (const id of ends) if (roomById.has(id) && !found.has(id)) found.set(id, { id, wedge, d: view ? boxDistance(view, s.box) : 0 });
  }

  // R7 / R8: F first, then rooms in the wedge, then the nearest.
  const first = seeds.filter((id) => found.has(id));
  const rest = [...found.values()].filter((f) => !seeds.includes(f.id)).sort((a, b) => (a.wedge !== b.wedge ? (a.wedge ? -1 : 1) : a.d - b.d || (a.id < b.id ? -1 : 1))).map((f) => f.id);
  const full = [...first, ...rest].slice(0, Math.max(maxFull, seeds.length));
  for (const id of opts.hold ?? []) if (roomById.has(id) && !full.includes(id)) full.push(id);
  const drawn = new Set(full);
  return {
    full,
    stairs: [...stairs].filter((id) => {
      const s = walk.stairs.find((x) => x.connectionId === id)!;
      return drawn.has(s.lowerSpaceId) || drawn.has(s.upperSpaceId);
    }),
    levels: [...new Set(full.map((id) => roomById.get(id)!.levelId))].sort(),
  };
}

/** A room that dropped out of the set stays drawn for this long (ms) ... */
export const HOLD_MS = 300;
/** ... or until the walker has turned this far (rad) since, whichever comes first. */
export const HOLD_TURN = 0.3;

/** The memory of `walkVisibleSetHeld`: what was drawn last and when each room dropped out. Reset it on a teleport. */
export interface VisibleHold {
  shown: string[];
  out: Map<string, { t: number; yaw: number }>;
}
export const newVisibleHold = (): VisibleHold => ({ shown: [], out: new Map() });

/**
 * `walkVisibleSet` with a short grace so a room at the edge of the cap or of the wedge does not flicker: a room that was drawn and drops out
 * stays for `HOLD_MS` or `HOLD_TURN` (the walker's own room never drops out). The held rooms come on top of the cap, so up to
 * `maxFull + held` rooms are drawn for a moment. `pending` says a held room is still counting down (the caller needs another frame).
 */
export function walkVisibleSetHeld(walk: HomeWalk, pose: PortalPose, view: PortalView | undefined, hold: VisibleHold, nowMs: number, opts: PortalOptions = {}): { set: WalkVisibleSet; pending: boolean } {
  const raw = walkVisibleSet(walk, pose, view, opts);
  const inRaw = new Set(raw.full);
  const yaw = view?.yaw ?? 0;
  for (const id of hold.shown) if (!inRaw.has(id) && !hold.out.has(id)) hold.out.set(id, { t: nowMs, yaw });
  const held: string[] = [];
  for (const [id, o] of [...hold.out]) {
    if (inRaw.has(id) || nowMs - o.t >= HOLD_MS || Math.abs(wrap(yaw - o.yaw)) >= HOLD_TURN) hold.out.delete(id);
    else held.push(id);
  }
  const set = held.length > 0 ? walkVisibleSet(walk, pose, view, { ...opts, hold: held }) : raw;
  hold.shown = set.full;
  return { set, pending: held.length > 0 };
}

/** The levels (other than `levelId`) joined to it by a two-level portal or a double-height void: what a walker on `levelId` may see into. */
export function walkLinkedLevels(walk: HomeWalk, levelId: string): string[] {
  const level = new Map(walk.rooms.map((r) => [r.spaceId, r.levelId]));
  const out = new Set<string>();
  for (const p of walk.portals) if (p.levelIds.includes(levelId)) for (const id of p.levelIds) out.add(id);
  for (const v of walkVoidLinks(walk)) {
    const up = level.get(v.upperSpaceId), low = level.get(v.lowerSpaceId);
    if (up === levelId && low) out.add(low);
    if (low === levelId && up) out.add(up);
  }
  out.delete(levelId);
  return [...out].sort();
}
