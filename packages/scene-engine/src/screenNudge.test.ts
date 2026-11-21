import { describe, expect, it } from 'vitest';
import { cameraAzimuth, nudgeFor, planAxes, screenAxes } from './screenNudge';
import { rotatePlanPoint } from './homeView';

const deg = (d: number) => (d * Math.PI) / 180;

describe('screenAxes', () => {
  // right/up as [x, z]; azimuth = atan2(fx, fz) of the camera-to-target direction
  const cases: Array<[number, [number, number], [number, number]]> = [
    [0, [-1, 0], [0, 1]],
    [45, [-1, 0], [0, 1]],
    [90, [0, 1], [1, 0]],
    [135, [1, 0], [0, -1]],
    [180, [1, 0], [0, -1]],
    [270, [0, -1], [-1, 0]],
    [-45, [-1, 0], [0, 1]],
  ];
  it.each(cases)('azimuth %i degrees', (d, right, up) => {
    const a = screenAxes(deg(d));
    expect([...a.right]).toEqual(right);
    expect([...a.up]).toEqual(up);
  });

  it('is deterministic around the 45 degree ties (no flicker from float noise)', () => {
    for (const d of [-135, -45, 45, 135]) {
      const base = screenAxes(deg(d));
      for (const e of [-1e-9, 0, 1e-9]) expect(screenAxes(deg(d) + e)).toEqual(base);
    }
  });

  it('never maps right and up to the same axis and snaps to unit axes', () => {
    for (let d = -360; d <= 360; d += 7.5) {
      const { right, up } = screenAxes(deg(d));
      expect(Math.abs(right[0]) + Math.abs(right[1])).toBe(1);
      expect(right[0] * up[0] + right[1] * up[1] + 0).toBe(0);
      // up = right rotated by -90 degrees (keeps the screen's handedness)
      expect([...up]).toEqual([right[1] + 0, -right[0] + 0]);
    }
  });

  it('the default dollhouse camera (looking from +x,+z) keeps the plan axes', () => {
    const a = cameraAzimuth({ x: 5, z: 5 }, { x: 0, z: 0 });
    expect(a).toBeCloseTo(deg(-135));
    expect([...screenAxes(a).right]).toEqual([1, 0]);
    expect([...screenAxes(a).up]).toEqual([0, -1]);
  });

  it('a non-finite azimuth gives the plan axes', () => {
    expect([...screenAxes(Number.NaN).right]).toEqual([1, 0]);
    expect([...screenAxes(Infinity).up]).toEqual([0, -1]);
  });

  it('cameraAzimuth: looking towards +z is 0, towards +x is pi/2', () => {
    expect(cameraAzimuth({ x: 0, z: -3 }, { x: 0, z: 0 })).toBeCloseTo(0);
    expect(cameraAzimuth({ x: -3, z: 0 }, { x: 0, z: 0 })).toBeCloseTo(Math.PI / 2);
  });
});

describe('nudgeFor', () => {
  it('plan view keeps the plan meaning whatever the azimuth', () => {
    for (const az of [null, undefined, 0, deg(90), deg(180)]) {
      expect(nudgeFor('left', 'plan', az)).toEqual({ type: 'nudge', dx: -0.1, dz: 0 });
      expect(nudgeFor('right', 'plan', az)).toEqual({ type: 'nudge', dx: 0.1, dz: 0 });
      expect(nudgeFor('up', 'plan', az)).toEqual({ type: 'nudge', dx: 0, dz: -0.1 });
      expect(nudgeFor('down', 'plan', az)).toEqual({ type: 'nudge', dx: 0, dz: 0.1 });
    }
  });

  it('3B without an azimuth yet falls back to the plan axes', () => {
    expect(nudgeFor('right', '3d', null)).toEqual({ type: 'nudge', dx: 0.1, dz: 0 });
    expect(nudgeFor('up', '3d', undefined)).toEqual({ type: 'nudge', dx: 0, dz: -0.1 });
  });

  const table: Array<[number, Record<'left' | 'right' | 'up' | 'down', [number, number]>]> = [
    [0, { right: [-0.1, 0], left: [0.1, 0], up: [0, 0.1], down: [0, -0.1] }],
    [45, { right: [-0.1, 0], left: [0.1, 0], up: [0, 0.1], down: [0, -0.1] }],
    [90, { right: [0, 0.1], left: [0, -0.1], up: [0.1, 0], down: [-0.1, 0] }],
    [135, { right: [0.1, 0], left: [-0.1, 0], up: [0, -0.1], down: [0, 0.1] }],
    [180, { right: [0.1, 0], left: [-0.1, 0], up: [0, -0.1], down: [0, 0.1] }],
    [270, { right: [0, -0.1], left: [0, 0.1], up: [-0.1, 0], down: [0.1, 0] }],
    [-45, { right: [-0.1, 0], left: [0.1, 0], up: [0, 0.1], down: [0, -0.1] }],
  ];
  it.each(table)('3B at azimuth %i degrees', (d, expected) => {
    for (const dir of ['left', 'right', 'up', 'down'] as const) {
      const n = nudgeFor(dir, '3d', deg(d));
      expect(n.type).toBe('nudge');
      expect([n.dx, n.dz]).toEqual(expected[dir]);
    }
  });

  it('opposite arrows cancel and the step is configurable', () => {
    const a = nudgeFor('right', '3d', deg(90), 0.25), b = nudgeFor('left', '3d', deg(90), 0.25);
    expect(a.dx + b.dx).toBe(0);
    expect(a.dz + b.dz).toBe(0);
    expect(a.dz).toBe(0.25);
  });
});

describe('plan aligned to the walls (view angle)', () => {
  const a16 = deg(-16); // a home whose walls run at +16 degrees
  const unit = (v: readonly [number, number]) => Math.hypot(v[0], v[1]);

  it('on the plan the arrows move along the walls: right is the wall direction, up is the wall normal', () => {
    const right = nudgeFor('right', 'plan', null, 1, a16);
    expect(right.dx).toBeCloseTo(Math.cos(deg(16)), 9);
    expect(right.dz).toBeCloseTo(Math.sin(deg(16)), 9);
    const up = nudgeFor('up', 'plan', null, 1, a16);
    // screen up is -z on the screen; as a home vector it is the wall frame's -z, turned back
    expect(up.dx).toBeCloseTo(Math.sin(deg(16)), 9);
    expect(up.dz).toBeCloseTo(-Math.cos(deg(16)), 9);
    expect(nudgeFor('left', 'plan', null, 1, a16).dx).toBeCloseTo(-right.dx, 9);
    expect(nudgeFor('down', 'plan', null, 1, a16).dz).toBeCloseTo(-up.dz, 9);
  });

  it('a screen vector turned by the view angle is exactly the screen arrow (home = rotate(screen, -angle))', () => {
    const r = nudgeFor('right', 'plan', null, 0.1, a16);
    const onScreen = rotatePlanPoint([r.dx, r.dz], a16); // home -> screen
    expect(onScreen[0]).toBeCloseTo(0.1, 12);
    expect(onScreen[1]).toBeCloseTo(0, 12);
  });

  it('step scales the move and a zero or missing angle keeps the old exact values', () => {
    expect(nudgeFor('right', 'plan', null, 0.1, 0)).toEqual({ type: 'nudge', dx: 0.1, dz: 0 });
    expect(nudgeFor('up', 'plan', null)).toEqual({ type: 'nudge', dx: 0, dz: -0.1 });
    expect(unit([nudgeFor('right', 'plan', null, 0.5, a16).dx, nudgeFor('right', 'plan', null, 0.5, a16).dz])).toBeCloseTo(0.5, 12);
  });

  it('in 3B the snap uses the wall axes: the 45 degree default camera still maps like the plan, along the walls', () => {
    // The default dollhouse camera sits at wall-frame (+x, +z); in the home frame that offset is turned by -angle.
    const offset = rotatePlanPoint([Math.SQRT1_2, Math.SQRT1_2], -a16);
    const az = cameraAzimuth({ x: offset[0], z: offset[1] }, { x: 0, z: 0 });
    for (const dir of ['left', 'right', 'up', 'down'] as const) {
      const three = nudgeFor(dir, '3d', az, 1, a16);
      const plan = nudgeFor(dir, 'plan', null, 1, a16);
      expect(three.dx).toBeCloseTo(plan.dx, 9);
      expect(three.dz).toBeCloseTo(plan.dz, 9);
    }
  });

  it('in 3B turning the camera by a quarter turn re-snaps in the wall frame', () => {
    const base = deg(-135);
    const rightA = screenAxes(base, a16).right;
    const rightB = screenAxes(base + deg(90), a16).right;
    // A quarter turn of the camera turns the right arrow by a quarter turn of the wall frame: perpendicular, same length.
    expect(rightA[0] * rightB[0] + rightA[1] * rightB[1]).toBeCloseTo(0, 9);
    expect(unit(rightB)).toBeCloseTo(1, 9);
    // and each is a wall axis: turning it onto the screen gives a unit axis vector
    const s = rotatePlanPoint(rightB, a16);
    expect(Math.min(Math.abs(s[0]), Math.abs(s[1]))).toBeLessThan(1e-9);
  });

  it('a non-finite azimuth gives the plan axes of the angle', () => {
    expect(screenAxes(Number.NaN, a16)).toEqual(planAxes(a16));
  });
});
