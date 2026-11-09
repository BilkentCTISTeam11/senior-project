import { nextWallVisibility, type DollhouseBounds, type DollhouseRoomGeometry } from '@keyif/scene-engine';
import { homeToSpace } from '@keyif/scene-schema';

/** Pure helpers of the 3D home view (kept out of the lazy chunk's three.js code so they test without WebGL). */

/** The selected level and the ones below it (by `sortOrder`); an unknown level shows nothing. */
export function visibleRooms<R extends { levelId: string }>(
  rooms: readonly R[],
  levels: readonly { id: string; sortOrder: number }[],
  levelId: string,
): R[] {
  const top = levels.find((l) => l.id === levelId);
  if (!top) return [];
  const order = new Map(levels.map((l) => [l.id, l.sortOrder]));
  return rooms.filter((r) => (order.get(r.levelId) ?? Infinity) <= top.sortOrder);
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

/** Isometric camera position (azimuth 45 degrees, elevation 35 degrees) that fits the frame's sphere. */
export function isometricPosition(frame: DollhouseFrame): [number, number, number] {
  const distance = (frame.radius / Math.sin((FOV * Math.PI) / 360)) * 1.05;
  const [tx, ty, tz] = frame.target;
  return [
    tx + distance * Math.cos(ELEVATION) * Math.sin(AZIMUTH),
    ty + distance * Math.sin(ELEVATION),
    tz + distance * Math.cos(ELEVATION) * Math.cos(AZIMUTH),
  ];
}
