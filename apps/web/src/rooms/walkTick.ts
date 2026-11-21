import { stepHomeWalk, type HomeWalk, type WalkPose } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';

/** Walking and running speed (m/s) and the velocity damping, as the editor's tour (`WalkthroughRig`). */
export const WALK_SPEED = 1.5;
export const RUN_SPEED = 3;
export const WALK_ACCEL = 10;

export interface WalkTickInput {
  /** -1..1 (from `resolveWalkInput`). */
  forward: number;
  strafe: number;
  run: boolean;
}

export interface WalkTickResult {
  pose: WalkPose;
  velocity: [number, number];
  /** True while anything is still moving (the frame loop keeps asking for frames). */
  moving: boolean;
}

/** Exponential damping `a -> b` (three's `MathUtils.damp`, kept here so the tick is pure and three-free). */
export const damp = (a: number, b: number, lambda: number, dt: number): number => a + (b - a) * (1 - Math.exp(-lambda * dt));

/**
 * One frame of walking (pure): the wanted floor velocity from the input in the camera's heading `yaw` (the camera looks down -Z at yaw 0), damped
 * into `velocity`, then ONE `stepHomeWalk` from `pose`. The engine owns the walls, doors, stairs and floor heights; this only turns input into a target.
 */
export function walkTick(walk: HomeWalk, pose: WalkPose, yaw: number, input: WalkTickInput, velocity: readonly [number, number], delta: number): WalkTickResult {
  const speed = input.run ? RUN_SPEED : WALK_SPEED;
  const wantX = (-Math.sin(yaw) * input.forward + Math.cos(yaw) * input.strafe) * speed;
  const wantZ = (-Math.cos(yaw) * input.forward - Math.sin(yaw) * input.strafe) * speed;
  let vx = damp(velocity[0], wantX, WALK_ACCEL, delta);
  let vz = damp(velocity[1], wantZ, WALK_ACCEL, delta);
  if (Math.abs(vx) < 1e-3 && Math.abs(vz) < 1e-3) vx = vz = 0;
  if (vx === 0 && vz === 0) return { pose, velocity: [0, 0], moving: false };
  const next = stepHomeWalk(walk, pose, [pose.x + vx * delta, pose.z + vz * delta] as Vec2);
  return { pose: next, velocity: [vx, vz], moving: true };
}
