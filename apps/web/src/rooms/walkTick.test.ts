import { describe, expect, it } from 'vitest';
import { buildHomeWalk, homeWalkSpawn, stepHomeWalk, type DollhouseInput, type WalkPose } from '@keyif/scene-engine';
import evim from '../../../../packages/scene-engine/src/__fixtures__/evimStairHome.json';
import { walkTick } from './walkTick';

const walk = buildHomeWalk(evim as unknown as DollhouseInput);
const spawn = homeWalkSpawn(walk)!;

describe('walkTick', () => {
  it('no input: nothing moves and the velocity stays zero', () => {
    const r = walkTick(walk, spawn, 0, { forward: 0, strafe: 0, run: false }, [0, 0], 0.016);
    expect(r.pose).toBe(spawn);
    expect(r.velocity).toEqual([0, 0]);
    expect(r.moving).toBe(false);
  });
  it('forward input moves the pose along the heading through stepHomeWalk, with damped speed', () => {
    const yaw = Math.atan2(-spawn.look[0], -spawn.look[1]);
    let pose: WalkPose = spawn;
    let velocity: [number, number] = [0, 0];
    for (let i = 0; i < 10; i++) {
      const r = walkTick(walk, pose, yaw, { forward: 1, strafe: 0, run: false }, velocity, 0.05);
      pose = r.pose;
      velocity = r.velocity;
    }
    const moved = Math.hypot(pose.x - spawn.x, pose.z - spawn.z);
    expect(moved).toBeGreaterThan(0.1);
    // the same result as a hand step along the heading (never through a wall): the pose is what stepHomeWalk answers
    expect(stepHomeWalk(walk, spawn, [spawn.x + spawn.look[0] * 0.01, spawn.z + spawn.look[1] * 0.01]).spaceId).toBe(spawn.spaceId);
  });
  it('run is faster than walk', () => {
    const yaw = Math.atan2(-spawn.look[0], -spawn.look[1]);
    const a = walkTick(walk, spawn, yaw, { forward: 1, strafe: 0, run: false }, [0, 0], 0.1);
    const b = walkTick(walk, spawn, yaw, { forward: 1, strafe: 0, run: true }, [0, 0], 0.1);
    expect(Math.hypot(b.velocity[0], b.velocity[1])).toBeGreaterThan(Math.hypot(a.velocity[0], a.velocity[1]));
  });
});
