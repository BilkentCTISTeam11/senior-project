/**
 * visual-v2 ranking. Strict priority, nothing is a score:
 *   0. the eligible band is the selector's own near-tie set with equal head fields (never widened, same checks as visual-v1);
 *   1. when constraints are supplied, only members that pass `verifyCandidate` stay;
 *   2. tier 1 (neutral, measured): Pareto dominance over per-dimension values, each compared only when EVERY compared candidate measured
 *      the same scopes, differences inside the dimension tolerance are ties; a disagreement between dimensions is a conflict, not a verdict;
 *   3. tier 2 (profile): only when tier 1 left a tie, lexicographic by provenance then weight, ties retained;
 *   4. anything unresolved returns A.
 * Stage 2 (free-space raster) runs only for the shortlisted finalists inside the budget.
 */
import { hashOf } from '../../graph/hash';
import { candidateIdOf } from '../../graph/select';
import type { CandidateInput, ObjectiveKey } from '../../graph/types';
import { baselineEvidenceOf, sceneHashOf, verifyCandidate, type VerifyContext } from '../../alternatives/verify';
import { constraintsHash } from '../../alternatives/constraints';
import type { DesignPreferenceProfile } from '../../preferences/profile';
import type { ComparisonInput } from '../candidate-comparison';
import { assessV2Stage1, assessV2Stage2, deepFreeze, sceneKeyOf, VisualV2Cache, type MeasureBasis, type V2Measure } from './assessment-v2';
import { VISUAL_KNOWLEDGE_V2 as K, type MeasureId } from './knowledge-v2';
import type { FocalDeclaration, SymmetryDeclaration } from './measures-v2';
import { NEUTRAL_PROFILE, profileComparisonOf, type PreferenceEntry, type ProfileComparison } from './profile-comparison';

const HEAD_FIELDS = ['invalid', 'newHardIssues', 'restrictionBreaches', 'requestUnmet', 'missingRequired', 'floorCells', 'floorSubjects', 'regressions',
  'floorExcessQ', 'missingOptional', 'missingOptionalWeightQ', 'intentPreferenceQ'] as const satisfies readonly (keyof ObjectiveKey)[];
const headEqual = (a: ObjectiveKey, b: ObjectiveKey) => HEAD_FIELDS.every((f) => (a[f] ?? 0) === (b[f] ?? 0));
const safe = (k: ObjectiveKey) => k.invalid === 0 && k.newHardIssues === 0 && k.restrictionBreaches === 0;
const lex = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const unplacedKey = (rows: readonly { itemId: string | null; reason: string }[]) => JSON.stringify(rows.map((u) => [u.itemId, u.reason]).sort((a, b) => lex(String(a), String(b))));

export interface V2Budget {
  /** Maximum band members measured (A's winner is always kept, then by id). Default 12. */
  readonly candidates?: number;
  /** Maximum finalists given stage 2 and the verifier cost. Default 3. */
  readonly finalists?: number;
  /** Wall-clock budget for the whole comparison. Absent = unlimited. Work not started when it is exhausted is skipped, never half used. */
  readonly deadlineMs?: number;
}
export interface V2ComparisonCounters { stage1Count: number; stage2Count: number; cacheHits: number; verifyCount: number; skippedOverBudget: number; stage2Skipped: number; deadlineHit: boolean; fromCache: boolean }
export type V2Outcome = 'a_retained' | 'reordered' | 'alternatives' | 'tie';
export type V2Reason = 'baseline_decision' | 'not_acceptable' | 'single_candidate' | 'unresolved_graph' | 'inconsistent_input' | 'winner_not_in_band' | 'band_too_small'
  | 'no_comparable_dimension' | 'v2_agrees' | 'v2_prefers_other' | 'profile_agrees' | 'profile_prefers_other' | 'dimensions_conflict' | 'v2_tie';
export interface V2Exclusion { readonly id: string; readonly reason: 'not_in_pool' | 'unsafe' | 'head_differs' | 'baseline' | 'status_differs' | 'unreachable_opening' | 'unplaced_differs' | 'unverified' | 'over_budget' | 'deadline' }
export type V2Tier1Status = 'single' | 'tie' | 'conflict' | 'none';
export interface DimensionComparison {
  readonly key: string;
  readonly measureId: MeasureId;
  readonly groupKind?: string;
  readonly tier: 1 | 2;
  readonly direction: 'lower' | 'higher';
  readonly tolerance: number;
  readonly evidence: string;
  readonly status: 'compared' | 'incomparable' | 'dropped';
  readonly reason?: 'different_scopes' | 'not_measured' | 'not_measured_by_all';
  readonly values: Readonly<Record<string, number>>;
  /** Candidates within tolerance of the best value (the dimension's tie group). */
  readonly best: readonly string[];
  readonly entryId?: string;
}
export interface CandidateMeasures { readonly id: string; readonly measures: readonly V2Measure[]; readonly stage2: boolean }
export interface V2ComparisonResult {
  readonly outcome: V2Outcome;
  readonly reason: V2Reason;
  readonly armAId: string;
  /** Always a member of the eligible band; equals `armAId` unless outcome is 'reordered'. */
  readonly selectedId: string;
  readonly alternatives: readonly string[];
  /** A was Pareto-dominated by another band member in the neutral comparison but is retained (no reorder happened, e.g. a conflict or a budget stop). */
  readonly dominatedA: boolean;
  readonly band: readonly string[];
  readonly excluded: readonly V2Exclusion[];
  readonly candidates: readonly CandidateMeasures[];
  readonly dimensions: readonly DimensionComparison[];
  /** What the neutral (profile-free) comparison selects from the same band. */
  readonly neutral: { readonly selectedId: string; readonly outcome: V2Outcome };
  readonly profile: { readonly hash: string; readonly entries: readonly PreferenceEntry[]; readonly unavailable: ProfileComparison['unavailable']; readonly changedSelection: boolean };
  readonly counters: V2ComparisonCounters;
}
export interface CompareV2Input<P> extends ComparisonInput<P> {
  readonly focals?: readonly FocalDeclaration[];
  readonly symmetryPairs?: readonly SymmetryDeclaration[];
  readonly profile?: DesignPreferenceProfile;
  /** True when the catalogue provides appearance tags for these items (only affects what is reported as unavailable). */
  readonly catalogueTagsAvailable?: boolean;
  /** The alternatives verifier context. When present every band member must pass `verifyCandidate` (aesthetics never replace verification). */
  readonly constraints?: VerifyContext;
  readonly budget?: V2Budget;
  readonly cache?: VisualV2Cache;
  /** Injected clock for the deadline (tests). Default Date.now. */
  readonly now?: () => number;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The comparison engine (shared with the alternatives bridge)
// ---------------------------------------------------------------------------------------------------------------------------------

interface Dim { readonly key: string; readonly measureId: MeasureId; readonly groupKind?: string; readonly tier: 1 | 2; readonly direction: 'lower' | 'higher'; readonly tolerance: number;
  readonly evidence: string; readonly bases?: readonly MeasureBasis[]; readonly entryId?: string }

/** Tier-1 dimensions of a set of candidates: every measure id whose neutral orientation is lower/higher, minus what the profile drops. */
export function tier1DimsOf(cands: readonly CandidateMeasures[], pref: ProfileComparison): { dims: Dim[]; dropped: DimensionComparison[] } {
  const seen = new Map<MeasureId, V2Measure>();
  for (const c of cands) for (const m of c.measures) if (m.orientation !== 'observe' && m.tier === 1 && !seen.has(m.id)) seen.set(m.id, m);
  const dims: Dim[] = [], dropped: DimensionComparison[] = [];
  for (const [id, m] of [...seen].sort(([a], [b]) => lex(a, b))) {
    const drop = pref.dropped.find((x) => x.measureId === id);
    let d: Dim = { key: id, measureId: id, tier: 1, direction: m.orientation as 'lower' | 'higher', tolerance: m.tolerance, evidence: m.evidence, ...(id === 'vc2:balance.pair' ? { bases: ['role_pattern', 'declared'] as const } : {}) };
    // A preference may only drop a provisional/subjective measure, and for balance only the role-pattern basis; declared pairs and objective measures stay.
    if (drop && m.evidence !== 'objective') {
      const left = d.bases ? d.bases.filter((bs) => !drop.bases?.includes(bs)) : [];
      if (!d.bases || !left.length) {
        dropped.push({ key: id, measureId: id, tier: 1, direction: d.direction, tolerance: d.tolerance, evidence: d.evidence, status: 'dropped', values: {}, best: [] });
        continue;
      }
      dropped.push({ key: `${id}#${drop.bases!.join('+')}`, measureId: id, tier: 1, direction: d.direction, tolerance: d.tolerance, evidence: d.evidence, status: 'dropped', values: {}, best: [] });
      d = { ...d, bases: left };
    }
    dims.push(d);
  }
  return { dims, dropped };
}
/** Tier 2 (the profile) may decide only when the neutral comparison left a tie; 'none' (nothing comparable) returns A. */
export const tier2Eligible = (status: V2Tier1Status): boolean => status === 'tie';
export function tier2DimsOf(pref: ProfileComparison): Dim[] {
  return pref.entries.map((e) => ({ key: e.id, measureId: e.measureId, ...(e.groupKind ? { groupKind: e.groupKind } : {}), tier: 2 as const, direction: e.direction,
    tolerance: K.measures[e.measureId].tolerance, evidence: K.measures[e.measureId].evidence, entryId: e.id }));
}
/** Per-candidate value of a dimension, or the reason it cannot be compared (never a zero for "not measured"). */
export function dimensionValues(ids: readonly string[], byId: ReadonlyMap<string, CandidateMeasures>, d: Dim): { values: Map<string, number> } | { reason: NonNullable<DimensionComparison['reason']> } {
  const sigs = new Set<string>();
  const values = new Map<string, number>();
  let some = 0;
  for (const id of ids) {
    const ms = (byId.get(id)?.measures ?? []).filter((m) => m.id === d.measureId && (!d.groupKind || m.groupKind === d.groupKind) && (!d.bases || d.bases.includes(m.basis)));
    if (ms.length) some++;
    sigs.add(ms.map((m) => m.scopeKey).sort(lex).join('|'));
    if (ms.length) values.set(id, ms.reduce((s, m) => s + m.value, 0) / ms.length);
  }
  if (some === 0) return { reason: 'not_measured' };
  if (some < ids.length) return { reason: 'not_measured_by_all' };
  if (sigs.size !== 1) return { reason: 'different_scopes' };
  return { values };
}
const signed = (d: Dim, v: number) => d.direction === 'lower' ? v : -v;

export interface SetResolution {
  readonly survivors: readonly string[];
  readonly status: 'single' | 'tie' | 'conflict' | 'none';
  /** Members Pareto-dominated by another member (tier 1, beyond tolerance). */
  readonly dominated: readonly string[];
  readonly dimensions: DimensionComparison[];
}
function row(d: Dim, ids: readonly string[], r: ReturnType<typeof dimensionValues>): DimensionComparison {
  const base = { key: d.key, measureId: d.measureId, ...(d.groupKind ? { groupKind: d.groupKind } : {}), tier: d.tier, direction: d.direction, tolerance: d.tolerance, evidence: d.evidence, ...(d.entryId ? { entryId: d.entryId } : {}) };
  if ('reason' in r) return { ...base, status: 'incomparable', reason: r.reason, values: {}, best: [] };
  const best = Math.min(...ids.map((id) => signed(d, r.values.get(id)!)));
  return { ...base, status: 'compared', values: Object.fromEntries(ids.map((id) => [id, r.values.get(id)!])), best: ids.filter((id) => signed(d, r.values.get(id)!) <= best + d.tolerance) };
}
/** Tier 1: Pareto dominance with tolerance over the comparable dimensions. */
export function resolveTier1(ids: readonly string[], byId: ReadonlyMap<string, CandidateMeasures>, dims: readonly Dim[]): SetResolution {
  const rows = dims.map((d) => ({ d, r: dimensionValues(ids, byId, d) }));
  const dimensions = rows.map(({ d, r }) => row(d, ids, r));
  const live = rows.filter((x): x is { d: Dim; r: { values: Map<string, number> } } => !('reason' in x.r));
  if (!live.length) return { survivors: [...ids], status: 'none', dominated: [], dimensions };
  const worse = (a: string, b: string, x: typeof live[number]) => signed(x.d, x.r.values.get(a)!) > signed(x.d, x.r.values.get(b)!) + x.d.tolerance;
  const better = (a: string, b: string, x: typeof live[number]) => signed(x.d, x.r.values.get(a)!) < signed(x.d, x.r.values.get(b)!) - x.d.tolerance;
  const dominates = (a: string, b: string) => live.every((x) => !worse(a, b, x)) && live.some((x) => better(a, b, x));
  const dominated = ids.filter((b) => ids.some((a) => a !== b && dominates(a, b)));
  let survivors = ids.filter((b) => !dominated.includes(b));
  if (!survivors.length) survivors = [...ids];
  const tie = survivors.every((a) => survivors.every((b) => live.every((x) => !worse(a, b, x) && !worse(b, a, x))));
  return { survivors, status: survivors.length === 1 ? 'single' : tie ? 'tie' : 'conflict', dominated, dimensions };
}
/** Tier 2: lexicographic over profile entries (already ordered), keeping everyone within tolerance of the best; a skipped entry is reported. */
export function resolveTier2(ids: readonly string[], byId: ReadonlyMap<string, CandidateMeasures>, dims: readonly Dim[]): SetResolution {
  let survivors = [...ids];
  const dimensions: DimensionComparison[] = [];
  for (const d of dims) {
    if (survivors.length < 2) { dimensions.push({ ...row(d, survivors, dimensionValues(survivors, byId, d)), status: 'incomparable', reason: 'not_measured', values: {}, best: [] }); continue; }
    const r = dimensionValues(survivors, byId, d);
    const rr = row(d, survivors, r);
    dimensions.push(rr);
    if (rr.status === 'compared') survivors = [...rr.best];
  }
  return { survivors, status: survivors.length === 1 ? 'single' : 'tie', dominated: [], dimensions };
}

export function neededStage2(dims: readonly Dim[]): boolean { return dims.some((d) => K.measures[d.measureId].stage === 2); }

// ---------------------------------------------------------------------------------------------------------------------------------
// The adapter
// ---------------------------------------------------------------------------------------------------------------------------------
export function compareCandidatesV2<P>(input: CompareV2Input<P>): V2ComparisonResult {
  const cache = input.cache ?? new VisualV2Cache();
  const now = input.now ?? (() => Date.now());
  const t0 = now();
  const budget = input.budget ?? {};
  const maxCands = Math.max(1, Math.floor(budget.candidates ?? 12)), finalists = Math.max(0, Math.floor(budget.finalists ?? 3));
  const left = () => budget.deadlineMs === undefined ? Infinity : budget.deadlineMs - (now() - t0);
  const { selection } = input;
  const armAId = selection.winner.id;
  const pref = profileComparisonOf(input.profile, { roomId: selection.winner.scene.roomId, ...(input.catalogueTagsAvailable !== undefined ? { catalogueTagsAvailable: input.catalogueTagsAvailable } : {}) });
  const counters: V2ComparisonCounters = { stage1Count: 0, stage2Count: 0, cacheHits: 0, verifyCount: 0, skippedOverBudget: 0, stage2Skipped: 0, deadlineHit: false, fromCache: false };
  const start = { ...cache.counters };
  const sync = () => { counters.stage1Count = cache.counters.stage1Count - start.stage1Count; counters.stage2Count = cache.counters.stage2Count - start.stage2Count;
    counters.cacheHits = cache.counters.cacheHits - start.cacheHits; counters.verifyCount = cache.counters.verifyCount - start.verifyCount; };
  const neutralProfile = { hash: NEUTRAL_PROFILE.hash, entries: [] as PreferenceEntry[], unavailable: [] as ProfileComparison['unavailable'], changedSelection: false };
  const profileView = (changed = false) => ({ hash: pref.hash, entries: pref.entries, unavailable: pref.unavailable, changedSelection: changed });
  const done = (outcome: V2Outcome, reason: V2Reason, extra: Partial<V2ComparisonResult> = {}): V2ComparisonResult => { sync();
    return { outcome, reason, armAId, selectedId: armAId, alternatives: [], dominatedA: false, band: [], excluded: [], candidates: [], dimensions: [], neutral: { selectedId: armAId, outcome },
      profile: neutralProfile, ...extra, counters: { ...counters } }; };

  if (selection.decidedBy === 'baselineNearTie' || selection.rationale.some((r) => r === 'NEAR_TIE_BASELINE' || r === 'NO_ACCEPTABLE_BASELINE') || selection.winner.isBaseline) return done('a_retained', 'baseline_decision');
  if (!selection.acceptable) return done('a_retained', 'not_acceptable');
  if (selection.rationale.includes('ONLY_CANDIDATE') || selection.ranked.length < 2) return done('a_retained', 'single_candidate');
  if (input.graph.unresolved.length > 0) return done('a_retained', 'unresolved_graph');
  const byScene = new Map(input.pool.map((c) => [candidateIdOf(c.scene), c]));
  const consistent = candidateIdOf(selection.winner.scene) === armAId && byScene.has(armAId) && input.pool.every((c) => c.id === '' || c.id === candidateIdOf(c.scene)) && selection.ranked.every((r) => byScene.has(r.id));
  if (!consistent) return done('a_retained', 'inconsistent_input');

  // whole-result memo, keyed by everything the answer depends on (band, scenes, room, graph, knowledge, profile, constraints, focals, budget)
  const productsKey = (ps: ReadonlyMap<string, unknown>) => hashOf([...ps.entries()].sort(([a], [b]) => lex(a, b)));
  const verifierKey = input.constraints
    ? [constraintsHash(input.constraints.constraints), sceneHashOf(input.constraints.baseline), input.constraints.mode ?? 'absolute', input.constraints.policy ?? 's4.4', input.constraints.roomId ?? null,
      hashOf(input.constraints.room), productsKey(input.constraints.products), input.constraints.graph.hash]
    : null;
  const memoKey = hashOf([K.hash, armAId, selection.decidedBy, selection.rationale, selection.acceptable, selection.winner.status, unplacedKey(selection.winner.unplaced),
    selection.ranked.map((r) => [r.id, r.inNearTie, HEAD_FIELDS.map((f) => r.objective.key[f] ?? 0)]),
    input.pool.map((c) => [sceneKeyOf({ ...input, scene: c.scene }), c.status, unplacedKey(c.unplaced), [...c.geometric.unreachableOpeningIds].sort(lex), c.isBaseline === true]),
    pref.hash, input.focals ?? null, input.symmetryPairs ?? null, input.catalogueTagsAvailable ?? null, budget.candidates ?? null, budget.finalists ?? null, budget.deadlineMs ?? null,
    verifierKey]);
  const memo = cache.get<V2ComparisonResult>('result', memoKey);
  if (memo) { cache.counters.resultHits++; return { ...memo, counters: { ...memo.counters, fromCache: true } }; }

  const winnerKey = selection.winner.objective.key;
  const excluded: V2Exclusion[] = [];
  let band: CandidateInput<P>[] = [];
  for (const r of [...selection.ranked].filter((x) => x.inNearTie).sort((a, b) => lex(a.id, b.id))) {
    const c = byScene.get(r.id);
    const key = r.objective.key;
    const why: V2Exclusion['reason'] | undefined = !c ? 'not_in_pool' : !safe(key) ? 'unsafe' : !headEqual(key, winnerKey) ? 'head_differs'
      : c.isBaseline && r.id !== armAId ? 'baseline' : c.status !== selection.winner.status ? 'status_differs'
      : c.geometric.unreachableOpeningIds.length > 0 ? 'unreachable_opening' : unplacedKey(c.unplaced) !== unplacedKey(selection.winner.unplaced) ? 'unplaced_differs' : undefined;
    if (why) excluded.push({ id: r.id, reason: why }); else band.push(c!);
  }
  if (band.length > maxCands) {
    const keep = [band.find((c) => candidateIdOf(c.scene) === armAId), ...band.filter((c) => candidateIdOf(c.scene) !== armAId)].filter((c): c is CandidateInput<P> => !!c).slice(0, maxCands);
    for (const c of band) if (!keep.includes(c)) { excluded.push({ id: candidateIdOf(c.scene), reason: 'over_budget' }); counters.skippedOverBudget++; }
    band = keep;
  }
  // The verifier gates the band: aesthetics never replace verification.
  if (input.constraints) {
    const ctx = input.constraints;
    const evidenceKey = hashOf(['evidence', verifierKey]);
    const verified: CandidateInput<P>[] = [];
    let evidence = cache.get<ReturnType<typeof baselineEvidenceOf>>('baseEvidence', evidenceKey);
    for (const c of band) {
      const id = candidateIdOf(c.scene);
      if (left() <= 0) { counters.deadlineHit = true; excluded.push({ id, reason: 'deadline' }); continue; }
      const vkey = hashOf(['verify', evidenceKey, sceneHashOf(c.scene), ctx.roomId ?? null, ctx.constraints.baseRevision]);
      let ok = cache.get<boolean>('verify', vkey);
      if (ok === undefined) {
        cache.counters.verifyCount++;
        evidence ??= cache.set('baseEvidence', evidenceKey, baselineEvidenceOf(ctx));
        ok = verifyCandidate({ ...ctx, candidate: { id, scene: c.scene, baseRevision: ctx.constraints.baseRevision }, baselineEvidence: evidence }).verified;
        cache.set('verify', vkey, ok);
      }
      if (ok) verified.push(c); else excluded.push({ id, reason: 'unverified' });
    }
    band = verified;
  }
  const bandIds = band.map((c) => candidateIdOf(c.scene));
  if (!bandIds.includes(armAId)) return done('a_retained', 'winner_not_in_band', { excluded, band: bandIds });
  if (band.length < 2) return done('a_retained', 'band_too_small', { excluded, band: bandIds });

  const s1Input = (c: CandidateInput<P>) => ({ room: input.room, scene: c.scene, products: input.products, graph: input.graph,
    ...(input.focals ? { focals: input.focals } : {}), ...(input.symmetryPairs ? { symmetryPairs: input.symmetryPairs } : {}), ...(pref.symmetricIntent ? { symmetricIntent: true } : {}) });
  const byId = new Map<string, CandidateMeasures>();
  const sceneOf = new Map(band.map((c) => [candidateIdOf(c.scene), c]));
  for (const id of bandIds) byId.set(id, { id, measures: assessV2Stage1(s1Input(sceneOf.get(id)!), cache).measures, stage2: false });
  const addStage2 = (ids: readonly string[]): boolean => {
    const missing = ids.filter((id) => !byId.get(id)!.stage2);
    if (!missing.length) return true;
    // Stage 2 is only ever used for ALL members of the compared set; a partial analysis would reward the unanalysed.
    if (ids.length > finalists) { counters.stage2Skipped++; return false; }
    if (left() <= 0) { counters.deadlineHit = true; counters.stage2Skipped++; return false; }
    for (const id of missing) {
      const c = sceneOf.get(id)!;
      byId.set(id, { id, measures: [...byId.get(id)!.measures, ...assessV2Stage2({ room: input.room, scene: c.scene, products: input.products, graph: input.graph }, cache).measures], stage2: true });
    }
    return true;
  };

  const resolveAll = (profile: ProfileComparison) => {
    const dimensions: DimensionComparison[] = [];
    let set = [...bandIds];
    const run1 = () => { const t = tier1DimsOf(set.map((id) => byId.get(id)!), profile); const r = resolveTier1(set, byId, t.dims); return { r, dropped: t.dropped }; };
    const dom = new Set<string>();
    let { r, dropped } = run1();
    r.dominated.forEach((x) => dom.add(x));
    // Stage 2 for the shortlisted finalists only, and only when they are still undecided.
    if (r.survivors.length > 1 && addStage2(r.survivors)) { set = [...r.survivors]; ({ r, dropped } = run1()); r.dominated.forEach((x) => dom.add(x)); }
    else set = [...r.survivors];
    dimensions.push(...dropped, ...r.dimensions);
    let survivors = [...r.survivors];
    let status = r.status;
    let tier2Used = false;
    if (survivors.length > 1 && tier2Eligible(status) && profile.entries.length) {
      const t2 = tier2DimsOf(profile);
      if (neededStage2(t2)) addStage2(survivors);
      const res = resolveTier2(survivors, byId, t2);
      dimensions.push(...res.dimensions);
      if (res.dimensions.some((d) => d.status === 'compared')) tier2Used = true;
      survivors = [...res.survivors];
      status = res.status === 'single' ? 'single' : 'tie';
    }
    return { survivors, status, dimensions, tier2Used, dominated: [...dom] };
  };
  const decide = (res: ReturnType<typeof resolveAll>): { outcome: V2Outcome; reason: V2Reason; selectedId: string; alternatives: string[] } => {
    const { survivors, status, tier2Used } = res;
    if (status === 'none') return { outcome: 'a_retained', reason: 'no_comparable_dimension', selectedId: armAId, alternatives: [] };
    if (survivors.length === 1) { const only = survivors[0]!;
      return only === armAId ? { outcome: 'a_retained', reason: tier2Used ? 'profile_agrees' : 'v2_agrees', selectedId: armAId, alternatives: [] }
        : { outcome: 'reordered', reason: tier2Used ? 'profile_prefers_other' : 'v2_prefers_other', selectedId: only, alternatives: [] }; }
    return { outcome: status === 'tie' ? 'tie' : 'alternatives', reason: status === 'tie' ? 'v2_tie' : 'dimensions_conflict', selectedId: armAId, alternatives: [...survivors].sort(lex) };
  };
  const neutral = resolveAll(NEUTRAL_PROFILE);
  const neutralDecision = decide(neutral);
  const chosen = pref === NEUTRAL_PROFILE || !pref.entries.length && !pref.dropped.length ? { res: neutral, dec: neutralDecision } : (() => { const res = resolveAll(pref); return { res, dec: decide(res) }; })();
  sync();
  const result: V2ComparisonResult = {
    outcome: chosen.dec.outcome, reason: chosen.dec.reason, armAId, selectedId: chosen.dec.selectedId, alternatives: chosen.dec.alternatives, dominatedA: neutral.dominated.includes(armAId) && chosen.dec.selectedId === armAId, band: bandIds, excluded,
    candidates: bandIds.map((id) => byId.get(id)!), dimensions: chosen.res.dimensions,
    neutral: { selectedId: neutralDecision.selectedId, outcome: neutralDecision.outcome }, profile: profileView(chosen.dec.selectedId !== neutralDecision.selectedId),
    counters: { ...counters },
  };
  deepFreeze(result);
  // A result shaped by the clock (deadline hit in stage 2 or verification) must never be served to a later, unbounded call.
  if (!counters.deadlineHit) cache.set('result', memoKey, result);
  return result;
}
