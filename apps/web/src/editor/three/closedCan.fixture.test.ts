import { describe, expect, it } from 'vitest';
import { Raycaster, Vector3 } from 'three';
import { CAN_LIP, CAN_SIZES, closedCan, type CanSize } from './closedCan.fixture';

/**
 * CV2-04g §5.2: the closed can lets no ray through the hole reach the background. For every point of the hole disc and every
 * viewing direction up to 80 degrees off the ceiling normal (all azimuths), the ray that enters the cavity from below at the
 * ceiling plane must hit the can. Negative controls: a can without its top cap, and one narrower than r + 4 mm.
 */
function leaks(size: CanSize, options: Parameters<typeof closedCan>[1] = {}): number {
  const can = closedCan(size, options);
  const hole = size.ring - CAN_LIP;
  const caster = new Raycaster();
  let leaked = 0;
  for (let ring = 0; ring <= 4; ring++) {
    const radius = (hole * ring) / 4 - (ring === 4 ? 1e-4 : 0);
    const spokes = ring === 0 ? 1 : 12;
    for (let spoke = 0; spoke < spokes; spoke++) {
      const a = (spoke / spokes) * Math.PI * 2;
      const origin = new Vector3(Math.cos(a) * radius, can.flange, Math.sin(a) * radius);
      for (const tilt of [0, 15, 30, 45, 60, 70, 80]) {
        for (let azimuth = 0; azimuth < 8; azimuth++) {
          const phi = (azimuth / 8) * Math.PI * 2;
          const t = (tilt * Math.PI) / 180;
          const direction = new Vector3(
            Math.sin(t) * Math.cos(phi),
            Math.cos(t),
            Math.sin(t) * Math.sin(phi),
          );
          caster.set(origin, direction);
          if (caster.intersectObjects(can.blockers, false).length === 0) leaked++;
        }
      }
    }
  }
  return leaked;
}

describe('closed-can fixtures (CV2-04g S2)', () => {
  it.each(CAN_SIZES)('$name: dimensions follow the spec', (size) => {
    const can = closedCan(size);
    expect(size.height - size.depth).toBeCloseTo(0.003, 9); // flange: ring 3 mm below the plane
    expect(can.holeRadius).toBeCloseTo(size.ring - 0.008, 9);
    expect(can.wallRadius).toBeGreaterThanOrEqual(can.holeRadius + 0.004 - 1e-9);
    expect(can.wallRadius).toBeLessThanOrEqual(size.ring);
  });

  it.each(CAN_SIZES)(
    '$name: no ray through the hole leaks, at any angle up to 80 degrees',
    (size) => {
      expect(leaks(size)).toBe(0);
    },
  );

  it.each(CAN_SIZES)(
    '$name: negative controls leak (no top cap; wall narrower than the hole)',
    (size) => {
      expect(leaks(size, { cap: false })).toBeGreaterThan(0);
      expect(leaks(size, { wallRadius: size.ring - CAN_LIP - 0.01 })).toBeGreaterThan(0);
    },
  );
});
