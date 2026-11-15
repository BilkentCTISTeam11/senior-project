import { spaceToHome, type Vec2 } from '@keyif/scene-schema';
import { pointInPolygon } from './polygon';

/**
 * E31: which stretches of a room's walls are OUTER walls of the home (nothing but the outside beyond them), as opposed to the
 * walls between two rooms. Pure plan geometry on the placed rooms; no three.js. The classic 3B draws the outer stretches at
 * full height (and fades them by `wallsFacingOut`), the inner ones stay at the low cut.
 */

/** A stretch `u0..u1` (metres from the wall's start, as `DollhouseWallLift`) of wall `wallIndex` of room `spaceId` with no room beyond it. */
export interface ExteriorWallRange {
  spaceId: string;
  wallIndex: number;
  u0: number;
  u1: number;
}

/** The part of `DollhouseRoomGeometry` the classification reads. */
export interface ExteriorWallRoom {
  spaceId: string;
  transform: { x: number; y: number; z: number; rotationY: number };
  height: number;
  walls: readonly { index?: number; start: Vec2; end: Vec2; inwardNormal: Vec2 }[];
  /** P3-3f: where a shared body replaces the wall there is a room beyond it by construction. */
  shared?: { intervals: readonly { wallIndex: number; u0: number; u1: number }[] };
}

/** A wall is sampled about this often along its length, metres. */
export const EXTERIOR_SAMPLE_STEP = 0.25;
/**
 * How far beyond the inner face the samples look for another room, metres: 0.2 finds a room scanned over this one (nested or
 * overlapping scans), 0.5 a neighbour behind a wall up to about 0.4 m thick.
 */
export const EXTERIOR_PROBES = [0.2, 0.5] as const;
/** Another room counts as "beyond the wall" only when it shares at least this much height with it, metres. */
export const EXTERIOR_MIN_HEIGHT_OVERLAP = 0.5;
/** An outer stretch shorter than this is dropped, unless it is the whole wall (a short jog between two outer walls), metres. */
export const EXTERIOR_MIN_RANGE = 0.3;

interface Placed {
  room: ExteriorWallRoom;
  polygon: Vec2[];
  y0: number;
  y1: number;
}

const toHome = (room: ExteriorWallRoom, p: Vec2): Vec2 => {
  const h = spaceToHome({ x: room.transform.x, z: room.transform.z, rotationY: room.transform.rotationY, elevation: 0 }, room.transform.y, p);
  return [h.x, h.z];
};

/**
 * The outer stretches of every wall of `rooms` (all the placed rooms of the home, every level: a tall hall that reaches into the
 * storey above counts as a neighbour there). A sample of a wall is INNER when a shared body replaces the wall at it, or when a
 * point `EXTERIOR_PROBES` metres beyond its inner face lies inside another room that overlaps the wall in height. Neighbouring
 * outer samples are merged; a stretch reaches the wall's end when its last sample does.
 */
export function exteriorWallRanges(rooms: readonly ExteriorWallRoom[]): ExteriorWallRange[] {
  const placed: Placed[] = rooms.map((room) => ({
    room,
    polygon: room.walls.map((w) => toHome(room, w.start)),
    y0: room.transform.y,
    y1: room.transform.y + room.height,
  }));
  const out: ExteriorWallRange[] = [];
  for (const me of placed) {
    const others = placed.filter((o) => o !== me && o.polygon.length >= 3 && Math.min(o.y1, me.y1) - Math.max(o.y0, me.y0) >= EXTERIOR_MIN_HEIGHT_OVERLAP);
    me.room.walls.forEach((w, i) => {
      const wallIndex = w.index ?? i;
      const a = toHome(me.room, w.start), b = toHome(me.room, w.end);
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (!(len > 1e-6)) return;
      const tip = toHome(me.room, [w.start[0] + w.inwardNormal[0], w.start[1] + w.inwardNormal[1]]);
      const nl = Math.hypot(tip[0] - a[0], tip[1] - a[1]);
      if (!(nl > 1e-9)) return;
      const nx = -(tip[0] - a[0]) / nl, nz = -(tip[1] - a[1]) / nl;
      const dx = (b[0] - a[0]) / len, dz = (b[1] - a[1]) / len;
      const replaced = (me.room.shared?.intervals ?? []).filter((iv) => iv.wallIndex === wallIndex);
      const count = Math.max(1, Math.round(len / EXTERIOR_SAMPLE_STEP));
      const step = len / count;
      const outer: boolean[] = [];
      for (let k = 0; k < count; k++) {
        const u = (k + 0.5) * step;
        const px = a[0] + dx * u, pz = a[1] + dz * u;
        const inner =
          replaced.some((iv) => u >= iv.u0 && u <= iv.u1) ||
          EXTERIOR_PROBES.some((d) => others.some((o) => pointInPolygon([px + nx * d, pz + nz * d], o.polygon)));
        outer.push(!inner);
      }
      for (let k = 0; k < count; k++) {
        if (!outer[k]) continue;
        let end = k;
        while (end + 1 < count && outer[end + 1]) end++;
        const u0 = k === 0 ? 0 : k * step;
        const u1 = end === count - 1 ? len : (end + 1) * step;
        if (u1 - u0 >= EXTERIOR_MIN_RANGE || (k === 0 && end === count - 1)) out.push({ spaceId: me.room.spaceId, wallIndex, u0, u1 });
        k = end;
      }
    });
  }
  return out;
}
