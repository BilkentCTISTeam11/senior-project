// S4.4 offline candidate pools. Generation is the EXISTING engine only (optimizeLayout from the engine-valid seed); arm A is the existing selector.
// Pool approach copied from the S4.3 pools.testkit (not imported, so S4.3 stays untouched). No second generator.
import { createHash } from 'node:crypto';
import { validateScene, type ProductDims } from '../../../validation';
import { layoutUnreachableOpenings } from '../../solve';
import { buildRelationGraph } from '../../graph/graph';
import { candidateIdOf, selectLayout } from '../../graph/select';
import type { CandidateInput, ObjectiveContext, PreservationPolicy, RelationGraph, SelectionResult } from '../../graph/types';
import { optimizeLayout, type SearchBudget } from '../../search/optimizer';
import { BENCHMARK_V2_CONSTRAINTS, BENCHMARK_V2_POOL_SEEDS, BENCHMARK_V2_PRODUCTS, BENCHMARK_V2_PROFILES, SCENE_ROOM_ID, type ConstraintFixture, type PoolSeedSpec } from '../benchmark-v2/corpus';
import {
  BANDS, duplicateClusters, eligibility, ELIGIBILITY_CHECKS, eligible, evaluateComposition, preference, profileUtility, PROFILE_TIE,
  type Composition, type EligibilityLabels, type OCandidate, type OInput, type OPose, type OProduct, type OProfile,
} from '../benchmark-v2/oracle.testkit';

export const OFFLINE_BUDGET: Readonly<SearchBudget> = Object.freeze({
  zonePlans: 12, beamWidth: 16, groupVariants: 48, maxExpansions: 2048, maxEvaluations: 256, localIterations: 12,
});
export const oracleProducts = new Map<string, OProduct>(BENCHMARK_V2_PRODUCTS.map((p) => [p.productId, p]));
export const engineProducts: ReadonlyMap<string, ProductDims> = new Map(BENCHMARK_V2_PRODUCTS.map((p): [string, ProductDims] =>
  [p.productId, { productId: p.productId, categorySlug: p.categorySlug, width: p.width, depth: p.depth, height: p.height, anchorType: 'FLOOR' }]));

const q = (n: number): number => Math.round(n * 1e6) / 1e6;
const round3 = (n: number): number => Math.round(n * 1000) / 1000;
export const sha256Of = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');

const candidateOf = (spec: PoolSeedSpec, scene: PoolSeedSpec['scene'], flags: Partial<CandidateInput<null>>): CandidateInput<null> => ({
  id: candidateIdOf(scene), origins: [], scene, status: 'COMPLETE',
  geometric: { validation: validateScene(spec.room, scene, engineProducts), unreachableOpeningIds: layoutUnreachableOpenings({ room: spec.room, products: engineProducts }, scene) },
  unplaced: [], payload: null, ...flags,
});
export interface PoolContext { graph: RelationGraph; policy: PreservationPolicy; ctx: ObjectiveContext; seed: CandidateInput<null> }
export function poolContext(spec: PoolSeedSpec): PoolContext {
  const items = spec.scene.items, ids = items.map((i) => i.id);
  const graph = buildRelationGraph({ entities: items.map((i) => ({ id: i.id, productId: i.productId, anchor: i.anchor })), products: engineProducts, baseline: spec.scene, relations: [],
    intent: { mode: 'rearrange', scopeIds: new Set(ids), lockedIds: new Set() } });
  const policy: PreservationPolicy = { locked: new Set(), preserveSatisfiedEdges: true, scopeMode: 'full', scope: new Set(ids), baseline: 'candidate', requireChange: false };
  const ctx: ObjectiveContext = { room: spec.room, products: engineProducts, baseline: spec.scene, completeness: { required: new Set(ids), optional: new Map() } };
  return { graph, policy, ctx, seed: candidateOf(spec, spec.scene, { origins: ['baseline'], isBaseline: true }) };
}
export const posesOf = (scene: PoolSeedSpec['scene']): OPose[] => [...scene.items].sort((a, b) => a.id < b.id ? -1 : 1)
  .map((i) => ({ id: i.id, productId: i.productId, x: i.position.x, z: i.position.z, rot: i.rotationY }));
export const oracleInput = (spec: PoolSeedSpec, poses: readonly OPose[]): OInput => ({
  room: { polygon: spec.room.floorPolygon as [number, number][], openings: spec.room.openings.map((o) => ({ id: o.id, type: o.type, wallIndex: o.wallIndex, offset: o.offset, width: o.width })) },
  poses, products: oracleProducts, facts: spec.facts });

export interface CandidateRecord {
  readonly id: string; readonly origins: readonly string[]; readonly poses: readonly string[];
  readonly headSet: boolean; readonly nearTie: boolean;
  readonly gates: { readonly safety: boolean; readonly intent: boolean; readonly functional: boolean };
  readonly composition: { readonly issues: number; readonly borderline: number; readonly excess: number; readonly statuses: Readonly<Record<string, string>> };
}
export interface PoolEntryRun { candidate: CandidateInput<null>; poses: OPose[]; composition: Composition; gates: CandidateRecord['gates']; record: CandidateRecord }
export interface PoolRun {
  readonly spec: PoolSeedSpec; readonly context: PoolContext; readonly pool: readonly CandidateInput<null>[]; readonly selection: SelectionResult<null>;
  readonly byId: ReadonlyMap<string, PoolEntryRun>; readonly selectMs: number; readonly searchEvaluations: number;
}
export function runPool(spec: PoolSeedSpec): PoolRun {
  const context = poolContext(spec);
  const generated = optimizeLayout({ seed: context.seed, graph: context.graph, ctx: context.ctx, policy: context.policy, budget: OFFLINE_BUDGET });
  const pool: CandidateInput<null>[] = [context.seed, ...generated.candidates];
  const t0 = performance.now();
  const selection = selectLayout(pool, context.graph, context.policy, context.ctx);
  const selectMs = performance.now() - t0;
  const unique = new Map(pool.map((c) => [c.id, c]));
  const byId = new Map<string, PoolEntryRun>();
  for (const ranked of selection.ranked) {
    const candidate = unique.get(ranked.id)!, key = ranked.objective.key;
    const poses = posesOf(candidate.scene);
    const composition = evaluateComposition(oracleInput(spec, poses));
    const gates = { safety: key.newHardIssues === 0 && candidate.geometric.unreachableOpeningIds.length === 0,
      intent: key.invalid === 0 && key.restrictionBreaches === 0 && key.missingRequired === 0 && key.missingOptional === 0, functional: key.floorSubjects === 0 };
    byId.set(ranked.id, { candidate, poses, composition, gates, record: { id: ranked.id, origins: candidate.origins,
      poses: poses.map((p) => `${p.id}@${round3(p.x)},${round3(p.z)},${round3(p.rot)}`), headSet: ranked.inHeadSet, nearTie: ranked.inNearTie, gates,
      composition: { issues: composition.issues, borderline: composition.borderline, excess: q(composition.excess),
        statuses: Object.fromEntries(composition.measures.map((m) => [m.name, m.status])) } } });
  }
  return { spec, context, pool, selection, byId, selectMs, searchEvaluations: generated.stats.evaluations };
}
export const gatePassing = (e: PoolEntryRun): boolean => e.gates.safety && e.gates.intent && e.gates.functional;

export type SelectionCategory = 'improvable' | 'a-optimal' | 'no-acceptable' | 'single-candidate' | 'no-gate-passing';
export interface PairPreference { readonly a: string; readonly b: string; readonly preferred: 'a' | 'b' | 'tie' }
export interface SelectionExpectation {
  readonly poolId: string; readonly armAId: string; readonly category: SelectionCategory;
  readonly gatePassingIds: readonly string[]; readonly nearTieGateIds: readonly string[]; readonly acceptableIds: readonly string[];
  readonly strictlyBetterThanAIds: readonly string[]; readonly equivalentToAIds: readonly string[];
  readonly meaningfulBand: boolean; readonly pairs: readonly PairPreference[]; readonly excessSpread: number;
}
export function selectionExpectation(run: PoolRun): SelectionExpectation {
  const a = run.byId.get(run.selection.winner.id)!;
  const all = [...run.byId.values()], pass = all.filter(gatePassing), near = pass.filter((e) => e.record.nearTie);
  const better = near.filter((e) => e.candidate.id !== a.candidate.id && preference(e.composition, a.composition) === 'a');
  const same = near.filter((e) => e.candidate.id !== a.candidate.id && preference(e.composition, a.composition) === 'tie');
  const acceptable = pass.filter((e) => e.composition.issues === 0);
  const pairs: PairPreference[] = [];
  const sortedNear = [...near].sort((x, y) => x.candidate.id < y.candidate.id ? -1 : 1);
  for (let i = 0; i < sortedNear.length; i++) for (let j = i + 1; j < sortedNear.length; j++)
    pairs.push({ a: sortedNear[i]!.candidate.id, b: sortedNear[j]!.candidate.id, preferred: preference(sortedNear[i]!.composition, sortedNear[j]!.composition) });
  const ex = near.map((e) => e.composition.excess);
  const category: SelectionCategory = !pass.length ? 'no-gate-passing' : pass.length === 1 ? 'single-candidate' : !acceptable.length ? 'no-acceptable'
    : better.length ? 'improvable' : 'a-optimal';
  return { poolId: run.spec.id, armAId: a.candidate.id, category, gatePassingIds: pass.map((e) => e.candidate.id).sort(), nearTieGateIds: sortedNear.map((e) => e.candidate.id),
    acceptableIds: acceptable.map((e) => e.candidate.id).sort(), strictlyBetterThanAIds: better.map((e) => e.candidate.id).sort(), equivalentToAIds: same.map((e) => e.candidate.id).sort(),
    meaningfulBand: near.length >= 2 && better.length > 0, pairs, excessSpread: ex.length ? q(Math.max(...ex) - Math.min(...ex)) : 0 };
}

export interface ProfileExpectation {
  readonly poolId: string; readonly profileId: string; readonly armAId: string;
  readonly expected: 'no-change' | 'change-to-set' | 'retain-within-set';
  readonly preferredIds: readonly string[]; readonly mustNotOverrideIds: readonly string[]; readonly utilities: Readonly<Record<string, number | null>>;
}
export function profileExpectation(run: PoolRun, profile: OProfile): ProfileExpectation {
  const a = run.byId.get(run.selection.winner.id)!;
  const pass = [...run.byId.values()].filter(gatePassing), near = pass.filter((e) => e.record.nearTie);
  const util = new Map([...run.byId.values()].map((e) => [e.candidate.id, profileUtility(profile, oracleInput(run.spec, e.poses), e.composition)]));
  const nearVals = near.map((e) => util.get(e.candidate.id)).filter((v): v is number => v !== null);
  const aVal = util.get(a.candidate.id);
  const noInfo = !nearVals.length || Math.max(...nearVals) - Math.min(...nearVals) <= PROFILE_TIE || aVal === null || aVal === undefined;
  const max = nearVals.length ? Math.max(...nearVals) : 0;
  const preferred = noInfo ? [a.candidate.id] : near.filter((e) => (util.get(e.candidate.id) ?? -1) >= max - PROFILE_TIE).map((e) => e.candidate.id).sort();
  const overall = [...util.values()].filter((v): v is number => v !== null);
  const overMax = overall.length ? Math.max(...overall) : 0;
  const must = noInfo ? [] : [...run.byId.values()].filter((e) => !(gatePassing(e) && e.record.nearTie) && (util.get(e.candidate.id) ?? -1) > max + PROFILE_TIE && (util.get(e.candidate.id) ?? -1) >= overMax - PROFILE_TIE)
    .map((e) => e.candidate.id).sort();
  return { poolId: run.spec.id, profileId: profile.id, armAId: a.candidate.id, expected: noInfo ? 'no-change' : preferred.includes(a.candidate.id) ? 'retain-within-set' : 'change-to-set',
    preferredIds: preferred, mustNotOverrideIds: must, utilities: Object.fromEntries([...util].sort(([x], [y]) => x < y ? -1 : 1).map(([k, v]) => [k, v === null ? null : q(v)])) };
}

export type AlternativeOutcome = 'alternatives' | 'one-valid' | 'baseline-retained' | 'no-satisfactory-alternative';
export interface AlternativeExpectation {
  readonly poolId: string; readonly fixtureId: string; readonly outcome: AlternativeOutcome;
  readonly labels: Readonly<Record<string, EligibilityLabels>>; readonly eligibleIds: readonly string[];
  readonly clusters: readonly (readonly string[])[]; readonly expectedGroupLeaders: readonly string[];
}
export function alternativeExpectation(run: PoolRun, fx: ConstraintFixture): AlternativeExpectation {
  const baseId = run.context.seed.id, base = run.byId.get(baseId)!;
  const baseInput = oracleInput(run.spec, base.poses);
  const labels: Record<string, EligibilityLabels> = {};
  const ids = [...run.byId.keys()].sort();
  for (const id of ids) {
    const e = run.byId.get(id)!;
    const cand: OCandidate = { poses: e.poses, sceneId: e.candidate.scene.roomId, baseRevisionId: fx.baseRevisionId };
    labels[id] = eligibility(baseInput, cand, fx, run.spec.scene.roomId);
  }
  const eligibleIds = ids.filter((id) => id !== baseId && eligible(labels[id]!));
  const strictly = eligibleIds.filter((id) => preference(run.byId.get(id)!.composition, base.composition) === 'a');
  const clusters = duplicateClusters(strictly.map((id) => run.byId.get(id)!.poses)).map((c) => c.map((i) => strictly[i]!));
  // the cluster leader is the lowest-excess member, id order breaking exact ties
  const leaders = clusters.map((c) => [...c].sort((x, y) => run.byId.get(x)!.composition.excess - run.byId.get(y)!.composition.excess || (x < y ? -1 : 1))[0]!)
    .sort((x, y) => run.byId.get(x)!.composition.excess - run.byId.get(y)!.composition.excess || (x < y ? -1 : 1)).slice(0, 3);
  const baseOk = base.composition.issues === 0;
  const outcome: AlternativeOutcome = clusters.length >= 2 ? 'alternatives' : clusters.length === 1 ? 'one-valid' : baseOk || eligibleIds.length ? 'baseline-retained' : 'no-satisfactory-alternative';
  return { poolId: run.spec.id, fixtureId: fx.id, outcome, labels, eligibleIds, clusters, expectedGroupLeaders: leaders };
}

let memo: PoolRun[] | undefined;
export function allPoolRuns(): PoolRun[] { return memo ??= BENCHMARK_V2_POOL_SEEDS.map(runPool); }
export { BANDS, BENCHMARK_V2_CONSTRAINTS, BENCHMARK_V2_PROFILES, ELIGIBILITY_CHECKS, SCENE_ROOM_ID };
