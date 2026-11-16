import { describe, expect, it } from 'vitest';
import { homeAreaTable } from './homeAreaTable';
import type { DollhouseInput } from './homeDollhouse';
import { homeStairs } from './homeStairs';
import { box, LEVELS4, makeSpace, movedHome, straightAt, zone } from './__fixtures__/homeCorpus';
import { ringArea, unionMinusVoids } from './__fixtures__/homeOracles';
import { stairConn } from './roomStairTestKit';

/**
 * Review 2, E2: a void that lies in the overlap of two upper rooms was deducted twice (the overlap deduction used the full geometric
 * overlap although the gallery or stair void had already been taken off both rooms). The total must be the area of the union of the
 * floors that remain after the voids, per level, computed here without the table's code.
 */
const galleryHome = (rot: number): DollhouseInput =>
  ({
    levels: LEVELS4.slice(0, 2),
    connections: [],
    spaces: [
      makeSpace({ id: 'R', level: 'L0', poly: box(0, 0, 6, 4), height: 5.6, rot }),
      makeSpace({ id: 'U1', level: 'L1', poly: box(-2, 0, 5, 4), rot }),
      makeSpace({ id: 'U2', level: 'L1', poly: box(1, 0, 4, 7), rot }),
    ],
  }) as DollhouseInput;

const stairHome = (): DollhouseInput =>
  ({
    levels: LEVELS4.slice(0, 2),
    spaces: [
      makeSpace({ id: 'A', level: 'L0', kind: 'STAIR_HALL', poly: box(-6.12, 0, 6, 2.2), rot: 0 }),
      makeSpace({ id: 'B1', level: 'L1', poly: box(-7, -0.5, 6, 4), rot: 0 }),
      makeSpace({ id: 'B2', level: 'L1', poly: box(-6.5, 0, 6, 3), rot: 0 }),
    ],
    connections: [stairConn(straightAt([-6.0, 1.1], 0), { id: 'st', spaceAId: 'A', spaceBId: 'B1' })],
  }) as DollhouseInput;

describe('E2: a void in the overlap of two upper rooms is deducted once', () => {
  for (const rot of [0, 0.1]) {
    it(`gallery void under two overlapping upper rooms (scan frame turn ${rot}): total 44, not 36`, () => {
      const t = homeAreaTable(galleryHome(rot));
      expect(unionMinusVoids(galleryHome(rot))).toBeCloseTo(44, 1);
      expect(t.total).toBeCloseTo(44, 1);
      // L0: R 24; L1: the upper floors after the gallery (U1 left of x 0: 8 m2, U2 beyond z 4: 12 m2).
      expect(t.rows.find((r) => r.spaceId === 'U2')!.galleryVoid).toBeCloseTo(16, 1);
    });
  }
  it('stair opening inside the overlap of two upper rooms', () => {
    const input = stairHome();
    const st = homeStairs(input as never)[0]!;
    expect(st.stairwell.length).toBe(1);
    const t = homeAreaTable(input);
    expect(t.total).toBeCloseTo(unionMinusVoids(input), 1);
    expect(t.total).toBeCloseTo(13.2 + 25.5 - ringArea(st.stairwell[0]!), 1);
  });
  it('stair and gallery voids together in one room, an overlapping neighbour on top', () => {
    const base = galleryHome(0);
    const input = { ...base, spaces: [...base.spaces, makeSpace({ id: 'A', level: 'L0', kind: 'STAIR_HALL', poly: box(-6.12, 0, 6, 2.2), rot: 0 }), makeSpace({ id: 'U3', level: 'L1', poly: box(-7, -0.5, 6, 4), rot: 0 })], connections: [stairConn(straightAt([-6.0, 1.1], 0), { id: 'st', spaceAId: 'A', spaceBId: 'U3' })] } as DollhouseInput;
    expect(homeAreaTable(input).total).toBeCloseTo(unionMinusVoids(input), 1);
  });
  it('total = union minus voids in 24 seeded rigid motions of the gallery home and of the stair home', () => {
    let seed = 5;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (const base of [galleryHome(0.1), stairHome()]) {
      for (let k = 0; k < 24; k++) {
        const moved = movedHome(base, { theta: rnd() * 6.28, dx: (rnd() - 0.5) * 80, dz: (rnd() - 0.5) * 80 });
        expect(Math.abs(homeAreaTable(moved).total - unionMinusVoids(moved))).toBeLessThan(0.02);
      }
    }
  });
  it('overlaps without a void keep their old arithmetic (counted once, the larger room first)', () => {
    const input = { levels: LEVELS4.slice(0, 1), connections: [], spaces: [makeSpace({ id: 'a', level: 'L0', poly: box(0, 0, 6, 4), rot: 0 }), makeSpace({ id: 'b', level: 'L0', poly: box(4, 0, 4, 4), rot: 0 })] } as DollhouseInput;
    const t = homeAreaTable(input);
    expect(t.total).toBeCloseTo(24 + 16 - 8, 2);
    expect(t.rows.find((r) => r.spaceId === 'b')!.overlapArea).toBeCloseTo(8, 2);
  });
});

describe('E2 minor: zone sub-rows show the floor that exists', () => {
  const upper = (zones: ReturnType<typeof zone>[], rot = 0): DollhouseInput =>
    ({
      levels: LEVELS4.slice(0, 2),
      connections: [],
      spaces: [makeSpace({ id: 'R', level: 'L0', poly: box(0, 0, 6, 4), height: 5.6, rot }), makeSpace({ id: 'U', level: 'L1', poly: box(-4, 0, 8, 4), zones, rot })],
    }) as DollhouseInput;
  for (const rot of [0, 0.2]) {
    it(`a zone inside the gallery void is empty and the sub-rows add up to the row's net (turn ${rot})`, () => {
      const row = homeAreaTable(upper([zone('z1', 'Z1', box(0, 0, 4, 4))], rot)).rows.find((r) => r.spaceId === 'U')!;
      expect(row.galleryVoid).toBeCloseTo(16, 1);
      expect(row.zoneRows!.map((z) => z.id)).toEqual(['z1', 'U']);
      expect(row.zoneRows![0]!.area).toBeCloseTo(0, 1);
      expect(row.zoneRows!.reduce((a, z) => a + z.area, 0)).toBeCloseTo(row.netArea, 9);
    });
    it(`a zone half in the void keeps its other half (turn ${rot})`, () => {
      const row = homeAreaTable(upper([zone('z1', 'Z1', box(-2, 0, 4, 4))], rot)).rows.find((r) => r.spaceId === 'U')!;
      expect(row.zoneRows![0]!.area).toBeCloseTo(8, 1);
      expect(row.zoneRows!.reduce((a, z) => a + z.area, 0)).toBeCloseTo(row.netArea, 9);
    });
  }
});
