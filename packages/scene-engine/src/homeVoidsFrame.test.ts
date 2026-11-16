import { describe, expect, it } from 'vitest';
import { spaceVoids } from './homeVoids';
import type { DollhouseInput } from './homeDollhouse';
import { box, LEVELS4, makeSpace, movedHome } from './__fixtures__/homeCorpus';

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
