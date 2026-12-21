import { afterEach, describe, expect, it, vi } from 'vitest';
import { inlineLayoutRunner, type LayoutRunner } from '../../src/ai/propose/pipeline';
import { runScene, type BenchResult } from './run';
import { loadScenes } from './scenes';

// s31-3 is a mixed living + dining + kitchen room, which the kitchen zoning planner now places (mixed-zoning.spec.ts). These cases pin the
// generic one-group path and its RULES_RELAXED_FOR_ITEM retry, so the zoning planner is switched off here.
vi.mock('../../src/ai/propose/mixed-kitchen-zoning', () => ({ mixedKitchenPlans: () => undefined }));

afterEach(() => { vi.unstubAllEnvs(); });

async function arm(mode: 'active' | 'shadow', layoutRunner?: LayoutRunner): Promise<BenchResult> {
  vi.stubEnv('AI_SEATING_GROUPS', '1');
  vi.stubEnv('AI_SEATING_GENERATOR', '1');
  vi.stubEnv('AI_DESIGN_RULES', mode);
  vi.stubEnv('AI_DESIGN_RULES_OVERRIDES', '');
  return runScene(loadScenes().find((s) => s.id === 's31-3')!, true, undefined, undefined, layoutRunner);
}

function expectCompleteGroup(result: BenchResult) {
  const products = new Map(result.products);
  const items = (category: string) => result.finalScene.items.filter((i) => products.get(i.productId)?.categorySlug === category);
  expect(result.completed).toBe(true);
  expect(result.unplaced).toEqual([]);
  expect(result.finalScene.items).toHaveLength(15);
  expect(items('kanepe')).toHaveLength(1);
  expect(items('sandalye')).toHaveLength(4);
  const tables = items('yemek-masasi');
  expect(tables).toHaveLength(1);
  const table = tables[0]!;
  expect(table.position.x).toBeCloseTo(2.25);
  expect(table.position.z).toBeCloseTo(3.6);
  expect(table.rotationY).toBeCloseTo(Math.PI / 2);
}

function expectServingPenalty(result: BenchResult, mode: 'active' | 'shadow') {
  const servingPath = result.rules.find((r) => r.id === 'dining.servingPath');
  expect(servingPath).toMatchObject({ mode, status: 'penalty', metrics: { servingCrossings: 2, servingReachable: 1 } });
  expect(servingPath?.cost).toBeCloseTo(5.8);
  expect(servingPath?.metrics.servingDistanceM).toBeCloseTo(2.9);
}

describe('s31-3 placement with dining design rules', () => {
  it('recovers the sofa with one relaxed plan when the active plan leaves it unplaced', async () => {
    const result = await arm('active');
    expectCompleteGroup(result);
    expect(result.seating).toMatchObject({
      outcome: 'COMMITTED', group: 'dining',
      notes: expect.arrayContaining(['RULES_RELAXED_FOR_ITEM']),
      relaxedRules: ['dining.servingPath', 'dining.tableClearance'],
      attempts: [{ rank: 1, reason: 'REST_ITEM_UNPLACED' }, { rank: 1 }],
    });
    expectServingPenalty(result, 'active');
  });

  it('keeps the complete shadow layout without relaxing any rules', async () => {
    const result = await arm('shadow');
    expectCompleteGroup(result);
    expect(result.seating).toMatchObject({ outcome: 'COMMITTED', group: 'dining', attempts: [{ rank: 1 }] });
    expect(result.seating).not.toHaveProperty('relaxedRules');
    expectServingPenalty(result, 'shadow');
  });

  it('keeps the first candidate and its trace if the relaxed solve places the same number of items', async () => {
    let blocked = false;
    const result = await arm('active', { run: async (input) => {
      const solved = await inlineLayoutRunner.run(input);
      const relaxedTable = input.scene.items.some((i) => input.products.get(i.productId)?.categorySlug === 'yemek-masasi' && Math.abs(i.position.z - 3.6) < 1e-6);
      const sofa = solved.placed.find((i) => input.products.get(i.productId)?.categorySlug === 'kanepe');
      if (!relaxedTable || !sofa) return solved;
      blocked = true;
      return { ...solved, status: 'PARTIAL', placed: solved.placed.filter((i) => i.id !== sofa.id),
        scene: { ...solved.scene, items: solved.scene.items.filter((i) => i.id !== sofa.id) },
        unplaced: [...solved.unplaced, { itemId: sofa.id, reason: 'NO_FIT', issueCodes: [] }] };
    } });
    expect(blocked).toBe(true);
    expect(result.finalScene.items).toHaveLength(14);
    expect(result.unplaced).toHaveLength(1);
    expect(result.seating).toMatchObject({ outcome: 'COMMITTED', attempts: [{ rank: 1 }] });
    expect(result.seating).not.toHaveProperty('relaxedRules');
    const products = new Map(result.products);
    for (const scene of [result.finalScene, result.trace.solverResult?.scene]) {
      expect(scene?.items.find((i) => products.get(i.productId)?.categorySlug === 'yemek-masasi')?.position.z).toBeCloseTo(3.8);
    }
  });
});
