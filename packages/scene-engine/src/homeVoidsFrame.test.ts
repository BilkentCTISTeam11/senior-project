import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { spaceVoids } from './homeVoids';
import { signedArea } from './polygon';
import type { DollhouseInput } from './homeDollhouse';
import { galleryHomes } from './__fixtures__/galleryHomes';
import { box, corpusHomes, LEVELS4, makeSpace, movedHome } from './__fixtures__/homeCorpus';

/**
 * Review 2 (minor): `SpaceVoid.rings` (and so the ids of the plan's voids, `${v.id}:${i}`) must not depend on the frame. Two upper rooms that
 * touch with zero gap have cut pieces whose shared edge differs by ~1e-15 after the scan-frame turns; the union merged them in about a third
 * of the poses and left two rings in the rest.
 */
const lcg = (seed: number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
};
const shape = (input: DollhouseInput): string => spaceVoids(input).voids.map((v) => `${v.id}:${v.rings.length}:${v.cuts.map((c) => `${c.spaceId}=${c.rings.length}`).join(',')}`).join('|');

describe('spaceVoids: the ring count does not depend on the frame', () => {
  it('two and three upper rooms touching with zero gap: the same rings in 600 random scan-frame turns and rigid motions', () => {
    const r = lcg(3);
    const homes: ((rt: number[]) => DollhouseInput['spaces'])[] = [
      (rt) => [makeSpace({ id: 'U1', level: 'L1', poly: box(-2, 0, 5, 3), rot: rt[1]! }), makeSpace({ id: 'U2', level: 'L1', poly: box(3, -0.5, 2, 5.5), rot: rt[2]! })],
      (rt) => [makeSpace({ id: 'U0', level: 'L1', poly: box(-5, 0.5, 3, 5.5), rot: rt[0]! }), makeSpace({ id: 'U1', level: 'L1', poly: box(-2, 0, 5, 3), rot: rt[1]! }), makeSpace({ id: 'U2', level: 'L1', poly: box(3, -0.5, 2, 5.5), rot: rt[2]! })],
    ];
    const differing: string[] = [];
    for (const mk of homes) {
      for (let k = 0; k < 300; k++) {
        const rt = [0, 1, 2, 3].map(() => (r() - 0.5) * 0.4);
        const base = { levels: LEVELS4.slice(0, 2), connections: [], spaces: [makeSpace({ id: 'R', level: 'L0', poly: box(0, 0, 8, 4), height: 5.6, rot: rt[3]! }), ...mk(rt)] } as DollhouseInput;
        const a = shape(base);
        const b = shape(movedHome(base, { theta: r() * Math.PI * 2, dx: (r() - 0.5) * 100, dz: (r() - 0.5) * 100 }));
        if (a !== b) differing.push(`${a} -> ${b}`);
      }
    }
    expect(differing.slice(0, 3)).toEqual([]);
    expect(differing.length).toBe(0);
  });
});

/** The home turned by `degrees` and moved, its positions saved in steps of `1 / perMetre` (0: not rounded). */
function turned(input: DollhouseInput, degrees: number, perMetre = 1000, move = { dx: 0, dz: 0 }): DollhouseInput {
  const saved = (v: number) => (perMetre === 0 ? v : Math.round(v * perMetre) / perMetre);
  const moved = movedHome(input, { theta: (degrees * Math.PI) / 180, ...move });
  return { ...moved, spaces: moved.spaces.map((s) => ({ ...s, x: saved(s.x), z: saved(s.z) })) };
}
const areaOf = (rings: readonly (readonly Vec2[])[]): number => rings.reduce((sum, r) => sum + Math.abs(signedArea(r)), 0);
/** Lengths (m) of the parts of a ring that are thinner than 3 mm: there it runs out and back over (nearly) the same line. */
const slivers = (closed: readonly Vec2[]): number[] => {
  const ring = closed.filter((p, i) => { const q = closed[(i + 1) % closed.length]!; return Math.hypot(q[0] - p[0], q[1] - p[1]) > 0.003; });
  return ring.flatMap((p, i) => {
    const a = ring[(i + ring.length - 1) % ring.length]!, b = ring[(i + 1) % ring.length]!;
    const u = [p[0] - a[0], p[1] - a[1]] as const, v = [b[0] - p[0], b[1] - p[1]] as const;
    const lu = Math.hypot(...u), lv = Math.hypot(...v);
    return u[0] * v[0] + u[1] * v[1] < 0 && Math.abs(u[0] * v[1] - u[1] * v[0]) / Math.max(lu, lv) < 0.003 ? [Math.min(lu, lv)] : [];
  });
};
/** Id -> area of every void and cut. */
const areas = (input: DollhouseInput): Record<string, number> =>
  Object.fromEntries(spaceVoids(input).voids.flatMap((v) => [[v.id, areaOf(v.rings)], ...v.cuts.map((c) => [`${v.id} in ${c.spaceId}`, areaOf(c.rings)])]));

/** What is wrong with the voids of `input` next to those of the home as stored. */
function faults(input: DollhouseInput, stored: Record<string, number>): string[] {
  const out: string[] = [];
  const now = areas(input);
  for (const id of new Set([...Object.keys(stored), ...Object.keys(now)])) {
    if (Math.abs((stored[id] ?? 0) - (now[id] ?? 0)) > 0.06) out.push(`${id}: ${stored[id]?.toFixed(2)} -> ${now[id]?.toFixed(2)} m2`);
  }
  for (const v of spaceVoids(input).voids) {
    for (const ring of [...v.rings, ...v.cuts.flatMap((c) => c.rings)]) for (const l of slivers(ring)) out.push(`${v.id}: a line of ${l.toFixed(2)} m out and back`);
    if (areaOf(v.rings) < Math.max(0, ...v.cuts.map((c) => areaOf(c.rings))) - 0.02) out.push(`${v.id}: smaller than one of its cuts`);
  }
  return out;
}

describe('spaceVoids: turned gallery homes', () => {
  it('a duplex turned by 4 degrees: the void and the floor cut are the plain rectangle', () => {
    const v = spaceVoids(turned(corpusHomes().find((h) => h.id === 'e-duplex')!.input, 4)).voids[0]!;
    const rectangle = [[0, 0], [2.394, -0.167], [2.673, 3.822], [0.279, 3.99]];
    expect(v.rings).toEqual([rectangle]);
    expect(v.cuts.map((c) => c.rings)).toEqual([[rectangle]]);
  });

  it('two upper rooms with a step between them, turned by 87 degrees: the outline keeps both parts', () => {
    const v = spaceVoids(turned(corpusHomes().find((h) => h.id === 'k-unequal-uppers')!.input, 87)).voids[0]!;
    expect(v.cuts.map((c) => Math.round(c.area * 10) / 10)).toEqual([12, 11.5]);
    expect(areaOf(v.rings)).toBeCloseTo(23.52, 1);
  });

  it('the shapes are what their names say', () => {
    const byName = Object.fromEntries(galleryHomes().map(([name, input]) => [name, Object.values(areas(input)).map((a) => Math.round(a * 100) / 100)]));
    expect(byName).toMatchObject({
      'an L-shaped tall room, upper rooms side by side': [36, 24, 12],
      'an L-shaped tall room, upper rooms one behind the other': [36, 12, 24],
      'a U-shaped upper room': [40, 28],
      'a mezzanine with open floor beside it': [20],
      'a ring of upper rooms': [80, 20, 20, 8, 8],
    });
  });

  // 24 turns and two single ones, positions not rounded, in whole and in tenths of a millimetre, at two places.
  it.each(galleryHomes())('%s: in 156 tested poses no part thinner than 3 mm, and the areas of the stored home', (_, input) => {
    const stored = areas(input);
    const found: string[] = [];
    for (const degrees of [...Array.from({ length: 24 }, (_unused, i) => (i + 1) * 15), 67.5, 236]) {
      for (const perMetre of [0, 1000, 10000]) {
        for (const move of [{ dx: 0, dz: 0 }, { dx: 3.3, dz: -1.7 }]) {
          for (const f of faults(turned(input, degrees, perMetre, move), stored)) found.push(`${degrees} deg, 1/${perMetre} m, ${move.dx}: ${f}`);
        }
      }
    }
    expect(found).toEqual([]);
  });
});
