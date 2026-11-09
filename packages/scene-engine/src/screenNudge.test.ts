import { describe, expect, it } from 'vitest';
import { cameraAzimuth, nudgeFor, screenAxes } from './screenNudge';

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
