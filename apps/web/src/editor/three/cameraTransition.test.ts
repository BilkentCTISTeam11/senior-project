import { describe, expect, it } from 'vitest';
import { easeInOutCubic, interpolatePose, transitionPose, type CameraPose } from './cameraTransition';

const from: CameraPose = { position: [0, 0, 0], target: [0, 0, 0], fov: 50 };
const to: CameraPose = { position: [6, 3, -9], target: [2, 1, 4], fov: 70 };

describe('camera transitions', () => {
  it('eases from zero to one monotonically and symmetrically', () => {
    expect(easeInOutCubic(0)).toBe(0);
    expect(easeInOutCubic(1)).toBe(1);
    expect(easeInOutCubic(0.25)).toBeLessThan(easeInOutCubic(0.5));
    expect(easeInOutCubic(0.5)).toBeLessThan(easeInOutCubic(0.75));
    expect(easeInOutCubic(0.25) + easeInOutCubic(0.75)).toBeCloseTo(1);
  });

  it('interpolates positions, targets and fov at the endpoints and midpoint', () => {
    expect(interpolatePose(from, to, 0)).toEqual(from);
    expect(interpolatePose(from, to, 1)).toEqual(to);
    expect(interpolatePose(from, to, 0.5)).toEqual({
      position: [3, 1.5, -4.5],
      target: [1, 0.5, 2],
      fov: 60,
    });
  });

  it('can restart from an already interpolated pose and supports instant transitions', () => {
    const halfway = transitionPose(from, to, 300, 600).pose;
    const next: CameraPose = { position: [-2, 5, 1], target: [0, 1, 0], fov: 50 };
    expect(transitionPose(halfway, next, 0, 600).pose).toEqual(halfway);
    expect(transitionPose(halfway, next, 0, 0)).toEqual({ pose: next, complete: true });
  });
});
