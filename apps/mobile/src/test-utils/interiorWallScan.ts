import type { Vec2 } from '@keyif/scene-schema';
import { captureTransform } from '../capture/sample';
import type { CaptureResultV2, CaptureSurfaceV2 } from '../capture/types';

/** P3-2g §4 and §9: synthetic scans only (Q7). A room frame equals the world frame for an axis-aligned room at the origin. */
export type Kind = 'doors' | 'windows' | 'openings';
export const surface = (identifier: string, x: number, y: number, z: number, length: number, height: number, yaw: number, extra: Partial<CaptureSurfaceV2> = {}): CaptureSurfaceV2 => ({
  identifier, transform: captureTransform(x, y, z, yaw), dimensions: { x: length, y: height, z: 0 },
  confidence: 'high', story: 0, completedEdges: ['bottom', 'left', 'right', 'top'], ...extra,
});
/** A wall from `start` along yaw (world direction (cos yaw, −sin yaw)), `length` long. */
export const wallFrom = (id: string, start: Vec2, yaw: number, length: number, height = 2.7, extra: Partial<CaptureSurfaceV2> = {}) =>
  surface(id, start[0] + Math.cos(yaw) * length / 2, height / 2, start[1] - Math.sin(yaw) * length / 2, length, height, yaw, extra);
/** An opening on `wall`, `at` metres along it from its start. */
export const on = (id: string, wall: CaptureSurfaceV2, at: number, width = 0.9, height = 2.1, y = height / 2, extra: Partial<CaptureSurfaceV2> = {}) => {
  const yaw = Math.atan2(-wall.transform[2], wall.transform[0]);
  const length = wall.dimensions.x;
  const t = at - length / 2;
  return { ...surface(id, wall.transform[12] + Math.cos(yaw) * t, y, wall.transform[14] - Math.sin(yaw) * t, width, height, yaw, extra), parentIdentifier: wall.identifier };
};
export function room(corners: Vec2[] = [[0, 0], [6, 0], [6, 4], [0, 4]], height = 2.7): CaptureResultV2 {
  const outer = corners.map((p, i) => {
    const q = corners[(i + 1) % corners.length]!;
    return wallFrom(`outer-${i}`, p, Math.atan2(-(q[1] - p[1]), q[0] - p[0]), Math.hypot(q[0] - p[0], q[1] - p[1]), height);
  });
  return {
    version: 2, story: 0, sections: [], walls: outer, doors: [], windows: [], openings: [], objects: [],
    floors: [{ transform: captureTransform(), polygonCorners: corners.map(([x, z]) => ({ x, y: 0, z })), confidence: 'high', story: 0 }],
    session: { durationSeconds: 10, instructions: {} },
  };
}
export function scan(walls: CaptureSurfaceV2[], openings: [Kind, ReturnType<typeof on>][], base = room()): CaptureResultV2 {
  base.walls.push(...walls);
  for (const [kind, opening] of openings) base[kind].push(opening as never);
  return base;
}
/** A 6 × 4 m room with a partition from the west wall at z = 2 (2.5 m) and a door 1.5 m along it: one host, `w-0`. */
export function partitionScan(): CaptureResultV2 {
  const wall = wallFrom('partition', [0, 2], 0, 2.5);
  return scan([wall], [['doors', on('door', wall, 1.5)]]);
}
