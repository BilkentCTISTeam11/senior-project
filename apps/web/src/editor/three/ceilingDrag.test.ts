import { describe, expect, it } from 'vitest';
import { Plane, Ray, Vector3 } from 'three';
import { ceilingDragTarget } from './ceilingDrag';

const rayTo = (from: [number, number, number], to: [number, number, number]) =>
  new Ray(new Vector3(...from), new Vector3(...to).sub(new Vector3(...from)).normalize());

describe('ceilingDragTarget', () => {
  it('puts the item above the floor point under the cursor, not where the ray crosses its own height', () => {
    // Orbit camera above and in front of the room, aiming at a floor point 4 m in.
    const ray = rayTo([0, 6, -4], [1, 0, 4]);
    const hit = ceilingDragTarget(ray, 0, 2.7)!;
    expect(hit.x).toBeCloseTo(1);
    expect(hit.z).toBeCloseTo(4);
    // The old plane at 2.7 m would have put it 3.6 m short of where the user is pointing.
    const old = ray.intersectPlane(new Plane(new Vector3(0, 1, 0), -2.7), new Vector3())!;
    expect(old.z).toBeCloseTo(0.4);
  });

  it('falls back to the plane at the item height when the pointer aims up, away from the floor', () => {
    // A low camera looking up at the ceiling: the floor is behind the ray, only the item's plane is ahead.
    const ray = rayTo([0, 1.6, 0], [2, 2.7, 3]);
    const hit = ceilingDragTarget(ray, 0, 2.7)!;
    expect(hit).not.toBeNull();
    expect(hit.y).toBeCloseTo(2.7);
    expect(hit.x).toBeCloseTo(2);
    expect(hit.z).toBeCloseTo(3);
  });

  it('returns null for a ray almost parallel to the floor, so the item stays put instead of jumping', () => {
    const ray = new Ray(new Vector3(0, 1.6, 0), new Vector3(1, 0.001, 0).normalize());
    expect(ceilingDragTarget(ray, 0, 2.7)).toBeNull();
  });
});
