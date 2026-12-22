import { describe, expect, it } from 'vitest';
import { buildRelationGraph } from '../graph/graph';
import { entityOf } from '../graph/kit.fixture';
import { BENCHMARK_PRODUCTS, BENCHMARK_SCENARIOS } from './benchmark/corpus';
import { assessDesignKnowledge } from './assessment';

const products = new Map(BENCHMARK_PRODUCTS.map((entry) => [entry.productId, entry]));

function setup(scenarioId: string, variantId: string, useVariantAsBaseline = false) {
  const scenario = BENCHMARK_SCENARIOS.find(({ id }) => id === scenarioId)!;
  const { scene } = scenario.variants.find(({ id }) => id === variantId)!;
  const baseline = useVariantAsBaseline ? scene : scenario.variants.find(({ id }) => id === scenario.baselineId)!.scene;
  const graph = buildRelationGraph({
    entities: baseline.items.map(entityOf), products, baseline, relations: [],
    intent: { mode: 'rearrange', scopeIds: new Set(baseline.items.map(({ id }) => id)), lockedIds: new Set(), seatingIntent: scenario.seatingIntent },
  });
  const room = scenario.room;
  const report = assessDesignKnowledge(graph, scene, { products, room });
  return { report, graph, scene, room, find: (ruleId: string) => report.assessments.find((row) => row.ruleId === ruleId)! };
}

describe('read-only measured design assessments', () => {
  it('reports the actual edge gap and applicable limit in both languages without mutating inputs', () => {
    const { find, scene, graph, room, report } = setup('living-coffee-reach', 'too-close');
    const gap = find('distanceBand:seat>coffee');
    expect(gap.status).toBe('violated');
    expect(gap.measurement?.value).toBeCloseTo(0.13, 10);
    expect(gap).toMatchObject({ tier: 'functional', severity: 'floor', measurement: { unit: 'm' }, appliedLimit: { min: 0.3, max: 0.55 } });
    expect(gap.itemIds).toEqual(['sofa', 'coffee']);
    expect(gap.roles.some(({ nodeId, role }) => nodeId === 'sofa' && role === 'viewerSeat')).toBe(true);
    expect(gap.explanation.en).toContain('0.13 m');
    expect(gap.explanation.tr).toContain('0,13 m');
    expect(gap.sources.some(({ kind }) => kind === 'provisional')).toBe(true);
    const before = JSON.stringify({ scene, graph, room });
    expect(assessDesignKnowledge(graph, scene, { products, room })).toEqual(report);
    expect(JSON.stringify({ scene, graph, room })).toBe(before);
    expect(report).not.toHaveProperty('score');
  });

  it('exposes the screen-width proxy limitation without issuing a screen-size recommendation', () => {
    const { find, report } = setup('coverage-controls', 'unknown-screen-width');
    expect(report.missingDimensionIds).toEqual(['tv']);
    const row = find('distanceBand:viewer>focal');
    expect(row).toMatchObject({ status: 'unmeasurable', reason: 'screen_width_unavailable', limits: [] });
    expect(row).not.toHaveProperty('severity');
    expect(row).not.toHaveProperty('measurement');
    expect(find('safety:geometry').status).toBe('unmeasurable');
    expect(find('clearance:diningSeat.back').status).toBe('not_applicable');
  });

  it('uses the width of the screen selected by the evaluator when multiple screens share a focal', () => {
    const { graph, scene, room } = setup('coverage-controls', 'measured');
    const prototype = scene.items.find(({ id }) => id === 'tv')!;
    const extra = { ...prototype, id: 'unknown-width', productId: 'unknown-width' };
    const catalogue = new Map(products).set('unknown-width', { ...products.get('tv')!, productId: 'unknown-width', width: 0 });
    const report = assessDesignKnowledge(graph, { ...scene, items: [extra, ...scene.items] }, { room, products: catalogue });
    const row = report.assessments.find(({ ruleId }) => ruleId === 'distanceBand:viewer>focal');
    expect(row).toMatchObject({ status: 'unmeasurable', reason: 'screen_width_unavailable', limits: [] });
    expect(row).not.toHaveProperty('measurement');
  });

  it('distinguishes a missing intended subject from an inapplicable relationship', () => {
    const withIntent = setup('coverage-controls', 'no-coffee-table');
    const withoutIntent = setup('coverage-controls', 'no-coffee-table', true);
    const id = 'distanceBand:seat>coffee';
    expect(withIntent.find(id)).toMatchObject({ status: 'unmeasurable', reason: 'subject_unavailable' });
    expect(withoutIntent.find(id)).toMatchObject({ status: 'not_applicable', reason: 'no_binding' });
    expect(withoutIntent.find(id)).not.toHaveProperty('measurement');
  });

  it('carries the tested open coffee range even when the arrangement satisfies it', () => {
    const row = setup('living-coffee-reach', 'in-reach').find('inFrontOf:anchor>coffee');
    expect(row).toMatchObject({ status: 'satisfied', appliedLimit: { min: 0, exclusive: true }, measurement: { unit: 'm' } });
    expect(row.appliedLimit?.max).toBeGreaterThan(row.measurement!.value);
  });

  it('reports a blocked door as physical safety without converting unrelated functional tiers', () => {
    const { find } = setup('door-approach-and-swing', 'hinge-side-obstacle');
    expect(find('safety:opening-access')).toMatchObject({
      status: 'violated', tier: 'hard', severity: 'hard',
      issueEvidence: expect.arrayContaining([expect.objectContaining({ code: 'DOOR_SWING' })]),
    });
    expect(setup('living-coffee-reach', 'too-far').find('distanceBand:seat>coffee').tier).toBe('functional');
  });

  it('reports a real entrance-to-window choke with a checked width and the unreachable opening ID', () => {
    const { graph, scene, room } = setup('door-approach-and-swing', 'clear');
    const openings = [...room.openings, { ...room.openings[0]!, id: 'far-window', type: 'WINDOW' as const, wallIndex: 2,
      offset: 2, swing: 'NONE' as const, sillHeight: 0.95, height: 1.05 }];
    const blocker = { ...scene.items[0]!, id: 'divider', productId: 'divider', rotationY: 0, position: { x: 2.5, y: 0, z: 2 } };
    const catalogue = new Map(products).set('divider', { ...products.get('cabinet')!, productId: 'divider', width: 4.8 });
    const testRoom = { ...room, openings };
    const assess = (candidate: typeof scene, room = testRoom) =>
      assessDesignKnowledge(graph, candidate, { products: catalogue, room }).assessments.find(({ ruleId }) => ruleId === 'safety:opening-access');
    expect(assess({ ...scene, items: [] })).toMatchObject({ status: 'satisfied', testedWalkwayWidthM: 0.6, openingIds: [] });
    expect(assess({ ...scene, items: [blocker] })).toMatchObject({
      status: 'violated', tier: 'hard', testedWalkwayWidthM: 0.6, openingIds: ['far-window'],
    });
    const hanging = { id: 'hanging-divider', kind: 'WALL' as const, shape: 'RECT' as const, x: 2.5, z: 2, width: 4.8, depth: 0.12,
      rotationY: 0, drop: 0.15 };
    expect(assess({ ...scene, items: [] }, { ...testRoom, structures: [hanging] })).toMatchObject({
      status: 'satisfied', testedWalkwayWidthM: 0.6, openingIds: [],
    });
  });
});
