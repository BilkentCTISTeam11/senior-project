import { homeWalkProbe, type HomeWalk, type WalkPose, type WalkSpawn } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';

/**
 * P3-7 S11d polish: where the walker stands and which way it faces when it arrives in a room (spawn, teleport, "Başa dön"). The engine's own look
 * is "toward the room's middle", which for a room entered at a corner can be a wall. Pure (no three): the order is
 *  1. a room that holds the START of a stair: stand `RUN_UP` m before the foot, looking up the flight (the only line that climbs: a stair is a wall
 *     from the side), when that spot is valid; else look at the foot;
 *  2. a room with a door / portal: look at the widest aperture (ties: lowest id);
 *  3. else the longest open direction (36 rays against the walls and obstacles of the level), ties toward the engine's own look.
 */
export interface WalkArrival {
  pose: WalkPose;
  /** Unit direction on the floor (home frame). */
  look: Vec2;
}

/** How far before the foot of a stair the walker is put (m), tried in this order. */
const RUN_UPS = [1.2, 1.0, 0.8, 0.6] as const;
const RAYS = 36;
const MIN_DISTANCE = 0.3;

const unit = (v: Vec2): Vec2 | null => {
  const l = Math.hypot(v[0], v[1]);
  return l < 1e-9 ? null : [v[0] / l, v[1] / l];
};

/** Distance along the ray `from + t * dir` to the nearest of `segments` (Infinity when none is hit). */
function rayDistance(from: Vec2, dir: Vec2, segments: readonly { a: Vec2; b: Vec2 }[]): number {
  let best = Infinity;
  for (const { a, b } of segments) {
    const ex = b[0] - a[0], ez = b[1] - a[1];
    const den = dir[0] * ez - dir[1] * ex;
    if (Math.abs(den) < 1e-12) continue;
    const ax = a[0] - from[0], az = a[1] - from[1];
    const t = (ax * ez - az * ex) / den;
    const u = (ax * dir[1] - az * dir[0]) / den;
    if (t > 1e-6 && u >= 0 && u <= 1 && t < best) best = t;
  }
  return best;
}

export function walkArrival(walk: HomeWalk, spaceId: string, spawn: WalkSpawn): WalkArrival {
  const keep: WalkArrival = { pose: spawn, look: spawn.look };
  const room = walk.rooms.find((r) => r.spaceId === spaceId);
  if (!room || spawn.spaceId !== spaceId) return keep;

  // 1. The foot of a stair that starts in this room.
  const stair = walk.stairs.filter((s) => s.lowerSpaceId === spaceId).sort((a, b) => (a.connectionId < b.connectionId ? -1 : 1))[0];
  const flight = stair?.pieces.find((p) => p.flight)?.flight;
  if (stair && flight) {
    const dir = unit(flight.dir);
    if (dir) {
      for (const d of RUN_UPS) {
        const point: Vec2 = [flight.start[0] - dir[0] * d, flight.start[1] - dir[1] * d];
        const pose = homeWalkProbe(walk, point, spawn.y);
        if (pose && pose.spaceId === spaceId && !pose.stairId && pose.levelId === spawn.levelId) return { pose, look: dir };
      }
      const toFoot = unit([flight.start[0] - spawn.x, flight.start[1] - spawn.z]);
      if (toFoot && Math.hypot(flight.start[0] - spawn.x, flight.start[1] - spawn.z) > MIN_DISTANCE) return { pose: spawn, look: toFoot };
    }
  }

  // 2. The widest door / portal of the room.
  const portals = walk.portals
    .filter((p) => (p.spaceAId === spaceId || p.spaceBId === spaceId) && p.spaceAId !== p.spaceBId)
    .sort((a, b) => b.width - a.width || (a.id < b.id ? -1 : 1));
  for (const p of portals) {
    const to: Vec2 = [p.centre[0] - spawn.x, p.centre[1] - spawn.z];
    const look = unit(to);
    if (look && Math.hypot(to[0], to[1]) > MIN_DISTANCE) return { pose: spawn, look };
  }

  // 3. The longest open direction.
  const segments = walk.blockers[room.levelId] ?? [];
  const from: Vec2 = [spawn.x, spawn.z];
  let bestLook: Vec2 = spawn.look;
  let bestDistance = -1;
  for (let i = 0; i < RAYS; i++) {
    const angle = (i / RAYS) * Math.PI * 2;
    const dir: Vec2 = [Math.cos(angle), Math.sin(angle)];
    const d = rayDistance(from, dir, segments);
    const length = Number.isFinite(d) ? d : 0;
    const better = length > bestDistance + 1e-6 || (Math.abs(length - bestDistance) <= 1e-6 && dir[0] * spawn.look[0] + dir[1] * spawn.look[1] > bestLook[0] * spawn.look[0] + bestLook[1] * spawn.look[1]);
    if (better) { bestDistance = length; bestLook = dir; }
  }
  return bestDistance > 0 ? { pose: spawn, look: bestLook } : keep;
}
