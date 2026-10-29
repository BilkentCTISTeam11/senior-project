import { describe, expect, it } from 'vitest';
import { Ray, Vector3 } from 'three';
import { ceilingDragTarget } from './ceilingDrag';

const rayTo = (from: [number, number, number], to: [number, number, number]) =>
  new Ray(new Vector3(...from), new Vector3(...to).sub(new Vector3(...from)).normalize());

describe('ceilingDragTarget', () => {
  it('tracks the ceiling plane from above with no floor projection', () => {
    const ray = rayTo([0, 6, -4], [1, 2.7, 4]);
    const hit = ceilingDragTarget(ray, 2.7)!;
    expect(hit.x).toBeCloseTo(1);
    expect(hit.y).toBeCloseTo(2.7);
    expect(hit.z).toBeCloseTo(4);
  });

  it('uses the plane at the item height when the pointer aims up, away from the floor', () => {
    // A low camera looking up at the ceiling: the floor is behind the ray, only the item's plane is ahead.
    const ray = rayTo([0, 1.6, 0], [2, 2.7, 3]);
    const hit = ceilingDragTarget(ray, 2.7)!;
    expect(hit).not.toBeNull();
    expect(hit.y).toBeCloseTo(2.7);
    expect(hit.x).toBeCloseTo(2);
    expect(hit.z).toBeCloseTo(3);
  });

  it.each([0.4, 2.7])('preserves an off-centre grab at height %s over a long drag', (height) => {
    const camera: [number, number, number] = [4, 10, 9];
    const start = ceilingDragTarget(rayTo(camera, [4.1, height, 1.55]), height)!;
    const offset = new Vector3(4 - start.x, 0, 1.5 - start.z);
    for (let x = 4.1; x < 9; x += 0.1) {
      const hit = ceilingDragTarget(rayTo(camera, [x, height, 1.55]), height)!;
      const centre = hit.clone().add(offset);
      expect(centre.x + 0.1).toBeCloseTo(x);
      expect(centre.z + 0.05).toBeCloseTo(1.55);
    }
  });

  it('does not fall back to the floor when the ceiling plane is behind the ray', () => {
    expect(ceilingDragTarget(rayTo([0, 1.6, 0], [2, 0, 3]), 2.7)).toBeNull();
  });

  it('returns null for a ray almost parallel to the floor, so the item stays put instead of jumping', () => {
    const ray = new Ray(new Vector3(0, 1.6, 0), new Vector3(1, 0.001, 0).normalize());
    expect(ceilingDragTarget(ray, 2.7)).toBeNull();
  });
});
