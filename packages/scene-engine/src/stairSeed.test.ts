import { describe, expect, it } from 'vitest';
import { CONNECTION_PARAMS_MAX_BYTES, StairParamsSchema, type Vec2 } from '@keyif/scene-schema';
import { homeStairs } from './homeStairs';
import type { HomePlanLevel } from './homePlan';
import { seedStairParams, STAIR_SEED_EDGE_HEIGHT } from './stairSeed';
import { homeOf, rect, space, stairConn } from './roomStairTestKit';
import { stairWarnings } from './stairs';

/** Lower hall on L0 (kind STAIR_HALL) plus a plain neighbour that sets the level's floor reference; upper hall on L1. */
function scene(hall: Vec2[], opts: { upperPolygon?: Vec2[]; hallElevation?: number; upperElevation?: number; upperLevel?: string; levels?: HomePlanLevel[] } = {}) {
  return homeOf(
    [
      space('a', 'L0', { kind: 'STAIR_HALL', elevation: opts.hallElevation ?? 0, room: { floorPolygon: hall } }),
      space('n0', 'L0', { x: 20, room: { floorPolygon: rect(3, 3) } }),
      space('n1', 'L1', { x: 20, room: { floorPolygon: rect(3, 3) } }),
      space('b', opts.upperLevel ?? 'L1', { kind: 'STAIR_HALL', elevation: opts.upperElevation ?? 0, room: { floorPolygon: opts.upperPolygon ?? hall } }),
    ],
    [],
    opts.levels,
  );
}
const ids = { spaceAId: 'a', spaceBId: 'b' };

describe('seedStairParams: type from the hall shape', () => {
  it('a normal hall (a = 1.6) gets the ours-2-3 U with the seed values', () => {
    const p = seedStairParams(scene(rect(2.6, 4.2)), ids)!;
    expect(p).not.toBeNull();
    expect(p.type).toBe('U');
    expect(p.version).toBe(2);
    expect(p.well).toEqual({ mode: 'OPEN' });
    expect(p.landing).toEqual({ kind: 'LANDING' });
    expect(p.railings).toMatchObject({ inner: { kind: 'BALUSTER', style: 'TURNED' }, guard: { style: 'TURNED' }, stairwellGuard: true, edgeHeight: STAIR_SEED_EDGE_HEIGHT });
    expect(p.width).toBe(1);
    expect(p.riserCount).toBe(16);
  });

  it('a slot hall (a = 4.2) gets a straight stair', () => {
    const p = seedStairParams(scene(rect(1.2, 5)), ids)!;
    expect(p.type).toBe('STRAIGHT');
    expect(p.railings).toEqual({ stairwellGuard: true, edgeHeight: 1.1 });
  });

  it('a square hall (a = 1.06) gets a plain L (no glass)', () => {
    const p = seedStairParams(scene(rect(3.4, 3.6)), ids)!;
    expect(p.type).toBe('L');
    expect(p.landing).toEqual({ kind: 'LANDING' });
    expect(JSON.stringify(p)).not.toContain('GLASS');
  });
});

describe('seedStairParams: result quality', () => {
  const cases: [string, Vec2[]][] = [['U', rect(2.6, 4.2)], ['STRAIGHT', rect(1.2, 5)], ['L', rect(3.4, 3.6)]];
  it.each(cases)('%s passes the schema, the size limit and has no comfort warning; its stair resolves in the home', (_t, hall) => {
    const input = scene(hall);
    const p = seedStairParams(input, ids)!;
    expect(StairParamsSchema.safeParse(p).success).toBe(true);
    expect(JSON.stringify(p).length).toBeLessThan(CONNECTION_PARAMS_MAX_BYTES);
    expect(stairWarnings(p, 0, 2.8).filter((w) => w.severity !== 'info')).toEqual([]);
    const [st] = homeStairs({ ...input, connections: [stairConn(p)] });
    expect(st!.layout).not.toBeNull();
    expect(st!.stairwell.length).toBeGreaterThan(0);
  });

  it('is deterministic and does not touch its input', () => {
    const input = scene(rect(2.6, 4.2));
    const before = JSON.stringify(input);
    expect(seedStairParams(input, ids)).toEqual(seedStairParams(input, ids));
    expect(JSON.stringify(input)).toBe(before);
  });

  it('uses 1.00 m when it fits and falls back to the preset width 0.90 m when it does not', () => {
    expect(seedStairParams(scene(rect(1.0, 5.5)), ids)!.width).toBe(1);
    const narrow = seedStairParams(scene(rect(0.95, 5.5)), ids)!;
    expect(narrow.type).toBe('STRAIGHT');
    expect(narrow.width).toBe(0.9);
  });

  it('a rotated, offset hall gets the same U, placed in the home frame', () => {
    const rotated = homeOf([
      space('a', 'L0', { kind: 'STAIR_HALL', x: 3, z: -2, rotationY: 0.7, room: { floorPolygon: rect(2.6, 4.2) } }),
      space('n0', 'L0', { x: 20, room: { floorPolygon: rect(3, 3) } }),
      space('b', 'L1', { kind: 'STAIR_HALL', x: 3, z: -2, rotationY: 0.7, room: { floorPolygon: rect(2.6, 4.2) } }),
    ]);
    const p = seedStairParams(rotated, ids)!;
    expect(p.type).toBe('U');
    expect(Math.hypot(p.origin[0] - 3, p.origin[1] + 2)).toBeLessThan(5);
    const [st] = homeStairs({ ...rotated, connections: [stairConn(p)] });
    expect(st!.layout).not.toBeNull();
  });

  it('never seeds a stair that sticks out of a concave hall', () => {
    const ell: Vec2[] = [[0, 0], [3.4, 0], [3.4, 1.4], [1.4, 1.4], [1.4, 4.5], [0, 4.5]];
    expect(seedStairParams(scene(ell), ids)).toBeNull();
  });
});

describe('seedStairParams: no seed', () => {
  it('a hall recorded 1 m low (floor mismatch, the "Evim" case)', () => {
    expect(seedStairParams(scene(rect(2.6, 4.2), { hallElevation: -1 }), ids)).toBeNull();
  });
  it('a too-small hall', () => {
    expect(seedStairParams(scene(rect(1.2, 1.5)), ids)).toBeNull();
  });
  it('both spaces on the same level', () => {
    expect(seedStairParams(scene(rect(2.6, 4.2), { upperLevel: 'L0' }), ids)).toBeNull();
  });
  it('A above B (reversed pair has no layout)', () => {
    expect(seedStairParams(scene(rect(2.6, 4.2)), { spaceAId: 'b', spaceBId: 'a' })).toBeNull();
  });
  it('a 0.8 m rise: no L or U (needs 1.2 m); a hall that only tries L and U gets nothing', () => {
    const low = [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 0.8 }];
    expect(seedStairParams(scene(rect(3.4, 3.6), { levels: low }), ids)).toBeNull();
  });
  it('a 1.1 m rise: L and U are skipped (under 1.2 m), a slot hall still gets a straight stair, a square hall nothing', () => {
    const low = [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 1.1 }];
    expect(seedStairParams(scene(rect(1.2, 5), { levels: low }), ids)?.type).toBe('STRAIGHT');
    expect(seedStairParams(scene(rect(3.4, 3.6), { levels: low }), ids)).toBeNull();
    expect(seedStairParams(scene(rect(2.6, 4.2), { levels: low }), ids)?.type).toBe('STRAIGHT'); // U and L skipped, STRAIGHT is the last candidate
  });
  it('a 5 m rise does not fit a normal hall', () => {
    const tall = [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 5 }];
    expect(seedStairParams(scene(rect(2.6, 4.2), { levels: tall }), ids)).toBeNull();
  });
  it('a rise whose riser would pass 0.25 m even with 40 risers', () => {
    const huge = [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 12 }];
    expect(seedStairParams(scene(rect(2.6, 4.2), { levels: huge }), ids)).toBeNull();
  });
  it('an unplaced, invalid, unknown or missing space', () => {
    const base = scene(rect(2.6, 4.2));
    expect(seedStairParams({ ...base, spaces: base.spaces.map((s) => (s.id === 'b' ? { ...s, placed: false } : s)) }, ids)).toBeNull();
    expect(seedStairParams({ ...base, spaces: base.spaces.map((s) => (s.id === 'a' ? { ...s, room: { ...s.room, invalid: true } } : s)) }, ids)).toBeNull();
    expect(seedStairParams(base, { spaceAId: 'a', spaceBId: 'zzz' })).toBeNull();
    expect(seedStairParams(base, { spaceAId: 'a', spaceBId: 'a' })).toBeNull();
    expect(seedStairParams({ ...base, spaces: base.spaces.map((s) => (s.id === 'a' ? { ...s, x: NaN } : s)) }, ids)).toBeNull();
  });
  it('an upper space that does not hold the stairwell (opening under 95 % inside)', () => {
    expect(seedStairParams(scene(rect(2.6, 4.2), { upperPolygon: rect(2.6, 1.5) }), ids)).toBeNull();
  });
});
