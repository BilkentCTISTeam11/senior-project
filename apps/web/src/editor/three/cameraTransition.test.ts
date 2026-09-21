import { describe, expect, it } from 'vitest';
import {
  type CameraPose,
  easeInOutCubic,
  interpolateOrbit,
  orbitPoseOf,
  overheadPose,
  shortestAngle,
} from './cameraTransition';

const scratch = (): CameraPose => ({ position: [0, 0, 0], target: [0, 0, 0], fov: 0 });
const from: CameraPose = { position: [4, 3, 6], target: [1, 1, 0], fov: 50 };
const to: CameraPose = { position: [-6, 5, 2], target: [2, 1, 4], fov: 70 };
const horizontalOffset = (pose: CameraPose) =>
  Math.hypot(pose.position[0] - pose.target[0], pose.position[2] - pose.target[2]);

describe('camera transitions', () => {
  it('eases from zero to one monotonically and symmetrically', () => {
    expect(easeInOutCubic(0)).toBe(0);
    expect(easeInOutCubic(1)).toBe(1);
    expect(easeInOutCubic(0.25)).toBeLessThan(easeInOutCubic(0.5));
    expect(easeInOutCubic(0.5)).toBeLessThan(easeInOutCubic(0.75));
    expect(easeInOutCubic(0.25) + easeInOutCubic(0.75)).toBeCloseTo(1);
  });

  it('round-trips a pose through its orbit form, and lands exactly on both ends', () => {
    const start = interpolateOrbit(orbitPoseOf(from), orbitPoseOf(to), 0, scratch());
    const end = interpolateOrbit(orbitPoseOf(from), orbitPoseOf(to), 1, scratch());
    from.position.forEach((value, i) => expect(start.position[i]).toBeCloseTo(value));
    from.target.forEach((value, i) => expect(start.target[i]).toBeCloseTo(value));
    to.position.forEach((value, i) => expect(end.position[i]).toBeCloseTo(value));
    to.target.forEach((value, i) => expect(end.target[i]).toBeCloseTo(value));
    expect(start.fov).toBe(50);
    expect(end.fov).toBe(70);
  });

  it('blends the fov linearly and reuses the output object', () => {
    const out = scratch();
    const mid = interpolateOrbit(orbitPoseOf(from), orbitPoseOf(to), 0.5, out);
    expect(mid).toBe(out);
    expect(mid.fov).toBe(60);
  });

  it('takes the shorter way round the target', () => {
    expect(shortestAngle(0.1, -0.1)).toBeCloseTo(-0.2);
    expect(shortestAngle(3, -3)).toBeCloseTo(2 * Math.PI - 6);
    expect(Math.abs(shortestAngle(0, Math.PI))).toBeCloseTo(Math.PI);
  });

  it('never collapses the camera onto its target when two elevation views face each other', () => {
    // Elevation of wall 0 and of the opposite wall in a 5 m deep room: a straight blend of the two
    // poses puts both position and target in the middle of the room and the view degenerates.
    const wall0: CameraPose = { position: [3, 1.6, 4.8], target: [3, 1.35, 0], fov: 50 };
    const wall2: CameraPose = { position: [3, 1.6, 0.2], target: [3, 1.35, 5], fov: 50 };
    const a = orbitPoseOf(wall0);
    const b = orbitPoseOf(wall2);
    for (let step = 0; step <= 20; step++) {
      const pose = interpolateOrbit(a, b, step / 20, scratch());
      expect(horizontalOffset(pose)).toBeGreaterThan(4);
      expect(Math.hypot(...pose.position.map((v, i) => v - pose.target[i]!))).toBeGreaterThan(4);
    }
  });

  it('can restart from an interpolated pose without a jump', () => {
    const halfway = interpolateOrbit(orbitPoseOf(from), orbitPoseOf(to), 0.5, scratch());
    const restart = interpolateOrbit(orbitPoseOf(halfway), orbitPoseOf(from), 0, scratch());
    halfway.position.forEach((value, i) => expect(restart.position[i]).toBeCloseTo(value));
    halfway.target.forEach((value, i) => expect(restart.target[i]).toBeCloseTo(value));
  });
});

describe('overheadPose', () => {
  it('is straight above the middle of the room, 0 degrees from the vertical, at any distance', () => {
    for (const distance of [2.5, 8, 30]) {
      const pose = overheadPose([3.25, 2.1], distance, 50);
      const dx = pose.position[0] - pose.target[0];
      const dy = pose.position[1] - pose.target[1];
      const dz = pose.position[2] - pose.target[2];
      expect(pose.target[0]).toBe(3.25);
      expect(pose.target[2]).toBe(2.1);
      expect(dy).toBeCloseTo(distance);
      // Not a side view: the tilt from the vertical is a few hundredths of a degree at most (the
      // 1 mm orientation shift, worst at the shortest distance).
      expect((Math.atan2(Math.hypot(dx, dz), dy) * 180) / Math.PI).toBeLessThan(0.05);
    }
  });

  it('keeps the screen orientation of the 2D top view: the camera leans toward +z', () => {
    const pose = overheadPose([0, 0], 10, 50);
    expect(pose.position[0]).toBe(0);
    expect(pose.position[2]).toBeGreaterThan(pose.target[2]);
    expect(orbitPoseOf(pose).yaw).toBeCloseTo(0);
  });
});
