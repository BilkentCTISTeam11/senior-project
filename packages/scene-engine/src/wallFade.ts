import { spaceToHome, type Vec2 } from '@keyif/scene-schema';

/** P3-6o: view-dependent wall fade. Pure geometry; no three.js. */

/** Alpha of an occluding wall (same value as the room editor's INS-4 ghost). */
export const WALL_GHOST_ALPHA = 0.15;
/** Default ramp between opaque and ghost, ms. */
export const WALL_FADE_RAMP_MS = 120;
/** A camera this close (horizontally, m) to a wall inside its height range also fades it. */
export const WALL_NEAR_DISTANCE = 0.3;

/** A vertical rectangle in home coordinates: plan segment a-b, heights y0..y1. */
export type WallRect = { id: string; ax: number; az: number; bx: number; bz: number; y0: number; y1: number };

type P3 = readonly [number, number, number];
const EPS = 1e-9;

function segmentCrossesRect(c: P3, f: P3, w: WallRect): boolean {
  const ex = w.bx - w.ax;
  const ez = w.bz - w.az;
  const len = Math.hypot(ex, ez);
  if (len < 1e-6) return false;
  // Plane normal in plan (unit), signed distances of both ends.
  const nx = -ez / len;
  const nz = ex / len;
  const dc = nx * (c[0] - w.ax) + nz * (c[2] - w.az);
  const df = nx * (f[0] - w.ax) + nz * (f[2] - w.az);
  // Strictly between the endpoints: both ends clearly on opposite sides (an end on the plane is not a crossing).
  if (!((dc > EPS && df < -EPS) || (dc < -EPS && df > EPS))) return false;
  const t = dc / (dc - df);
  const px = c[0] + t * (f[0] - c[0]);
  const pz = c[2] + t * (f[2] - c[2]);
  const py = c[1] + t * (f[1] - c[1]);
  const u = ((px - w.ax) * ex + (pz - w.az) * ez) / len;
  return u >= 0 && u <= len && py >= w.y0 && py <= w.y1;
}

function planDistance(px: number, pz: number, w: WallRect): number {
  const ex = w.bx - w.ax;
  const ez = w.bz - w.az;
  const l2 = ex * ex + ez * ez;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - w.ax) * ex + (pz - w.az) * ez) / l2));
  return Math.hypot(px - (w.ax + t * ex), pz - (w.az + t * ez));
}

/**
 * Ids of the walls that stand between the camera and what the user looks at: the 3D segment from the camera to ANY
 * focus point crosses the wall's rectangle strictly between its endpoints, or the camera is within `nearWall` metres
 * (plan) of the wall while inside its height range. Zero-length walls are ignored.
 */
export function wallOccluders(input: {
  camera: readonly [number, number, number];
  focusPoints: readonly (readonly [number, number, number])[];
  walls: readonly WallRect[];
  nearWall?: number;
}): Set<string> {
  const { camera, focusPoints, walls } = input;
  const near = input.nearWall ?? WALL_NEAR_DISTANCE;
  const out = new Set<string>();
  for (const w of walls) {
    if (Math.hypot(w.bx - w.ax, w.bz - w.az) < 1e-6) continue;
    if (camera[1] >= w.y0 && camera[1] <= w.y1 && planDistance(camera[0], camera[2], w) <= near) {
      out.add(w.id);
      continue;
    }
    for (const f of focusPoints) {
      if (segmentCrossesRect(camera, f, w)) {
        out.add(w.id);
        break;
      }
    }
  }
  return out;
}

/** Moves `current` toward `target` linearly, (1 - WALL_GHOST_ALPHA) per `rampMs`; returns `target` exactly once reached. */
export function fadeStep(current: number, target: number, dtMs: number, rampMs: number = WALL_FADE_RAMP_MS): number {
  if (current === target) return target;
  const step = ((1 - WALL_GHOST_ALPHA) / Math.max(rampMs, 1e-6)) * Math.max(dtMs, 0);
  if (current < target) return current + step >= target - 1e-9 ? target : current + step;
  return current - step <= target + 1e-9 ? target : current - step;
}

/** Room walls (inner face) as home-frame rectangles; ids `${spaceId}:${wallIndex}` as the web wall registry uses them. */
export function roomWallRects(
  rooms: readonly {
    spaceId: string;
    transform: { x: number; z: number; rotationY: number; y: number };
    height: number;
    walls: readonly { start: readonly [number, number]; end: readonly [number, number]; index?: number }[];
  }[],
): WallRect[] {
  const out: WallRect[] = [];
  for (const r of rooms) {
    const t = { x: r.transform.x, z: r.transform.z, rotationY: r.transform.rotationY, elevation: 0 };
    r.walls.forEach((w, i) => {
      const a = spaceToHome(t, r.transform.y, w.start);
      const b = spaceToHome(t, r.transform.y, w.end);
      out.push({ id: `${r.spaceId}:${w.index ?? i}`, ax: a.x, az: a.z, bx: b.x, bz: b.z, y0: r.transform.y, y1: r.transform.y + r.height });
    });
  }
  return out;
}

/** Shared wall bodies: the polygon (A start, A end, B end, B start) is already in the home frame; its two long edges are emitted under `body:${id}`. */
export function bodyWallRects(
  bodies: readonly { id: string; polygon: readonly [Vec2, Vec2, Vec2, Vec2]; yMin: number; yMax: number }[],
): WallRect[] {
  const out: WallRect[] = [];
  for (const b of bodies) {
    const [p0, p1, p2, p3] = b.polygon;
    for (const [s, e] of [[p0, p1], [p2, p3]] as const) {
      out.push({ id: `body:${b.id}`, ax: s[0], az: s[1], bx: e[0], bz: e[1], y0: b.yMin, y1: b.yMax });
    }
  }
  return out;
}
