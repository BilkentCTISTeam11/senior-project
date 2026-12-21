// Shared helpers of the S4.3 evaluation: probe-to-assessment projection, appearance and preference inputs, statistics.
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { buildRelationGraph } from '../../graph/graph';
import type { RelationGraph } from '../../graph/types';
import {
  assessVisualComposition, compareCandidatesVisual, type AppearanceInput, type VisualComparisonResult, type VisualCompositionCache, type VisualCompositionReport, type VisualObservation,
  type VisualPreferences, type VisualRuleId,
} from '../index';
import type { CompositionProbe, CompositionScenario } from '../benchmark/corpus';
import type { CompositionStatus } from '../benchmark/oracle.testkit';
import { engineProducts, oracleProducts } from './pools.testkit';

export function graphForScene(scene: SceneDocument): RelationGraph {
  const ids = scene.items.map((item) => item.id);
  return buildRelationGraph({
    entities: scene.items.map((item) => ({ id: item.id, productId: item.productId, anchor: item.anchor })),
    products: engineProducts, baseline: scene, relations: [],
    intent: { mode: 'rearrange', scopeIds: new Set(ids), lockedIds: new Set() },
  });
}

/** Catalogue tags per placed item id, taken from the frozen products table (empty products are omitted). */
export function appearanceFor(scene: SceneDocument): AppearanceInput {
  const map = new Map<string, { materials: string[]; colours: string[]; styleTags: string[]; source: 'catalogue-tag' }>();
  for (const item of scene.items) {
    const product = oracleProducts.get(item.productId);
    if (product && product.materials.length + product.colours.length + product.styleTags.length > 0)
      map.set(item.id, { materials: [...product.materials], colours: [...product.colours], styleTags: [...product.styleTags], source: 'catalogue-tag' });
  }
  return map;
}

export type PreferenceConfig = 'neutral' | 'preferred';
/**
 * 'neutral': no caller preference (WB only measures). 'preferred': the benchmark's implied expectations are passed as caller context:
 * regular rhythm, centred weight, and symmetric balance for every group when the scenario has a required symmetry probe.
 */
export function preferencesFor(config: PreferenceConfig, scenario: CompositionScenario, groupIds: readonly string[]): VisualPreferences | undefined {
  if (config === 'neutral') return undefined;
  const symmetric = scenario.probes.some((probe) => probe.check?.kind === 'symmetry' && probe.check.required);
  return { rhythm: 'regular', weight: 'centred',
    ...(symmetric ? { balance: Object.fromEntries(groupIds.map((id) => [id, 'symmetric' as const])) } : {}) };
}

export function groupIdsOf(report: VisualCompositionReport): string[] {
  return [...new Set(report.observations.flatMap((o) => o.scope.groupIds))].sort();
}

export function assessLayout(room: RoomDocument, scene: SceneDocument, scenario: CompositionScenario, config: PreferenceConfig,
  cache?: VisualCompositionCache): VisualCompositionReport {
  const graph = graphForScene(scene);
  const base = { room, scene, products: engineProducts, graph, appearance: appearanceFor(scene) };
  const preferences = preferencesFor(config, scenario, config === 'neutral' ? [] : groupIdsOf(assessVisualComposition(base)));
  return assessVisualComposition({ ...base, ...(preferences ? { preferences } : {}) }, cache);
}

export type Prediction = 'issue' | 'acceptable' | 'unmeasurable' | 'notApplicable' | 'observed' | 'absent' | 'gap' | 'error';
export interface Mapping {
  readonly id: VisualRuleId | null;
  readonly kind: 'direct' | 'proxy' | 'observation-only' | 'gap';
  readonly note: string;
}
/** Frozen projection of probe kinds onto visual-v1 assessment ids. Written from the WB API description, not tuned on results. */
export function mappingOf(probe: CompositionProbe): Mapping {
  const check = probe.check!;
  switch (check.kind) {
    case 'alignment': return check.mode === 'rotation'
      ? { id: 'vc:alignment.axes', kind: 'direct', note: 'near-miss to the room axes' }
      : { id: null, kind: 'gap', note: 'shared centre-line spread is not an assessment (only sharedLinePairs is counted)' };
    case 'visualWeight': return { id: 'vc:weight.distribution', kind: 'proxy', note: 'group-axis lateral offset, judged only with a centred-weight preference; not the room centroid' };
    case 'grouping': return { id: 'vc:cohesion.group', kind: 'proxy', note: 'detached members and compactness; seat facing angle is not covered' };
    case 'proportion': return { id: 'vc:proportion.scale', kind: 'observation-only', note: 'ratios are reported without a limit' };
    case 'negativeSpace': return { id: 'vc:space.negative', kind: 'proxy', note: 'occupancy, not free-region fragmentation' };
    case 'focal': return { id: 'vc:focal.organisation', kind: 'direct', note: 'registry knows TV focals only' };
    case 'symmetry': return { id: 'vc:balance.symmetry', kind: 'direct', note: 'flanking pairs, or caller preference' };
    case 'rhythm': return { id: 'vc:rhythm.repetition', kind: 'direct', note: 'judged only with a regular-rhythm preference' };
    case 'appearance': return { id: 'vc:appearance.availability', kind: 'observation-only', note: 'availability only; coherence is never judged' };
  }
}

/** Projects the observations of one layout onto one probe. */
export function predict(probe: CompositionProbe, report: VisualCompositionReport): Prediction {
  const mapping = mappingOf(probe);
  if (mapping.id === null) return 'gap';
  const subject = new Set(probe.subjectItemIds);
  const rows: VisualObservation[] = report.observations.filter((o) => o.id === mapping.id
    && (subject.size === 0 || o.itemIds.length === 0 || o.itemIds.some((id) => subject.has(id))));
  if (rows.length === 0) return 'absent';
  if (mapping.id === 'vc:appearance.availability') {
    const row = rows[0]!;
    if (row.status === 'unmeasurable') return 'unmeasurable';
    const check = probe.check as Extract<NonNullable<CompositionProbe['check']>, { kind: 'appearance' }>;
    const field = { materials: 'withMaterials', colours: 'withColours', styleTags: 'withStyleTags' }[check.field];
    const total = row.measurements.find((m) => m.name === 'itemsTotal')?.value ?? 0;
    const have = row.measurements.find((m) => m.name === field)?.value ?? 0;
    return have < total ? 'unmeasurable' : 'observed';
  }
  if (rows.some((o) => o.status === 'divergent')) return 'issue';
  if (rows.some((o) => o.status === 'consistent')) return 'acceptable';
  if (rows.some((o) => o.status === 'observed')) return 'observed';
  if (rows.every((o) => o.status === 'not_applicable')) return 'notApplicable';
  return 'unmeasurable';
}

export const expectedIsJudged = (status: CompositionStatus): boolean => status === 'issue' || status === 'acceptable';

export function quantile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]!;
}
export const ratio = (num: number, den: number): number | null => den === 0 ? null : Math.round((num / den) * 1000) / 1000;
export const frac = (num: number, den: number): string => `${num}/${den}`;

export function writeArtifact(name: string, data: unknown): void {
  const base = process.env.RENODA_S4_3_ARTIFACT;
  if (base) writeFileSync(`${base}.${name}.json`, JSON.stringify(data, null, 1));
}
export function writeLog(name: string, lines: string[]): void {
  const dir = join(tmpdir(), 'renoda-s4-3');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `wa2-${name}.log`), lines.join('\n') + '\n');
}

// ---- matched A/B helpers -------------------------------------------------------------------------------------------------------
import { VISUAL_BENCHMARK_SCENARIOS, VISUAL_UNSEEN_SPECS } from '../benchmark/corpus';
import { judgeSelection, selectFromPool, type Evidence } from '../benchmark/oracle.testkit';
import type { PoolRun } from './pools.testkit';

/** Preferences of a pool. Benchmark pools use the scenario's implied expectations; unseen pools only what the spec states. */
export function abPreferences(run: PoolRun, config: PreferenceConfig): VisualPreferences | undefined {
  if (config === 'neutral') return undefined;
  const groups = groupIdsOf(assessVisualComposition({ room: run.spec.room, scene: run.spec.seed, products: engineProducts, graph: run.context.graph }));
  const scenario = VISUAL_BENCHMARK_SCENARIOS.find((entry) => entry.id === run.spec.id);
  if (scenario) return preferencesFor('preferred', scenario, groups);
  const stated = VISUAL_UNSEEN_SPECS.find((entry) => entry.id === run.spec.id)?.constraints.userPreference ?? '';
  if (/symmetric/i.test(stated) && !/asymmetric/i.test(stated)) return { balance: Object.fromEntries(groups.map((id) => [id, 'symmetric' as const])) };
  if (/asymmetric/i.test(stated)) return { balance: Object.fromEntries(groups.map((id) => [id, 'asymmetric' as const])) };
  return undefined;
}

export function compareRun(run: PoolRun, config: PreferenceConfig, finalists = 3, cache?: VisualCompositionCache): VisualComparisonResult {
  const preferences = abPreferences(run, config);
  return compareCandidatesVisual(
    { selection: run.selection, pool: run.pool, room: run.spec.room, products: engineProducts, graph: run.context.graph },
    { finalists, appearance: appearanceFor(run.spec.seed), ...(preferences ? { preferences } : {}), ...(cache ? { cache } : {}) });
}

export type AbClass = 'improved' | 'regressed' | 'unchanged' | 'reordered-tie' | 'reordered-unmeasurable' | 'retained-alternatives' | 'no-satisfactory-alternative';
const passes = (e: Evidence) => e.safety && e.intent && e.functional;

export function classifyAb(run: PoolRun, result: VisualComparisonResult) {
  const a = run.byId.get(result.armAId)!.evidence;
  const b = run.byId.get(result.selectedId)!.evidence;
  const poolAny = [...run.byId.values()].some(({ evidence }) => passes(evidence));
  const oraclePool = selectFromPool([...run.byId.values()].map(({ candidate, evidence }) => ({ id: candidate.id, evidence })));
  let cls: AbClass;
  let alternativesVsA: Record<string, number> | undefined;
  if (!poolAny) cls = 'no-satisfactory-alternative';
  else if (result.outcome === 'a_retained') cls = 'unchanged';
  else if (result.outcome === 'reordered') {
    const verdict = judgeSelection(a, b).outcome;
    cls = verdict === 'improved' ? 'improved' : verdict === 'regressed' ? 'regressed' : verdict === 'tie' ? 'reordered-tie' : 'reordered-unmeasurable';
  } else {
    cls = 'retained-alternatives';
    alternativesVsA = {};
    for (const id of result.alternatives) {
      const verdict = id === result.armAId ? 'is-arm-a' : judgeSelection(a, run.byId.get(id)!.evidence).outcome;
      alternativesVsA[verdict] = (alternativesVsA[verdict] ?? 0) + 1;
    }
  }
  const best = run.record.oracleBestId;
  return {
    cls, alternativesVsA, oraclePool: oraclePool.outcome, aGates: run.byId.get(result.armAId)!.judgement.gates, bGates: run.byId.get(result.selectedId)!.judgement.gates,
    aPasses: passes(a), bPasses: passes(b),
    oracleBestId: best, oracleBestInPool: best !== null, oracleBestInArmANearTie: best !== null && run.record.nearTieIds.includes(best),
    oracleBestInBand: best !== null && result.band.includes(best),
    oracleBestIsArmA: best === result.armAId, oracleBestIsSelected: best === result.selectedId,
    headroom: best !== null && best !== result.armAId && judgeSelection(a, run.byId.get(best)!.evidence).outcome === 'improved',
  };
}
