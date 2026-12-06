import type { RoomDocument } from '@keyif/scene-schema';
import type { ProductDims } from '../../validation';
import { candidateIdOf } from '../graph/select';
import type { CandidateInput, ObjectiveKey, RelationGraph, SelectionResult } from '../graph/types';
import type { AppearanceInput } from './appearance';
import {
  assessVisualComposition, spatialEvidenceOf, VisualCompositionCache, type CacheCounters, type SpatialEvidence, type VisualPreferences,
} from './assessment';
import type { VisualDimension } from './knowledge';

/** The objective head fields that must be equal for a candidate to share the winner's safety, mandatory, functional and intent tiers. */
const HEAD_FIELDS = ['invalid', 'newHardIssues', 'restrictionBreaches', 'requestUnmet', 'missingRequired', 'floorCells', 'floorSubjects', 'regressions',
  'floorExcessQ', 'missingOptional', 'missingOptionalWeightQ', 'intentPreferenceQ'] as const satisfies readonly (keyof ObjectiveKey)[];
const headEqual = (a: ObjectiveKey, b: ObjectiveKey) => HEAD_FIELDS.every((f) => (a[f] ?? 0) === (b[f] ?? 0));
const safe = (k: ObjectiveKey) => k.invalid === 0 && k.newHardIssues === 0 && k.restrictionBreaches === 0;
/** Dimensions B may rank on. Weight, proportion and appearance are observation-only. */
export const RANKED_DIMENSIONS: readonly VisualDimension[] = Object.freeze(['alignment', 'cohesion', 'negativeSpace', 'focal', 'balance', 'rhythm']);

export type ComparisonOutcome = 'a_retained' | 'reordered' | 'alternatives' | 'tie';
export type ComparisonReason = 'baseline_decision' | 'not_acceptable' | 'single_candidate' | 'band_too_small' | 'unresolved_graph' | 'visual_evidence_unavailable'
  | 'inconsistent_input' | 'winner_not_in_band' | 'visual_agrees' | 'visual_prefers_other' | 'dimensions_disagree' | 'incomparable_dimension' | 'visual_tie';
export interface ComparisonOptions {
  /** Maximum finalists given the Stage 2 raster analysis. Default 3. */
  readonly finalists?: number;
  readonly appearance?: AppearanceInput;
  readonly preferences?: VisualPreferences;
  readonly cache?: VisualCompositionCache;
}
export interface CandidateProfile {
  readonly id: string;
  readonly divergent: Readonly<Partial<Record<VisualDimension, number>>>;
  readonly unavailable: readonly VisualDimension[];
  readonly spatial?: SpatialEvidence;
}
export interface ComparisonExclusion { readonly id: string; readonly reason: 'not_in_pool' | 'unsafe' | 'head_differs' | 'baseline' | 'status_differs' | 'unreachable_opening' | 'unplaced_differs' }
export interface VisualComparisonResult {
  readonly outcome: ComparisonOutcome;
  readonly reason: ComparisonReason;
  /** Arm A's winner id. */
  readonly armAId: string;
  /** Always a member of the near-tie set. Equals `armAId` unless outcome is 'reordered'. Not a forced pick when outcome is 'alternatives' or 'tie'. */
  readonly selectedId: string;
  /** Near-tie members retained as equally defensible (empty for a_retained and reordered). */
  readonly alternatives: readonly string[];
  readonly band: readonly string[];
  readonly excluded: readonly ComparisonExclusion[];
  readonly profiles: readonly CandidateProfile[];
  /** Ranked dimensions that were not compared because the band members did not measure the same things. */
  readonly incomparable: readonly VisualDimension[];
  readonly counters: CacheCounters;
}

const lex = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const unplacedKey = (rows: readonly { itemId: string | null; reason: string }[]) => JSON.stringify(rows.map((u) => [u.itemId, u.reason]).sort((a, b) => lex(String(a), String(b))));

export interface ComparisonInput<P> {
  readonly selection: Pick<SelectionResult<P>, 'winner' | 'ranked' | 'decidedBy' | 'rationale' | 'acceptable'>;
  /** The pool given to the selector (scenes of non-winners are not part of the selection result). */
  readonly pool: readonly CandidateInput<P>[];
  readonly room: RoomDocument;
  readonly products: ReadonlyMap<string, ProductDims>;
  readonly graph: RelationGraph;
}

/**
 * Offline arm B. Pure: it never changes a scene or calls the selector. It only re-orders inside the selector's own near-tie set after
 * re-checking head equality, and falls back to arm A whenever visual evidence is missing or the selector decided by baseline preservation.
 */
export function compareCandidatesVisual<P>(input: ComparisonInput<P>, options: ComparisonOptions = {}): VisualComparisonResult {
  const cache = options.cache ?? new VisualCompositionCache();
  const k = Math.max(0, Math.floor(options.finalists ?? 3));
  const { selection } = input;
  const armAId = selection.winner.id;
  const base = { armAId, selectedId: armAId, alternatives: [] as string[], band: [] as string[], excluded: [] as ComparisonExclusion[], profiles: [] as CandidateProfile[], incomparable: [] as VisualDimension[] };
  const done = (outcome: ComparisonOutcome, reason: ComparisonReason, extra: Partial<VisualComparisonResult> = {}): VisualComparisonResult =>
    ({ outcome, reason, ...base, ...extra, counters: { ...cache.counters } });

  if (selection.decidedBy === 'baselineNearTie' || selection.rationale.some((r) => r === 'NEAR_TIE_BASELINE' || r === 'NO_ACCEPTABLE_BASELINE')
    || selection.winner.isBaseline) return done('a_retained', 'baseline_decision');
  if (!selection.acceptable) return done('a_retained', 'not_acceptable');
  if (selection.rationale.includes('ONLY_CANDIDATE') || selection.ranked.length < 2) return done('a_retained', 'single_candidate');
  if (input.graph.unresolved.length > 0) return done('a_retained', 'unresolved_graph');

  const byId = new Map(input.pool.map((c) => [candidateIdOf(c.scene), c]));
  // The selector's ids, the pool and the winner must describe the same candidates; otherwise nothing here can be trusted.
  const consistent = candidateIdOf(selection.winner.scene) === armAId && byId.has(armAId)
    && input.pool.every((c) => c.id === '' || c.id === candidateIdOf(c.scene)) && selection.ranked.every((r) => byId.has(r.id));
  if (!consistent) return done('a_retained', 'inconsistent_input');
  const winnerKey = selection.winner.objective.key;
  const excluded: ComparisonExclusion[] = [];
  const band: CandidateInput<P>[] = [];
  for (const r of [...selection.ranked].filter((x) => x.inNearTie).sort((a, b) => lex(a.id, b.id))) {
    const c = byId.get(r.id);
    const key = r.objective.key;
    const why: ComparisonExclusion['reason'] | undefined = !c ? 'not_in_pool' : !safe(key) ? 'unsafe' : !headEqual(key, winnerKey) ? 'head_differs'
      : c.isBaseline && r.id !== armAId ? 'baseline' : c.status !== selection.winner.status ? 'status_differs'
      : c.geometric.unreachableOpeningIds.length > 0 ? 'unreachable_opening' : unplacedKey(c.unplaced) !== unplacedKey(selection.winner.unplaced) ? 'unplaced_differs' : undefined;
    if (why) excluded.push({ id: r.id, reason: why }); else band.push(c!);
  }
  const bandIds = band.map((c) => candidateIdOf(c.scene));
  if (!bandIds.includes(armAId)) return done('a_retained', 'winner_not_in_band', { excluded, band: bandIds });
  if (band.length < 2) return done('a_retained', 'band_too_small', { excluded, band: bandIds });

  const prefs = options.preferences, appearance = options.appearance;
  const ctxOf = (c: CandidateInput<P>) => ({ room: input.room, scene: c.scene, products: input.products, graph: input.graph,
    ...(appearance ? { appearance } : {}), ...(prefs ? { preferences: prefs } : {}) });
  type Profile = { divergent: Partial<Record<VisualDimension, number>>; unavailable: VisualDimension[]; evidence: boolean; spatial?: SpatialEvidence };
  const profiles = new Map<string, Profile>();
  const signatures = new Map<string, Map<VisualDimension, string>>();
  for (const c of band) {
    const report = assessVisualComposition(ctxOf(c), cache);
    const divergent: Partial<Record<VisualDimension, number>> = {};
    const measured = new Map<VisualDimension, string[]>();
    for (const o of report.observations) {
      if (!RANKED_DIMENSIONS.includes(o.dimension)) continue;
      // Taste-like rules are ranked only with a stated intent: bedside role pattern or a caller preference.
      if ((o.dimension === 'balance' || o.dimension === 'rhythm') && !o.preference) continue;
      if (o.status !== 'divergent' && o.status !== 'consistent' && o.status !== 'observed') continue;
      if (o.dimension === 'balance' && o.preference?.intent === 'asymmetric') continue;
      measured.set(o.dimension, [...(measured.get(o.dimension) ?? []), `${o.id}|${o.scope.groupIds.join(',')}|${o.itemIds.join(',')}`]);
      divergent[o.dimension] = (divergent[o.dimension] ?? 0) + (o.status === 'divergent' ? 1 : 0);
    }
    const id = candidateIdOf(c.scene);
    signatures.set(id, new Map([...measured].map(([d, rows]) => [d, rows.sort().join(';')])));
    profiles.set(id, { divergent, unavailable: RANKED_DIMENSIONS.filter((d) => !measured.has(d)), evidence: measured.size > 0 });
  }
  // A dimension is compared only when every member measured exactly the same rules and scopes; otherwise absence would read as "no divergence".
  const comparable = RANKED_DIMENSIONS.filter((d) => new Set(bandIds.map((id) => signatures.get(id)!.get(d) ?? '')).size === 1 && (signatures.get(bandIds[0]!)!.get(d) ?? '') !== '');
  const incomparable = RANKED_DIMENSIONS.filter((d) => !comparable.includes(d) && bandIds.some((id) => signatures.get(id)!.has(d)));
  const view = (): CandidateProfile[] => bandIds.map((id) => { const p = profiles.get(id)!;
    return { id, divergent: p.divergent, unavailable: p.unavailable, ...(p.spatial ? { spatial: p.spatial } : {}) }; });
  if (!comparable.length) return done('a_retained', 'visual_evidence_unavailable', { excluded, band: bandIds, profiles: view(), incomparable });

  let useSpatial = false;
  const vec = (id: string): number[] => { const p = profiles.get(id)!; return [...comparable.map((d) => p.divergent[d] ?? 0), useSpatial ? (p.spatial?.spatialViolations ?? 0) : 0]; };
  const dominates = (a: number[], b: number[]) => a.every((v, i) => v <= b[i]!) && a.some((v, i) => v < b[i]!);
  const front = (ids: readonly string[]) => ids.filter((id) => !ids.some((o) => o !== id && dominates(vec(o), vec(id))));

  let finalists = front(bandIds);
  // Stage 2 only when the cheap measures leave more than one finalist, and only for at most K of them (A's winner first, then by id).
  if (finalists.length > 1) {
    const order = [...finalists].sort((a, b) => (a === armAId ? -1 : b === armAId ? 1 : lex(a, b)));
    for (const id of order.slice(0, k)) profiles.get(id)!.spatial = spatialEvidenceOf(ctxOf(byId.get(id)!), cache);
    // A finalist without Stage 2 cannot be compared on it, so the extra dimension is used only when every finalist was analysed.
    if (order.length <= k) { useSpatial = true; finalists = front(finalists); }
  }
  const common = { excluded, band: bandIds, profiles: view(), incomparable };
  if (finalists.length === 1) {
    const only = finalists[0]!;
    if (only !== armAId && incomparable.length) return done('alternatives', 'incomparable_dimension', { ...common, alternatives: [armAId, only].sort(lex) });
    return only === armAId ? done('a_retained', 'visual_agrees', common) : done('reordered', 'visual_prefers_other', { ...common, selectedId: only });
  }
  const identical = finalists.every((id) => vec(id).join() === vec(finalists[0]!).join());
  return done(identical ? 'tie' : 'alternatives', identical ? 'visual_tie' : 'dimensions_disagree', { ...common, alternatives: [...finalists].sort(lex) });
}
