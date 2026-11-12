import pc from 'polygon-clipping';
import { describe, expect, it } from 'vitest';
import { CONNECTION_PARAMS_MAX_BYTES, StairParamsSchema, type RoomOpening, type StairParams, type Vec2 } from '@keyif/scene-schema';
import { homeStairs } from './homeStairs';
import type { HomePlanLevel } from './homePlan';
import { seedStairParams, STAIR_SEED_EDGE_HEIGHT } from './stairSeed';
import { homeOf, rect, space, stairConn } from './roomStairTestKit';
import { stairLayout, stairWarnings } from './stairs';

/** Lower hall on L0 (kind STAIR_HALL) plus a plain neighbour that sets the level's floor reference; upper hall on L1. */
function scene(hall: Vec2[], opts: { upperPolygon?: Vec2[]; hallElevation?: number; upperElevation?: number; upperLevel?: string; levels?: HomePlanLevel[]; openings?: RoomOpening[] } = {}) {
  return homeOf(
    [
      space('a', 'L0', { kind: 'STAIR_HALL', elevation: opts.hallElevation ?? 0, room: { floorPolygon: hall, openings: opts.openings ?? [] } }),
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

  it('a slot hall (a = 5.2) gets a straight stair', () => {
    const p = seedStairParams(scene(rect(1.2, 6.2)), ids)!;
    expect(p.type).toBe('STRAIGHT');
    expect(p.railings).toEqual({ stairwellGuard: true, edgeHeight: 1.1 });
  });

  it('a square hall (a = 1.05) gets a plain L (no glass)', () => {
    const p = seedStairParams(scene(rect(4, 4.2)), ids)!;
    expect(p.type).toBe('L');
    expect(p.landing).toEqual({ kind: 'LANDING' });
    expect(JSON.stringify(p)).not.toContain('GLASS');
  });
});

describe('seedStairParams: result quality', () => {
  const cases: [string, Vec2[]][] = [['U', rect(2.6, 4.2)], ['STRAIGHT', rect(1.2, 6.2)], ['L', rect(4, 4.2)]];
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
    expect(seedStairParams(scene(rect(1.0, 6.2)), ids)!.width).toBe(1);
    const narrow = seedStairParams(scene(rect(0.95, 6.2)), ids)!;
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

// ---- rev 3: clearances and doors -----------------------------------------------------------------------------------

const door = (wallIndex: number, offset: number, width = 0.9, type: RoomOpening['type'] = 'DOOR'): RoomOpening =>
  ({ id: `o${wallIndex}-${type}`, wallIndex, offset, width, type, height: 2.1, sillHeight: type === 'WINDOW' ? 0.9 : 0, swing: 'NONE' }) as RoomOpening;
const levelsFor = (rise: number): HomePlanLevel[] => [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: rise }];
const area = (mp: ReturnType<typeof pc.intersection>): number =>
  mp.reduce((a, poly) => a + poly.reduce((s, r, i) => {
    let t = 0;
    for (let k = 0; k < r.length; k++) { const p = r[k]!, q = r[(k + 1) % r.length]!; t += p[0] * q[1] - q[0] * p[1]; }
    return s + (i === 0 ? 1 : -1) * Math.abs(t / 2);
  }, 0), 0);
const ringOf = (r: Vec2[]): [number, number][] => r.map((p) => [p[0], p[1]]);
const share = (r: Vec2[], poly: Vec2[]) => area(pc.intersection([ringOf(r)], [ringOf(poly)])) / area([[ringOf(r)]]);
/** Independent re-derivation of the clearance rectangles from the layout. */
function clearance(p: StairParams, rise: number, lower: Vec2[], upper: Vec2[]) {
  const l = stairLayout(p, 0, rise);
  const f = l.flights[0]!, last = l.flights[l.flights.length - 1]!;
  const foot = l.arrow[0]!, hw = p.width / 2, d = 0.6;
  const footRect: Vec2[] = [
    [foot[0] + f.perp[0] * hw, foot[1] + f.perp[1] * hw], [foot[0] - f.perp[0] * hw, foot[1] - f.perp[1] * hw],
    [foot[0] - f.perp[0] * hw - f.dir[0] * d, foot[1] - f.perp[1] * hw - f.dir[1] * d], [foot[0] + f.perp[0] * hw - f.dir[0] * d, foot[1] + f.perp[1] * hw - f.dir[1] * d],
  ];
  const [t0, t1] = l.topEdge!;
  const topRect: Vec2[] = [t0, t1, [t1[0] + last.dir[0] * d, t1[1] + last.dir[1] * d], [t0[0] + last.dir[0] * d, t0[1] + last.dir[1] * d]];
  return { layout: l, foot, footShare: share(footRect, lower), topShare: share(topRect, upper) };
}
/** The 0.6 m strip in front of a door in the wall `x = x0` (long wall) or `z = z0` (short wall) of an axis-aligned hall, as a rectangle. */
const strip = (x0: number, x1: number, z0: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const overlap = (p: StairParams, rise: number, s: Vec2[]) => area(pc.intersection([ringOf(stairLayout(p, 0, rise).footprint)], [ringOf(s)]));

describe('seedStairParams: foot and top clearance', () => {
  it.each([2.8, 3.0, 3.3])('a 2.4 x 4.8 hall (rise %s, upper hall the same) gets a U with 0.6 m clear at the foot and beyond the top', (rise) => {
    const hall = rect(2.4, 4.8);
    const p = seedStairParams(scene(hall, { levels: levelsFor(rise) }), ids)!;
    expect(p.type).toBe('U');
    const c = clearance(p, rise, hall, hall);
    expect(c.footShare).toBeGreaterThanOrEqual(0.95);
    expect(c.topShare).toBeGreaterThanOrEqual(0.95);
    // The foot no longer sits against a short wall: 0.6 m of the hall lies behind it.
    expect(c.foot[1]).toBeGreaterThanOrEqual(0.6 - 1e-6);
    expect(c.foot[1]).toBeLessThanOrEqual(4.8 - 0.6 + 1e-6);
  });

  it('a hall with no openings still seeds', () => {
    expect(seedStairParams(scene(rect(2.4, 4.8)), ids)).not.toBeNull();
  });

  it('a square 3 x 3 hall has no room for the foot and the arrival: no seed', () => {
    for (const rise of [2.8, 3.0, 3.3]) expect(seedStairParams(scene(rect(3, 3), { levels: levelsFor(rise) }), ids)).toBeNull();
  });

  it('a slot hall 1.8 x 5 is still too short for a straight stair with both 0.6 m clearances: no seed', () => {
    expect(seedStairParams(scene(rect(1.8, 5)), ids)).toBeNull();
  });

  it('a 1.8 x 5.4 slot hall seeds with the 0.6 m clearances (it got no seed with the old 0.9 m ones), both clear rectangles at least 95 % inside', () => {
    const hall = rect(1.8, 5.4);
    const p = seedStairParams(scene(hall), ids)!;
    expect(p).not.toBeNull();
    expect(p.type).toBe('STRAIGHT');
    const c = clearance(p, 2.8, hall, hall);
    expect(c.footShare).toBeGreaterThanOrEqual(0.95);
    expect(c.topShare).toBeGreaterThanOrEqual(0.95);
  });

  it('a slot hall 1.8 x 6.2 gets a STRAIGHT with clear floor at the foot and beyond the top', () => {
    const hall = rect(1.8, 6.2);
    const p = seedStairParams(scene(hall), ids)!;
    expect(p.type).toBe('STRAIGHT');
    const c = clearance(p, 2.8, hall, hall);
    expect(c.footShare).toBeGreaterThanOrEqual(0.95);
    expect(c.topShare).toBeGreaterThanOrEqual(0.95);
  });

  it('the slot hall gets nothing when the upper space is too short for the stairwell and the arrival', () => {
    expect(seedStairParams(scene(rect(1.8, 6.2), { upperPolygon: rect(1.8, 4.1) }), ids)).toBeNull();
    const ok = seedStairParams(scene(rect(1.8, 6.2), { upperPolygon: rect(1.8, 4.6) }), ids)!;
    expect(clearance(ok, 2.8, rect(1.8, 6.2), rect(1.8, 4.6)).topShare).toBeGreaterThanOrEqual(0.95);
  });

  it('the arrival rectangle decides on its own: an upper hall that starts at z = 1 moves the U away from the door end', () => {
    const lower = rect(2.4, 4.8);
    const upper: Vec2[] = [[0, 1], [2.4, 1], [2.4, 4.8], [0, 4.8]];
    const openings = [door(0, 0.75)];
    const open = seedStairParams(scene(lower, { openings }), ids)!;
    const cut = seedStairParams(scene(lower, { openings, upperPolygon: upper }), ids);
    expect(clearance(open, 2.8, lower, lower).topShare).toBeGreaterThanOrEqual(0.95);
    expect(clearance(open, 2.8, lower, upper).topShare).toBeLessThan(0.95); // the door-facing stair would step off outside the upper space
    expect(cut).not.toEqual(open);
    if (cut) expect(clearance(cut, 2.8, lower, upper).topShare).toBeGreaterThanOrEqual(0.95);
  });
});

describe('seedStairParams: doors of the lower hall', () => {
  const hall = rect(2.4, 4.8);
  it('a door in the short wall at z = 0: the U moves off the door strip, keeps 0.6 m clear and its foot faces the door', () => {
    const p = seedStairParams(scene(hall, { openings: [door(0, 0.75)] }), ids)!;
    expect(p.type).toBe('U');
    const c = clearance(p, 2.8, hall, hall);
    expect(c.footShare).toBeGreaterThanOrEqual(0.95);
    expect(c.topShare).toBeGreaterThanOrEqual(0.95);
    expect(overlap(p, 2.8, strip(0.75, 1.65, 0, 0.6))).toBeLessThanOrEqual(0.01);
    // The foot is the end nearer the door.
    expect(c.foot[1]).toBeLessThan(2.4);
    expect(c.foot[1]).toBeGreaterThanOrEqual(0.6 - 1e-6);
  });

  it('the same door in the short wall at z = 4.8 puts the foot at the other end', () => {
    // wall 2 runs from [2.4, 4.8] to [0, 4.8]: offset 0.75 is x = 1.65 .. 0.75
    const p = seedStairParams(scene(hall, { openings: [door(2, 0.75)] }), ids)!;
    const c = clearance(p, 2.8, hall, hall);
    expect(c.footShare).toBeGreaterThanOrEqual(0.95);
    expect(c.foot[1]).toBeGreaterThan(2.4);
    expect(overlap(p, 2.8, strip(0.75, 1.65, 4.2, 4.8))).toBeLessThanOrEqual(0.01);
  });

  it('a door in a long wall where the old footprint sat: the stair keeps off its strip (other end) or there is no seed', () => {
    // wall 1 is x = 2.4, offset 1 = z 1 .. 1.9; its strip is x 1.8 .. 2.4
    const p = seedStairParams(scene(hall, { openings: [door(1, 1)] }), ids);
    if (p) {
      expect(overlap(p, 2.8, strip(1.8, 2.4, 1, 1.9))).toBeLessThanOrEqual(0.01);
      const c = clearance(p, 2.8, hall, hall);
      expect(c.footShare).toBeGreaterThanOrEqual(0.95);
      expect(c.topShare).toBeGreaterThanOrEqual(0.95);
      expect(Math.min(...c.layout.footprint.map((q) => q[1]))).toBeGreaterThan(1.8); // moved to the far end
    }
  });

  it('a door in the long wall across the whole hall leaves no place: no seed', () => {
    expect(seedStairParams(scene(hall, { openings: [door(1, 0.3, 1.0), door(1, 1.5, 1.0), door(1, 2.7, 1.0), door(1, 3.8, 0.9)] }), ids)).toBeNull();
  });

  it('windows are ignored, an OPENING counts as a door', () => {
    const plain = seedStairParams(scene(hall), ids);
    expect(seedStairParams(scene(hall, { openings: [door(0, 0.75, 0.9, 'WINDOW'), door(1, 1, 0.9, 'WINDOW')] }), ids)).toEqual(plain);
    expect(seedStairParams(scene(hall, { openings: [door(0, 0.75, 0.9, 'OPENING')] }), ids)).toEqual(seedStairParams(scene(hall, { openings: [door(0, 0.75)] }), ids));
  });

  it('is deterministic with doors and leaves its input alone', () => {
    const input = scene(hall, { openings: [door(0, 0.75), door(1, 1)] });
    const before = JSON.stringify(input);
    expect(seedStairParams(input, ids)).toEqual(seedStairParams(input, ids));
    expect(JSON.stringify(input)).toBe(before);
  });

  it('a malformed opening (wall index out of range, zero width) is skipped, not fatal', () => {
    const bad = [door(9, 0), { ...door(0, 0.75), width: 0.001 }] as RoomOpening[];
    expect(() => seedStairParams(scene(hall, { openings: bad }), ids)).not.toThrow();
    expect(seedStairParams(scene(hall, { openings: [door(9, 0)] }), ids)).toEqual(seedStairParams(scene(hall), ids));
  });
});
