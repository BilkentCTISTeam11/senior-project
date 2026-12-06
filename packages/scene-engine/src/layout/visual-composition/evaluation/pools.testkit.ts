// Offline candidate pools for the S4.3 matched A/B. Generation is the EXISTING engine only (optimizeLayout, solveLayout);
// arm A is the existing selector (selectLayout), mirroring the pool path of the API in scene-engine terms. No second generator.
import { emptyScene, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { validateScene, type ProductDims } from '../../../validation';
import { layoutUnreachableOpenings } from '../../solve';
import { solveLayout } from '../../coffeeFront';
import { buildRelationGraph } from '../../graph/graph';
import { candidateIdOf, selectLayout } from '../../graph/select';
import { createHash } from 'node:crypto';
import type { CandidateInput, ObjectiveContext, PreservationPolicy, RelationGraph, SelectionResult } from '../../graph/types';
import { optimizeLayout, type SearchBudget } from '../../search/optimizer';
import type { LayoutRequest } from '../../types';
import {
  VISUAL_BENCHMARK_PRODUCTS, VISUAL_BENCHMARK_SCENARIOS, VISUAL_UNSEEN_SPECS,
  type CompositionLayout, type CompositionScenario, type UnseenSpec,
} from '../benchmark/corpus';
import {
  compositionBattery, evaluateFunctional, judgeSelection, selectFromPool, TOLERANCES,
  type Battery, type Evidence, type OracleInput, type OracleProduct,
} from '../benchmark/oracle.testkit';

/** Offline search budget: the optimizer's own hard caps, no deadline. */
export const OFFLINE_BUDGET: Readonly<SearchBudget> = Object.freeze({
  zonePlans: 12, beamWidth: 16, groupVariants: 48, maxExpansions: 2048, maxEvaluations: 256, localIterations: 12,
});

/** Benchmark scenarios where a pool of whole-room alternatives is meaningful (2+ movable furnishings). */
export const POOL_SCENARIO_IDS: readonly string[] = Object.freeze([
  'aligned-vs-misaligned-group', 'balance-and-acceptable-asymmetry', 'bed-and-nightstands-symmetry', 'sofa-flanked-by-lamps',
  'undersized-rug-and-table', 'competing-focal-points', 'seating-composition', 'negative-space-distribution',
  'multipurpose-living-and-work', 'l-shaped-room', 'dining-chair-rhythm', 'shelf-run-rhythm', 'tradeoff-entry-clearance',
  'tradeoff-knee-clearance', 'explicit-preference-changes-choice', 'mirrored-equal-layouts',
]);

export interface PoolSpec {
  readonly id: string;
  readonly source: 'benchmark' | 'unseen';
  readonly seedLabel: string;
  readonly room: RoomDocument;
  readonly seed: SceneDocument;
  readonly seedStatus: CandidateInput<null>['status'];
  readonly seedUnplaced: CandidateInput<null>['unplaced'];
  readonly mandatoryPrefixes: readonly string[];
  readonly protectedRects: readonly (readonly [number, number, number, number])[];
  readonly productIds: readonly string[];
}

export const oracleProducts = new Map<string, OracleProduct>(VISUAL_BENCHMARK_PRODUCTS.map((entry) => [entry.productId, entry]));
export const engineProducts: ReadonlyMap<string, ProductDims> = new Map(VISUAL_BENCHMARK_PRODUCTS
  .filter((p) => p.width && p.depth && p.height)
  .map((p): [string, ProductDims] => [p.productId, { productId: p.productId, categorySlug: p.categorySlug,
    width: p.width!, depth: p.depth!, height: p.height!, anchorType: 'FLOOR' }]));

const geometryIssueCount = (scenario: CompositionScenario, layout: CompositionLayout): number =>
  scenario.probes.filter((probe) => probe.basis === 'geometry' && layout.expected[probe.id] === 'issue').length;

/** Seed rule (frozen): the layout of the scenario with the most labelled geometry issues; ties keep the first listed. */
export function benchmarkPoolSpecs(): PoolSpec[] {
  return POOL_SCENARIO_IDS.map((scenarioId) => {
    const scenario = VISUAL_BENCHMARK_SCENARIOS.find((entry) => entry.id === scenarioId)!;
    const seed = scenario.layouts.reduce((best, layout) =>
      geometryIssueCount(scenario, layout) > geometryIssueCount(scenario, best) ? layout : best);
    return { id: scenarioId, source: 'benchmark', seedLabel: seed.id, room: scenario.room, seed: seed.scene, seedStatus: 'COMPLETE',
      seedUnplaced: [], mandatoryPrefixes: [], protectedRects: (scenario.guards ?? [])
        .flatMap((guard) => guard.check.kind === 'clearRect' ? [guard.check.rect] : []),
      productIds: [...new Set(seed.scene.items.map((item) => item.productId))] };
  });
}

/** Unseen specs: the first layout comes from the existing production solver (solveLayout) on an empty scene. */
export function unseenPoolSpecs(): PoolSpec[] {
  return VISUAL_UNSEEN_SPECS.map((spec: UnseenSpec) => {
    const requests: LayoutRequest[] = spec.inventory.flatMap(({ productId, count }) =>
      Array.from({ length: count }, (_, n): LayoutRequest => ({ itemId: `${productId}-${n + 1}`, productId, variantId: null, assetVersion: 1, anchor: 'FLOOR' })));
    const result = solveLayout({
      room: spec.room, scene: { ...emptyScene('00000000-0000-4000-8000-000000000044') }, products: engineProducts, fixtures: new Map(),
      requests, relations: { items: requests.map((request) => ({ item: request.itemId })), zones: [] },
    });
    return { id: spec.id, source: 'unseen', seedLabel: 'solveLayout', room: spec.room, seed: result.scene,
      seedStatus: result.status === 'COMPLETE' || result.status === 'PARTIAL' ? result.status : 'PARTIAL',
      seedUnplaced: result.unplaced.map((entry) => ({ itemId: entry.itemId, reason: entry.reason })),
      mandatoryPrefixes: spec.constraints.mandatory, protectedRects: spec.constraints.protectedRects,
      productIds: spec.inventory.map((line) => line.productId) };
  });
}

const candidateOf = (spec: PoolSpec, scene: SceneDocument, flags: Partial<CandidateInput<null>>): CandidateInput<null> => ({
  id: candidateIdOf(scene), origins: [], scene, status: spec.seedStatus,
  geometric: { validation: validateScene(spec.room, scene, engineProducts),
    unreachableOpeningIds: layoutUnreachableOpenings({ room: spec.room, products: engineProducts }, scene) },
  unplaced: spec.seedUnplaced, payload: null, ...flags,
});

export interface PoolContext {
  graph: RelationGraph; policy: PreservationPolicy; ctx: ObjectiveContext; seed: CandidateInput<null>;
}
export function poolContext(spec: PoolSpec): PoolContext {
  const items = spec.seed.items;
  const ids = items.map((item) => item.id);
  const hasBaseline = spec.source === 'benchmark';
  const graph = buildRelationGraph({
    entities: items.map((item) => ({ id: item.id, productId: item.productId, anchor: item.anchor })),
    products: engineProducts, baseline: spec.seed, relations: [],
    intent: { mode: 'rearrange', scopeIds: new Set(ids), lockedIds: new Set() },
  });
  const policy: PreservationPolicy = { locked: new Set(), preserveSatisfiedEdges: true, scopeMode: 'full', scope: new Set(ids),
    baseline: hasBaseline ? 'candidate' : 'none', requireChange: false };
  const ctx: ObjectiveContext = { room: spec.room, products: engineProducts, baseline: spec.seed,
    completeness: { required: new Set(ids), optional: new Map() } };
  const seed = candidateOf(spec, spec.seed, hasBaseline
    ? { origins: ['baseline'], isBaseline: true } : { origins: ['legacy'], isLegacyWinner: true });
  return { graph, policy, ctx, seed };
}

const q = (n: number): number => Math.round(n * 1e6) / 1e6;
const round3 = (n: number): number => Math.round(n * 1000) / 1000;

export interface CandidateJudgement {
  readonly id: string;
  readonly origins: readonly string[];
  readonly poses: readonly string[];
  readonly key: SelectionResult['ranked'][number]['objective']['key'];
  readonly headSet: boolean;
  readonly nearTie: boolean;
  readonly gates: { readonly safety: boolean; readonly intent: boolean; readonly functional: boolean };
  readonly composition: { readonly issues: number; readonly excessQ: number; readonly unmeasurable: readonly string[];
    readonly statuses: Readonly<Record<string, string>> };
}
export interface PoolRecord {
  readonly id: string;
  readonly source: PoolSpec['source'];
  readonly seedLabel: string;
  readonly seedId: string;
  readonly candidateCount: number;
  readonly searchEvaluations: number;
  readonly armAWinnerId: string;
  readonly armADecidedBy: string;
  readonly headSetIds: readonly string[];
  readonly nearTieIds: readonly string[];
  readonly candidates: readonly CandidateJudgement[];
  readonly oracleBestId: string | null;
  readonly oracleBestInPool: boolean;
  readonly gatePassingIds: readonly string[];
}

export interface RunOptions { readonly budget?: Partial<SearchBudget> }

export function evidenceOf(spec: PoolSpec, candidate: CandidateInput<null>, judgement: Pick<CandidateJudgement, 'key'>): Evidence {
  const oracleInput: OracleInput = { room: spec.room, scene: candidate.scene, products: oracleProducts };
  const key = judgement.key;
  const safety = key.newHardIssues === 0 && candidate.geometric.unreachableOpeningIds.length === 0;
  const present = new Set(candidate.scene.items.map((item) => item.id));
  const mandatory = spec.mandatoryPrefixes.every((prefix) => [...present].some((id) => id.startsWith(prefix)));
  const protectedClear = spec.protectedRects.every((rect) => evaluateFunctional(oracleInput, { kind: 'clearRect', rect }) === 'pass');
  const intent = key.invalid === 0 && key.restrictionBreaches === 0 && key.missingRequired === 0 && key.missingOptional === 0
    && mandatory && protectedClear;
  const functional = key.floorSubjects === 0;
  return { safety, intent, functional, battery: compositionBattery(oracleInput) };
}

const summariseBattery = (battery: Battery) => ({
  issues: battery.issues, excessQ: q(battery.excess), unmeasurable: battery.unmeasurable,
  statuses: Object.fromEntries(battery.entries.map((entry) => [entry.name, entry.result.status])),
});

export interface PoolRun {
  readonly record: PoolRecord;
  readonly spec: PoolSpec;
  readonly context: PoolContext;
  readonly byId: ReadonlyMap<string, PoolEntryRun>;
  /** The exact pool offered to the selector and its (unchanged) selection result: inputs of the arm-B adapter. */
  readonly pool: readonly CandidateInput<null>[];
  readonly selection: SelectionResult<null>;
  readonly selectMs: number;
}
export interface PoolEntryRun { candidate: CandidateInput<null>; evidence: Evidence; judgement: CandidateJudgement }

/** Generates the pool with the existing optimizer, selects arm A with the existing selector, judges every candidate with the frozen oracle. */
export function runPool(spec: PoolSpec, options: RunOptions = {}): PoolRun {
  const context = poolContext(spec);
  const generated = optimizeLayout({ seed: context.seed, graph: context.graph, ctx: context.ctx, policy: context.policy,
    budget: options.budget ?? OFFLINE_BUDGET });
  const pool: CandidateInput<null>[] = [context.seed, ...generated.candidates];
  const selectStart = performance.now();
  const selection = selectLayout(pool, context.graph, context.policy, context.ctx);
  const selectMs = performance.now() - selectStart;
  const unique = new Map(pool.map((candidate) => [candidate.id, candidate]));
  const byId = new Map<string, PoolEntryRun>();
  for (const ranked of selection.ranked) {
    const candidate = unique.get(ranked.id)!;
    const evidence = evidenceOf(spec, candidate, { key: ranked.objective.key });
    const judgement: CandidateJudgement = {
      id: ranked.id, origins: candidate.origins,
      poses: [...candidate.scene.items].sort((a, b) => a.id < b.id ? -1 : 1)
        .map((item) => `${item.id}@${round3(item.position.x)},${round3(item.position.z)},${round3(item.rotationY)}`),
      key: ranked.objective.key, headSet: ranked.inHeadSet, nearTie: ranked.inNearTie,
      gates: { safety: evidence.safety, intent: evidence.intent, functional: evidence.functional },
      composition: summariseBattery(evidence.battery),
    };
    byId.set(ranked.id, { candidate, evidence, judgement });
  }
  const gated = [...byId.values()].filter(({ evidence }) => evidence.safety && evidence.intent && evidence.functional);
  const best = [...gated].sort((x, y) => x.evidence.battery.issues - y.evidence.battery.issues
    || x.evidence.battery.excess - y.evidence.battery.excess || (x.candidate.id < y.candidate.id ? -1 : 1))[0];
  const record: PoolRecord = {
    id: spec.id, source: spec.source, seedLabel: spec.seedLabel, seedId: context.seed.id, candidateCount: byId.size,
    searchEvaluations: generated.stats.evaluations, armAWinnerId: selection.winner.id, armADecidedBy: selection.decidedBy,
    headSetIds: selection.ranked.filter((r) => r.inHeadSet).map((r) => r.id).sort(),
    nearTieIds: selection.ranked.filter((r) => r.inNearTie).map((r) => r.id).sort(),
    candidates: [...byId.values()].map(({ judgement }) => judgement).sort((a, b) => a.id < b.id ? -1 : 1),
    oracleBestId: best?.candidate.id ?? null, oracleBestInPool: best !== undefined,
    gatePassingIds: gated.map(({ candidate }) => candidate.id).sort(),
  };
  return { record, spec, context, byId, pool, selection, selectMs };
}

export type ArmAJudgement = ReturnType<typeof judgeArmA>;
/** Arm A (existing selector) against the seed, judged only by the frozen oracle methodology. */
export function judgeArmA(run: PoolRun) {
  const seed = run.byId.get(run.record.seedId)!;
  const winner = run.byId.get(run.record.armAWinnerId)!;
  return {
    poolId: run.record.id,
    versusSeed: judgeSelection(seed.evidence, winner.evidence),
    poolOutcome: selectFromPool([...run.byId.values()].map(({ candidate, evidence }) => ({ id: candidate.id, evidence }))),
  };
}

export const sha256Of = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const TOL = TOLERANCES;

let memo: PoolRun[] | undefined;
/** All 22 frozen pools, computed once per process (generation takes tens of seconds). */
export function allPoolRuns(): PoolRun[] {
  return memo ??= [...benchmarkPoolSpecs(), ...unseenPoolSpecs()].map((spec) => runPool(spec));
}
