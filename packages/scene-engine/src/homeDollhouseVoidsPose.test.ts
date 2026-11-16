import { describe, expect, it, vi } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { homeDollhouse, type DollhouseInput } from './homeDollhouse';
import { spaceVoids } from './homeVoids';
import { cutRoomFloor } from './stairwell';
import { box, corpusHomes, homePolygon, makeSpace, movedHome, LEVELS4 } from './__fixtures__/homeCorpus';
import { expectedFloorArea, lcg, meshArea as surf, ringArea } from './__fixtures__/homeOracles';
import { perfBudget } from './testing/perfBudget';

/**
 * Review 2, E1: the gallery floor cut failed silently in about 1 % of the poses of a home. A gallery cut shares edges with the upper
 * room's polygon; after the home -> room transform those edges differ by 1e-14 and `polygon-clipping` throws or leaves slivers.
 * The invariant: in EVERY pose the cut floor's area is the room's area minus the cut's area (1 cm2), and no cut is reported as failed.
 */
/** Failing poses of `base` over `n` seeded random rigid motions; `detail` lists the first few. */
function failingPoses(base: DollhouseInput, n: number, seed: number): { failed: number; detail: string[]; cutsSeen: number } {
  const r = lcg(seed);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  let failed = 0, cutsSeen = 0;
  const detail: string[] = [];
  try {
    for (let k = 0; k < n; k++) {
      const m = { theta: r() * Math.PI * 2, dx: (r() - 0.5) * 100, dz: (r() - 0.5) * 100 };
      const input = movedHome(base, m);
      const sv = spaceVoids(input);
      const d = homeDollhouse(input, { voids: sv.voids });
      let bad = false;
      for (const room of d.rooms) {
        const s = input.spaces.find((sp) => sp.id === room.spaceId)!;
        const rings = sv.voids.flatMap((v) => v.cuts.filter((c) => c.spaceId === s.id)).flatMap((c) => c.rings);
        if (rings.length === 0) continue;
        cutsSeen++;
        const want = expectedFloorArea(homePolygon(s), rings);
        const got = surf(room.parts.floor);
        if (Math.abs(got - want) > 1e-4) {
          bad = true;
          if (detail.length < 3) detail.push(`${room.spaceId}: floor ${got.toFixed(4)} m2, want ${want.toFixed(4)} at theta ${m.theta.toFixed(4)} dx ${m.dx.toFixed(2)} dz ${m.dz.toFixed(2)}`);
        }
      }
      if (bad || warn.mock.calls.some((c) => String(c[0]).includes('floor cut failed'))) failed++;
      warn.mockClear();
    }
  } finally {
    warn.mockRestore();
  }
  return { failed, detail, cutsSeen };
}

const twoRooms = (ra: number, rb: number): DollhouseInput =>
  ({
    levels: LEVELS4.slice(0, 2),
    connections: [],
    spaces: [
      makeSpace({ id: 'R', level: 'L0', poly: box(0, 0, 6, 4), height: 5.6, rot: ra }),
      makeSpace({ id: 'U', level: 'L1', poly: box(-2.6, 0, 5, 4), rot: rb }),
      makeSpace({ id: 'B', level: 'L1', poly: box(-6.72, 0, 4, 4), rot: 0.05 }),
    ],
  }) as DollhouseInput;

describe('E1: the gallery floor cut in every pose of the home', () => {
  const duplex = corpusHomes().find((h) => h.id === 'e-duplex')!.input;
  it('e-duplex: 2 000 random rigid motions, no uncut floor, area = room - cut', () => {
    const r = failingPoses(duplex, 2000, 7);
    expect(r.cutsSeen).toBeGreaterThan(1900);
    expect(r.detail).toEqual([]);
    expect(r.failed).toBe(0);
  }, perfBudget(120_000));
  for (const [ra, rb] of [[0.1, -0.07], [0, 0], [0.3, 0.2]] as const) {
    it(`two rooms with scan-frame turns ${ra} / ${rb}: 2 000 random rigid motions`, () => {
      const r = failingPoses(twoRooms(ra, rb), 2000, 11);
      expect(r.cutsSeen).toBeGreaterThan(1900);
      expect(r.detail).toEqual([]);
      expect(r.failed).toBe(0);
    }, perfBudget(120_000));
  }
});

describe('E1: cutRoomFloor reports a failure through its result', () => {
  const room: Vec2[] = box(0, 0, 4, 4);
  const base = { floorPolygon: room, raisedAreas: [], raisedTops: [], raisedRisers: [] };
  it('a plain cut has no failure flag', () => {
    const r = cutRoomFloor({ ...base, opening: [box(1, 1, 2, 2)] });
    expect(r).not.toBeNull();
    expect(r!.failed).toBeUndefined();
    expect(surf(r!.floor)).toBeCloseTo(12, 6);
  });
  it('a cut that misses the room is null, not a failure', () => {
    expect(cutRoomFloor({ ...base, opening: [box(10, 10, 2, 2)] })).toBeNull();
  });
  it('an opening sharing an edge with the room (the gallery case) at a skewed frame still cuts', () => {
    const th = 0.37;
    const rot = (p: Vec2): Vec2 => [p[0] * Math.cos(th) - p[1] * Math.sin(th), p[0] * Math.sin(th) + p[1] * Math.cos(th)];
    // The room and the opening are the same square halves, turned by an angle that makes the shared edge differ by ~1e-16.
    const r = cutRoomFloor({ floorPolygon: box(0, 0, 4, 4).map(rot), opening: [box(2, 0, 2, 4).map(rot)], raisedAreas: [], raisedTops: [], raisedRisers: [] });
    expect(r).not.toBeNull();
    expect(surf(r!.floor)).toBeCloseTo(8, 4);
  });
  it('a cut no grid can compute is returned as a failure flag, not as an uncut result and not as "missed"', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const r = cutRoomFloor({ ...base, opening: [[[Number.NaN, 0], [1, 0], [1, 1]]] });
      expect(r).not.toBeNull();
      expect(r!.failed).toBe(true);
      expect((r as { reason: string }).reason.length).toBeGreaterThan(0);
    } finally {
      warn.mockRestore();
    }
  });
  it('homeDollhouse lists the room whose cut failed in floorCutFailures and draws its floor whole', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const input = twoRooms(0.1, -0.07);
      const good = spaceVoids(input).voids;
      expect(homeDollhouse(input, { voids: good }).floorCutFailures).toBeUndefined();
      const broken = good.map((v) => ({ ...v, cuts: v.cuts.map((c) => ({ ...c, rings: c.rings.map((rg) => rg.map((p, i): Vec2 => (i === 0 ? [Number.NaN, p[1]] : p))) })) }));
      const d = homeDollhouse(input, { voids: broken });
      expect(d.floorCutFailures?.map((f) => f.spaceId)).toEqual(['U']);
      const u = d.rooms.find((x) => x.spaceId === 'U')!;
      expect(surf(u.parts.floor)).toBeCloseTo(20, 4);
    } finally {
      warn.mockRestore();
    }
  });
  it('homePolygon helper is consistent with the stored polygon (fixture sanity)', () => {
    const s = twoRooms(0.1, -0.07).spaces[1]!;
    expect(ringArea(homePolygon(s))).toBeCloseTo(20, 8);
  });
});
