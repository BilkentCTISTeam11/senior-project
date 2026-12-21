import { writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { validateScene, type IssueCode } from '../../validation';
import { layoutUnreachableOpenings } from '../solve';
import { buildRelationGraph } from '../graph/graph';
import { hashOf } from '../graph/hash';
import { entityOf } from '../graph/kit.fixture';
import { layoutObjectiveOf, prepareObjective } from '../graph/objective';
import { policyOf } from '../graph/objective.scenes.fixture';
import { compareObjectiveKeys, selectLayout } from '../graph/select';
import type { CandidateInput } from '../graph/types';
import { assessDesignKnowledge, type DesignAssessment, type DesignAssessmentReport } from './assessment';
import { BENCHMARK_ID, BENCHMARK_PRODUCTS, BENCHMARK_SCENARIOS, type BenchmarkProbe, type BenchmarkScenario } from './benchmark/corpus';
import { evaluateGeometry, type GeometryStatus } from './benchmark/oracle.testkit';
import { DESIGN_KNOWLEDGE_V1 } from './catalog';

const products = new Map(BENCHMARK_PRODUCTS.map((product) => [product.productId, product]));

/** Predeclared projection from benchmark probes to existing rules or explicit gaps. Never supplies expected labels. */
const projection: Readonly<Record<string, { ruleId?: string; family: string; codes?: readonly IssueCode[] }>> = {
  'tv-facing': { ruleId: 'faces:viewer>focal', family: 'viewing' },
  'tv-distance': { ruleId: 'distanceBand:viewer>focal', family: 'viewing' },
  'coffee-reach': { ruleId: 'distanceBand:seat>coffee', family: 'living' },
  'coffee-in-front': { ruleId: 'inFrontOf:anchor>coffee', family: 'living' },
  'dining-facing': { ruleId: 'faces:diningSeat>table', family: 'dining' },
  'dining-gap': { ruleId: 'distanceBand:diningSeat>table', family: 'dining' },
  'dining-pullout': { ruleId: 'clearance:diningSeat.back', family: 'dining' },
  'work-facing': { ruleId: 'faces:workSeat>desk', family: 'work' },
  'work-gap': { ruleId: 'distanceBand:workSeat>desk', family: 'work' },
  'work-pullout': { ruleId: 'clearance:workSeat.back', family: 'work' },
  'door-swing': { ruleId: 'safety:opening-access', family: 'physical safety', codes: ['DOOR_SWING'] },
  'door-approach': { ruleId: 'safety:opening-access', family: 'circulation', codes: ['DOOR_CLEARANCE'] },
  'window-approach': { family: 'circulation' },
  'window-sill-clearance': { family: 'circulation' },
  'activity-group-gap': { ruleId: 'separation:group<>group', family: 'grouping' },
  'conversation-facing': { family: 'living' },
  'irregular-containment': { ruleId: 'safety:geometry', family: 'physical safety', codes: ['ROOM_BOUNDARY'] },
};

type Outcome = GeometryStatus | 'unsupported';

function observedProbe(probe: BenchmarkProbe, report: DesignAssessmentReport, room: BenchmarkScenario['room']) {
  const { ruleId, family, codes } = projection[probe.id]!;
  if (!ruleId) return { ruleId, family, status: 'unsupported' as const, rows: [] };
  const check = probe.check;
  if (check.kind === 'door-swing') {
    const inwardDoors = room.openings.filter((opening) => opening.type === 'DOOR' && opening.swing.startsWith('INWARD'));
    if (!inwardDoors.some(({ id }) => id === check.openingId)) return { ruleId, family, status: 'nonapplicable' as const, rows: [] };
    if (inwardDoors.length > 1) return { ruleId, family, status: 'unsupported' as const, rows: [] };
  }
  const item = 'sourceId' in check ? check.sourceId : 'chairId' in check ? check.chairId : 'itemId' in check ? check.itemId : undefined;
  const direct = report.assessments.filter((row) => row.ruleId === ruleId);
  const matching = item ? direct.filter((row) => row.itemIds.includes(item)) : direct;
  const rows = matching.length > 0 ? matching : direct.filter((row) => row.itemIds.length === 0);
  const statuses: Record<DesignAssessment['status'], Outcome> = {
    violated: 'fail', satisfied: 'pass', unmeasurable: 'unmeasurable', not_applicable: 'nonapplicable',
  };
  const missing = rows.some((row) => row.status === 'unmeasurable');
  const hit = rows.some((row) => row.status === 'violated' && (!codes || row.issueEvidence?.some((issue) => codes.includes(issue.code))));
  const evaluated = rows.some((row) => row.status === 'satisfied' || (codes && row.status === 'violated'));
  const status = hit ? 'fail' : missing ? 'unmeasurable' : evaluated ? 'pass' : rows.length > 0 ? statuses[rows[0]!.status] : 'unsupported';
  return { ruleId, family, status, rows };
}

interface Observation {
  scenario: string;
  variant: string;
  probe: string;
  ruleId?: string;
  family: string;
  label: GeometryStatus;
  status: Outcome;
  oracle: ReturnType<typeof evaluateGeometry>;
  rows: readonly DesignAssessment[];
}

function counts(rows: readonly Observation[]) {
  const count = (condition: (row: Observation) => boolean) => rows.filter(condition).length;
  return {
    total: rows.length,
    expectedPositive: count(({ label }) => label === 'fail'),
    expectedNegative: count(({ label }) => label === 'pass'),
    tp: count(({ label, status }) => label === 'fail' && status === 'fail'),
    fp: count(({ label, status }) => label === 'pass' && status === 'fail'),
    tn: count(({ label, status }) => label === 'pass' && status === 'pass'),
    fn: count(({ label, status }) => label === 'fail' && status !== 'fail'),
    measured: count(({ status }) => status === 'pass' || status === 'fail'),
    unmeasurable: count(({ status }) => status === 'unmeasurable'),
    notApplicable: count(({ status }) => status === 'nonapplicable'),
    unsupported: count(({ status }) => status === 'unsupported'),
    availabilityControls: count(({ label }) => label === 'nonapplicable' || label === 'unmeasurable'),
    availabilityCorrect: count(({ label, status }) => (label === 'nonapplicable' || label === 'unmeasurable') && label === status),
  };
}

function by<T>(rows: readonly T[], select: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = select(row);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return groups;
}

it('records a reproducible v1 benchmark without calibrating it to the frozen labels', () => {
  const observations: Observation[] = [];
  const pairs = [];
  const layouts = [];
  const elapsed: number[] = [];
  for (const scenario of BENCHMARK_SCENARIOS) {
    const { room } = scenario;
    const baseline = scenario.variants.find(({ id }) => id === scenario.baselineId)!.scene;
    const required = new Set(baseline.items.map(({ id }) => id));
    const policy = policyOf(required);
    const graph = buildRelationGraph({
      entities: baseline.items.map(entityOf), products, baseline, relations: [],
      intent: { mode: 'rearrange', scopeIds: required, lockedIds: new Set(), seatingIntent: scenario.seatingIntent },
    });
    const ctx = { room, products, baseline, completeness: { required, optional: new Map() }, seatingIntent: scenario.seatingIntent };
    const candidates = scenario.variants.map(({ id, scene }): CandidateInput<string> => ({
      id, origins: [id], scene, status: 'COMPLETE', unplaced: [], payload: id,
      ...(id === scenario.baselineId ? { isBaseline: true } : {}),
      geometric: { validation: validateScene(room, scene, products), unreachableOpeningIds: layoutUnreachableOpenings({ room, products }, scene) },
    }));
    const prepared = prepareObjective(graph, policy, ctx, candidates);
    const keys = new Map(candidates.map((candidate) => [candidate.id, layoutObjectiveOf(graph, candidate, prepared).key]));
    for (const variant of scenario.variants) {
      const report = assessDesignKnowledge(graph, variant.scene, ctx);
      for (let trial = 0; trial < 5; trial++) {
        const start = performance.now();
        const again = assessDesignKnowledge(graph, variant.scene, ctx);
        elapsed.push(performance.now() - start);
        expect(again).toEqual(report);
      }
      for (const probe of scenario.probes) {
        expect(projection[probe.id], `projection of ${probe.id}`).toBeDefined();
        const label = variant.expected[probe.id]!;
        const oracle = evaluateGeometry({ room, products, scene: variant.scene }, probe.check);
        expect(oracle.status).toBe(label);
        const { ruleId, family, status, rows } = observedProbe(probe, report, room);
        observations.push({ scenario: scenario.id, variant: variant.id, probe: probe.id, ruleId, family, label, status, oracle, rows });
      }
      layouts.push({ scenario: scenario.id, variant: variant.id, report });
    }
    for (const comparison of scenario.comparisons) {
      const { leftId, rightId } = comparison;
      const a = keys.get(leftId)!;
      const b = keys.get(rightId)!;
      const sign = compareObjectiveKeys(a, b);
      const selection = selectLayout(candidates.filter((c) => c.id === leftId || c.id === rightId), graph, policy, ctx);
      pairs.push({
        scenario: scenario.id, ...comparison, rank: sign < 0 ? 'better' : sign > 0 ? 'worse' : 'tie',
        winner: selection.winner.payload,
        left: a, right: b,
      });
    }
  }
  const perRule = Object.fromEntries([...by(observations.filter((row) => row.ruleId), (row) => row.ruleId!).entries()]
    .map(([id, rows]) => [id, counts(rows)]));
  const perFamily = Object.fromEntries([...by(observations, (row) => row.family).entries()].map(([id, rows]) => [id, counts(rows)]));
  const perScene = [...by(observations, (row) => `${row.scenario}/${row.variant}`).values()];
  const acceptable = perScene.filter((rows) => rows.some(({ label }) => label === 'pass')
    && rows.every(({ label }) => label === 'pass' || label === 'nonapplicable'));
  const measuredAcceptable = acceptable.filter((rows) => rows.some(({ label, status }) => label === 'pass' && (status === 'pass' || status === 'fail')));
  const ranked = pairs.filter(({ expected }) => expected !== 'tradeoff');
  elapsed.sort((a, b) => a - b);
  const quantile = (p: number) => elapsed[Math.ceil(p * elapsed.length) - 1];
  const result = {
    corpus: BENCHMARK_ID, version: DESIGN_KNOWLEDGE_V1.id, hash: DESIGN_KNOWLEDGE_V1.hash, deterministicHash: hashOf({ observations, pairs }),
    scenarioCount: BENCHMARK_SCENARIOS.length, layoutCount: layouts.length, totals: counts(observations), perRule, perFamily,
    pairwise: { correct: ranked.filter(({ expected, rank }) => expected === rank).length, total: ranked.length, pairs },
    falseAlarmScene: { labelledAcceptable: acceptable.length, total: measuredAcceptable.length,
      flagged: measuredAcceptable.filter((rows) => rows.some(({ label, status }) => label === 'pass' && status === 'fail')).length },
    latencyMs: { repeats: elapsed.length, median: quantile(0.5), p95: quantile(0.95), max: elapsed.at(-1) },
    observations, layouts,
  };
  expect(observations).toHaveLength(81);
  expect(result.pairwise.total).toBeGreaterThan(0);
  if (process.env.RENODA_DESIGN_QUALITY_ARTIFACT) {
    writeFileSync(process.env.RENODA_DESIGN_QUALITY_ARTIFACT, JSON.stringify(result, null, 2) + '\n');
  }
});
