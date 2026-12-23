import { MathUtils, PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import type { CameraPose } from './cameraTransition';
import {
  cameraFromSaved, correctPose, focalOfFov, fovOfFocal, LENS_FOCAL, levelShift, uncorrectPose, withEyeHeight, withFocal, withinOrbit,
} from './lensMath';
import type { OrbitLimits } from './orbitLimits';

const LIMITS: OrbitLimits = { minDistance: 1.2, maxDistance: 15, minPolar: MathUtils.degToRad(10), maxPolar: MathUtils.degToRad(88) };
const polarOf = (pose: CameraPose) => {
  const o = new Vector3(...pose.position).sub(new Vector3(...pose.target));
  return MathUtils.radToDeg(Math.acos(o.y / o.length()));
};
const distanceOf = (pose: CameraPose) => new Vector3(...pose.position).distanceTo(new Vector3(...pose.target));
/** The camera a pose stands for, at `aspect`. */
const cameraOf = (pose: CameraPose, aspect = 1.6) =>
  cameraFromSaved({ mode: 'ORBIT', position: pose.position, target: pose.target, fov: pose.fov, aspect, ...(pose.verticalShift === undefined ? {} : { verticalShift: pose.verticalShift }) });
const ndc = (pose: CameraPose, point: readonly number[], aspect = 1.6) => new Vector3(point[0], point[1], point[2]).project(cameraOf(pose, aspect));
const TILTED: CameraPose = { position: [4, 1.6, 3.4], target: [1.5, 0.9, 1], fov: 50 };
/** Vertical edges (door jambs, corners) in front of TILTED. */
const EDGES: [number, number][] = [[0, 0], [2.5, 0], [0.9, 0], [0, 2], [0, 2.9]];

describe('focal length', () => {
  it('is 36 mm on the longer side, equal to three.js filmGauge 36', () => {
    for (const aspect of [2.37, 1.6, 390 / 844]) {
      const cam = new PerspectiveCamera(50, aspect);
      cam.filmGauge = 36;
      expect(focalOfFov(50, aspect)).toBeCloseTo(cam.getFocalLength(), 10);
      for (const mm of [16, 24, 35, 70]) expect(focalOfFov(fovOfFocal(mm, aspect), aspect)).toBeCloseTo(mm, 9);
    }
    expect(focalOfFov(50, 1.6)).toBeCloseTo(24.1, 1);
  });

  it('the vertical field of view stays inside what a saved camera accepts', () => {
    for (const aspect of [0.3, 1, 5]) for (const mm of [LENS_FOCAL.min, LENS_FOCAL.max]) {
      expect(fovOfFocal(mm, aspect)).toBeGreaterThanOrEqual(10);
      expect(fovOfFocal(mm, aspect)).toBeLessThanOrEqual(120);
    }
  });

  it('the tripod stays; with correction on the aimed point stays where it was on screen', () => {
    const level = correctPose(TILTED, LIMITS)!;
    for (const mm of [20, 28, 35]) {
      const wide = withFocal(level, fovOfFocal(mm, 1.6));
      expect(wide.position).toEqual(level.position);
      expect(ndc(wide, TILTED.target).y).toBeCloseTo(0, 9);
    }
    expect(withFocal(TILTED, 40)).toEqual({ ...TILTED, fov: 40 });
  });

  it('a shift clamped at a long lens comes back whole when it is rescaled from the first value', () => {
    const level: CameraPose = { ...correctPose(TILTED, LIMITS)!, verticalShift: 0.8 };
    const long = withFocal(level, 25);
    expect(long.verticalShift).toBe(1);
    expect(withFocal(long, 50, { fov: 50, shift: 0.8 }).verticalShift).toBeCloseTo(0.8, 12);
  });
});

describe('vertical correction', () => {
  it('every vertical edge is vertical on screen; the tilted camera from the same eye fails the same test', () => {
    const level = correctPose(TILTED, LIMITS)!;
    let tiltedWorst = 0;
    for (const [x, z] of EDGES) {
      expect(Math.abs(ndc(level, [x, 0, z]).x - ndc(level, [x, 2.7, z]).x)).toBeLessThan(1e-9);
      tiltedWorst = Math.max(tiltedWorst, Math.abs(ndc(TILTED, [x, 0, z]).x - ndc(TILTED, [x, 2.7, z]).x));
    }
    expect(tiltedWorst).toBeGreaterThan(0.05);
  });

  it('the camera is exactly level and the aimed point stays in the middle; off gives the tilted view back', () => {
    const level = correctPose(TILTED, LIMITS)!;
    expect(level.target[1]).toBe(level.position[1]);
    expect(level.position).toEqual(TILTED.position);
    expect(level.verticalShift).toBeGreaterThan(0);
    expect(ndc(level, TILTED.target).x).toBeCloseTo(0, 9);
    expect(ndc(level, TILTED.target).y).toBeCloseTo(0, 9);
    const back = uncorrectPose(level, LIMITS);
    expect(back.verticalShift).toBeUndefined();
    back.target.forEach((v, i) => expect(v).toBeCloseTo(TILTED.target[i]!, 9));
  });

  it('a steep view that needs more than one frame height is refused', () => {
    expect(correctPose({ position: [2, 4, 2.5], target: [2, 0.5, 1.5], fov: 50 }, LIMITS)).toBeNull();
  });

  it('a near target is pushed out along the level ray to the minimum distance, the picture is the same', () => {
    const near: CameraPose = { position: [2, 1.6, 2], target: [2, 0.8, 1], fov: 60 };
    const level = correctPose(near, LIMITS)!;
    expect(distanceOf(level)).toBeGreaterThanOrEqual(1.2);
    expect(ndc(level, near.target).y).toBeCloseTo(0, 9);
  });

  it('switching off a view shifted to the horizon or above lands inside the orbit limits', () => {
    for (const verticalShift of [0, -0.4]) {
      const off = uncorrectPose({ position: [4, 1.6, 3.4], target: [1.5, 1.6, 1], fov: 50, verticalShift }, LIMITS);
      expect(polarOf(off)).toBeLessThanOrEqual(88);
      expect(polarOf(off)).toBeGreaterThan(87.9);
    }
  });
});

describe('camera height', () => {
  it('M1: correction on: the view stays level and the aimed point stays where it was on screen', () => {
    const level = correctPose(TILTED, LIMITS)!;
    for (const y of [2.2, 1.2, 0.5]) {
      const moved = withEyeHeight(level, y, LIMITS);
      expect(moved).toMatchObject({ position: [4, y, 3.4], target: [level.target[0], y, level.target[2]], fov: level.fov });
      expect(ndc(moved, TILTED.target).y).toBeCloseTo(0, 9);
    }
    expect(withEyeHeight(level, 1.6, LIMITS).verticalShift).toBeCloseTo(level.verticalShift!, 12);
  });

  it('M1: the shift stops at one frame height', () => {
    const near: CameraPose = { position: [2, 1.2, 2], target: [2, 1.2, 0.8], fov: 30, verticalShift: 0.6 };
    expect(withEyeHeight(near, 2.6, LIMITS).verticalShift).toBe(1);
    expect(withEyeHeight({ ...near, verticalShift: -0.9 }, 0.3, LIMITS).verticalShift).toBe(-1);
  });

  it('correction off: the eye moves, the target stays while the orbit limits allow it', () => {
    const high = withEyeHeight(TILTED, 1.2, LIMITS);
    expect(high.position).toEqual([4, 1.2, 3.4]);
    high.target.forEach((v, i) => expect(v).toBeCloseTo(TILTED.target[i]!, 9));
  });

  it('M4: past 88°, under 10° and under 1.2 m the target follows, so the pose is inside the limits', () => {
    const low = withEyeHeight(TILTED, 0.4, LIMITS);
    expect(polarOf(low)).toBeLessThanOrEqual(88);
    expect(low.target[1]).toBeLessThan(0.4);
    const steep = withEyeHeight({ position: [2, 1.2, 2.2], target: [2, 0.2, 2], fov: 50 }, 2.6, LIMITS);
    expect(polarOf(steep)).toBeGreaterThanOrEqual(10);
    expect(steep.target[1]).toBeGreaterThan(0.2);
    const close: CameraPose = { position: [2, 1.9, 2.8], target: [2, 1, 2], fov: 50 };
    const near = withEyeHeight(close, 1.3, LIMITS);
    expect(distanceOf(near)).toBeGreaterThanOrEqual(1.2);
    // pushed along the ray: the old target is still in the middle of the picture
    expect(ndc(near, close.target).y).toBeCloseTo(0, 9);
  });
});

describe('withinOrbit', () => {
  it('leaves a pose inside the limits alone and shortens one that is too far', () => {
    expect(withinOrbit(TILTED, LIMITS)).toEqual(TILTED);
    const far = withinOrbit({ position: [30, 12, 0], target: [0, 0, 0], fov: 50 }, LIMITS);
    expect(far.position).toEqual([30, 12, 0]);
    expect(distanceOf(far)).toBeCloseTo(15, 6);
  });
  it('a corrected pose stays level: only its distance is limited', () => {
    const far = withinOrbit({ position: [30, 1.4, 0], target: [0, 1.4, 0], fov: 50, verticalShift: 0.2 }, LIMITS);
    expect(far).toMatchObject({ position: [30, 1.4, 0], verticalShift: 0.2 });
    expect(far.target[1]).toBe(1.4);
    expect(distanceOf(far)).toBeCloseTo(15, 6);
  });
});

describe('cameraFromSaved (v1-7b rebuilds a camera from the stored fields alone)', () => {
  it('ignores a shift on a tilted or non-ORBIT camera (D12)', () => {
    const plain = cameraFromSaved({ mode: 'ORBIT', ...TILTED, aspect: 1.6 }).projectionMatrix.toArray();
    expect(cameraFromSaved({ mode: 'ORBIT', ...TILTED, aspect: 1.6, verticalShift: 0.3 }).projectionMatrix.toArray()).toEqual(plain);
    const level = { position: TILTED.position, target: [1.5, 1.6, 1] as [number, number, number], fov: 50, aspect: 1.6, verticalShift: 0.3 };
    expect(cameraFromSaved({ mode: 'ELEVATION', ...level }).projectionMatrix.toArray()).toEqual(plain);
    expect(cameraFromSaved({ mode: 'ORBIT', ...level }).projectionMatrix.toArray()).not.toEqual(plain);
  });
  it('levelShift: the shift that puts a point `below` the eye, `flat` away, in the middle', () => {
    expect(levelShift(1, 2, 90)).toBeCloseTo(0.25, 12);
  });
});
