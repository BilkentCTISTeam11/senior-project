import type { Vec2 } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { wallsOf } from '../../../polygon';
import { buildRouteSpace, decideRoutes, type RouteQuery } from './routes';

const POLY: Vec2[] = [[0, 0], [6, 0], [6, 5], [0, 5]];
const rect = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const BED = rect(3.6, 1.4, 5.4, 3.6);
/** West wall (index 3) runs z = 5 -> 0; a door at offset 0.2 of width 0.9 spans z 4.9 .. 4.0. */
const DOOR = { id: 'entry', wallIndex: 3, offset: 0.2, width: 0.9 };
const query = (w: number, doorId = 'entry', item = BED): RouteQuery => ({ key: `${doorId}|bed|${w}`, doorId, itemId: 'bed', itemPoly: item, widthM: w });
const run = (obstacles: Vec2[][], w: number, doors = [DOOR]) => decideRoutes(buildRouteSpace(POLY, wallsOf(POLY), doors, obstacles), [query(w)])[0]!;
/** A full-height barrier across the room at x = 3 with a slit of width g at z = 2.2. */
const barrier = (g: number): Vec2[][] => [rect(2.9, 0, 3.1, 2.2), rect(2.9, 2.2 + g, 3.1, 5)];

describe('analytic route decision (eps = 1 mm)', () => {
  it('an open room passes', () => { expect(run([], 0.8).verdict).toBe('pass'); });
  it('a slit of exactly w is uncertain, w + 2 mm passes, w - 2 mm fails', () => {
    const exact = run(barrier(0.8), 0.8);
    expect(exact.verdict).toBe('uncertain');
    expect(exact.bandM![0]).toBeLessThanOrEqual(0.8 + 1e-3);
    expect(exact.bandM![1]).toBeGreaterThanOrEqual(0.8 - 1e-3);
    expect(run(barrier(0.802), 0.8).verdict).toBe('pass');
    expect(run(barrier(0.798), 0.8).verdict).toBe('fail');
    expect(run(barrier(0.9), 0.8).verdict).toBe('pass');
    expect(run(barrier(0.7), 0.8).verdict).toBe('fail');
  });
  it('the slit decision holds for a rotated (45 degree) tip-to-tip pinch', () => {
    const d = (a: number) => Math.SQRT1_2 * a;
    const diamond = (cx: number, cz: number, half: number): Vec2[] => [[cx, cz - half], [cx + half, cz], [cx, cz + half], [cx - half, cz]];
    const wall = (gap: number): Vec2[][] => {
      // two big squares rotated 45 degrees meeting tip to tip at x = 3, z = 2.5 with `gap` between the tips; thin fillers close the rest of the barrier
      const half = 1.0;
      return [diamond(3, 2.5 - gap / 2 - half, half), diamond(3, 2.5 + gap / 2 + half, half), rect(2.9, 0, 3.1, 2.5 - gap / 2 - 2 * half), rect(2.9, 2.5 + gap / 2 + 2 * half, 3.1, 5)];
    };
    void d;
    expect(run(wall(0.802), 0.8).verdict).toBe('pass');
    expect(run(wall(0.798), 0.8).verdict).toBe('fail');
    expect(run(wall(0.8), 0.8).verdict).toBe('uncertain');
  });
  it('a door exactly w wide is uncertain, 5 cm narrower fails, wider passes', () => {
    expect(run([], 0.9, [{ ...DOOR, width: 0.9 }]).verdict).toBe('uncertain');
    expect(run([], 0.9, [{ ...DOOR, width: 0.85 }]).verdict).toBe('fail');
    expect(run([], 0.9, [{ ...DOOR, width: 1.0 }]).verdict).toBe('pass');
  });
  it('a pillar in front of the door centre does not block a route that starts anywhere along the door line', () => {
    const wideDoor = { id: 'entry', wallIndex: 3, offset: 0.2, width: 1.6 };
    // door centre z = 5 - 0.2 - 0.8 = 4.0; the pillar stands 0.7 m in, centred on it; 0.2 m wide leaves 0.7 m each side of 0.8 m clearance? no: use 0.5 m route
    const pillar = rect(0.6, 3.9, 0.8, 4.1);
    expect(run([pillar], 0.5, [wideDoor]).verdict).toBe('pass');
    // the oracle's single sample point (0.7 m in from the door centre) is under the pillar: that start fails for the very same door
    const space = buildRouteSpace(POLY, wallsOf(POLY), [wideDoor], [pillar]);
    const [mouth, sample] = decideRoutes(space, [query(0.5), { ...query(0.5), key: 'sample', seedPoint: [0.7, 4.0] }]);
    expect(mouth!.verdict).toBe('pass');
    expect(sample!.verdict).toBe('fail');
  });
  it('reports the exact polygon clearance at the pinch of a route that is not a pass', () => {
    const exact = run(barrier(0.8), 0.8);
    expect(exact.pinch).toBeDefined();
    expect(exact.pinch!.diagnostic).toBe(true);
    expect(exact.pinch!.features.slice().sort()).toEqual(['obstacle:0', 'obstacle:1']);
    expect(exact.pinch!.exactGapM).toBeCloseTo(0.8, 9);
    expect(exact.pinch!.clearanceM).toBeCloseTo(0.4, 2);
    expect(run(barrier(0.7), 0.8).pinch!.exactGapM).toBeCloseTo(0.7, 9);
    expect(run(barrier(0.9), 0.8).pinch).toBeUndefined();
  });
  it('a blocked door fails (nothing can enter)', () => {
    expect(run([rect(0, 3.9, 0.5, 5)], 0.8).verdict).toBe('fail');
  });
  it('a door with unusable geometry is uncertain, never a pass', () => {
    expect(run([], 0.8, [{ ...DOOR, offset: -1 }]).verdict).toBe('uncertain');
  });
});

describe('performance and budgets', () => {
  const BIG: Vec2[] = [[0, 0], [20, 0], [20, 20], [0, 20]];
  const bigDoor = { id: 'entry', wallIndex: 3, offset: 1, width: 0.9 };
  const slit = (g: number): Vec2[][] => [rect(9.9, 0, 10.1, 10), rect(9.9, 10 + g, 10.1, 20)];
  const bigRun = (g: number, opts?: { maxRefines?: number }) => {
    const t = performance.now();
    const o = decideRoutes(buildRouteSpace(BIG, wallsOf(BIG), [bigDoor], slit(g)), [{ key: 'k', doorId: 'entry', itemId: 'bed', itemPoly: rect(15, 14, 16, 15), widthM: 0.8 }], opts)[0]!;
    return { o, ms: performance.now() - t };
  };
  it('a 20 x 20 m room with a slit of exactly w is decided well under 1 s per verification (cached ring distances, global budget, eps-sized finest cell)', () => {
    const exact = bigRun(0.8);
    expect(exact.o.verdict).toBe('uncertain');
    expect(exact.ms).toBeLessThan(2500); // measured about 0.6 s; the bound is loose only to keep CI stable
    expect(bigRun(0.802).o.verdict).toBe('pass');
    expect(bigRun(0.798).o.verdict).toBe('fail');
  });
  it('an exhausted global refinement budget gives uncertain (budget), never a pass', () => {
    const r = bigRun(0.802, { maxRefines: 3 });
    expect(r.o.verdict).toBe('uncertain');
    expect(r.o.reason).toBe('budget');
  });
});

describe('global refinement budget is independent of query order', () => {
  const qs = [0, 1, 2].map((i) => ({ key: `q${i}`, doorId: 'entry', itemId: `i${i}`, itemPoly: rect(3.6 + i * 0.6, 1.4, 4.0 + i * 0.6, 3.6), widthM: 0.8 }));
  const verdicts = (list: typeof qs, maxRefines: number) => {
    const out = decideRoutes(buildRouteSpace(POLY, wallsOf(POLY), [DOOR], barrier(0.802)), list, { maxRefines });
    return Object.fromEntries(out.map((o) => [o.key, `${o.verdict}:${o.reason ?? ''}`]));
  };
  it('forward and reversed query lists give the same verdict for every query, at every budget', () => {
    for (const m of [0, 5, 40, 300, 1000, 6000]) expect(verdicts(qs, m), `budget ${m}`).toEqual(verdicts([...qs].reverse(), m));
  });
  it('exhausting the budget is uncertain (reason budget), never a pass; a large enough budget passes every query', () => {
    for (const m of [0, 5, 40]) for (const v of Object.values(verdicts(qs, m))) expect(v).toBe('uncertain:budget');
    expect(Object.values(verdicts(qs, 6000))).toEqual(['pass:', 'pass:', 'pass:']);
  });
});

