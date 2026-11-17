import type { Vec2 } from '@keyif/scene-schema';
import type { HomeWalk, WalkPortal, WalkStair } from './homeWalkTypes';
import type { Box } from './homeWalkMath';

/**
 * P3-7 S7 / S11e: portal culling for the home walk (pure, home frame, no three.js). Docs: P3-7-home-wide-design.md section 7.3 and
 * P3-7-S11-villa-walk.md section 8, specialised to a moving camera inside a villa. The walk draws only what a person standing at `pose`
 * and looking along `view` can see through the openings the engine already built (`HomeWalk.portals`, `HomeWalk.stairs`).
 *
 *  R1  The room the walker stands in (F) is always drawn; on a stair both ends of the stair are (the walker is between two floors).
 *  R2  Adjacency = the walk's portals between two different rooms of one level (door, cased opening, shared-wall gap). A gap in one
 *      room's own interior wall joins no rooms. Unplaced / undrawable rooms are not in the walk, so they never appear (R6).
 *  R3  A portal lets its far room be drawn when it is WIDE (an open-plan cased opening, >= `OPEN_PLAN_MIN_WIDTH`: always), or the camera is
 *      within `NEAR_PORTAL` of it (a turn would pop it in), or its quad lies in the view wedge (a closed door behind the walker shows nothing).
 *  R4  Depth 1 only, except a chain of wide portals (open plan), which goes on to depth 2.
 *  R5  Another level only through a stair of the walker's room whose body is in the view wedge or near (the room at the other end of the
 *      stair), and always while the walker is on the stair.
 *  R7  At most `maxFull` (3) rooms fully drawn: F and the nearest others; the walk draws no proxies (a closed house shows nothing
 *      through its walls, unlike the overview).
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

/** Whether any part of the polygon lies in the wedge (or the camera is next to it). Conservative: it errs on the side of drawing. */
function polygonInView(view: PortalView, ring: readonly Vec2[], box: Box): boolean {
  if (boxDistance(view, box) < NEAR_PORTAL) return true;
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

const isWide = (p: WalkPortal): boolean => p.width >= OPEN_PLAN_MIN_WIDTH;

function stairInView(view: PortalView | undefined, stair: WalkStair): boolean {
  if (!view) return true;
  return polygonInView(view, stair.footprint.length > 0 ? stair.footprint : stair.pieces.flatMap((p) => p.poly), stair.box);
}

export function walkVisibleSet(walk: HomeWalk, pose: PortalPose, view?: PortalView, opts: PortalOptions = {}): WalkVisibleSet {
  const maxFull = Math.max(1, opts.maxFull ?? MAX_FULL_ROOMS);
  const roomById = new Map(walk.rooms.map((r) => [r.spaceId, r]));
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

  // R2-R4: portals, depth 1 (depth 2 along wide portals). `at` = how far the camera is from the way in (R7's order).
  type Found = { id: string; d: number };
  const found = new Map<string, Found>(seeds.map((id) => [id, { id, d: -1 }]));
  const same = walk.portals.filter((p) => p.spaceAId !== p.spaceBId && p.levelIds.length === 1);
  const viaWide = new Set<string>();
  let frontier = [...seeds];
  for (let depth = 1; depth <= 2 && frontier.length > 0; depth++) {
    const next: string[] = [];
    for (const from of frontier) {
      if (depth === 2 && !viaWide.has(from)) continue; // R4: only a chain of wide portals goes on
      for (const p of same) {
        const to = p.spaceAId === from ? p.spaceBId : p.spaceBId === from ? p.spaceAId : null;
        if (!to || found.has(to) || !roomById.has(to)) continue;
        if (depth === 2 && !isWide(p)) continue;
        if (view && !isWide(p) && !polygonInView(view, p.quad, p.box)) continue; // R3
        found.set(to, { id: to, d: view ? dist(view, p.centre) : 0 });
        if (isWide(p)) viaWide.add(to);
        next.push(to);
      }
    }
    frontier = next;
  }

  // R5: stairs of the walker's rooms.
  const stairs = new Set<string>();
  for (const s of walk.stairs) {
    const lowerSeed = seeds.includes(s.lowerSpaceId);
    const upperSeed = seeds.includes(s.upperSpaceId);
    if (!lowerSeed && !upperSeed) continue;
    const here = onStair?.connectionId === s.connectionId;
    if (!here && !stairInView(view, s)) continue;
    stairs.add(s.connectionId);
    for (const id of [s.lowerSpaceId, s.upperSpaceId]) {
      if (roomById.has(id) && !found.has(id)) found.set(id, { id, d: view ? boxDistance(view, s.box) : 0 });
    }
  }

  // R7 / R8: F first, then the nearest.
  const first = seeds.filter((id) => found.has(id));
  const rest = [...found.values()].filter((f) => !seeds.includes(f.id)).sort((a, b) => a.d - b.d || (a.id < b.id ? -1 : 1)).map((f) => f.id);
  const full = [...first, ...rest].slice(0, Math.max(maxFull, seeds.length));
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
