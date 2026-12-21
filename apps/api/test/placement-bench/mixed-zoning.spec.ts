import { footprintCorners, footprintOf, itemDims, polygonDistance } from '@keyif/scene-engine';
import type { PlacedItem } from '@keyif/scene-schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runScene, type BenchResult } from './run';
import { loadScenes } from './scenes';

afterEach(() => { vi.unstubAllEnvs(); });

async function arm(mode: 'active' | 'shadow'): Promise<BenchResult> {
  vi.stubEnv('AI_SEATING_GROUPS', '1');
  vi.stubEnv('AI_SEATING_GENERATOR', '1');
  vi.stubEnv('AI_DESIGN_RULES', mode);
  vi.stubEnv('AI_DESIGN_RULES_OVERRIDES', '');
  return runScene(loadScenes().find((s) => s.id === 's31-3')!, true);
}

/** Mixed living + dining + kitchen zoning (s31-3: 4.5 x 7.5 m, six cabinets along the north wall z 6.9..7.5). */
describe('s31-3 mixed kitchen zoning under active design rules', () => {
  it('puts dining in front of the kitchen and the living group in the free south part', async () => {
    const result = await arm('active');
    const products = new Map(result.products);
    const category = (i: PlacedItem) => products.get(i.productId)?.categorySlug;
    const shape = (i: PlacedItem) => footprintCorners(footprintOf(i, itemDims(i, products)!, result.room.floorPolygon));
    const items = result.finalScene.items;
    const of = (slug: string) => items.filter((i) => category(i) === slug);
    const cabinets = of('mutfak-dolabi');
    const toKitchen = (i: PlacedItem) => Math.min(...cabinets.map((c) => polygonDistance(shape(i), shape(c))));

    expect(result.completed).toBe(true);
    expect(result.unplaced).toEqual([]);
    expect(items).toHaveLength(15);
    expect(cabinets).toHaveLength(6);
    expect(result.seating).toMatchObject({ outcome: 'COMMITTED', group: 'mixed', committedRank: 1 });
    expect(result.seating).not.toHaveProperty('relaxedRules');

    // Kitchen work zone: dining group >= 0.9 m from the cabinet face, everything else on the floor >= 1.0 m.
    const dining = new Set(['yemek-masasi', 'sandalye']);
    for (const item of items.filter((i) => category(i) !== 'mutfak-dolabi' && i.anchor === 'FLOOR')) {
      expect(toKitchen(item), category(item)).toBeGreaterThanOrEqual(dining.has(category(item)!) ? 0.9 - 1e-6 : 1.0 - 1e-6);
    }
    // Dining near the kitchen (table edge within 2 m of the cabinet face), living group south of it.
    const [table] = of('yemek-masasi');
    expect(toKitchen(table!)).toBeLessThanOrEqual(2.0);
    const [sofa] = of('kanepe'), [coffee] = of('sehpa'), [tvUnit] = of('tv-unitesi');
    expect(sofa!.position.z).toBeLessThan(table!.position.z);
    expect(tvUnit!.position.z).toBeLessThan(table!.position.z);
    expect(toKitchen(tvUnit!)).toBeGreaterThan(3);
    // Compact seat-to-coffee gap in a shared room.
    const gap = polygonDistance(shape(sofa!), shape(coffee!));
    expect(gap).toBeGreaterThanOrEqual(0.4 - 1e-6);
    expect(gap).toBeLessThanOrEqual(0.45 + 1e-6);

    expect(result.measurements.mandatory).toMatchObject({ noNewOutOfBounds: true, noNewPhysicalOverlap: true, noNewHardViolation: true, openingAccess: true });
    expect(result.rules.find((r) => r.id === 'dining.servingPath')).toMatchObject({ mode: 'active', status: 'pass', cost: 0 });
    expect(result.rules.find((r) => r.id === 'dining.tableClearance')).toMatchObject({ mode: 'active', status: 'pass', cost: 0 });
  });

  it('leaves the shadow run on the old path', async () => {
    const result = await arm('shadow');
    expect(result.seating).toMatchObject({ outcome: 'COMMITTED', group: 'dining' });
    expect(result.seating).not.toHaveProperty('mixedOrderScores');
  });
});
