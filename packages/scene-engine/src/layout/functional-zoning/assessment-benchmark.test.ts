import { writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { polygonArea } from '../../polygon';
import { BENCHMARK_PRODUCTS, BENCHMARK_SCENARIOS } from '../design-knowledge/benchmark/corpus';
import { evaluateGeometry } from '../design-knowledge/benchmark/oracle.testkit';
import { buildRelationGraph } from '../graph/graph';
import { hashOf } from '../graph/hash';
import { entityOf, fullIntent } from '../graph/kit.fixture';
import { analyzeFunctionalZoning, type FunctionalZoningInput, type FunctionalZoningOptions } from './analysis';
import { ZONING_BENCHMARK_ID, ZONING_BENCHMARK_PRODUCTS, ZONING_BENCHMARK_SCENARIOS } from './benchmark/corpus';
import { evaluateZoningGeometry, type RouteAnchor as FixtureAnchor, type ZoningStatus } from './benchmark/oracle.testkit';
import type { SpatialState } from './knowledge';
import { SPATIAL_KNOWLEDGE_V1 } from './knowledge';

type St = ZoningStatus | 'unsupported';
const status = (state?: SpatialState): St => state === 'satisfied' ? 'pass' : state === 'violated' ? 'fail'
  : state === 'unmeasurable' ? 'unmeasurable' : state === 'not_applicable' ? 'nonapplicable' : 'unsupported';
const anchor = (value: FixtureAnchor) => ({
  ...value, id: value.kind === 'activity' ? `room-zone:${value.id}` : value.id,
});
function observationsOf<T extends { label: ZoningStatus; result: St }>(rows: readonly T[]) {
  const positives = rows.filter(({ label }) => label === 'fail');
  const negatives = rows.filter(({ label }) => label === 'pass');
  return {
    total: rows.length, positives: positives.length, negatives: negatives.length,
    tp: positives.filter(({ result }) => result === 'fail').length,
    fp: negatives.filter(({ result }) => result === 'fail').length,
    tn: negatives.filter(({ result }) => result === 'pass').length,
    available: rows.filter(({ result }) => result === 'pass' || result === 'fail').length,
    controls: rows.filter(({ label }) => label === 'nonapplicable' || label === 'unmeasurable').length,
    matchedControls: rows.filter(({ label, result }) => (label === 'nonapplicable' || label === 'unmeasurable') && result === label).length,
    unmeasurable: rows.filter(({ result }) => result === 'unmeasurable').length,
    notApplicable: rows.filter(({ result }) => result === 'nonapplicable').length,
    unsupported: rows.filter(({ result }) => result === 'unsupported').length,
  };
}
function aggregateStates(rows: readonly St[]): St {
  return rows.includes('fail') ? 'fail' : rows.includes('unmeasurable') ? 'unmeasurable' : rows.includes('pass') ? 'pass'
    : rows.includes('nonapplicable') ? 'nonapplicable' : 'unsupported';
}

it('measures the frozen S4.2 corpus and the original S4.1 circulation and conversation controls', () => {
  const rows: { scenario: string; variant: string; probe: string; family: string; label: ZoningStatus; result: St; evidence?: unknown }[] = [];
  const zoned: { scenario: string; variant: string; activity: string; items: readonly string[] }[] = [];
  const membership: { case: string; expected: readonly string[]; actual: readonly string[] }[] = [];
  const examples = [];
  const timing: { scenario: string; areaM2: number; items: number; ms: number }[] = [];
  const products = new Map(ZONING_BENCHMARK_PRODUCTS.map((product) => [product.productId, product]));
  for (const scenario of ZONING_BENCHMARK_SCENARIOS) {
    const baseline = scenario.variants.find(({ id }) => id === scenario.baselineId)!.scene;
    const graph = buildRelationGraph({ entities: baseline.items.map(entityOf), products, baseline, relations: [],
      intent: fullIntent(baseline.items.map(({ id }) => id), { seatingIntent: scenario.seatingIntent }) });
    const options: FunctionalZoningOptions = {
      circulation: { automatic: false, probes: scenario.probes.flatMap(({ id, check }) => check.kind === 'route'
        ? [{ id, from: anchor(check.from), to: anchor(check.to), widthM: check.widthM }] : []) },
      zoneUse: scenario.probes.flatMap(({ check }) => check.kind === 'activity-overlap'
        ? [{ zoneIds: check.zoneIds, timing: check.timing, maxSharedAreaM2: check.materialOverlapM2 }] : []),
      conversation: scenario.probes.flatMap(({ check }) => check.kind === 'conversation'
        ? [{ maxAngleDeg: check.maxAngleDeg, maxCentreDistanceM: check.maxDistanceM }] : [])[0],
    };
    for (const variant of scenario.variants) {
      const input = { room: scenario.room, scene: variant.scene, products, graph };
      const output = analyzeFunctionalZoning({ ...input, options });
      expect(analyzeFunctionalZoning({ ...input, options })).toEqual(output);
      for (const { id, check } of scenario.probes) {
        const label = variant.expected[id]!;
        expect(evaluateZoningGeometry({ room: scenario.room, scene: variant.scene, products }, check).status).toBe(label);
        const lookupRoute = output.circulation.connections.find((route) => route.id === id);
        const lookupOverlap = output.overlaps.find(({ zoneIds }) => check.kind === 'activity-overlap'
          && check.zoneIds.every((zoneId) => zoneIds.includes(`room-zone:${zoneId}`)));
        const family = check.kind === 'route'
          ? check.to.kind === 'point' ? 'short link' : check.to.kind === 'activity' ? 'activity reach' : 'continuous'
          : check.kind === 'activity-overlap' ? 'overlap' : 'conversation';
        const checks = output.conversation.flatMap(({ checks }) => checks.filter(({ ruleId }) => ruleId === 'conversation:facing'
          || (ruleId === 'conversation:spacing' && check.kind === 'conversation')));
        const result = check.kind === 'route' ? status(lookupRoute?.finding.status)
          : check.kind === 'activity-overlap' ? status(lookupOverlap?.finding.status) : aggregateStates(checks.map(({ status: state }) => status(state)));
        rows.push({ scenario: scenario.id, variant: variant.id, probe: id, family, label, result,
          evidence: lookupRoute ?? lookupOverlap ?? checks });
      }
      for (const zone of output.hierarchy.activityZones) zoned.push({ scenario: scenario.id, variant: variant.id, activity: zone.activity, items: zone.itemIds });
      const declared = (activity: string, expected: string[]) => membership.push({ case: `${scenario.id}/${variant.id}/${activity}`, expected: expected.sort(),
        actual: [...new Set(output.hierarchy.activityZones.filter((zone) => zone.activity === activity).flatMap(({ itemIds }) => itemIds))]
          .filter((id) => variant.scene.items.some((item) => item.id === id)).sort() });
      // Explicitly named participant/area identities from the pre-registered dining, study and conversation fixtures.
      if (scenario.id === 'focal-free-conversation') declared('conversation', [...variant.scene.items.map(({ id }) => id)]);
      if (['multipurpose-compatible-overlap', 'concurrent-overlap-conflict'].includes(scenario.id)) {
        declared('dining', ['dining-table', 'dining-chair-a', 'dining-chair-b']);
        declared('work', ['desk', 'desk-chair']);
      }
      examples.push({ scenario: scenario.id, variant: variant.id, hierarchy: output.hierarchy });
      time(input, scenario.id);
    }
  }

  const s41 = new Map(BENCHMARK_PRODUCTS.map((product) => [product.productId, product]));
  const oldRows = [];
  for (const scenario of BENCHMARK_SCENARIOS) {
    const targets = scenario.probes.filter(({ id }) => ['door-approach', 'door-swing', 'window-approach', 'window-sill-clearance', 'conversation-facing'].includes(id));
    if (!targets.length) continue;
    const baseline = scenario.variants.find(({ id }) => id === scenario.baselineId)!.scene;
    const graph = buildRelationGraph({ entities: baseline.items.map(entityOf), products: s41, baseline, relations: [],
      intent: fullIntent(baseline.items.map(({ id }) => id), { seatingIntent: scenario.seatingIntent }) });
    for (const variant of scenario.variants) {
      const input = { room: scenario.room, scene: variant.scene, products: s41, graph };
      time(input, `s41/${scenario.id}`);
      for (const probe of targets) {
        const check = probe.check;
        const family = probe.id === 'conversation-facing' ? 'conversation' : probe.id === 'door-swing' ? 'door swing' : 'circulation';
        let result: St = 'unsupported';
        let evidence: unknown;
        const label = variant.expected[probe.id]!;
        expect(evaluateGeometry({ room: scenario.room, scene: variant.scene, products: s41 }, check).status).toBe(label);
        if (check.kind === 'opening-approach' || check.kind === 'window-clearance' || check.kind === 'door-swing') {
          const spec = check.kind === 'opening-approach' ? { widthM: check.widthM, depthM: check.depthM }
            : check.kind === 'window-clearance' ? { sillDepthM: check.depthM } : {};
          const output = analyzeFunctionalZoning({ ...input, options: { circulation: { automatic: false, openingApproaches: { [check.openingId]: spec } } } });
          evidence = output.circulation.openings.find(({ openingId }) => openingId === check.openingId);
          const row = output.circulation.openings.find(({ openingId }) => openingId === check.openingId)?.checks
            .find(({ ruleId }) => ruleId === (check.kind === 'window-clearance' ? 'window:sill-band'
              : check.kind === 'door-swing' ? 'opening:swing' : 'opening:approach'));
          result = row ? status(row.status) : 'nonapplicable';
        } else if (check.kind === 'heading') {
          const output = analyzeFunctionalZoning({ ...input, options: { circulation: { automatic: false } } });
          const match = output.conversation.flatMap(({ checks }) => checks)
            .find(({ ruleId, itemIds }) => ruleId === 'conversation:facing' && itemIds[0] === check.sourceId && itemIds[1] === check.targetId);
          evidence = match ?? output.conversation;
          result = status(match?.status);
        }
        oldRows.push({ scenario: scenario.id, variant: variant.id, probe: probe.id, family, label, result, evidence });
      }
    }
  }
  for (const [width, depth, count] of [[9, 7, 8], [13, 10, 18]] as const) {
    const seed = ZONING_BENCHMARK_SCENARIOS.find(({ id }) => id === 'multipurpose-compatible-overlap')!;
    const prototypes = seed.variants[0]!.scene.items.filter(({ id }) => id === 'desk' || id === 'desk-chair');
    const enlarged = { ...seed.room, zones: [], floorPolygon: [[0, 0], [width, 0], [width, depth], [0, depth]] as [number, number][] };
    const columns = Math.floor(width / 2);
    const scene = { ...seed.variants[0]!.scene, items: Array.from({ length: count / 2 }, (_, index) => prototypes.map((piece) => ({
      ...piece, id: `${piece.id}-${index}`, position: { x: 1.3 + 2 * (index % columns), y: 0,
        z: 1.45 + 2.1 * Math.floor(index / columns) + (piece.id === 'desk-chair' ? 0.72 : 0) },
    }))).flat() };
    const graph = buildRelationGraph({ entities: scene.items.map(entityOf), products, baseline: scene, relations: [],
      intent: fullIntent(scene.items.map(({ id }) => id)) });
    time({ room: enlarged, scene, products, graph }, `scale/${count}`);
  }
  const summarize = (observations: typeof rows) => Object.fromEntries([...new Set(observations.map(({ family }) => family))].sort().map((key) =>
    [key, observationsOf(observations.filter(({ family }) => family === key))]));
  function time(input: FunctionalZoningInput, scenario: string) {
    const original = analyzeFunctionalZoning(input);
    for (let trial = 0; trial < 3; trial++) {
      const start = performance.now();
      const measured = analyzeFunctionalZoning(input);
      timing.push({ scenario, areaM2: polygonArea(input.room.floorPolygon), items: input.scene.items.length, ms: performance.now() - start });
      expect(measured).toEqual(original);
    }
  }
  const evaluate = {
    benchmark: ZONING_BENCHMARK_ID, knowledgeVersion: SPATIAL_KNOWLEDGE_V1.version, knowledgeHash: SPATIAL_KNOWLEDGE_V1.hash,
    hash: hashOf({ rows, oldRows, zoned, membership }), total: observationsOf(rows), perFamily: summarize(rows),
    oldCorpus: { total: observationsOf(oldRows), perFamily: summarize(oldRows), rows: oldRows }, rows, membership, examples, timing,
  };
  expect(rows).toHaveLength(32);
  expect(oldRows).toHaveLength(24);
  if (process.env.RENODA_S4_2_ARTIFACT) writeFileSync(process.env.RENODA_S4_2_ARTIFACT, JSON.stringify(evaluate, null, 2) + '\n');
  expect(rows.filter(({ label, result }) => label !== result)).toEqual([]);
  expect(membership.filter(({ expected, actual }) => JSON.stringify(expected) !== JSON.stringify(actual))).toEqual([]);
});
