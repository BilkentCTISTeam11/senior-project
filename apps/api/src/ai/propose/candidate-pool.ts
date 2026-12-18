import { primeIntentSafety } from './intent-safety';
import { negatedMoveBrief } from './targeted-move';
import { AiProposalFailedException } from './propose.errors';
/**
 * AI-33 Phase 3 (design phase3/design.md sections 5, 6.1, 6.2, 6.4, 6.5), owned by agent C: the per-proposal candidate pool that feeds the
 * engine's `selectLayout`. Pipeline wiring (P2-P13) lives in pipeline.ts.
 *
 * Flag `AI_GLOBAL_LAYOUT_SCORE` = off (default) | shadow | experimental (strict zod enum, like `AI_RELATION_GRAPH`).
 *   off           no pool is constructed: zero cost, byte-identical behaviour.
 *   shadow        ranks and traces only; needs a proposal observer, otherwise behaves as off. Never changes the response.
 *   experimental  replaces the legacy winner with the selector's winner, with or without an observer (only the trace needs one).
 *                 DEV / BENCH ONLY (orchestrator resolution of O1): the env schema rejects it at boot when NODE_ENV=production.
 * Legacy selection code is untouched and remains the rollback. The pool never throws into the pipeline: any failure becomes a
 * `LayoutScoreFailure` trace and the legacy winner is kept.
 *
 * Observer independence: nothing here reads an observer. `decide` always selects the same way; the capture-safe trace is only BUILT when
 * `trace()` is called (the pipeline calls it only with an observer), so an observer can never change a decision.
 *
 * Pool sources in Phase 3 are route-level complete solves only; solver-internal variants (`arrangeAndSolveCore` first / repair / neutral /
 * retarget, solve.ts retry layers) are Phase 4.
 *
 * Graph mismatch (review fix): candidates are solved under DIFFERENT relations (each entry's `solved.relations` is the relation set its kept
 * solve used), but the selection runs on one reference graph. Every candidate whose own relations build a graph of another hash is also
 * evaluated for a separately identified diagnostic hypothesis. Only the reference graph decides; graphs are cached by relation
 * key and deduped by hash, so the cost is bounded by the distinct relation sets of the pool (<= maxEager + maxLazySolves).
 *
 * Lazy solves (review fix): a lazy solve never makes a paid model call. The pipeline runs it with the layout-repair stage disabled and with
 * the relations stage only REPLAYED from an eager solve of the same route with the same aliases (when none matches, the lazy solve is
 * dropped). Each such event is reported through `LazySolveContext.note` and traced in `lazy.noPaid`.
 */
import {
  buildRelationGraph, candidateIdOf, DESIGN_STANDARDS, intentOutcomeOf, DEFAULT_GRAPH_OPTIONS, layoutUnreachableOpenings, OBJECTIVE_CONFIG, previousAnchorsOf,
  previousSurfaceBindingsOf, selectLayout, validateScene,
  templateById, type OptimizationRequest, type OptimizationResult, type SearchStats, type CandidateInput, type CompletenessSpec, type GraphEntity, type LayoutQualityReport, type LayoutRelation, type LayoutRelations, type LayoutResult,
  type ObjectiveBreakdown, type ObjectiveContext, type ObjectiveKey, type ObjectiveLevel, type ObjectiveTerm, type PreservationPolicy, type ProductDims,
  type IntentOutcome, type QualityContext, type RelationGraph, type SelectionResult, type SelectionResultWithGraphs,
} from '@keyif/scene-engine';
import type { PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { qualityModeOf, type ArrangeIntent } from './arrange-intent';
import type { PreUnplaced, SolvedArrangement } from './pipeline';
import type { StageRunner } from './stage-runner';

/** Runtime mode of the global layout score; `off` means no pool is constructed. */
export type GlobalLayoutScoreMode = 'off' | 'shadow' | 'experimental';

/**
 * Reads `AI_GLOBAL_LAYOUT_SCORE` from a (schema-validated) env: exactly `shadow` or `experimental` (trimmed, case-insensitive), anything
 * else is `off` (as `relationGraphMode`). The production rejection of `experimental` lives in the env schema, not here.
 */
export function globalLayoutScoreMode(env: NodeJS.ProcessEnv = process.env): GlobalLayoutScoreMode {
  const v = (env.AI_GLOBAL_LAYOUT_SCORE ?? '').trim().toLowerCase();
  return v === 'shadow' || v === 'experimental' ? v : 'off';
}

export function hierarchicalLayoutMode(env: NodeJS.ProcessEnv = process.env): GlobalLayoutScoreMode {
  const mode = env.AI_HIERARCHICAL_LAYOUT?.trim().toLowerCase();
  return mode === 'experimental' || mode === 'shadow' ? mode : 'off';
}

interface SearchDiagnostic {
  mode: GlobalLayoutScoreMode;
  seedId: string;
  winnerId?: string;
  appliedId?: string;
  outcome: 'evaluated' | 'deadline' | 'worker-unavailable';
  stats?: SearchStats;
}

/** The route that produced a pool entry. */
export type CandidateRoute =
  | 'hierarchical'
  | 'single' | 'mixed' | 'joint' | 'full-room' | 'kitchen' | 'place' | 'bedroom' | 'plain' | 'ghost' | 'legacy' | 'baseline';

/**
 * Origin kinds in priority order (lower index = preferred when two entries share a pose, and for the eager-bound replacement and lazy
 * order). An origin string is `${route}:${kind}[:${rank}]`, e.g. 'single:today', 'single:gen:2', 'single:input:0', 'mixed:round:1',
 * 'mixed:guard', 'joint:<split>:<rank>', 'full-room:gen:1', 'full-room:relaxed:1', 'kitchen:pair:2', 'place:gen:1', 'bedroom:today',
 * 'bedroom:input', 'ghost', 'plain', 'baseline', 'legacy'.
 */
export const ORIGIN_RANK: readonly string[] = Object.freeze([
  'baseline', 'legacy', 'today', 'plain', 'ghost', 'input', 'gen', 'round', 'guard', 'joint', 'relaxed', 'pair',
]);

/** One complete solve offered to the pool by a route. */
export interface PoolEntry {
  /** `${route}:${kind}[:${rank}]` (see ORIGIN_RANK). */
  origin: string;
  route: CandidateRoute;
  /** Generator / attempt rank when the origin has one. */
  rank?: number;
  solved: SolvedArrangement;
  /** This candidate's pre-solve unplaced list (replaces the pipeline's `preSolveUnplaced` tail when it wins in experimental). */
  pre: readonly PreUnplaced[];
  committedIds?: readonly string[];
  /** What the route would have returned had it committed this candidate (record + notes). Default: design 6.4. */
  materialise?: () => SolvedArrangement;
  /** The legacy route's verdict on this candidate, e.g. 'committed', 'rejected:QUALITY_FLOOR', 'rejected:DINING_COST_NOT_LOWER'. */
  legacyVerdict?: string;
}

/** What `CandidatePool.decide` returns. Shadow: `selected` is always the legacy winner and `changed` is false for the caller. */
export interface PoolDecision {
  selected: SolvedArrangement;
  pre: readonly PreUnplaced[];
  /** The selector's winner differs from the legacy winner (experimental assigns it; shadow only traces it). */
  changed: boolean;
  /** Absent when scoring failed (the legacy winner is then kept). */
  result?: SelectionResult<PoolEntry>;
  /** The legacy winner's pose id and route origin (its first non-'legacy' origin, else 'legacy'); absent when scoring failed. */
  legacy?: { id: string; origin: string };
}

/**
 * Capture-safe trace of one selection (design 5.1), on the 'hard-check' event as `layoutScore`. Ids, slugs, codes and numbers only;
 * `captureSafe(trace)` equals `trace`. Caps: candidates 16, terms 8 per candidate, rejected 16, unresolved 20. Times in milliseconds.
 */
export interface LayoutScoreTrace {
  v: 1;
  mode: 'shadow' | 'experimental';
  hierarchical?: SearchDiagnostic;
  graphHash: string;
  /** Origin whose relations built the graph. */
  graphFrom: string;
  policy: { scopeMode: string; baseline: string; requireChange: boolean; locked: number; scope: number };
  ms: { graph: number; prepare: number; evaluate: number; select: number; lazySolves: number; total: number };
  candidates: {
    id: string; origins: string[]; legacy?: true; baseline?: true; status: string;
    key: ObjectiveKey; legacyKey: [number, number, number, number]; presentation: number; coverage: { outcome: string; measuredTerms: number; unsupportedIds: string[]; unresolvedAssignments: number; provenInfeasible: string[]; notFound: string[] };
    /** [placed, total]. */
    required: [number, number];
    optional: [number, number];
    targetStatus?: ObjectiveBreakdown['completeness']['targetStatus'];
    requestUnmet?: ObjectiveBreakdown['completeness']['requestUnmet'];
    unsupportedPredicates?: string[];
    /** Capped 10 each. */
    floorCells: string[];
    regressions: string[];
    /** [groupKey, family, agg, floorAgg], capped 24. */
    families: [string, string, number, number][];
    /** Worst first, capped traceTerms (8). */
    top: {
      edge: string; t: string; tier: string; ids: string[]; measured: number | null; limit: number | [number, number] | null;
      unit: string; magnitude: number; s: number; demoted?: string; status?: string;
    }[];
  }[];
  /** Entries not COMPLETE / PARTIAL; never evaluated (capped 16). */
  rejected: { origin: string; status: string; reason?: string }[];
  /** Origins dropped by the eager bound (a better-ranked origin replaced them; capped 16). Absent when none. */
  evicted?: string[];
  legacyWinner: string;
  winner: string;
  /** winner != legacyWinner. */
  changed: boolean;
  decidedBy: ObjectiveLevel;
  rationale: string[];
  acceptable: boolean;
  /** Capped 20. */
  unresolved: { kind: string; t?: string; ids: string[]; measured?: number; unit?: string }[];
  vsBaseline?: { winner: 'a' | 'b' | 'tie'; decidedBy: string; regressed: string[] };
  /**
   * skipped PAID_CALL: every lazy solve that ran was dropped because it would have needed a paid relations call. `noPaid` lists the lazy
   * origins that ran without the paid repair (`repairSkipped`) or were dropped for an uncached relations call (`relationsUncached`).
   */
  lazy: {
    pending: number; run: number; skipped?: 'BUDGET' | 'SHADOW' | 'ACCEPTABLE' | 'PAID_CALL';
    noPaid?: { repairSkipped: string[]; relationsUncached: string[] };
  };
  /**
   * Candidates whose own relations build a graph of another hash than `graphHash` (capped 16): `worse` indicates which evaluation found more problems under its assignment. Absent when none.
   */
  graphMismatch?: { id: string; ref: string; own: string; worse: 'reference' | 'own' | 'equal' }[];
  truncated?: true;
}

/**
 * The trace when scoring failed at some stage (the legacy winner is kept). `reason` (optional) names a non-exception skip:
 * LEGACY_UNSOLVABLE = the legacy winner is not COMPLETE / PARTIAL, so there is nothing to compare against and nothing is replaced.
 */
export interface LayoutScoreFailure {
  v: 1; mode: string; error: 'SCORE_FAILED'; stage: 'graph' | 'evaluate' | 'select' | 'trace'; reason?: 'LEGACY_UNSOLVABLE';
}

/** The placement request facts `preservationPolicyOf` reads besides the intent. */
export interface PreservationInput { arrangeVariant?: 'different'; moveItemIds?: readonly string[]; brief?: string }

/**
 * The preservation policy of a proposal (design 2.3): scopeMode = qualityModeOf(intent); baseline 'candidate' (rearrange, full, place) or
 * 'fallbackOnly' (targeted); requireChange = targeted || arrangeVariant === 'different'; preserveSatisfiedEdges = !requireChange.
 */
export function preservationPolicyOf(intent: ArrangeIntent, input: PreservationInput): PreservationPolicy {
  const targeted = intent.mode === 'targeted';
  // S1.2.1 contract: `safety` is the per-request live holder of the brief's prohibitions (hard L2 restrictions in the objective) and,
  // once the relations stage knows the model's answer, of a `recovery` that makes every target noMove. Same object the response reads.
  const safety = targeted && input.brief !== undefined ? primeIntentSafety(input, input.brief) : undefined;
  const requireChange = targeted || input.arrangeVariant === 'different';
  return {
    locked: new Set(intent.lockedIds),
    // S1.2: a negated brief ("yaklaştırma", "not closer") must not receive the implicit proximity to the reference.
    ...(targeted ? { targeted: { ids: new Set(input.moveItemIds ?? intent.scopeIds), ...(intent.referenceId ? { referenceId: intent.referenceId } : {}),
      ...(input.brief !== undefined && negatedMoveBrief(input.brief) ? { implicitNear: false } : {}), ...(safety ? { safety } : {}) } } : {}),
    preserveSatisfiedEdges: !requireChange,
    scopeMode: qualityModeOf(intent),
    scope: new Set(intent.scopeIds),
    baseline: targeted ? 'fallbackOnly' : 'candidate',
    requireChange,
  };
}

/** The instance facts `completenessOf` reads (a structural subset of the pipeline's `Instance`). */
export interface CompletenessInstance { requestId: string; moved?: unknown; keep: boolean; userPinned: boolean; priority: number }

/** required = {requestId : moved || keep || userPinned}; optional = every other requestId -> max(1, priority). */
export function completenessOf(instances: readonly CompletenessInstance[]): CompletenessSpec {
  const required = new Set<string>();
  const optional = new Map<string, number>();
  for (const i of instances) {
    if (i.moved || i.keep || i.userPinned) required.add(i.requestId);
    else optional.set(i.requestId, Math.max(1, Number.isFinite(i.priority) ? i.priority : 1));
  }
  for (const id of required) optional.delete(id); // a request id listed twice is required once
  return { required, optional };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// internals
// ---------------------------------------------------------------------------------------------------------------------------------

/** Pool bounds when the objective config cannot be read (design 3.1 defaults). */
const POOL_DEFAULTS: Readonly<{ maxEager: number; maxLazySolves: number; traceCandidates: number; traceTerms: number }> =
  Object.freeze({ maxEager: 16, maxLazySolves: 3, traceCandidates: 16, traceTerms: 8 });
const TRACE_CAPS = { rejected: 16, unresolved: 20, floorCells: 10, regressions: 10, families: 24, evicted: 16, graphMismatch: 16 } as const;
const BASELINE_WALKWAY_M = 0.6;

const now = () => globalThis.performance?.now?.() ?? Date.now();
const r2 = (ms: number) => Math.round(ms * 100) / 100;
const r4 = (v: number) => (Number.isFinite(v) ? Math.round(v * 1e4) / 1e4 : v);
const solvable = (r: LayoutResult | undefined) => !!r && (r.status === 'COMPLETE' || r.status === 'PARTIAL');
const relationItems = (relations: unknown): readonly LayoutRelation[] => {
  const items = (relations as { items?: unknown } | null | undefined)?.items;
  return Array.isArray(items) ? (items as LayoutRelation[]) : [];
};
const poolBounds = (): typeof POOL_DEFAULTS => {
  try {
    const p = OBJECTIVE_CONFIG.pool;
    return p && Number.isFinite(p.maxEager) ? p : POOL_DEFAULTS;
  } catch {
    return POOL_DEFAULTS;
  }
};

/** Index of an origin's kind in ORIGIN_RANK (unknown kinds sort last). 'joint:<split>:<rank>' is kind 'joint'. */
export function originKindIndex(origin: string): number {
  const parts = origin.split(':');
  for (const p of [...parts.slice(1), parts[0]!]) {
    const i = ORIGIN_RANK.indexOf(p);
    if (i >= 0) return i;
  }
  return ORIGIN_RANK.length;
}
const trailingRank = (origin: string): number => {
  const last = origin.split(':').pop() ?? '';
  return /^\d+$/.test(last) ? Number(last) : 0;
};
/** Total, deterministic origin order: kind (ORIGIN_RANK), then rank, then the origin string. */
export function compareOrigins(a: string, b: string, rankA = trailingRank(a), rankB = trailingRank(b)): number {
  return originKindIndex(a) - originKindIndex(b) || rankA - rankB || (a < b ? -1 : a > b ? 1 : 0);
}
const compareEntries = (a: PoolEntry, b: PoolEntry) => compareOrigins(a.origin, b.origin, a.rank ?? trailingRank(a.origin), b.rank ?? trailingRank(b.origin));

/** One distinct pose of the pool: every entry that produced it (best-ranked first = the payload). */
interface PoolRecord { id: string; entries: PoolEntry[]; isLegacy: boolean; isBaseline: boolean }
/** Why a lazy solve ran without a paid stage (see the module doc). */
export type LazyNote = 'REPAIR_DISABLED' | 'RELATIONS_UNCACHED';
/** Passed to a lazy thunk: `note` records that the solve skipped a paid stage (repair) or was dropped for it (relations not cached). */
export interface LazySolveContext { note(reason: LazyNote): void }
interface LazyEntry { origin: string; route: CandidateRoute; rank: number; thunk: (ctx: LazySolveContext) => Promise<PoolEntry | undefined> }

interface Decided {
  sel: SelectionResultWithGraphs<PoolEntry>;
  graph: RelationGraph;
  ctx: ObjectiveContext;
  graphFrom: string;
  legacyId: string;
  changed: boolean;
  lazy: LayoutScoreTrace['lazy'];
  lazyWon: boolean;
  ms: { graph: number; lazySolves: number; total: number };
}

/** The default materialiser (design 6.4): the entry's solve with the legacy seating record and a `GLOBAL_SCORE:<origin>` note. */
export function defaultMaterialise(entry: PoolEntry, legacy: SolvedArrangement, seatingIntent?: 'tv' | 'conversation'): SolvedArrangement {
  const base = legacy.seating ?? { flag: true as const, requested: seatingIntent ?? 'auto', intent: seatingIntent ?? 'tv', reasons: [] };
  const { committedIds: _c, ...solved } = entry.solved;
  return {
    ...solved,
    ...(entry.committedIds ? { committedIds: [...entry.committedIds] } : {}),
    seating: { ...base, outcome: legacy.seating?.outcome ?? 'FALLBACK', notes: [...(legacy.seating?.notes ?? []), `GLOBAL_SCORE:${entry.origin}`] },
  };
}

/**
 * Collects complete candidates of ONE proposal and decides between them with the engine selector. Hangs off `QualityRun.pool`; the graph
 * is built once inside `decide` with `DEFAULT_GRAPH_OPTIONS` (O6) from the reference entry's relations (first of today / plain / ghost /
 * legacy). Deterministic: dedupe by pose hash, bounded by `OBJECTIVE_CONFIG.pool.maxEager`.
 */
export class CandidatePool {
  readonly mode: 'shadow' | 'experimental';
  private readonly records = new Map<string, PoolRecord>();
  /** Every origin offered (eager, deduped or not) with its relations: for the reference graph and "rank already solved". */
  private readonly offered = new Map<string, unknown>();
  /** Graphs by relation key (stable JSON of the relation items) and by hash: one build per distinct relation set. */
  private readonly graphsByRelations = new Map<string, RelationGraph>();
  private readonly graphsByHash = new Map<string, RelationGraph>();
  /** Every origin offered at all (rejected ones included): a lazy rank already tried is never solved again. */
  private readonly seen = new Set<string>();
  private readonly rejectedList: LayoutScoreTrace['rejected'] = [];
  private readonly evictedList: string[] = [];
  private readonly lazyList: LazyEntry[] = [];
  private broken?: LayoutScoreFailure['stage'];
  private decided?: Decided;
  private failure?: LayoutScoreFailure;
  private readonly bounds = poolBounds();
  private searchDiagnostic?: SearchDiagnostic;

  constructor(
    private readonly intent: ArrangeIntent,
    private readonly room: RoomDocument,
    private readonly products: ReadonlyMap<string, ProductDims>,
    private readonly entities: readonly GraphEntity[],
    private readonly completeness: CompletenessSpec,
    private readonly policy: PreservationPolicy,
    mode: 'shadow' | 'experimental',
    private readonly seatingIntent?: 'tv' | 'conversation',
    private readonly hierarchy: GlobalLayoutScoreMode = 'off',
    private readonly inventory: readonly PlacedItem[] = [],
  ) {
    this.mode = mode;
  }

  /**
   * Never throws. Ignores INVALID_INPUT / BASELINE_BLOCKED (recorded in `rejected`); dedupes by pose hash; bounded by maxEager (when full,
   * a new entry replaces the worst-ranked origin only if its ORIGIN_RANK is better; deterministic).
   */
  add(e: PoolEntry): void {
    try {
      this.addInternal(e, false, false);
    } catch {
      this.broken ??= 'evaluate'; // a measurement never fails a proposal; decide() then keeps the legacy winner
    }
  }

  private addInternal(e: PoolEntry, isLegacy: boolean, isBaseline: boolean): string | undefined {
    const result = e.solved?.result;
    this.seen.add(e.origin);
    if (!solvable(result)) {
      if (this.rejectedList.length < TRACE_CAPS.rejected + 1) {
        this.rejectedList.push({ origin: e.origin, status: String(result?.status ?? 'MISSING'), ...(e.legacyVerdict ? { reason: e.legacyVerdict } : {}) });
      }
      return undefined;
    }
    if (!this.offered.has(e.origin)) this.offered.set(e.origin, e.solved.relations);
    const id = candidateIdOf(result!.scene);
    const known = this.records.get(id);
    if (known) {
      if (!known.entries.some((x) => x.origin === e.origin)) {
        known.entries.push(e);
        known.entries.sort(compareEntries);
      }
      known.isLegacy ||= isLegacy;
      known.isBaseline ||= isBaseline;
      return id;
    }
    if (this.records.size >= this.bounds.maxEager && !isLegacy && !isBaseline && e.route !== 'hierarchical') {
      const worst = [...this.records.values()].filter((r) => !r.isLegacy && !r.isBaseline).sort((a, b) => compareEntries(b.entries[0]!, a.entries[0]!))[0];
      if (!worst || compareEntries(e, worst.entries[0]!) >= 0) {
        this.evictedList.push(e.origin);
        return undefined;
      }
      this.records.delete(worst.id);
      this.evictedList.push(...worst.entries.map((x) => x.origin));
    }
    this.records.set(id, { id, entries: [e], isLegacy, isBaseline });
    return id;
  }

  /** Experimental only: a not-yet-solved candidate (untried generator rank). Priority = ORIGIN_RANK then rank. Ranks already solved are skipped. */
  addLazy(origin: string, route: CandidateRoute, rank: number, thunk: (ctx: LazySolveContext) => Promise<PoolEntry | undefined>): void {
    try {
      if (this.lazyList.some((l) => l.origin === origin)) return;
      this.lazyList.push({ origin, route, rank, thunk });
    } catch { /* never throws */ }
  }

  /** The baseline as a candidate (design 6.2): the input scene with its own hard check, committing the in-scope ids it holds. */
  baselineEntry(legacy: SolvedArrangement, legacyPre: readonly PreUnplaced[]): PoolEntry {
    const baseline = this.intent.baseline;
    const validation = validateScene(this.room, baseline, this.products as Map<string, ProductDims>, {
      previousAnchors: previousAnchorsOf(baseline), previousSurfaceBindings: previousSurfaceBindingsOf(baseline), walkwayWidth: BASELINE_WALKWAY_M,
    });
    const unreachableOpeningIds = layoutUnreachableOpenings({ room: this.room, products: this.products as Map<string, ProductDims> }, baseline);
    const present = new Set(baseline.items.map((i) => i.id));
    const scope = this.policy.scope;
    const preIds = new Set(legacyPre.map((p) => p.itemId).filter((id): id is string => !!id));
    // In-scope requests the baseline does not hold (new items): keep the legacy solve's reason when it had one, and record any
    // remaining missing in-scope items as NO_FIT so winning with baseline never ships UNPLACED slots with an empty `unplaced[]`.
    const legacyUnplaced = legacy.result.unplaced.filter((u) => scope.has(u.itemId) && !present.has(u.itemId) && !preIds.has(u.itemId));
    const accounted = new Set(legacyUnplaced.map((u) => u.itemId));
    const baselineDropped = [...scope]
      .filter((id) => !present.has(id) && !preIds.has(id) && !accounted.has(id))
      .sort()
      .map((itemId) => ({ itemId, reason: 'NO_FIT' as const, issueCodes: [] as string[] }));
    const unplaced = [...legacyUnplaced, ...baselineDropped];
    const result: LayoutResult = {
      status: unplaced.length > 0 ? 'PARTIAL' : 'COMPLETE', scene: baseline, placed: baseline.items.filter((i) => scope.has(i.id)),
      unplaced,
      validation, unreachableOpeningIds, relationErrors: [], litFixtureItemIds: [], unlitFixtureItemIds: [], search: { cost: 0, total: 0 },
    };
    return {
      origin: 'baseline', route: 'baseline',
      solved: { result, repairSkipped: false, relationLog: { dropped: [], trimmed: [] }, tvRetargeted: [], relations: legacy.relations },
      pre: legacyPre.filter((p) => !p.itemId || !present.has(p.itemId)),
      committedIds: baseline.items.map((i) => i.id).filter((id) => scope.has(id)),
    };
  }

  private referenceOrigin(): string {
    const pref = ['today', 'plain', 'ghost', 'legacy'];
    const origins = [...this.offered.keys()].filter((o) => o !== 'baseline');
    for (const kind of pref) {
      const hit = origins.filter((o) => ORIGIN_RANK[originKindIndex(o)] === kind).sort((a, b) => compareOrigins(a, b))[0];
      if (hit) return hit;
    }
    return 'legacy';
  }

  /** The graph of a relation set, cached by its stable JSON and deduped by hash (the same hash returns the first graph object). */
  private graphOf(relations: unknown): RelationGraph {
    const key = JSON.stringify(relationItems(relations));
    const hit = this.graphsByRelations.get(key);
    if (hit) return hit;
    const built = this.buildGraph(relations);
    const graph = this.graphsByHash.get(built.hash) ?? built;
    this.graphsByHash.set(graph.hash, graph);
    this.graphsByRelations.set(key, graph);
    return graph;
  }

  /** The graphs a pooled pose was solved under (one per distinct relation set of its entries); none for the baseline (never solved). */
  private ownGraphsOf(id: string): RelationGraph[] | undefined {
    const record = this.records.get(id);
    if (!record) return undefined;
    const solvedEntries = record.entries.filter((e) => e.origin !== 'baseline');
    if (!solvedEntries.length) return undefined;
    const graphs = new Map<string, RelationGraph>();
    for (const e of solvedEntries) { const g = this.graphOf(e.solved.relations); graphs.set(g.hash, g); }
    return [...graphs.values()];
  }

  private select(graph: RelationGraph, ctx: ObjectiveContext): SelectionResultWithGraphs<PoolEntry> {
    return selectLayout(this.candidates(), graph, this.policy, ctx, { ownGraphsOf: (c) => this.ownGraphsOf(c.id) });
  }

  private buildGraph(relations: unknown): RelationGraph {
    const intent = this.intent;
    return buildRelationGraph({
      entities: this.entities, products: this.products, baseline: intent.baseline, relations: relationItems(relations),
      intent: {
        mode: intent.mode, scopeIds: intent.scopeIds, lockedIds: intent.lockedIds, ...(intent.referenceId ? { referenceId: intent.referenceId } : {}),
        ...(this.seatingIntent ? { seatingIntent: this.seatingIntent } : {}),
      },
      options: DEFAULT_GRAPH_OPTIONS,
    });
  }

  /** S1.2: the camera heading of the request (see `ObjectiveContext.viewHeadingRad`); set once by the pipeline before `decide`. */
  private viewHeadingRad?: number;
  private targetRequirements?: LayoutRelations;
  setViewHeading(rad: number | undefined): void {
    this.viewHeadingRad = rad !== undefined && Number.isFinite(rad) ? rad : undefined;
  }
  setTargetRequirements(requirements: LayoutRelations | undefined): void {
    if (requirements) this.targetRequirements = requirements;
  }

  private objectiveContext(relations: unknown): ObjectiveContext {
    const zones = (relations as Partial<LayoutRelations> | undefined)?.zones;
    return {
      ...(this.viewHeadingRad !== undefined ? { viewHeadingRad: this.viewHeadingRad } : {}),
      room: this.room, products: this.products, baseline: this.intent.baseline, completeness: this.completeness,
      ...(this.policy.scopeMode === 'targeted' ? {
        targetRelations: this.targetRequirements?.items ?? relationItems(relations), ...(Array.isArray(zones) ? { targetZones: zones } : {}),
      } : {}),
      ...(this.seatingIntent ? { seatingIntent: this.seatingIntent } : {}),
    };
  }

  private candidates(): CandidateInput<PoolEntry>[] {
    return [...this.records.values()].map((r) => {
      const payload = r.entries[0]!;
      const result = payload.solved.result;
      return {
        id: r.id,
        origins: r.entries.map((x) => x.origin),
        scene: result.scene,
        status: result.status,
        geometric: { validation: result.validation, unreachableOpeningIds: result.unreachableOpeningIds },
        unplaced: [
          ...result.unplaced.map((u) => ({ itemId: u.itemId, reason: u.reason })),
          ...payload.pre.map((p) => ({ itemId: p.itemId, reason: p.reason, ...(p.fit ? { fit: p.fit.code } : {}) })),
        ],
        ...(r.isBaseline ? { isBaseline: true as const } : {}),
        ...(r.isLegacy ? { isLegacyWinner: true as const } : {}),
        payload,
      };
    });
  }

  /**
   * The `arrangeAndSolve` wrapper's call: adds the legacy winner and the baseline (unless policy.baseline is 'none'), builds the graph
   * once, selects, expands lazily (experimental, while not acceptable, at most maxLazySolves, while `runner` has `reserveMs` left), and
   * returns the decision. Never throws (failure => legacy winner kept, `LayoutScoreFailure` trace).
   */
  async decide(legacy: SolvedArrangement, legacyPre: readonly PreUnplaced[], runner: StageRunner, reserveMs: number, optimize?: (request: OptimizationRequest) => Promise<OptimizationResult>): Promise<PoolDecision> {
    const keep: PoolDecision = { selected: legacy, pre: legacyPre, changed: false };
    const fail = (stage: LayoutScoreFailure['stage'], reason?: LayoutScoreFailure['reason']): PoolDecision => {
      this.failure = { v: 1, mode: this.mode, error: 'SCORE_FAILED', stage, ...(reason ? { reason } : {}) };
      return keep;
    };
    if (this.decided || this.failure) return fail('select'); // one decision per proposal
    const t0 = now();
    let stage: LayoutScoreFailure['stage'] = 'evaluate';
    try {
      if (this.broken) return fail(this.broken);
      if (!solvable(legacy.result)) return fail('select', 'LEGACY_UNSOLVABLE');
      const legacyId = this.addInternal({ origin: 'legacy', route: 'legacy', solved: legacy, pre: legacyPre, ...(legacy.committedIds ? { committedIds: legacy.committedIds } : {}), materialise: () => legacy }, true, false);
      if (!legacyId) return fail('evaluate');
      if (this.policy.baseline !== 'none') this.addInternal(this.baselineEntry(legacy, legacyPre), false, true);

      stage = 'graph';
      const graphFrom = this.referenceOrigin();
      const tg = now();
      const relations = this.offered.get(graphFrom) ?? legacy.relations;
      const graph = this.graphOf(relations);
      const graphMs = now() - tg;

      stage = 'select';
      const ctx = this.objectiveContext(relations);
      let sel = this.select(graph, ctx);

      // Lazy expansion (design 6.5): experimental only, deterministic order, bounded by count and by the time left.
      const pending = this.lazyList.filter((l) => !this.seen.has(l.origin))
        .sort((a, b) => compareOrigins(a.origin, b.origin, a.rank, b.rank));
      const lazy: LayoutScoreTrace['lazy'] = { pending: pending.length, run: 0 };
      const lazyOrigins = new Set<string>();
      const noPaid = { repairSkipped: [] as string[], relationsUncached: [] as string[] };
      let lazyMs = 0;
      if (pending.length) {
        if (this.mode !== 'experimental') lazy.skipped = 'SHADOW';
        else if (sel.acceptable) lazy.skipped = 'ACCEPTABLE';
        else {
          for (const l of pending) {
            if (sel.acceptable) break;
            if (lazy.run >= this.bounds.maxLazySolves || !(runner.timeLeftMs() >= reserveMs)) { lazy.skipped = 'BUDGET'; break; }
            if (this.seen.has(l.origin)) continue;
            lazy.run++;
            const tl = now();
            let entry: PoolEntry | undefined;
            const note = (reason: LazyNote) => {
              const list = reason === 'REPAIR_DISABLED' ? noPaid.repairSkipped : noPaid.relationsUncached;
              if (!list.includes(l.origin)) list.push(l.origin);
            };
            try { entry = await l.thunk({ note }); } catch { entry = undefined; }
            lazyMs += now() - tl;
            if (!entry) continue;
            const id = this.addInternal(entry, false, false);
            if (!id) continue;
            lazyOrigins.add(entry.origin);
            sel = this.select(graph, ctx);
          }
          if (!sel.acceptable && lazy.run < pending.length && !lazy.skipped) lazy.skipped = 'BUDGET';
          if (noPaid.repairSkipped.length || noPaid.relationsUncached.length) lazy.noPaid = noPaid;
          if (lazy.run > 0 && noPaid.relationsUncached.length === lazy.run && !lazy.skipped) lazy.skipped = 'PAID_CALL';
        }
      }

      if (this.hierarchy !== 'off') {
        const seed = sel.winner;
        const remaining = Math.min(2000, runner.timeLeftMs() - reserveMs);
        this.searchDiagnostic = { mode: this.hierarchy, seedId: seed.id, outcome: remaining <= 0 ? 'deadline' : 'worker-unavailable' };
        if (remaining > 0 && optimize) {
          try {
            const retryable = new Set(seed.payload.solved.result.unplaced.filter(u =>
              ['BLOCKED','WALKWAY_BLOCKED','SEARCH_LIMIT','DEPENDENCY_UNPLACED','NO_SUPPORT'].includes(u.reason)).map(u => u.itemId));
            const inventory = this.inventory.filter(i => retryable.has(i.id));
            const { objective: _score, ...seedInput } = seed;
            const output = await optimize({ seed:{ ...seedInput,payload:null }, graph, ctx, policy:this.policy, inventory, deadlineMs:Date.now()+remaining });
            for (const c of output.candidates.slice(0, 16)) {
              const entry = seed.payload;
              const placedIds = new Set(entry.solved.result.placed.map(i => i.id));
              const present = new Set(c.scene.items.map(i => i.id));
              for (const i of inventory) if (present.has(i.id)) placedIds.add(i.id);
              const preIds = new Set(entry.pre.map((p) => p.itemId).filter((id): id is string => !!id));
              const keptUnplaced = entry.solved.result.unplaced.filter(u => !present.has(u.itemId));
              const accounted = new Set(keptUnplaced.map(u => u.itemId));
              const droppedBySearch = [...this.policy.scope]
                .filter((id) => !present.has(id) && !preIds.has(id) && !accounted.has(id))
                .sort()
                .map((itemId) => ({ itemId, reason: 'NO_FIT' as const, issueCodes: [] as string[] }));
              const unplaced = [...keptUnplaced, ...droppedBySearch];
              const result = { ...entry.solved.result, status: unplaced.length > 0 && c.status === 'COMPLETE' ? 'PARTIAL' : c.status, unplaced, scene: c.scene, placed: c.scene.items.filter(i => placedIds.has(i.id)),
                validation: c.geometric.validation, unreachableOpeningIds: [...c.geometric.unreachableOpeningIds] };
              this.addInternal({ origin: c.origins[0] ?? 'hierarchical:local', route: 'hierarchical',
                solved: { ...entry.solved, result }, committedIds: entry.committedIds ?? entry.solved.committedIds, pre: entry.pre }, false, false);
            }
            const alternative = output.candidates.length ? this.select(graph, ctx) : sel;
            this.searchDiagnostic = { mode: this.hierarchy, seedId: seed.id, winnerId: alternative.winner.id, stats: output.stats, outcome: 'evaluated' };
            if (this.hierarchy === 'experimental') sel = alternative;
          } catch { /* Preserve the completed pre-search decision when the worker is unavailable. */ }
        }
      }

      const changed = sel.winner.id !== legacyId;
      const lazyWon = sel.winner.origins.some((o) => lazyOrigins.has(o));
      this.decided = { sel, graph, ctx, graphFrom, legacyId, changed, lazy, lazyWon, ms: { graph: graphMs, lazySolves: lazyMs, total: 0 } };
      const legacyInfo = { id: legacyId, origin: this.records.get(legacyId)?.entries.find((e) => e.origin !== 'legacy')?.origin ?? 'legacy' };
      if (this.mode !== 'experimental' || !changed) {
        this.decided.ms.total = now() - t0;
        return { ...keep, result: sel, legacy: legacyInfo };
      }
      const payload = sel.winner.payload;
      const selected = payload.materialise ? payload.materialise() : defaultMaterialise(payload, legacy, this.seatingIntent);
      this.decided.ms.total = now() - t0;
      return { selected, pre: payload.pre, changed: true, result: sel, legacy: legacyInfo };
    } catch {
      this.decided = undefined;
      return fail(stage);
    }
  }

  /**
   * Experimental: the ABSOLUTE floor report of the shipped scene after post-passes, for LAYOUT_QUALITY_FLOOR. Absolute = scopeMode 'full'
   * over every item of the scene (no scope filter, no at-input exemption, no baseline, no change requirement). The scene is evaluated under
   * the reference assignment used for ranking. Other assignment hypotheses are diagnostic only. Undefined when nothing is below the floor or on any failure.
   */
  finalFloorReport(scene: SceneDocument, geometric: QualityContext['geometric']): LayoutQualityReport | undefined {
    if (this.mode !== 'experimental' || !this.decided) return undefined;
    try {
      const geo = geometric || {
        validation: validateScene(this.room, scene, this.products as Map<string, ProductDims>, {
          previousAnchors: previousAnchorsOf(this.intent.baseline), previousSurfaceBindings: previousSurfaceBindingsOf(this.intent.baseline), walkwayWidth: BASELINE_WALKWAY_M,
        }),
        unreachableOpeningIds: layoutUnreachableOpenings({ room: this.room, products: this.products as Map<string, ProductDims> }, scene),
      };
      const winner = this.decided.sel.winner;
      const final: CandidateInput<null> = {
        id: candidateIdOf(scene), origins: ['final'], scene, status: winner.status, geometric: geo, unplaced: winner.unplaced, payload: null,
      };
      const absolute: PreservationPolicy = {
        locked: new Set(), preserveSatisfiedEdges: false, scopeMode: 'full', scope: new Set(scene.items.map((i) => i.id)), baseline: 'none', requireChange: false,
      };
      return selectLayout([final], this.decided.graph, absolute, this.decided.ctx).floorReport;
    } catch {
      return undefined;
    }
  }

  /** Evaluate the scene returned by the API after finishes, lock restoration and schema normalization. */
  finalSearchWarnings(scene: SceneDocument, geometric: CandidateInput['geometric']): { code: string; itemIds: string[] }[] {
    return this.finalSearchReport(scene, geometric).warnings;
  }

  /**
   * `finalSearchWarnings` plus the S1.2 intent outcome of the targeted request (status and measured movement per clause). A request met
   * with less than 80 % of a vague preferred amount is `reduced` and warns LAYOUT_INTENT_REDUCED; a measurable but unmet one is `partial`
   * (LAYOUT_INTENT_PARTIAL) and its progressed scene stays the preview. `intentOutcome` is absent without a targeted movement clause.
   */
  finalSearchReport(scene: SceneDocument, geometric: CandidateInput['geometric']): { warnings: { code: string; itemIds: string[] }[]; intentOutcome?: IntentOutcome } {
    if (this.hierarchy !== 'experimental' || !this.decided) return { warnings: [] };
    const d = this.decided;
    const candidate: CandidateInput<null> = { id:candidateIdOf(scene), origins:['final'], scene, geometric,
      status:d.sel.winner.status, unplaced:d.sel.winner.unplaced, payload:null };
    const result = selectLayout([candidate], d.graph, this.policy, d.ctx);
    const obj = result.winner.objective;
    const warnings: { code: string; itemIds: string[] }[] = [];
    if (obj.key.invalid || obj.key.newHardIssues || obj.key.restrictionBreaches) {
      throw new AiProposalFailedException('SAVE_RULES', { stage: 'VALIDATION', issueCodes: ['LAYOUT_UNSAFE_FINAL_SCENE'] });
    }
    const graphFloors = result.unresolved.filter(v => v.kind === 'floor' && v.templateId && !templateById(v.templateId).legacy);
    if (graphFloors.length) {
      warnings.push({ code: 'LAYOUT_QUALITY_FLOOR', itemIds: [...new Set(graphFloors.flatMap(v => v.itemIds))].slice(0, 20) });
    }
    const { targetStatus, requestUnmet, intent } = obj.breakdown.completeness;
    const rawOutcome = this.policy.scopeMode === 'targeted' ? intentOutcomeOf(targetStatus, intent ?? []) : undefined;
    const intentOutcome = rawOutcome && { ...rawOutcome, items: rawOutcome.items.slice(0, 40) };
    if (obj.key.requestUnmet) {
      const itemIds = [...this.policy.scope].slice(0, 20);
      warnings.push({ code: 'LAYOUT_INTENT_UNRESOLVED', itemIds });
      if (targetStatus === 'partial') warnings.push({ code: 'LAYOUT_INTENT_PARTIAL', itemIds });
      else if (targetStatus === 'unsupported' || requestUnmet === 'UNSUPPORTED_DESTINATION') warnings.push({ code: 'LAYOUT_INTENT_UNSUPPORTED', itemIds });
      else if (targetStatus === 'infeasible' || requestUnmet === 'INFEASIBLE_DESTINATION') warnings.push({ code: 'LAYOUT_INTENT_INFEASIBLE', itemIds });
    } else if (intentOutcome?.status === 'reduced') {
      const share = DESIGN_STANDARDS.targeted.reducedBelowShare;
      const itemIds = [...new Set(intentOutcome.items.filter(m => m.preferredM !== undefined && m.achievedM + 1e-9 < share * m.preferredM).map(m => m.itemId))].slice(0, 20);
      warnings.push({ code: 'LAYOUT_INTENT_REDUCED', itemIds });
    }
    if (obj.coverage.outcome === 'partial') warnings.push({ code:'LAYOUT_PARTIALLY_EVALUATED', itemIds:obj.coverage.unsupportedIds.slice(0,20) });
    if (obj.key.missingRequired) warnings.push({ code:'LAYOUT_REQUIRED_MISSING', itemIds:obj.breakdown.completeness.required.missing.slice(0,20) });
    return { warnings, ...(intentOutcome ? { intentOutcome } : {}) };
  }

  recordFinalScene(scene: SceneDocument): void {
    if (this.searchDiagnostic) this.searchDiagnostic.appliedId = candidateIdOf(scene);
  }

  /** The capture-safe trace (only read when an observer exists); undefined before `decide`. */
  trace(): LayoutScoreTrace | LayoutScoreFailure | undefined {
    if (this.failure) return { ...this.failure };
    if (!this.decided) return undefined;
    try {
      return this.traceOf(this.decided);
    } catch {
      return { v: 1, mode: this.mode, error: 'SCORE_FAILED', stage: 'trace' };
    }
  }

  private traceOf(d: Decided): LayoutScoreTrace {
    let truncated = false;
    const cap = <T>(list: readonly T[], n: number): T[] => {
      if (list.length > n) truncated = true;
      return list.slice(0, n);
    };
    const { sel } = d;
    const byId = new Map(this.candidates().map((c) => [c.id, c]));
    const limitOf = (l: ObjectiveTerm['limit']): number | [number, number] | null =>
      l === undefined ? null : typeof l === 'number' ? r4(l) : [r4(l[0]), r4(l[1])];
    const TIER_ORDER: Record<string, number> = { floor: 0, unplaced: 1, comfort: 2, aesthetic: 3, ok: 4 };
    const worstFirst = (a: ObjectiveTerm, b: ObjectiveTerm) =>
      (TIER_ORDER[a.tier] ?? 5) - (TIER_ORDER[b.tier] ?? 5) || b.weight * b.value01 - a.weight * a.value01 || b.value01 - a.value01
      || (a.edgeId < b.edgeId ? -1 : a.edgeId > b.edgeId ? 1 : 0);
    const ranked = [...sel.ranked].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const essential = (id: string) => id === sel.winner.id || id === d.legacyId || byId.get(id)?.isBaseline;
    const priority = [...ranked.filter(r => essential(r.id)), ...ranked.filter(r => !essential(r.id))];
    const visible = new Set(cap(priority, this.bounds.traceCandidates).map(r => r.id));
    const candidates = ranked.filter(r => visible.has(r.id)).map((rc) => {
      const c = byId.get(rc.id);
      const o = rc.objective;
      const bd = o.breakdown;
      const { targetStatus, requestUnmet, unsupportedPredicates } = bd.completeness;
      const terms = o.terms.filter((t) => t.tier !== 'ok').sort(worstFirst);
      return {
        id: rc.id, origins: [...(c?.origins ?? [])],
        ...(c?.isLegacyWinner || rc.id === d.legacyId ? { legacy: true as const } : {}),
        ...(c?.isBaseline ? { baseline: true as const } : {}),
        status: String(c?.status ?? bd.validity.status),
        key: { ...o.key, comfort: r4(o.key.comfort), displacement: r4(o.key.displacement) },
        legacyKey: [o.legacyKey[0], o.legacyKey[1], r4(o.legacyKey[2]), o.legacyKey[3]] as [number, number, number, number],
        presentation: o.presentation,
        coverage: { ...o.coverage, unsupportedIds: cap(o.coverage.unsupportedIds, 10), notFound: cap(o.coverage.notFound, 10), provenInfeasible: cap(o.coverage.provenInfeasible, 10) },
        required: [bd.completeness.required.placed, bd.completeness.required.total] as [number, number],
        optional: [bd.completeness.optional.placed, bd.completeness.optional.total] as [number, number],
        ...(targetStatus ? { targetStatus } : {}),
        ...(requestUnmet ? { requestUnmet } : {}),
        ...(unsupportedPredicates?.length ? { unsupportedPredicates: cap(unsupportedPredicates, 10) } : {}),
        floorCells: cap(bd.floor.cells, TRACE_CAPS.floorCells),
        regressions: cap(bd.floor.regressions, TRACE_CAPS.regressions),
        families: cap(bd.families, TRACE_CAPS.families).map((f): [string, string, number, number] => [f.groupKey, f.family, r4(f.agg), r4(f.floor)]),
        top: cap(terms, this.bounds.traceTerms).map((t) => ({
          edge: t.edgeId, t: t.templateId, tier: t.tier, ids: [...t.itemIds], measured: t.measured === undefined ? null : r4(t.measured),
          limit: limitOf(t.limit), unit: t.unit, magnitude: r4(t.magnitude), s: r4(t.value01),
          ...(t.demoted ? { demoted: t.demoted } : {}), ...(t.status ? { status: t.status } : {}),
        })),
      };
    });
    const rationale: string[] = [...sel.rationale];
    if (d.lazyWon && !rationale.includes('LAZY_EXPANDED')) rationale.push('LAZY_EXPANDED');
    const mismatch = sel.graphMismatch ?? [];
    // Indicate a worse alternate-hypothesis diagnostic without changing the ranking graph.
    if (mismatch.some((m) => m.worse === 'own')) rationale.push('GRAPH_MISMATCH');
    const trace: LayoutScoreTrace = {
      v: 1, mode: this.mode, ...(this.searchDiagnostic ? { hierarchical: this.searchDiagnostic } : {}), graphHash: sel.graphHash || d.graph.hash, graphFrom: d.graphFrom,
      policy: {
        scopeMode: this.policy.scopeMode, baseline: this.policy.baseline, requireChange: this.policy.requireChange,
        locked: this.policy.locked.size, scope: this.policy.scope.size,
      },
      ms: {
        graph: r2(d.ms.graph), prepare: r2(sel.ms.prepare), evaluate: r2(sel.ms.evaluate), select: r2(sel.ms.select),
        lazySolves: r2(d.ms.lazySolves), total: r2(d.ms.total),
      },
      candidates,
      rejected: cap(this.rejectedList, TRACE_CAPS.rejected).map((r) => ({ ...r })),
      ...(this.evictedList.length ? { evicted: cap(this.evictedList, TRACE_CAPS.evicted) } : {}),
      legacyWinner: d.legacyId, winner: sel.winner.id, changed: d.changed,
      decidedBy: sel.decidedBy, rationale, acceptable: sel.acceptable,
      unresolved: cap(sel.unresolved, TRACE_CAPS.unresolved).map((u) => ({
        kind: u.kind, ...(u.templateId ? { t: u.templateId } : {}), ids: [...u.itemIds],
        ...(u.measured !== undefined ? { measured: r4(u.measured) } : {}), ...(u.unit ? { unit: u.unit } : {}),
      })),
      ...(sel.vsBaseline ? { vsBaseline: { winner: sel.vsBaseline.winner, decidedBy: sel.vsBaseline.decidedBy, regressed: cap(sel.vsBaseline.regressedEdges, TRACE_CAPS.regressions) } } : {}),
      lazy: { ...d.lazy, ...(d.lazy.noPaid ? { noPaid: { repairSkipped: [...d.lazy.noPaid.repairSkipped], relationsUncached: [...d.lazy.noPaid.relationsUncached] } } : {}) },
      ...(mismatch.length ? { graphMismatch: cap(mismatch, TRACE_CAPS.graphMismatch).map((m) => ({ id: m.id, ref: m.reference, own: m.own, worse: m.worse })) } : {}),
    };
    return truncated ? { ...trace, truncated: true } : trace;
  }
}

/** Engine candidate type as the pool feeds it (payload = the pool entry). */
export type PoolCandidate = CandidateInput<PoolEntry>;
