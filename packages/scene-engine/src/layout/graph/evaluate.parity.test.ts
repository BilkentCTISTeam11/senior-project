import { describe, expect, it } from 'vitest';
import { evaluateLayoutQuality } from '../functionalQuality';
import { evaluateRelationGraph, isGraphExtra } from './evaluate';
import { bothReports, dims, E7_CASES, FQ_CASES, FQ_PRODUCTS, graphOf, item, LG_CASES, PI, room, scene, sorted, type ParityCase } from './evaluate.fixture';
import { buildRelationGraph } from './graph';
import { templateById } from './templates';
import { LEGACY_GRAPH_OPTIONS } from './types';

/*
 * AI-33 Phase 2 (design 5.4, 8.5 I3): with LEGACY_GRAPH_OPTIONS the graph evaluator reproduces the legacy gate (evaluateLayoutQuality)
 * violation for violation: ruleId, itemIds, severity, status, measured (1e-9) and limit, counted and ignored, plus the report metrics.
 * Fixtures (./evaluate.fixture.ts): every functionalQuality.test.ts scene, the 10 living-guard.spec.ts parity layouts, the exact-scenario-7
 * start scenes and three bench final scenes, and agent C's bed applicability cases. Order inside a report is not compared.
 */

function expectParity(name: string, c: ParityCase) {
  const { legacy, graph } = bothReports(c);
  expect(sorted(graph.functional.violations), `${name}: violations`).toEqual(sorted(legacy.functional.violations));
  expect(sorted(graph.functional.ignored), `${name}: ignored`).toEqual(sorted(legacy.functional.ignored));
  expect(graph.functional.ok, name).toBe(legacy.functional.ok);
  const { ms: _a, ...lm } = legacy.metrics, { ms: _b, ...gm } = graph.metrics;
  expect({ ...gm, floorExcess: Math.round(gm.floorExcess * 1e9) }, `${name}: metrics`).toEqual({ ...lm, floorExcess: Math.round(lm.floorExcess * 1e9) });
  expect(graph.geometric, name).toEqual(legacy.geometric);
}

describe('graph evaluator parity with the legacy gate (LEGACY_GRAPH_OPTIONS, design 5.4 / I3)', () => {
  it.each(Object.entries(FQ_CASES))('functionalQuality.test.ts fixture: %s', (name, c) => expectParity(name, c));
  it.each(Object.entries(LG_CASES))('living-guard.spec.ts layout: %s', (name, c) => expectParity(name, c));
  it.each(Object.entries(E7_CASES))('exact-scenario-7: %s', (name, c) => expectParity(name, c));

  it('the fixtures are not vacuous: they cover every legacy rule id at least once (counted or ignored)', () => {
    const seen = new Set<string>();
    for (const c of [...Object.values(FQ_CASES), ...Object.values(LG_CASES), ...Object.values(E7_CASES)]) {
      const { graph } = bothReports(c);
      for (const v of [...graph.functional.violations, ...graph.functional.ignored]) seen.add(`${v.ruleId}:${v.severity}`);
    }
    for (const k of ['seating.focalFacing:floor', 'seating.focalFacing:comfort', 'seating.focalDistance:floor', 'seating.focalDistance:comfort', 'seating.sightLine:floor',
      'seating.seatFacesAway:floor', 'seating.coffeeGap:floor', 'seating.coffeeGap:comfort', 'seating.coffeeGap:aesthetic', 'dining.chairFacing:floor', 'dining.chairFacing:comfort',
      'dining.chairTucked:floor', 'dining.chairTucked:comfort', 'dining.chairPullout:floor', 'dining.chairPullout:comfort', 'zones.separation:floor', 'zones.separation:comfort',
      'support.surface:floor', 'bed.sideAccess:comfort', 'bed.nightstand:comfort']) expect(seen, k).toContain(k);
  });

  it('graph violations carry the additive fields; legacy violations never do', () => {
    const { legacy, graph } = bothReports(FQ_CASES.sofaTurned!);
    for (const v of graph.functional.violations) expect(v).toMatchObject({ templateId: expect.any(String), edgeId: expect.stringMatching(/^e:/), provenance: expect.any(String), magnitude: expect.any(Number) });
    for (const v of legacy.functional.violations) for (const k of ['templateId', 'groupId', 'provenance', 'standard', 'magnitude', 'edgeId']) expect(v).not.toHaveProperty(k);
  });
});

describe('evaluator invariants (design 3.2, 3.4, I2)', () => {
  const c = FQ_CASES.armchairComfort!;
  const ctx = { room: room(), products: c.products, mode: 'full' as const, geometric: false as const };
  it('never mutates or rebinds the graph: frozen, same JSON and hash after evaluating two different scenes', () => {
    const g = graphOf(c);
    const before = JSON.stringify(g);
    expect(Object.isFrozen(g) && Object.isFrozen(g.edges) && Object.isFrozen(g.groups)).toBe(true);
    const a = evaluateRelationGraph(g, scene(c.items), ctx);
    const b = evaluateRelationGraph(g, scene(c.items.map((i) => (i.id === 'sofa' ? { ...i, rotationY: PI / 2 } : i))), ctx);
    expect(JSON.stringify(g)).toBe(before);
    // Same intended edges, different satisfaction: one EdgeResult per bound edge, same ids in both scenes.
    const bound = g.edges.filter((e) => e.status === 'bound').map((e) => e.id).sort();
    expect(a.edges.map((r) => r.edgeId).sort()).toEqual(bound);
    expect(b.edges.map((r) => r.edgeId).sort()).toEqual(bound);
    expect(a.report.functional.ok).toBe(true);
    expect(b.report.functional.ok).toBe(false);
    const viewer = g.edges.find((e) => e.templateId === 'faces:viewer>focal')!.id;
    expect(a.edges.find((r) => r.edgeId === viewer)).toMatchObject({ tier: 'ok', magnitude: 0 });
    expect(b.edges.find((r) => r.edgeId === viewer)).toMatchObject({ tier: 'floor', unit: 'deg', standard: 'tvViewing.angleDeg' });
  });
  it('a node absent from the scene: its edges are unplaced (no violation); an item unknown to the graph is ignored and counted', () => {
    const g = graphOf(c);
    const noCoffee = evaluateRelationGraph(g, scene(c.items.filter((i) => i.id !== 'coffee')), ctx);
    const coffeeEdges = new Set(g.edges.filter((e) => e.target === 'coffee').map((e) => e.id));
    expect(coffeeEdges.size).toBeGreaterThan(0);
    for (const r of noCoffee.edges.filter((x) => coffeeEdges.has(x.edgeId))) expect(r).toMatchObject({ tier: 'unplaced', magnitude: 0 });
    expect(noCoffee.report.functional.violations.some((v) => v.itemIds.includes('coffee'))).toBe(false);
    const extra = [...c.items, item('stranger', 'shelf', 5.5, 2.5), item('ghost', 'no-such-product', 1, 1)];
    const r = evaluateRelationGraph(g, scene(extra), ctx);
    expect(r.unknownItems).toBe(2);
    expect(r.report.functional.violations.some((v) => v.itemIds.includes('stranger') || v.itemIds.includes('ghost'))).toBe(false);
  });
  it('deferred focal (legacy options, no baseline poses): chosen per scene through virtual edges; the report still equals legacy', () => {
    const g = buildRelationGraph({ entities: c.items.map((i) => ({ id: i.id, productId: i.productId, anchor: i.anchor, ...(i.parentItemId ? { parentItemId: i.parentItemId } : {}) })),
      products: c.products, baseline: scene([]), relations: [], intent: { mode: 'full', scopeIds: new Set(c.items.map((i) => i.id)), lockedIds: new Set() }, options: LEGACY_GRAPH_OPTIONS });
    expect(g.focalBinding).toBe('deferred');
    for (const items of [c.items, FQ_CASES.sofaTurned!.items, FQ_CASES.facesAway!.items.filter((i) => i.id !== 'arm')]) {
      const legacy = evaluateLayoutQuality(scene(items), ctx);
      expect(sorted(evaluateRelationGraph(g, scene(items), ctx).report.functional.violations)).toEqual(sorted(legacy.functional.violations));
    }
  });
  it('targeted without a baselineReport: the baseline is the GRAPH evaluation of ctx.baseline (same result as legacy here)', () => {
    const t = FQ_CASES.targetedWorse!;
    const g = graphOf(t);
    const withBase = evaluateRelationGraph(g, scene(t.items), { room: t.room!, products: t.products, mode: 'targeted', geometric: false, scope: t.ctx!.scope!, baseline: t.ctx!.baseline! });
    const baseEval = evaluateRelationGraph(g, t.ctx!.baseline!, { room: t.room!, products: t.products, mode: 'full', geometric: false });
    const withReport = evaluateRelationGraph(g, scene(t.items), { room: t.room!, products: t.products, mode: 'targeted', geometric: false, scope: t.ctx!.scope!, baselineReport: baseEval.report });
    expect(sorted(withBase.report.functional.violations)).toEqual(sorted(withReport.report.functional.violations));
    expect(withBase.report.functional.violations).toMatchObject([{ ruleId: 'seating.coffeeGap', status: 'worse' }]);
  });
  it('a heuristic node never produces a floor violation (unregistered SURFACE product on the floor: comfort)', () => {
    const p = new Map([...FQ_PRODUCTS, ['odd', dims('odd', 0.3, 0.3, 0.3, 'bilinmeyen-dekor', 'SURFACE')]]);
    const r = bothReports({ items: [item('odd', 'odd', 3, 2.5)], products: p });
    expect(r.legacy.functional.violations).toMatchObject([{ ruleId: 'support.surface', severity: 'floor' }]);
    expect(r.graph.functional.violations).toMatchObject([{ ruleId: 'support.surface', severity: 'comfort' }]);
  });
  it('graph-only extras stay out of the report (trace only)', () => {
    const e = bothReports({ ...FQ_CASES.several!, options: LEGACY_GRAPH_OPTIONS }).e;
    expect(e.extras.length).toBeGreaterThan(0);
    for (const x of e.extras) expect(e.report.functional.violations.concat(e.report.functional.ignored)).not.toContain(x);
    expect(e.extras.every((x) => x.templateId && !x.templateId.startsWith('faces:viewer'))).toBe(true);
  });
  it('Phase 3 decision 1: an extra is kind "graph" with its template id and NO legacy ruleId; report violations keep a real ruleId and no kind', () => {
    const e = bothReports({ ...FQ_CASES.several!, options: LEGACY_GRAPH_OPTIONS }).e;
    for (const x of e.extras) {
      expect(isGraphExtra(x)).toBe(true);
      expect(x.kind).toBe('graph');
      expect('ruleId' in x).toBe(false);
      expect(templateById(x.templateId).legacy).toBeUndefined();
      expect(typeof x.edgeId).toBe('string');
    }
    const counted = e.report.functional.violations.concat(e.report.functional.ignored);
    expect(counted.length).toBeGreaterThan(0);
    for (const v of counted) {
      expect('kind' in v).toBe(false);
      expect(isGraphExtra(v)).toBe(false);
      expect(templateById(v.templateId!).legacy?.ruleId).toBe(v.ruleId);
    }
  });
});
