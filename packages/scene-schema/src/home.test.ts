import { describe, expect, it } from 'vitest';
import {
  compensateOriginShift,
  connectionParamsSchemaFor,
  StairParamsSchema,
  CONNECTION_PARAMS_MAX_BYTES,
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

  it('keeps empty params for non-STAIR kinds', () => {
    for (const kind of ['DOOR', 'OPENING', 'RAMP', 'LIFT'] as const) {
      expect(connectionParamsSchemaFor(kind).safeParse({}).success).toBe(true);
      expect(connectionParamsSchemaFor(kind).safeParse({ rise: 0.18 }).success).toBe(false);
    }
    expect(connectionParamsSchemaFor('STAIR')).toBe(StairParamsSchema);
    expect(StairParamsSchema.safeParse({}).success).toBe(false);
  });
});

describe('StairParamsSchema (P3-6 rev 2)', () => {
  const straight = { version: 1, type: 'STRAIGHT', origin: [1, 2], direction: 0, width: 0.9, riserCount: 14, treadDepth: 0.25 };
  const ok = (v: unknown) => StairParamsSchema.safeParse(v).success;
  const pathOf = (v: unknown) => {
    const r = StairParamsSchema.safeParse(v);
    return r.success ? null : r.error.issues[0]!.path.join('.');
  };

  it('accepts a straight stair and the full optional set', () => {
    expect(ok(straight)).toBe(true);
    expect(ok({ ...straight, bottomLanding: 2.65, topLanding: 1, nosing: 0.03, openRisers: false, wallSide: 'BOTH' })).toBe(true);
  });

  it('rejects unknown keys, a wrong version and totalRise', () => {
    expect(ok({ ...straight, totalRise: 2.8 })).toBe(false);
    expect(ok({ ...straight, version: 2 })).toBe(false);
    expect(ok({ ...straight, extra: 1 })).toBe(false);
  });

  it('enforces ranges with the field path', () => {
    expect(pathOf({ ...straight, width: 0.4 })).toBe('width');
    expect(pathOf({ ...straight, width: 3.1 })).toBe('width');
    expect(pathOf({ ...straight, riserCount: 1 })).toBe('riserCount');
    expect(pathOf({ ...straight, riserCount: 41 })).toBe('riserCount');
    expect(pathOf({ ...straight, riserCount: 5.5 })).toBe('riserCount');
    expect(pathOf({ ...straight, treadDepth: 0.14 })).toBe('treadDepth');
    expect(pathOf({ ...straight, direction: Infinity })).toBe('direction');
    expect(pathOf({ ...straight, origin: [20_000, 0] })).toBe('origin.0');
    expect(pathOf({ ...straight, landingDepth: 0.4 })).toBe('landingDepth');
    expect(pathOf({ ...straight, flightGap: 0.6 })).toBe('flightGap');
    expect(pathOf({ ...straight, bottomLanding: 5.1 })).toBe('bottomLanding');
    expect(pathOf({ ...straight, topLanding: -1 })).toBe('topLanding');
    expect(pathOf({ ...straight, nosing: 0.06 })).toBe('nosing');
    expect(pathOf({ ...straight, wallSide: 'UP' })).toBe('wallSide');
  });

  it('L and U need turn and a flightSplit of 1 … riserCount − 1', () => {
    for (const type of ['L', 'U'] as const) {
      const base = { ...straight, type, riserCount: 10 };
      expect(ok({ ...base, turn: 'LEFT', flightSplit: 5 })).toBe(true);
      expect(pathOf({ ...base, flightSplit: 5 })).toBe('turn');
      expect(pathOf({ ...base, turn: 'RIGHT' })).toBe('flightSplit');
      expect(pathOf({ ...base, turn: 'RIGHT', flightSplit: 0 })).toBe('flightSplit');
      expect(pathOf({ ...base, turn: 'RIGHT', flightSplit: 10 })).toBe('flightSplit');
      expect(ok({ ...base, turn: 'RIGHT', flightSplit: 9 })).toBe(true);
    }
  });

  it('steps are STRAIGHT only and range-checked', () => {
    const steps = [{ rise: 0.3, going: 0.25 }, { rise: 0.19, going: 0.3, flatAfter: 1.82 }];
    expect(ok({ ...straight, steps })).toBe(true);
    expect(pathOf({ ...straight, type: 'L', turn: 'LEFT', flightSplit: 3, steps })).toBe('steps');
    expect(ok({ ...straight, steps: [] })).toBe(false);
    // The last riser has no tread: going is optional there, required before it.
    expect(ok({ ...straight, steps: [{ rise: 0.2, going: 0.25 }, { rise: 0.2 }] })).toBe(true);
    expect(ok({ ...straight, steps: [{ rise: 0.2 }] })).toBe(true);
    expect(pathOf({ ...straight, steps: [{ rise: 0.2 }, { rise: 0.2 }] })).toBe('steps.0.going');
    expect(pathOf({ ...straight, steps: [{ rise: 0.2, going: 0.25 }, { rise: 0.2, going: 0.9 }] })).toBe('steps.1.going');
    expect(pathOf({ ...straight, steps: [{ rise: 0.04, going: 0.25 }] })).toBe('steps.0.rise');
    expect(pathOf({ ...straight, steps: [{ rise: 0.2, going: 0.7 }] })).toBe('steps.0.going');
    expect(pathOf({ ...straight, steps: [{ rise: 0.2, going: 0.25, flatAfter: 11 }] })).toBe('steps.0.flatAfter');
    expect(ok({ ...straight, steps: Array.from({ length: 41 }, () => ({ rise: 0.2, going: 0.25 })) })).toBe(false);
  });

  it('a maximal stair stays under the 4 kB params limit', () => {
    const steps = Array.from({ length: 40 }, () => ({ rise: 0.123456789, going: 0.234567891, flatAfter: 1.234567891 }));
    const full = { ...straight, riserCount: 40, bottomLanding: 2.123456789, topLanding: 1.123456789, nosing: 0.0123456, openRisers: true, wallSide: 'BOTH', steps };
    expect(ok(full)).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(full), 'utf8')).toBeLessThanOrEqual(CONNECTION_PARAMS_MAX_BYTES);
  });
});
