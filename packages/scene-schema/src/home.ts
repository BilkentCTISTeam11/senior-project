import { z } from 'zod';

/**
 * P3-0 home model (docs/tasks/mobile/P3-0-home-model.md §6). A home is a graph of spaces placed in one home frame.
 * The home frame uses the RoomDocument convention (metres, Y-up, points as [x, z], CON-07). A space maps its room's
 * local frame into the home frame:
 *
 *   home = R_y(rotationY) · local + (x, levelElevation + elevation, z)
 *
 * R_y is a right-handed rotation about +Y (the Three.js `rotation.y` convention):
 *   x' =  x·cos θ + z·sin θ
 *   z' = −x·sin θ + z·cos θ
 */

/** Largest |x| / |z| of a space origin in the home frame, metres. */
export const HOME_MAX_OFFSET = 10_000;
/** Largest |elevation| of a level or of a space relative to its level, metres. */
export const HOME_MAX_ELEVATION = 500;

export const SpaceKindSchema = z.enum(['ROOM', 'CORRIDOR', 'STAIR_HALL', 'OUTDOOR', 'OTHER']);
export type SpaceKind = z.infer<typeof SpaceKindSchema>;

export const ConnectionKindSchema = z.enum(['DOOR', 'OPENING', 'STAIR', 'RAMP', 'LIFT']);
export type ConnectionKind = z.infer<typeof ConnectionKindSchema>;

export const HomeSpaceTransformSchema = z.object({
  x: z.number().finite().min(-HOME_MAX_OFFSET).max(HOME_MAX_OFFSET),
  z: z.number().finite().min(-HOME_MAX_OFFSET).max(HOME_MAX_OFFSET),
  rotationY: z.number().finite(),
  elevation: z.number().finite().min(-HOME_MAX_ELEVATION).max(HOME_MAX_ELEVATION),
});
export type HomeSpaceTransform = z.infer<typeof HomeSpaceTransformSchema>;

/** Kind-specific connection parameters. P3-0 accepts none for any kind; STAIR params arrive in P3-6. */
export const ConnectionParamsSchema = z.strictObject({});
export type ConnectionParams = z.infer<typeof ConnectionParamsSchema>;

export const HomeSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  levelCount: z.number().int().nonnegative(),
  spaceCount: z.number().int().nonnegative(),
  primaryRoomId: z.string().nullable(),
  updatedAt: z.string(),
});
export type HomeSummary = z.infer<typeof HomeSummarySchema>;

/** A point in the home frame: horizontal [x, z] plus its floor height y. */
export interface HomePoint {
  x: number;
  y: number;
  z: number;
}

type Transform = Pick<HomeSpaceTransform, 'x' | 'z' | 'rotationY' | 'elevation'>;

/** Rotates a horizontal [x, z] vector by `theta` about +Y. */
export function rotateY([x, z]: readonly [number, number], theta: number): [number, number] {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  return [x * c + z * s, -x * s + z * c];
}

/** Room-local [x, z] (on the room's floor) → home frame. */
export function spaceToHome(space: Transform, levelElevation: number, local: readonly [number, number]): HomePoint {
  const [rx, rz] = rotateY(local, space.rotationY);
  return { x: rx + space.x, y: levelElevation + space.elevation, z: rz + space.z };
}

/** Home-frame [x, z] → room-local [x, z]; the inverse of `spaceToHome` on the horizontal plane. */
export function homeToSpace(space: Transform, home: readonly [number, number]): [number, number] {
  return rotateY([home[0] - space.x, home[1] - space.z], -space.rotationY);
}

/**
 * Origin compensation (P3-0 §5.3, B4). A room edit re-anchors the polygon so its minimum corner sits at the local
 * origin. When that origin moves from `oldMin` to `newMin` (both in the previous local frame's units, i.e. the raw
 * minimum of the edited polygon before re-anchoring is `newMin` and the stored one was `oldMin`), the space moves by
 * R_y(rotationY)·(newMin − oldMin) so the room stays still in the home frame.
 */
export function compensateOriginShift<T extends Pick<Transform, 'x' | 'z' | 'rotationY'>>(
  space: T,
  oldMin: readonly [number, number],
  newMin: readonly [number, number],
): T {
  const [dx, dz] = rotateY([newMin[0] - oldMin[0], newMin[1] - oldMin[1]], space.rotationY);
  return { ...space, x: space.x + dx, z: space.z + dz };
}
