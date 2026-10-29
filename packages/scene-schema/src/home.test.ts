import { describe, expect, it } from 'vitest';
import {
  compensateOriginShift,
  ConnectionParamsSchema,
  HomeSpaceTransformSchema,
  homeToSpace,
  rotateY,
  spaceToHome,
} from './index';

const close = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1e-9);

describe('home frame transforms', () => {
  it('identity maps local onto home at the level elevation', () => {
    const p = spaceToHome({ x: 0, z: 0, rotationY: 0, elevation: 0 }, 0, [1.5, 2]);
    expect(p).toEqual({ x: 1.5, y: 0, z: 2 });
  });

  it('applies rotation about +Y (Three.js convention), then translation and elevation', () => {
    // +90°: local +X points to home −Z, local +Z points to home +X.
    const space = { x: 10, z: 5, rotationY: Math.PI / 2, elevation: 0.4 };
    const a = spaceToHome(space, 3, [1, 0]);
    close(a.x, 10);
    close(a.z, 4);
    close(a.y, 3.4);
    const b = spaceToHome(space, 3, [0, 1]);
    close(b.x, 11);
    close(b.z, 5);
  });

  it('round-trips home → space → home for arbitrary transforms', () => {
    const spaces = [
      { x: 0, z: 0, rotationY: 0, elevation: 0 },
      { x: -3.2, z: 7.1, rotationY: 0.7, elevation: -0.15 },
      { x: 1234.5, z: -987.6, rotationY: -2.9, elevation: 1 },
      { x: 4, z: 4, rotationY: 10 * Math.PI + 0.3, elevation: 0 },
    ];
    const points: [number, number][] = [[0, 0], [3.5, 0], [3.5, 4.25], [-1, 2], [0.001, -7]];
    for (const s of spaces) {
      for (const local of points) {
        const h = spaceToHome(s, 2.8, local);
        const back = homeToSpace(s, [h.x, h.z]);
        close(back[0], local[0]);
        close(back[1], local[1]);
      }
    }
  });

  it('rotateY preserves length', () => {
    const [x, z] = rotateY([3, 4], 1.234);
    close(Math.hypot(x, z), 5);
  });
});

describe('compensateOriginShift', () => {
  const corners: [number, number][] = [[0, 0], [4, 0], [4, 3], [0, 3]];

  for (const rotationY of [0, Math.PI / 2, 0.8, -2.2]) {
    it(`keeps the room still in the home frame (rotation ${rotationY.toFixed(2)})`, () => {
      const space = { x: 2, z: -1, rotationY, elevation: 0 };
      // The client moves the left wall 1.5 m out (negative X) and the back wall 0.5 m in.
      const editedRaw: [number, number][] = [[-1.5, 0.5], [4, 0.5], [4, 3], [-1.5, 3]];
      const newMin: [number, number] = [-1.5, 0.5];
      const reanchored = editedRaw.map(([x, z]) => [x - newMin[0], z - newMin[1]] as [number, number]);
      const moved = compensateOriginShift(space, [0, 0], newMin);
      // The corner that did not move ([4, 3] in the old frame) is at the same home position.
      const before = spaceToHome(space, 0, corners[2]!);
      const after = spaceToHome(moved, 0, reanchored[2]!);
      close(after.x, before.x);
      close(after.z, before.z);
      // Every edited corner sits where its raw input point would have been in the old frame.
      editedRaw.forEach((raw, i) => {
        const expected = spaceToHome(space, 0, raw);
        const got = spaceToHome(moved, 0, reanchored[i]!);
        close(got.x, expected.x);
        close(got.z, expected.z);
      });
    });
  }

  it('is a no-op when the origin did not move', () => {
    const space = { x: 1, z: 2, rotationY: 0.4, elevation: 0 };
    expect(compensateOriginShift(space, [0, 0], [0, 0])).toEqual(space);
  });

  it('uses the difference between the two origins', () => {
    const moved = compensateOriginShift({ x: 0, z: 0, rotationY: 0 }, [1, 1], [3, 0]);
    close(moved.x, 2);
    close(moved.z, -1);
  });
});

describe('schemas', () => {
  it('rejects non-finite and out-of-range transforms', () => {
    expect(HomeSpaceTransformSchema.safeParse({ x: 0, z: 0, rotationY: 0, elevation: 0 }).success).toBe(true);
    expect(HomeSpaceTransformSchema.safeParse({ x: Number.NaN, z: 0, rotationY: 0, elevation: 0 }).success).toBe(false);
    expect(HomeSpaceTransformSchema.safeParse({ x: 10_001, z: 0, rotationY: 0, elevation: 0 }).success).toBe(false);
    expect(HomeSpaceTransformSchema.safeParse({ x: 0, z: 0, rotationY: Infinity, elevation: 0 }).success).toBe(false);
    expect(HomeSpaceTransformSchema.safeParse({ x: 0, z: 0, rotationY: 0, elevation: 501 }).success).toBe(false);
  });

  it('accepts only empty connection params in P3-0', () => {
    expect(ConnectionParamsSchema.safeParse({}).success).toBe(true);
    expect(ConnectionParamsSchema.safeParse({ rise: 0.18 }).success).toBe(false);
  });
});
