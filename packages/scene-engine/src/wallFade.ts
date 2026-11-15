import { spaceToHome, type Vec2 } from '@keyif/scene-schema';

/** P3-6o: view-dependent wall fade. Pure geometry; no three.js. */

/** Alpha of an occluding wall. Owner decision 2026-11-14: fully transparent (was 0.15, the room editor's INS-4 ghost). */
export const WALL_GHOST_ALPHA = 0;
/** Default ramp between opaque and ghost, ms. */
export const WALL_FADE_RAMP_MS = 120;
/** A camera this close (horizontally, m) to a wall inside its height range also fades it. */
export const WALL_NEAR_DISTANCE = 0.3;

/** E31: a camera this far (m, plan) beyond a wall's outer face sees its outer side; inside the band the last state stands. */
export const WALL_FACING_MARGIN = 0.05;

/**
 * A vertical rectangle in home coordinates: plan segment a-b, heights y0..y1.
 * E31: `nx`/`nz` is the unit plan normal pointing OUT of the wall's room (a room wall has an outer side); a shared body
 * (the one wall between two rooms) has none.
 */
export type WallRect = { id: string; ax: number; az: number; bx: number; bz: number; y0: number; y1: number; nx?: number; nz?: number };

type P3 = readonly [number, number, number];
const EPS = 1e-9;

/**
 * Hysteresis of `wallOccluders` for a wall that is already hidden: its rectangle is this much (m) bigger along and above/below it,
 * and the camera may be this far on the focus side of its plane, before it counts as clear. A camera sliding along an edge of the
 * rectangle then does not flip the wall every few frames (each flip restarts the ramp, which reads as flicker).
 */
export const WALL_OCCLUDER_HOLD = 0.12;

function segmentCrossesRect(c: P3, f: P3, w: WallRect, hold = 0): boolean {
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
  if (!((dc > EPS - hold && df < -EPS) || (dc < -EPS + hold && df > EPS))) return false;
  const t = Math.min(1, Math.max(0, dc / (dc - df)));
  const px = c[0] + t * (f[0] - c[0]);
  const pz = c[2] + t * (f[2] - c[2]);
  const py = c[1] + t * (f[1] - c[1]);
  const u = ((px - w.ax) * ex + (pz - w.az) * ez) / len;
  return u >= -hold && u <= len + hold && py >= w.y0 - hold && py <= w.y1 + hold;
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
  /** The result of the previous evaluation: those walls get the `WALL_OCCLUDER_HOLD` margin (hysteresis). */
  previous?: ReadonlySet<string>;
  /**
   * P3-6p: ids that skip the focus-point test (the near-camera rule still applies). The open room's walls fade only while the camera
   * sees their outer side: an orbit target beyond the wall you stand in front of must not hide it.
   */
  segmentExempt?: ReadonlySet<string>;
}): Set<string> {
  const { camera, focusPoints, walls } = input;
  const near = input.nearWall ?? WALL_NEAR_DISTANCE;
  const out = new Set<string>();
  for (const w of walls) {
    if (Math.hypot(w.bx - w.ax, w.bz - w.az) < 1e-6) continue;
    const hold = input.previous?.has(w.id) ? WALL_OCCLUDER_HOLD : 0;
    if (camera[1] >= w.y0 - hold && camera[1] <= w.y1 + hold && planDistance(camera[0], camera[2], w) <= (near > 0 ? near + hold : near)) {
      out.add(w.id);
      continue;
    }
    if (input.segmentExempt?.has(w.id)) continue;
    for (const f of focusPoints) {
      if (segmentCrossesRect(camera, f, w, hold)) {
        out.add(w.id);
        break;
      }
    }
  }
  return out;
}

/**
 * E31: the room editor's cut-away rule for the home views: ids of the room walls whose OUTER side the camera sees (it is more
 * than `margin` metres beyond the wall plane, on the side away from the wall's room, in plan; the camera height does not matter).
 * Within `margin` of the plane a wall keeps its last state (`previous`), so it does not flicker while the camera crosses the plane.
 * Walls without a normal (shared bodies) and zero-length walls never face out.
 */
export function wallsFacingOut(
  camera: readonly [number, number, number],
  walls: readonly WallRect[],
  previous?: ReadonlySet<string>,
  margin: number = WALL_FACING_MARGIN,
): Set<string> {
  const out = new Set<string>();
  for (const w of walls) {
    if (w.nx === undefined || w.nz === undefined) continue;
    if (Math.hypot(w.bx - w.ax, w.bz - w.az) < 1e-6) continue;
    const d = w.nx * (camera[0] - w.ax) + w.nz * (camera[2] - w.az);
    if (d > margin || (d >= -margin && previous?.has(w.id))) out.add(w.id);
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

/**
 * Room walls (inner face) as home-frame rectangles; ids `${spaceId}:${wallIndex}` as the web wall registry uses them.
 * E31: a wall that carries its `inwardNormal` (room frame, as `wallsOf` gives it) gets the outward plan normal `nx`/`nz`.
 */
export function roomWallRects(
  rooms: readonly {
    spaceId: string;
    transform: { x: number; z: number; rotationY: number; y: number };
    height: number;
    walls: readonly { start: readonly [number, number]; end: readonly [number, number]; index?: number; inwardNormal?: readonly [number, number] }[];
  }[],
): WallRect[] {
  const out: WallRect[] = [];
  for (const r of rooms) {
    const t = { x: r.transform.x, z: r.transform.z, rotationY: r.transform.rotationY, elevation: 0 };
    r.walls.forEach((w, i) => {
      const a = spaceToHome(t, r.transform.y, w.start);
      const b = spaceToHome(t, r.transform.y, w.end);
      const rect: WallRect = { id: `${r.spaceId}:${w.index ?? i}`, ax: a.x, az: a.z, bx: b.x, bz: b.z, y0: r.transform.y, y1: r.transform.y + r.height };
      if (w.inwardNormal) {
        // The normal as a direction: the image of (start + n) minus the image of start (the transform is rigid, so it stays a unit vector).
        const tip = spaceToHome(t, r.transform.y, [w.start[0] + w.inwardNormal[0], w.start[1] + w.inwardNormal[1]]);
        const ix = tip.x - a.x, iz = tip.z - a.z;
        const len = Math.hypot(ix, iz);
        if (len > 1e-9) { rect.nx = -ix / len; rect.nz = -iz / len; }
      }
      out.push(rect);
    });
  }
  return out;
}

/**
 * P3-6p: the outward unit plan normal of one face of a shared body: `face` = the face's two polygon points, `other` = the opposite
 * face's. The sign is chosen so that the normal points to the other face (independent of the polygon's winding); null for a degenerate face.
 */
function faceNormalToward(face: readonly [Vec2, Vec2], other: readonly [Vec2, Vec2]): [number, number] | null {
  const ex = face[1][0] - face[0][0], ez = face[1][1] - face[0][1];
  const len = Math.hypot(ex, ez);
  if (len < 1e-9) return null;
  let nx = -ez / len, nz = ex / len;
  const mx = (other[0][0] + other[1][0]) / 2 - (face[0][0] + face[1][0]) / 2;
  const mz = (other[0][1] + other[1][1]) / 2 - (face[0][1] + face[1][1]) / 2;
  if (nx * mx + nz * mz < 0) { nx = -nx; nz = -nz; }
  return [nx, nz];
}

/**
 * Shared wall bodies: the polygon (A start, A end, B end, B start) is already in the home frame; its two long edges are emitted under `body:${id}`.
 * P3-6p: `inside` names, per body id, the room that is OPEN ('a' or 'b'): the edge on that room's face (A: polygon[0]->[1], B: polygon[2]->[3])
 * gets the unit normal pointing to the other face, so `wallsFacingOut` fades the body while the camera is on the neighbour's side. Only that
 * ONE edge carries a normal (two opposite normals under one id would fade the body from both sides). Without `inside` a body has none.
 */
export function bodyWallRects(
  bodies: readonly { id: string; polygon: readonly [Vec2, Vec2, Vec2, Vec2]; yMin: number; yMax: number }[],
  inside?: ReadonlyMap<string, 'a' | 'b'>,
): WallRect[] {
  const out: WallRect[] = [];
  for (const b of bodies) {
    const [p0, p1, p2, p3] = b.polygon;
    const side = inside?.get(b.id);
    const edges = [
      { s: p0, e: p1, n: side === 'a' ? faceNormalToward([p0, p1], [p3, p2]) : null },
      { s: p2, e: p3, n: side === 'b' ? faceNormalToward([p2, p3], [p0, p1]) : null },
    ];
    for (const { s, e, n } of edges) {
      out.push({ id: `body:${b.id}`, ax: s[0], az: s[1], bx: e[0], bz: e[1], y0: b.yMin, y1: b.yMax, ...(n ? { nx: n[0], nz: n[1] } : {}) });
    }
  }
  return out;
}
