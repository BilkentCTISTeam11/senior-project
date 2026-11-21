import { nextWallVisibility, rotatePlanPoint, type DollhouseBounds, type DollhouseRoomGeometry } from '@keyif/scene-engine';
import { homeToSpace } from '@keyif/scene-schema';

/** Pure helpers of the 3D home view (kept out of the lazy chunk's three.js code so they test without WebGL). */

/** `upTo`: the chosen level and the ones below it (default); `only`: exactly the chosen level. */
export type LevelMode = 'upTo' | 'only';

/** The selected level (`only`) or it and the ones below it (`upTo`, by `sortOrder`); an unknown level shows nothing. */
export function visibleRooms<R extends { levelId: string }>(
  rooms: readonly R[],
  levels: readonly { id: string; sortOrder: number }[],
  levelId: string,
  levelMode: LevelMode = 'upTo',
): R[] {
  const top = levels.find((l) => l.id === levelId);
  if (!top) return [];
  if (levelMode === 'only') return rooms.filter((r) => r.levelId === levelId);
  const order = new Map(levels.map((l) => [l.id, l.sortOrder]));
  return rooms.filter((r) => (order.get(r.levelId) ?? Infinity) <= top.sortOrder);
}

/**
 * The stairs that draw something for the chosen level. `upTo`: those whose lower level is at or below it. `only`: those
 * starting on it (drawn without their upper part) and those arriving on it (drawn as their upper part only, the stairwell
 * guard that stands on this level's floor); see `stairMainShown` / `upperLevelShown` for which part is drawn.
 */
export function visibleStairs<S extends { lowerLevelId: string; upperLevelId?: string }>(
  stairs: readonly S[],
  levels: readonly { id: string; sortOrder: number }[],
  levelId: string,
  levelMode: LevelMode = 'upTo',
): S[] {
  if (levelMode === 'only') {
    if (!levels.some((l) => l.id === levelId)) return [];
    return stairs.filter((s) => s.lowerLevelId === levelId || s.upperLevelId === levelId);
  }
  return visibleRooms(stairs.map((s) => ({ s, levelId: s.lowerLevelId })), levels, levelId, levelMode).map((r) => r.s);
}

/** Whether a stair's main part (the steps and rails from the lower floor) is drawn: its lower level is shown. */
export function stairMainShown(
  stair: { lowerLevelId: string },
  levels: readonly { id: string; sortOrder: number }[],
  levelId: string,
  levelMode: LevelMode = 'upTo',
): boolean {
  return visibleRooms([{ levelId: stair.lowerLevelId }], levels, levelId, levelMode).length > 0;
}

/** Whether a stair's upper level is shown (the optional `meshUpper` part is drawn only then). */
export function upperLevelShown(
  stair: { upperLevelId: string },
  levels: readonly { id: string; sortOrder: number }[],
  levelId: string,
  levelMode: LevelMode = 'upTo',
): boolean {
  return visibleRooms([{ levelId: stair.upperLevelId }], levels, levelId, levelMode).length > 0;
}

/** Highlight colours for the lower (blue) and upper (amber) room of a stair: a tint for the floor and a stronger edge. */
export const HIGHLIGHT_HEX = {
  lower: { floor: '#bcd7f2', edge: '#2f7fd0' },
  upper: { floor: '#f6d9a0', edge: '#d98a0a' },
} as const;

export interface HighlightSpaceIds {
  lower?: string;
  upper?: string;
}

/** Which highlight a room gets; a room that is both lower and upper (same id) shows the lower one. */
export function highlightOf(spaceId: string, ids: HighlightSpaceIds | undefined): 'lower' | 'upper' | null {
  if (!ids) return null;
  if (ids.lower === spaceId) return 'lower';
  if (ids.upper === spaceId) return 'upper';
  return null;
}

/** A camera pose: position and orbit target (home frame, metres). */
export interface CameraFrame {
  position: [number, number, number];
  target: [number, number, number];
}

export const FLY_MS = 400;

/** Ease-in-out (cubic), t clamped to 0..1. */
export function easeInOut(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

/** Linear blend of two camera poses; `t` is already eased (0 = from, 1 = to). */
export function lerpFrame(from: CameraFrame, to: CameraFrame, t: number): CameraFrame {
  const mix = (a: [number, number, number], b: [number, number, number]): [number, number, number] => [
    a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t,
  ];
  return { position: mix(from.position, to.position), target: mix(from.target, to.target) };
}

/** The orbit target limited to the home's box plus `margin` metres on each side (pan stays near the home). */
export function clampTarget(target: readonly [number, number, number], bounds: DollhouseBounds | null, margin = 1): [number, number, number] {
  if (!bounds) return [target[0], target[1], target[2]];
  const c = (v: number, lo: number, hi: number) => Math.min(hi + margin, Math.max(lo - margin, v));
  return [c(target[0], bounds.minX, bounds.maxX), c(target[1], bounds.minY, bounds.maxY), c(target[2], bounds.minZ, bounds.maxZ)];
}

/**
 * Which walls of a room draw for a camera at `camera` (home frame, x/z only): the camera goes into the room's frame
 * with `homeToSpace`, then the editor's hysteretic cut-away runs on the room's walls (index-aligned with `wallIndex`).
 */
export function roomWallVisibility(
  room: Pick<DollhouseRoomGeometry, 'transform' | 'walls'>,
  camera: { x: number; z: number },
  previous: readonly boolean[],
): boolean[] {
  const [x, z] = homeToSpace({ ...room.transform, elevation: 0 }, [camera.x, camera.z]);
  return nextWallVisibility(room.walls, { x, z }, previous);
}

export interface DollhouseFrame {
  target: [number, number, number];
  /** Half the box diagonal, metres. */
  radius: number;
}

/** The box of the shown rooms: the home's x/z extent (stable across level switches) and the shown rooms' heights. */
export function frameOf(bounds: DollhouseBounds | null, shown: readonly DollhouseRoomGeometry[], stairs: readonly { lowerY: number; upperY: number }[] = []): DollhouseFrame {
  if (!bounds || shown.length === 0) return { target: [0, 0, 0], radius: 5 };
  const minY = Math.min(...shown.map((r) => r.transform.y - 0.1), ...stairs.map((s) => s.lowerY - 0.1));
  const maxY = Math.max(...shown.map((r) => r.transform.y + r.height), ...stairs.map((s) => s.upperY));
  const dx = bounds.maxX - bounds.minX, dy = maxY - minY, dz = bounds.maxZ - bounds.minZ;
  return {
    target: [(bounds.minX + bounds.maxX) / 2, (minY + maxY) / 2, (bounds.minZ + bounds.maxZ) / 2],
    radius: Math.max(1, Math.hypot(dx, dy, dz) / 2),
  };
}

export const FOV = 40;
export const AZIMUTH = Math.PI / 4;
export const ELEVATION = (35 * Math.PI) / 180;

/**
 * Isometric camera position (azimuth 45 degrees, elevation 35 degrees) that fits the frame's sphere.
 * P3-6h: `viewAngle` (radians, `homeViewAngle`) measures the 45 degrees from the wall axes instead of home x/z, so the default
 * view looks at a home captured off axis corner-on, like the plan drawn aligned to its walls. With 0 (the default) nothing changes.
 */
export function isometricPosition(frame: DollhouseFrame, viewAngle = 0): [number, number, number] {
  const distance = (frame.radius / Math.sin((FOV * Math.PI) / 360)) * 1.05;
  const [tx, ty, tz] = frame.target;
  const horizontal = distance * Math.cos(ELEVATION);
  // The offset in the wall frame, turned back into the home frame (home = rotate(screen, -angle)).
  const [ox, oz] = rotatePlanPoint([horizontal * Math.sin(AZIMUTH), horizontal * Math.cos(AZIMUTH)], -(Number.isFinite(viewAngle) ? viewAngle : 0));
  return [tx + ox, ty + distance * Math.sin(ELEVATION), tz + oz];
}

/**
 * Where a ray (origin and direction, home frame) meets the horizontal plane `y = planeY`, as home `[x, z]`; null when the ray is
 * parallel to the plane or the plane is behind the origin. Used to move a stair under the pointer in 3B.
 */
export function rayPlanePoint(origin: readonly [number, number, number], direction: readonly [number, number, number], planeY: number): [number, number] | null {
  const dy = direction[1];
  if (!Number.isFinite(dy) || Math.abs(dy) < 1e-9) return null;
  const t = (planeY - origin[1]) / dy;
  if (!(t > 0) || !Number.isFinite(t)) return null;
  const x = origin[0] + direction[0] * t, z = origin[2] + direction[2] * t;
  return Number.isFinite(x) && Number.isFinite(z) ? [x, z] : null;
}

/** The pointer's position inside `rect` as normalised device coordinates (x right, y up, both -1..1); null for an empty rect. */
export function pointerNdc(rect: { left: number; top: number; width: number; height: number }, client: readonly [number, number]): [number, number] | null {
  if (!(rect.width > 0) || !(rect.height > 0)) return null;
  return [((client[0] - rect.left) / rect.width) * 2 - 1, -(((client[1] - rect.top) / rect.height) * 2 - 1)];
}

/** A pointer that moved less than this many pixels since it went down is a tap, not a drag. */
export const STAIR_DRAG_THRESHOLD = 4;
