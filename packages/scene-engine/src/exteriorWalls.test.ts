import { describe, expect, it } from 'vitest';
import { exteriorWallRanges, EXTERIOR_MIN_RANGE, type ExteriorWallRoom } from './exteriorWalls';
import { homeDollhouseRooms } from './homeDollhouse';
import { wallsOf } from './polygon';
import { sharedWalls } from './sharedWalls';
import evim from './__fixtures__/evimStairHome.json';

const room = (spaceId: string, x: number, z: number, w: number, d: number, extra: { y?: number; height?: number; shared?: ExteriorWallRoom['shared'] } = {}): ExteriorWallRoom => ({
  spaceId,
  transform: { x, y: extra.y ?? 0, z, rotationY: 0 },
  height: extra.height ?? 2.6,
  walls: wallsOf([[0, 0], [w, 0], [w, d], [0, d]]),
  ...(extra.shared ? { shared: extra.shared } : {}),
});
const of = (ranges: ReturnType<typeof exteriorWallRanges>, spaceId: string) =>
  ranges.filter((r) => r.spaceId === spaceId).map((r) => [r.wallIndex, +r.u0.toFixed(2), +r.u1.toFixed(2)]);

describe('exteriorWallRanges', () => {
  it('a room alone: every wall is an outer wall over its whole length', () => {
    expect(of(exteriorWallRanges([room('a', 0, 0, 4, 3)]), 'a')).toEqual([[0, 0, 4], [1, 0, 3], [2, 0, 4], [3, 0, 3]]);
  });

  it('two rooms side by side (0.2 m of wall between them): the facing walls are inner, the rest outer', () => {
    // a: x 0..4, b: x 4.2..8.2, both z 0..3. a's wall 1 (x = 4) and b's wall 3 (x = 4.2) face each other.
    const ranges = exteriorWallRanges([room('a', 0, 0, 4, 3), room('b', 4.2, 0, 4, 3)]);
    expect(of(ranges, 'a')).toEqual([[0, 0, 4], [2, 0, 4], [3, 0, 3]]);
    expect(of(ranges, 'b')).toEqual([[0, 0, 4], [1, 0, 3], [2, 0, 4]]);
  });

  it('a neighbour along half of a wall: only the free half is outer, and it reaches the wall end', () => {
    // b (2 m wide) sits behind the first half of a's wall 2, which runs from (4, 3) to (0, 3): u 0..2 is x 4..2.
    const ranges = exteriorWallRanges([room('a', 0, 0, 4, 3), room('b', 2, 3.2, 2, 2)]);
    const w2 = of(ranges, 'a').filter((r) => r[0] === 2);
    expect(w2).toHaveLength(1);
    expect(w2[0]![1]).toBeCloseTo(2, 1);
    expect(w2[0]![2]).toBe(4);
  });

  it('a room on another storey is not a neighbour; a tall hall that reaches into the storey is', () => {
    const upper = room('up', 4.2, 0, 4, 3, { y: 3 });
    expect(of(exteriorWallRanges([room('a', 0, 0, 4, 3), upper]), 'a')).toHaveLength(4);
    const tall = room('hall', 4.2, 0, 4, 3, { height: 5 });
    // The hall (0..5 m) stands beside the upper room `a2` (3..5.6 m): a2's wall 1 is inner.
    const ranges = exteriorWallRanges([room('a2', 0, 0, 4, 3, { y: 3 }), tall]);
    expect(of(ranges, 'a2').map((r) => r[0])).toEqual([0, 2, 3]);
  });

  it('a wall a shared body replaces is inner there, whatever lies beyond', () => {
    const ranges = exteriorWallRanges([room('a', 0, 0, 4, 3, { shared: { intervals: [{ wallIndex: 0, u0: 0, u1: 4 }, { wallIndex: 1, u0: 0, u1: 1.5 }] } })]);
    expect(of(ranges, 'a').map((r) => r[0])).toEqual([1, 2, 3]);
    const w1 = of(ranges, 'a')[0]!;
    expect(w1[1]).toBeCloseTo(1.5, 1);
    expect(w1[2]).toBe(3);
  });

  it('a sliver of outer wall shorter than the minimum is dropped; a short wall that is outer as a whole is kept', () => {
    // b covers a's wall 2 except its last 0.2 m.
    const sliver = exteriorWallRanges([room('a', 0, 0, 4, 3), room('b', 0.2, 3.2, 3.8, 2)]);
    expect(of(sliver, 'a').some((r) => r[0] === 2)).toBe(false);
    const jog: ExteriorWallRoom = { spaceId: 'j', transform: { x: 0, y: 0, z: 0, rotationY: 0 }, height: 2.6, walls: wallsOf([[0, 0], [4, 0], [4, 3], [2, 3], [2, 2.8], [0, 2.8]]) };
    const short = of(exteriorWallRanges([jog]), 'j').find((r) => r[0] === 3)!;
    expect(short[2]! - short[1]!).toBeLessThan(EXTERIOR_MIN_RANGE);
  });

  it('rooms scanned inside each other: a wall with the other room around it is inner', () => {
    const ranges = exteriorWallRanges([room('big', 0, 0, 6, 6), room('small', 2, 2, 2, 2)]);
    expect(of(ranges, 'small')).toEqual([]);
    expect(of(ranges, 'big')).toHaveLength(4);
  });

  it('turns with the room', () => {
    const turned = { ...room('a', 5, 5, 4, 3), transform: { x: 5, y: 0, z: 5, rotationY: 1.1 } };
    expect(of(exteriorWallRanges([turned]), 'a')).toEqual([[0, 0, 4], [1, 0, 3], [2, 0, 4], [3, 0, 3]]);
  });
});

describe('Evim (real geometry)', () => {
  const input = evim as never;
  const rooms = homeDollhouseRooms(input, { sharedWalls: sharedWalls(input) }).rooms;
  const ranges = exteriorWallRanges(rooms);
  const id = (name: string) => (evim.spaces.find((s) => s.room.name === name) as { id: string }).id;
  const wallsOfRoom = (name: string) => [...new Set(ranges.filter((r) => r.spaceId === id(name)).map((r) => r.wallIndex))].sort((a, b) => a - b);

  it('the closed Stairs box: only its west wall is an outer wall (the other sides have rooms beyond them)', () => {
    expect(wallsOfRoom('Stairs')).toEqual([4]);
  });
  it('the corridor around it: its west wall only', () => {
    expect(wallsOfRoom('Corridor / Hall')).toEqual([2]);
  });
  it('every range lies inside its wall', () => {
    for (const r of ranges) {
      const wall = rooms.find((x) => x.spaceId === r.spaceId)!.walls[r.wallIndex]!;
      expect(r.u0).toBeGreaterThanOrEqual(0);
      expect(r.u1).toBeLessThanOrEqual(wall.length + 1e-9);
      expect(r.u1).toBeGreaterThan(r.u0);
    }
  });
  it('prints nothing unexpected: every room with a free side has at least one outer stretch', () => {
    const withOuter = new Set(ranges.map((r) => r.spaceId));
    for (const name of ['Storage', 'Bathroom', 'Study', 'Other', 'Living room 2', 'WC']) expect(withOuter.has(id(name))).toBe(true);
  });
});
