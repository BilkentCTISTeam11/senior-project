import { describe, expect, it } from 'vitest';
import { orbitPosition, type InspectBox } from './inspectCamera';
import { occluderSet, type OcclusionCamera } from './inspectOcclusion';

const canvas = { width: 800, height: 600 };
const box = (x: number, z: number, half = 0.25, height = 0.9): InspectBox => ({ min: [x - half, 0, z - half], max: [x + half, height, z + half] });
const target = box(0, 0);
const centre: [number, number, number] = [0, 0.45, 0];
const cameraAt = (azimuth: number, distance = 3, polar = 1.3): OcclusionCamera => ({
  position: orbitPosition({ target: centre, azimuth, polar, distance }),
  target: centre,
  fov: 50,
  canvas,
  offset: null,
});
const none: ReadonlySet<string> = new Set();

describe('occluderSet (R1)', () => {
  it('of two identical chairs only the one between the camera and the target is an occluder', () => {
    // The camera looks along -z from +z (azimuth 0): the near chair is at z = 1.2, the far one at z = -1.2.
    const others = [{ id: 'near', box: box(0, 1.2) }, { id: 'far', box: box(0, -1.2) }];
    expect([...occluderSet(none, target, others, cameraAt(0))]).toEqual(['near']);
  });

  it('an item beside the target that does not overlap it on screen is not an occluder', () => {
    expect(occluderSet(none, target, [{ id: 'side', box: box(2.5, 1) }], cameraAt(0)).size).toBe(0);
  });

  it('returns the previous set itself when nothing changed', () => {
    const others = [{ id: 'near', box: box(0, 1.2) }];
    const first = occluderSet(none, target, others, cameraAt(0));
    expect(occluderSet(first, target, others, cameraAt(0.001))).toBe(first);
  });

  it('a sweep of the azimuth in 1 degree steps over 90 degrees past one occluder changes the set exactly twice', () => {
    const others = [{ id: 'near', box: box(0, 1.2) }];
    let set = none;
    let changes = 0;
    for (let degree = 0; degree <= 90; degree++) {
      const next = occluderSet(set, target, others, cameraAt((degree * Math.PI) / 180));
      if (next !== set) changes++;
      set = next;
    }
    expect(changes).toBe(2);
    expect(set.size).toBe(0);
  });

  it('keeps an occluder through the margin: it leaves only when clear of the grown target rect', () => {
    const others = [{ id: 'near', box: box(0, 1.2) }];
    const entered = occluderSet(none, target, others, cameraAt(0));
    let held = 0;
    for (let degree = 1; degree <= 60; degree++) {
      const camera = cameraAt((degree * Math.PI) / 180);
      // an angle where a fresh test no longer enters but the margin still holds the occluder
      if (occluderSet(none, target, others, camera).size === 0 && occluderSet(entered, target, others, camera).has('near')) held++;
    }
    expect(held).toBeGreaterThan(0);
    expect(occluderSet(none, target, others, cameraAt((50 * Math.PI) / 180)).size).toBe(0);
  });
});
