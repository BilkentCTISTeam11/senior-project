import { describe, expect, it } from 'vitest';
import {
  compensateOriginShift,
  connectionParamsSchemaFor,
  StairParamsSchema,
  CONNECTION_PARAMS_MAX_BYTES,
  normalizeStairParams,
  radialDerived,
  HomeSpaceTransformSchema,
  homeToSpace,
  rotateY,
  spaceToHome,
  STAIR_TURNED_NECK_WIDTH,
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
    expect(ok({ ...straight, version: 3 })).toBe(false);
    expect(ok({ ...straight, version: 2 })).toBe(true);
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

  describe('P3-6e v2 fields', () => {
    const U = { ...straight, version: 2, type: 'U', riserCount: 16, turn: 'LEFT', flightSplit: 8, flightGap: 0.3 };
    const L = { ...straight, version: 2, type: 'L', riserCount: 12, turn: 'RIGHT', flightSplit: 6 };
    const rail = { kind: 'BALUSTER', height: 0.95, spacing: 0.1 };
    const railings = { inner: rail, outer: { kind: 'GLASS', height: 1.2 }, edgeHeight: 1.15, wallHandrail: 'BOTH', newel: { at: 'START_TURNS', finial: 'BALL' }, stairwellGuard: true };

    it('accepts every new field on its stair type', () => {
      expect(ok({ ...L, landing: { kind: 'WINDERS', winderCount: 3, innerRadius: 0.2 }, railings })).toBe(true);
      expect(ok({ ...U, landing: { kind: 'WINDERS', winderCount: 4 }, well: { mode: 'COLUMN', column: { shape: 'ROUND', size: 0.2 } }, railings })).toBe(true);
      expect(ok({ ...U, well: { mode: 'INFILL', infill: { kind: 'LOW_WALL', height: 0.9, handrailOnTop: true } } })).toBe(true);
      expect(ok({ ...U, well: { mode: 'INFILL', infill: { kind: 'FULL' } } })).toBe(true);
      expect(ok({ ...U, well: { mode: 'OPEN' } })).toBe(true);
      expect(ok({ ...straight, version: 2, railings })).toBe(true);
    });

    it('v1 params stay valid but may not carry v2 fields', () => {
      expect(ok(straight)).toBe(true);
      expect(pathOf({ ...straight, railings })).toBe('railings');
      expect(pathOf({ ...L, version: 1, landing: { kind: 'WINDERS' } })).toBe('landing');
    });

    it('winders only on L/U, U winders need flightGap >= 0.20', () => {
      expect(pathOf({ ...straight, version: 2, landing: { kind: 'WINDERS' } })).toBe('landing.kind');
      expect(pathOf({ ...U, flightGap: 0.1, landing: { kind: 'WINDERS' } })).toBe('flightGap');
      expect(pathOf({ ...U, flightGap: undefined, landing: { kind: 'WINDERS' } })).toBe('flightGap');
      expect(ok({ ...U, flightGap: 0.2, landing: { kind: 'WINDERS' } })).toBe(true);
      expect(ok({ ...L, landing: { kind: 'LANDING' } })).toBe(true);
      expect(pathOf({ ...L, landing: { kind: 'WINDERS', winderCount: 5 } })).toBe('landing.winderCount');
      expect(pathOf({ ...L, landing: { kind: 'WINDERS', winderCount: 1 } })).toBe('landing.winderCount');
      expect(pathOf({ ...L, landing: { kind: 'WINDERS', innerRadius: 0.05 } })).toBe('landing.innerRadius');
      expect(pathOf({ ...L, landing: { kind: 'WINDERS', innerRadius: 0.5 } })).toBe('landing.innerRadius');
    });

    it('a well needs a U stair with a gap; column < gap; infill height by kind', () => {
      expect(pathOf({ ...L, well: { mode: 'OPEN' } })).toBe('well.mode');
      expect(pathOf({ ...straight, version: 2, well: { mode: 'OPEN' } })).toBe('well.mode');
      expect(pathOf({ ...U, flightGap: 0, well: { mode: 'OPEN' } })).toBe('well.mode');
      expect(pathOf({ ...U, flightGap: undefined, well: { mode: 'OPEN' } })).toBe('well.mode');
      expect(pathOf({ ...U, flightGap: 0.2, well: { mode: 'COLUMN', column: { shape: 'SQUARE', size: 0.2 } } })).toBe('well.column.size');
      expect(pathOf({ ...U, well: { mode: 'COLUMN', column: { shape: 'SQUARE', size: 0.05 } } })).toBe('well.column.size');
      expect(pathOf({ ...U, well: { mode: 'COLUMN' } })).toBe('well.column');
      expect(pathOf({ ...U, well: { mode: 'OPEN', column: { shape: 'SQUARE', size: 0.2 } } })).toBe('well.column');
      expect(pathOf({ ...U, well: { mode: 'INFILL' } })).toBe('well.infill');
      expect(pathOf({ ...U, well: { mode: 'INFILL', infill: { kind: 'LOW_WALL' } } })).toBe('well.infill.height');
      expect(pathOf({ ...U, well: { mode: 'INFILL', infill: { kind: 'LOW_WALL', height: 1.3 } } })).toBe('well.infill.height');
      expect(pathOf({ ...U, well: { mode: 'INFILL', infill: { kind: 'LOW_WALL', height: 0.2 } } })).toBe('well.infill.height');
    });

    it('railing ranges by role', () => {
      const r = (x: object) => pathOf({ ...straight, version: 2, railings: x });
      expect(r({ inner: { kind: 'BAR', height: 0.89 } })).toBe('railings.inner.height');
      expect(r({ outer: { kind: 'BAR', height: 1.31 } })).toBe('railings.outer.height');
      expect(r({ outer: { kind: 'BAR', spacing: 0.07 } })).toBe('railings.outer.spacing');
      expect(r({ outer: { kind: 'BAR', spacing: 0.16 } })).toBe('railings.outer.spacing');
      expect(r({ edgeHeight: 1.05 })).toBe('railings.edgeHeight');
      expect(r({ edgeHeight: 1.35 })).toBe('railings.edgeHeight');
      expect(r({ wallHandrail: 'UP' })).toBe('railings.wallHandrail');
      expect(r({ newel: { at: 'MID' } })).toBe('railings.newel.at');
      expect(r({ hasLift: true })).toBe('railings');
    });

    it('normalizeStairParams reads v1 as v2 with defaults and is pure', () => {
      const parsed = StairParamsSchema.parse(straight);
      const n = normalizeStairParams(parsed);
      expect(parsed.version).toBe(1);
      expect(n.version).toBe(2);
      expect(n.landing).toEqual({ kind: 'LANDING', winderCount: 2, innerRadius: 0.15 });
      expect(n.well).toEqual({ mode: 'OPEN' });
      expect(n.railings).toEqual({
        inner: { kind: 'NONE', height: 0.9, spacing: 0.12, style: 'SQUARE' },
        outer: { kind: 'NONE', height: 0.9, spacing: 0.12, style: 'SQUARE' },
        edgeHeight: 1.1,
        wallHandrail: 'NONE',
        newel: { at: 'NONE', finial: 'FLAT' },
        stairwellGuard: true,
        guard: { style: 'SQUARE' },
      });
      expect(n.width).toBe(straight.width);
      const set = normalizeStairParams(StairParamsSchema.parse({ ...L, landing: { kind: 'WINDERS' }, railings: { outer: { kind: 'GLASS' }, newel: { at: 'START' } } }));
      expect(set.landing).toEqual({ kind: 'WINDERS', winderCount: 2, innerRadius: 0.15 });
      expect(set.railings.outer).toEqual({ kind: 'GLASS', height: 0.9, spacing: 0.12, style: 'SQUARE' });
      expect(set.railings.newel).toEqual({ at: 'START', finial: 'FLAT' });
      expect(normalizeStairParams(n)).toEqual(n);
    });

    it('P3-6h: baluster style and guard style parse, default to SQUARE and reject unknown values and keys', () => {
      const ok = (railings: unknown) => StairParamsSchema.safeParse({ ...straight, version: 2, railings }).success;
      expect(ok({ outer: { kind: 'BALUSTER', style: 'TURNED' }, guard: { style: 'TURNED' } })).toBe(true);
      expect(ok({ guard: {} })).toBe(true);
      expect(ok({ outer: { kind: 'BALUSTER', style: 'ROUND' } })).toBe(false);
      expect(ok({ guard: { style: 'ROUND' } })).toBe(false);
      expect(ok({ guard: { style: 'TURNED', extra: 1 } })).toBe(false);
      const n = normalizeStairParams(StairParamsSchema.parse({ ...straight, version: 2, railings: { outer: { kind: 'BALUSTER', style: 'TURNED' }, guard: { style: 'TURNED' } } }));
      expect(n.railings.outer.style).toBe('TURNED');
      expect(n.railings.inner.style).toBe('SQUARE');
      expect(n.railings.guard).toEqual({ style: 'TURNED' });
      expect(normalizeStairParams(StairParamsSchema.parse({ ...straight, version: 2 })).railings.guard).toEqual({ style: 'SQUARE' });
      expect(STAIR_TURNED_NECK_WIDTH).toBeLessThan(0.04);
    });

    it('worst-case size: 40 steps with every field that can coexist stays under the limit (mm-rounded and full precision)', () => {
      const fullRailings = {
        inner: { kind: 'BALUSTER', height: 1.2345678901234, spacing: 0.1234567890123, style: 'TURNED' },
        outer: { kind: 'GLASS', height: 1.2345678901234, spacing: 0.1234567890123, style: 'TURNED' },
        edgeHeight: 1.2345678901234,
        wallHandrail: 'BOTH',
        newel: { at: 'START_TURNS', finial: 'BALL' },
        stairwellGuard: true,
        guard: { style: 'TURNED' },
      };
      const make = (round: (n: number) => number) => ({
        ...straight,
        version: 2,
        riserCount: 40,
        origin: [round(123.4567890123), round(-123.4567890123)],
        direction: round(3.1234567890123),
        bottomLanding: round(2.1234567890123),
        topLanding: round(1.1234567890123),
        nosing: round(0.0123456789),
        openRisers: true,
        wallSide: 'BOTH',
        steps: Array.from({ length: 40 }, () => ({ rise: round(0.1234567890123), going: round(0.2345678901234), flatAfter: round(1.2345678901234) })),
        railings: fullRailings,
      });
      const mm = (n: number) => Math.round(n * 1000) / 1000;
      const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v), 'utf8');
      for (const p of [make(mm), make((n) => n)]) {
        expect(ok(p)).toBe(true);
        expect(bytes(p)).toBeLessThanOrEqual(CONNECTION_PARAMS_MAX_BYTES);
      }
      // Winders / well cannot coexist with steps (L/U have none); the biggest L/U stair is far smaller.
      const bigU = { ...U, landing: { kind: 'WINDERS', winderCount: 4 }, well: { mode: 'INFILL', infill: { kind: 'LOW_WALL', height: 1.1234567890123, handrailOnTop: true } }, railings: fullRailings };
      expect(ok(bigU)).toBe(true);
      expect(bytes(bigU)).toBeLessThan(1500);
      // Measured 2026-11-09: mm-rounded 2391 B, full precision 3642 B, biggest L/U 576 B: the 4096 limit stays.
    });
  });
});

describe('P3-6f radial stairs (version 3)', () => {
  const mk = (type: 'SPIRAL' | 'HELICAL', radial: Record<string, unknown>, extra: Record<string, unknown> = {}, riserCount = 14) => {
    const r = radial as { outerRadius: number; innerRadius: number; totalAngle: number; rotation: 'CW' | 'CCW' };
    const d = radialDerived(r, riserCount);
    return { version: 3, type, origin: [2, 3], direction: 0.5, width: d.width, riserCount, treadDepth: d.treadDepth, radial, ...extra };
  };
  const spiral = mk('SPIRAL', { outerRadius: 0.8, innerRadius: 0.06, totalAngle: 360, rotation: 'CCW' });
  const helical = mk('HELICAL', { outerRadius: 1, innerRadius: 0.3, totalAngle: 270, rotation: 'CW' });
  const result = (v: unknown) => StairParamsSchema.safeParse(v);
  const ok = (v: unknown) => result(v).success;
  const pathOf = (v: unknown) => {
    const r = result(v);
    return r.success ? null : r.error.issues[0]!.path.join('.');
  };

  it('accepts SPIRAL and HELICAL v3 with railings and wallSide', () => {
    expect(ok(spiral)).toBe(true);
    expect(ok(helical)).toBe(true);
    expect(ok({ ...spiral, railings: { outer: { kind: 'BALUSTER' } }, wallSide: 'NONE' })).toBe(true);
  });

  it('derives width and treadDepth (inert, within 1 mm) and normalizes as v3', () => {
    const d = radialDerived(spiral.radial as never, 14);
    expect(d.width).toBeCloseTo(0.74, 9);
    expect(d.walkR).toBeCloseTo(0.06 + 0.37, 9);
    expect(d.going).toBeCloseTo((0.43 * 2 * Math.PI) / 14, 9);
    expect(pathOf({ ...spiral, width: 0.8 })).toBe('width');
    expect(pathOf({ ...spiral, treadDepth: 0.3 })).toBe('treadDepth');
    expect(ok({ ...spiral, width: spiral.width + 0.0005 })).toBe(true);
    // a walkway over 1.0 m puts the walking line 0.40 m from the inner edge
    expect(radialDerived({ outerRadius: 1.5, innerRadius: 0.3, totalAngle: 270, rotation: 'CW' }, 14).walkR).toBeCloseTo(0.7, 9);
    const n = normalizeStairParams(StairParamsSchema.parse(spiral));
    expect(n.version).toBe(3);
    expect(n.railings.stairwellGuard).toBe(true);
    expect(normalizeStairParams(StairParamsSchema.parse({ version: 1, type: 'STRAIGHT', origin: [0, 0], direction: 0, width: 0.9, riserCount: 14, treadDepth: 0.25 })).version).toBe(2);
  });

  it('clamps the derived width and treadDepth into the schema ranges', () => {
    const narrow = mk('SPIRAL', { outerRadius: 0.6, innerRadius: 0.15, totalAngle: 90, rotation: 'CW' }, {}, 40);
    expect(narrow.width).toBe(0.5); // walkway 0.45 -> clamped
    expect(narrow.treadDepth).toBe(0.15);
    expect(ok(narrow)).toBe(true);
  });

  it('enforces the version rules', () => {
    expect(pathOf({ ...spiral, version: 2 })).toBe('version');
    expect(pathOf({ ...spiral, version: 1 })).toBe('version');
    expect(pathOf({ ...spiral, radial: undefined })).toBe('radial');
    const straight = { version: 3, type: 'STRAIGHT', origin: [0, 0], direction: 0, width: 0.9, riserCount: 14, treadDepth: 0.25 };
    expect(pathOf(straight)).toBe('version');
    expect(pathOf({ ...straight, version: 2, radial: spiral.radial })).toBe('radial');
    expect(ok({ ...straight, version: 4 })).toBe(false);
  });

  it('enforces radius and angle ranges per type', () => {
    expect(pathOf({ ...spiral, radial: { ...(spiral.radial as object), outerRadius: 1.6 } })).toBe('radial.outerRadius');
    expect(pathOf({ ...spiral, radial: { ...(spiral.radial as object), totalAngle: 89 } })).toBe('radial.totalAngle');
    expect(pathOf({ ...spiral, radial: { ...(spiral.radial as object), totalAngle: 451 } })).toBe('radial.totalAngle');
    expect(pathOf({ ...spiral, radial: { ...(spiral.radial as object), rotation: 'LEFT' } })).toBe('radial.rotation');
    expect(pathOf({ ...spiral, radial: { ...(spiral.radial as object), extra: 1 } })).toBe('radial');
    const pole = (innerRadius: number) => mk('SPIRAL', { outerRadius: 0.8, innerRadius, totalAngle: 360, rotation: 'CCW' });
    expect(ok(pole(0.04))).toBe(true);
    expect(ok(pole(0.15))).toBe(true);
    expect(ok(pole(0.2))).toBe(false); // a SPIRAL pole is at most 0.15
    const well = (innerRadius: number, outerRadius = 1.2) => mk('HELICAL', { outerRadius, innerRadius, totalAngle: 270, rotation: 'CCW' });
    expect(ok(well(0.15))).toBe(true);
    expect(pathOf(well(0.1))).toBe('radial.innerRadius');
    expect(ok(well(0.7, 1.2))).toBe(true);
    expect(pathOf(well(0.9, 1.2))).toBe('radial.outerRadius'); // walkway under 0.45
  });

  it('forbids the linear-only fields on radial types', () => {
    for (const [k, v] of Object.entries({
      turn: 'LEFT', flightSplit: 5, landing: { kind: 'LANDING' }, well: { mode: 'OPEN' }, steps: [{ rise: 0.18 }],
      landingDepth: 1, flightGap: 0.1, bottomLanding: 1, topLanding: 1, nosing: 0.02, openRisers: true,
    })) {
      expect(pathOf({ ...helical, [k]: v })).toBe(k);
    }
  });

  it('stays far below the connection params limit', () => {
    const big = { ...helical, origin: [123.4567890123, -123.4567890123], direction: 3.1234567890123, radial: { outerRadius: 1.2345678, innerRadius: 0.3456789, totalAngle: 271.23456789, rotation: 'CCW' } };
    const b = mk('HELICAL', big.radial as never, {
      railings: { inner: { kind: 'GLASS', height: 1.2345678901234, spacing: 0.1234567890123 }, outer: { kind: 'BALUSTER', height: 1.2345678901234, spacing: 0.1234567890123 }, edgeHeight: 1.2345678901234, wallHandrail: 'BOTH', newel: { at: 'START_TURNS', finial: 'BALL' }, stairwellGuard: true },
      origin: big.origin,
      direction: big.direction,
    });
    expect(ok(b)).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(b), 'utf8')).toBeLessThan(1000);
    expect(connectionParamsSchemaFor('STAIR').safeParse(b).success).toBe(true);
  });
});
