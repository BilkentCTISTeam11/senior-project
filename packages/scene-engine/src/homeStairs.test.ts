import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { homeDollhouse, type DollhouseInput } from './homeDollhouse';
import { homePlan, type HomePlanConnection, type HomePlanInput } from './homePlan';
import { homeStairs } from './homeStairs';

const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const room = (id: string, openings: unknown[] = []) => ({
  id: `r-${id}`, name: id, floorPolygon: rect(4, 3), ceilingHeight: 2.6, openings, structureOpenings: [],
  structures: [], raisedAreas: [], invalid: false,
});
const sp = (id: string, levelId: string, over: Record<string, unknown> = {}) => ({
  id, levelId, kind: 'STAIR_HALL', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true, room: room(id), ...over,
});
const levels = [
  { id: 'L0', sortOrder: 0, elevation: 0 },
  { id: 'L1', sortOrder: 1, elevation: 2.8 },
  { id: 'L2', sortOrder: 2, elevation: 5.6 },
];
const params = { version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25 };
const lParams = { ...params, type: 'L', turn: 'LEFT', flightSplit: 7 };
const stairConn = (p: unknown, over: Partial<HomePlanConnection> = {}): HomePlanConnection =>
  ({ id: 'c1', kind: 'STAIR', spaceAId: 'a', spaceBId: 'b', openingAId: null, openingBId: null, stale: false, params: p, ...over }) as HomePlanConnection;
const input = (connections: HomePlanConnection[], spaces = [sp('a', 'L0'), sp('b', 'L1')]): HomePlanInput & DollhouseInput =>
  ({ levels, spaces, connections }) as unknown as HomePlanInput & DollhouseInput;

describe('homePlan stairs: roles', () => {
  const inp = input([stairConn(params)]);
  it('lower level: up stair with footprint, tread lines, break and arrow', () => {
    const [s] = homePlan(inp, 'L0').stairs;
    expect(s!.role).toBe('up');
    if (s!.role !== 'up') return;
    expect(s.connectionId).toBe('c1');
    expect(s.footprint.length).toBeGreaterThanOrEqual(4);
    expect(s.treadLines).toHaveLength(13);
    expect(s.breakLine).not.toBeNull();
    expect(s.labelPoint).toEqual(s.arrow[0]);
    expect(s.arrow[0]![0]).toBeCloseTo(1, 9); // origin
  });
  it('upper level: down stair with a solid top edge and a reversed arrow', () => {
    const [s] = homePlan(inp, 'L1').stairs;
    expect(s!.role).toBe('down');
    if (s!.role !== 'down') return;
    expect(s.topEdge).not.toBeNull();
    expect(s.arrow[0]![0]).toBeCloseTo(1 + 13 * 0.25, 9);
    expect(s.arrow[s.arrow.length - 1]![0]).toBeCloseTo(1, 9);
    expect(s.labelPoint).toEqual(s.arrow[0]);
  });
  it('an intermediate level draws nothing', () => {
    const three = input([stairConn(params, { spaceBId: 'c' })], [sp('a', 'L0'), sp('b', 'L1'), sp('c', 'L2')]);
    expect(homePlan(three, 'L1').stairs).toEqual([]);
    expect(homePlan(three, 'L0').stairs).toHaveLength(1);
    expect(homePlan(three, 'L2').stairs).toHaveLength(1);
  });
});

describe('homePlan stairs: break line (R1)', () => {
  it('straight: at the front of the first tread at or above 1.20 m, treads after it dashed', () => {
    const [s] = homePlan(input([stairConn(params)]), 'L0').stairs;
    if (s!.role !== 'up') throw new Error('role');
    // 14 risers of 0.2: tread k (1-based) is at 0.2 k; the 6th is the first at 1.20; its front is at u = 5 x 0.25.
    expect(s.breakLine![0][0]).toBeCloseTo(1 + 1.25, 9);
    expect(s.breakLine![1][0]).toBeCloseTo(1 + 1.25, 9);
    expect(Math.abs(s.breakLine![0][1] - s.breakLine![1][1])).toBeCloseTo(1, 9);
    expect(s.treadLines.map((t) => t.dashed)).toEqual(Array.from({ length: 13 }, (_, i) => i > 5));
  });
  it('L: break in the first flight, the whole second flight dashed', () => {
    const [s] = homePlan(input([stairConn(lParams)]), 'L0').stairs;
    if (s!.role !== 'up') throw new Error('role');
    expect(s.breakLine).not.toBeNull();
    expect(s.treadLines).toHaveLength(12);
    const flags = s.treadLines.map((t) => t.dashed);
    expect(flags.slice(0, 6).every((d) => !d)).toBe(true); // flight 1: 6 treads, the 6th at 1.20 is the break
    expect(flags.slice(6).every((d) => d)).toBe(true);
  });
  it('L with 1.20 m on the mid landing: the break is the landing front edge', () => {
    // 2.8 m, 14 risers, split 6: flight 1 ends on the landing at 1.2 m; its treads reach 1.0 m.
    const [s] = homePlan(input([stairConn({ ...lParams, flightSplit: 6 })]), 'L0').stairs;
    if (s!.role !== 'up') throw new Error('role');
    expect(s.treadLines.slice(0, 5).every((t) => !t.dashed)).toBe(true);
    expect(s.treadLines.slice(5).every((t) => t.dashed)).toBe(true);
    // Last riser of flight 1 is at u = 5 x 0.25 = 1.25.
    expect(s.breakLine![0][0]).toBeCloseTo(1 + 1.25, 9);
  });
  it('U with 1.20 m on the mid landing: the break is flight 1 last-riser edge, flight 2 dashed', () => {
    const [s] = homePlan(input([stairConn({ ...params, type: 'U', turn: 'LEFT', flightSplit: 6 })]), 'L0').stairs;
    if (s!.role !== 'up') throw new Error('role');
    expect(s.treadLines).toHaveLength(12);
    expect(s.treadLines.slice(0, 5).every((t) => !t.dashed)).toBe(true);
    expect(s.treadLines.slice(5).every((t) => t.dashed)).toBe(true);
    expect(s.breakLine![0][0]).toBeCloseTo(1 + 1.25, 9);
    expect(s.breakLine![1][0]).toBeCloseTo(1 + 1.25, 9);
  });
  it('steps mode with a flat at 1.20 m: the break is the front of the tread that reaches it (the flat shares its height)', () => {
    // 6 risers of 0.2, the tread after riser 6 (at 1.2 m) has a 0.5 m flat after it, then 8 more risers.
    const steps = Array.from({ length: 14 }, (_, i) => ({ rise: 0.2, going: 0.25, ...(i === 5 ? { flatAfter: 0.5 } : {}) }));
    const [s] = homePlan(input([stairConn({ version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25, steps })]), 'L0').stairs;
    if (s!.role !== 'up') throw new Error('role');
    // Tread 6 (index 5) is the first at 1.2 m; its front is at u = 5 x 0.25.
    expect(s.breakLine![0][0]).toBeCloseTo(1 + 1.25, 9);
    expect(s.treadLines.map((t) => t.dashed)).toEqual(Array.from({ length: 13 }, (_, i) => i > 5));
  });
  it('a stair under 1.2 m has no break and no dashed treads', () => {
    const low = input([stairConn({ ...params, riserCount: 5 })], [sp('a', 'L0'), sp('b', 'L1', { elevation: -1.8 })]);
    const [s] = homePlan(low, 'L0').stairs;
    if (!s || s.role !== 'up') throw new Error('role');
    expect(s.breakLine).toBeNull();
    expect(s.treadLines.every((t) => !t.dashed)).toBe(true);
  });
});

describe('homeStairs validity and links', () => {
  it('invalid or malformed params are omitted without throwing', () => {
    const bad: unknown[] = [null, undefined, {}, 'x', 7, { ...params, version: 3 }, { ...params, width: -1 }, { ...params, extra: 1 }, { ...params, type: 'L' }];
    for (const p of bad) {
      const inp = input([stairConn(p)]);
      expect(() => homePlan(inp, 'L0')).not.toThrow();
      expect(homePlan(inp, 'L0').stairs).toEqual([]);
      expect(homePlan(inp, 'L1').stairs).toEqual([]);
      expect(homeDollhouse(inp).stairs).toEqual([]);
      expect(homeStairs(inp)[0]!.layout).toBeNull();
    }
  });
  it('missing B, same level, unplaced or non-finite elevation give layout null', () => {
    expect(homeStairs(input([stairConn(params, { spaceBId: null })]))[0]!.layout).toBeNull();
    expect(homeStairs(input([stairConn(params)], [sp('a', 'L0'), sp('b', 'L0')]))[0]!.layout).toBeNull();
    expect(homeStairs(input([stairConn(params)], [sp('a', 'L0'), sp('b', 'L1', { placed: false })]))[0]!.layout).toBeNull();
    expect(homeStairs(input([stairConn(params)], [sp('a', 'L0'), sp('b', 'L1', { elevation: NaN })]))[0]!.layout).toBeNull();
    expect(homeStairs(input([stairConn(params)], [sp('a', 'L0')]))[0]!.layout).toBeNull();
  });
  it('RISE_INVALID: omitted from plan and dollhouse, warning reported', () => {
    const flat = input([stairConn(params)], [sp('a', 'L0'), sp('b', 'L1', { elevation: -2.8 })]);
    const [s] = homeStairs(flat);
    expect(s!.layout).toBeNull();
    expect(s!.warnings.map((w) => w.code)).toEqual(['RISE_INVALID']);
    expect(homePlan(flat, 'L0').stairs).toEqual([]);
    expect(homeDollhouse(flat).stairs).toEqual([]);
  });
  it('STAIR is never a link, even when its openings exist', () => {
    const o = { id: 'o1', type: 'DOOR', wallIndex: 0, offset: 1, width: 0.9, height: 2.1 };
    const spaces = [sp('a', 'L0', { room: room('a', [o]) }), sp('b', 'L0', { room: room('b', [o]) })];
    const link = stairConn(params, { openingAId: 'o1', openingBId: 'o1' });
    expect(homePlan(input([link], spaces), 'L0').links).toEqual([]);
    const door = { ...link, kind: 'DOOR', params: null } as HomePlanConnection;
    expect(homePlan(input([door], spaces), 'L0').links).toHaveLength(1);
  });
});

describe('homePlan stairs: bounds', () => {
  it('bounds and extent include the footprint; the strip still goes right of them', () => {
    // Stair from x = 1 to 4.25 (rooms span 0..4) and out of the room along +X: use direction 0, origin [3, 1].
    const far = { ...params, origin: [3, 1] };
    const unplaced = sp('u', 'L0', { placed: false });
    const inp = input([stairConn(far)], [sp('a', 'L0'), sp('b', 'L1'), unplaced]);
    const plan = homePlan(inp, 'L0');
    expect(plan.bounds!.maxX).toBeCloseTo(3 + 13 * 0.25, 9);
    expect(plan.stripBounds!.minX).toBeCloseTo(3 + 13 * 0.25 + 1, 9);
    expect(plan.extent!.maxX).toBeGreaterThan(plan.stripBounds!.minX);
    const without = homePlan(input([]), 'L0');
    expect(without.bounds!.maxX).toBe(4);
  });
  it('a stair with no valid room on the level still gives bounds', () => {
    const inp = input([stairConn(params)], [sp('a', 'L0', { room: { ...room('a'), invalid: true } }), sp('b', 'L1')]);
    const plan = homePlan(inp, 'L0');
    expect(plan.bounds).not.toBeNull();
  });
});

describe('homeDollhouse stairs', () => {
  it('has a finite mesh in the home frame, included in bounds', () => {
    const far = { ...params, origin: [3, 1] };
    const d = homeDollhouse(input([stairConn(far)]));
    expect(d.stairs).toHaveLength(1);
    const s = d.stairs[0]!;
    expect(s.connectionId).toBe('c1');
    expect(s.lowerLevelId).toBe('L0');
    expect(s.upperLevelId).toBe('L1');
    expect(s.lowerY).toBe(0);
    expect(s.upperY).toBe(2.8);
    expect(s.mesh.positions.length).toBeGreaterThan(0);
    expect(s.mesh.positions.every(Number.isFinite)).toBe(true);
    // The stair runs out to x = 3 + 3.25 beyond the rooms' 0..4 (+ wall thickness).
    expect(d.bounds!.maxX).toBeGreaterThanOrEqual(3 + 13 * 0.25 - 1e-6);
    expect(d.bounds!.maxY).toBeGreaterThanOrEqual(2.6);
  });
  it('is absent when a space is not dollhouse-drawable', () => {
    const bad = input([stairConn(params)], [sp('a', 'L0'), sp('b', 'L1', { room: { ...room('b'), ceilingHeight: 0 } })]);
    expect(homeDollhouse(bad).stairs).toEqual([]);
  });
  it('keeps rooms and bounds as before when there are no stairs', () => {
    const d = homeDollhouse(input([]));
    expect(d.stairs).toEqual([]);
    expect(d.rooms).toHaveLength(2);
  });
});
