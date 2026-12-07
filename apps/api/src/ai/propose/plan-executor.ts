import { isDeepStrictEqual } from 'node:util';
import {
  adaptiveDestinationOffsets, buildRelationGraph, candidateIdOf, compareObjectiveKeys, DEFAULT_GRAPH_OPTIONS, destinationOffsets, evaluateDestination,
  isUnsafeLayoutIssue, layoutUnreachableOpenings, TARGET_PROGRESS_M, previousAnchorsOf, previousSurfaceBindingsOf, selectLayout, validateScene,
  type CandidateInput, type CanonicalDestination, type CompletenessSpec, type GraphEntity, type LayoutRelation, type ObjectiveContext, type ObjectiveKey,
  type PreservationPolicy, type ProductDims, type RelationGraph,
} from '@keyif/scene-engine';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { planBindingOf, sceneDigestOf, type ActionPlanValidation, type PlannedMove } from './action-plan';
import type { ArrangeIntent } from './arrange-intent';
import { verifyAuthoritativeIntentComplete, type MovementMode, type RequirementVerdict } from './authoritative-intent';
import { alternativeOrders, REPLAN_MAX_PHASES, REPLAN_WIDE_CAP_MAX, REPLAN_WIDEN_FACTOR, replanEligible, strictlyBetter, type ReplanTrace } from './plan-replan';
import { finalPhysicalSafetyGate, finalSaveGate } from './save-gate';
import { movingSetOf, runTargetedExecutor, translate } from './targeted-executor';

/**
 * S2.2 W1: the COORDINATED PLAN EXECUTOR. Executes a validated multi-action plan (`validateActionPlan` ok:true) as one set of
 * coordinated moves, not as independent S1 searches:
 *  - single action: the unchanged S1 `runTargetedExecutor` (fast path), then the same final verifier / safety gate;
 *  - several actions: a greedy sequential baseline first (returned when it verifies satisfied and safe), else a bounded beam over the
 *    topologically ordered groups with a final complete-scene gate and bounded backtracking.
 * Every target pose on a branch is ORIGINAL pose + offset (absolute materialisation, never accumulated). Intermediate (partial) states
 * may collide (a swap passes through one); only COMPLETE scenes face the hard gate. Final verification runs `verifyAuthoritativeIntent`
 * once per authority entry against the ORIGINAL baseline. Pure and deterministic: no randomness, count-first budgets (`maxMs` is only a
 * wall-clock backstop). No route wiring and no env flag.
 */
export interface PlanBudget {
  maxCandidatesPerAction: number;
  maxJointCombinations: number;
  beamWidth: number;
  maxBacktracks: number;
  maxSceneEvaluations: number;
  maxMs: number;
}
export const DEFAULT_PLAN_BUDGET: PlanBudget = {
  maxCandidatesPerAction: 24, maxJointCombinations: 64, beamWidth: 6, maxBacktracks: 2, maxSceneEvaluations: 400, maxMs: 2500,
};

/** Integer bounds of every count (and the wall-clock backstop). Anything else is refused before a single scene is evaluated. */
const BUDGET_RANGES: Readonly<Record<keyof PlanBudget, readonly [number, number]>> = {
  maxCandidatesPerAction: [1, 96], maxJointCombinations: [1, 256], beamWidth: [1, 32], maxBacktracks: [0, 4], maxSceneEvaluations: [1, 2000], maxMs: [1, 10_000],
};

/**
 * S2.3 A3: server-owned budget validation. Counts must be integers inside their range, `maxMs` a finite number inside its range; absent
 * fields take the defaults. NaN, Infinity, fractions, negatives and out-of-range values name the offending field.
 */
export function validatePlanBudget(b: Partial<PlanBudget> | undefined):
  { ok: true; budget: PlanBudget } | { ok: false; field: keyof PlanBudget; reason: string } {
  const budget: PlanBudget = { ...DEFAULT_PLAN_BUDGET };
  for (const field of Object.keys(BUDGET_RANGES) as (keyof PlanBudget)[]) {
    const value = b?.[field];
    if (value === undefined) continue;
    const [lo, hi] = BUDGET_RANGES[field];
    if (typeof value !== 'number' || !Number.isFinite(value)) return { ok: false, field, reason: 'not a finite number' };
    if (field !== 'maxMs' && !Number.isInteger(value)) return { ok: false, field, reason: 'not an integer' };
    if (value < lo || value > hi) return { ok: false, field, reason: `outside ${lo}..${hi}` };
    budget[field] = value;
  }
  return { ok: true, budget };
}

export interface PlanExecutionArgs {
  validation: Extract<ActionPlanValidation, { ok: true }>;
  /** The server's authoritative design state. It must match the validation's binding (design, revision, scene digest) or the plan is refused. */
  current: { designId: string; version: number; scene: SceneDocument };
  room: RoomDocument;
  products: ReadonlyMap<string, ProductDims>;
  baseline: SceneDocument;
  intent: ArrangeIntent;
  policy: PreservationPolicy;
  entities: readonly GraphEntity[];
  completeness: CompletenessSpec;
  viewHeadingRad?: number;
  budget?: Partial<PlanBudget>;
  greedy?: boolean;
  /** S3.3: bounded geometric replanning inside the SAME budget (the service passes AI_PLAN_REPLAN=on). Absent / false: the search is unchanged. */
  replan?: boolean;
}

export type PlanOutcome =
  | 'satisfied' | 'partial' | 'infeasible' | 'not_found' | 'budget_exhausted'
  | 'unsupported' | 'contradictory' | 'unresolved' | 'stale' | 'rejected' | 'unsafe';

export interface ActionEffect {
  requirementId: string;
  kind: 'closer' | 'farther';
  /** Footprint-gap change the action's own movement produced against the FINAL reference pose (metres, positive = in the requested direction). */
  contributionM: number;
  status: 'satisfied' | 'unmet';
}

export interface ActionVerdict {
  actionId: string;
  targetId: string;
  status: 'satisfied' | 'unmet';
  /** S2.3 A1: the movement semantics this verdict was judged under. */
  mode: MovementMode;
  /** Presentation slice (at most 64 rows) of the complete ledger; decisions never read it. */
  requirements: readonly RequirementVerdict[];
  /** `moved`: the subject itself translated at least 5 mm. End-state clauses (near / distance / between) need no movement. */
  effect: 'moved' | 'unchanged';
  effects: readonly ActionEffect[];
}

export interface PlanExecution {
  outcome: PlanOutcome;
  /** S2.3 A3: why the plan was refused or never searched (STALE, BINDING, POLICY, INVALID_BUDGET, UNSAFE_BASELINE or a validation issue code). */
  refusal?: { code: string; detail?: string };
  scene: SceneDocument;
  applicable: boolean;
  requiresApproval: boolean;
  satisfiedActionIds: readonly string[];
  unmetActionIds: readonly string[];
  verdicts: readonly ActionVerdict[];
  unmetReason?: 'infeasible' | 'not_found' | 'budget_exhausted';
  geometry: { blockingIssues: number; newHardIssues: number; unreachableOpeningIds: readonly string[] };
  trace: {
    strategy: 'fast' | 'greedy' | 'beam' | 'refused';
    groups: number; evaluations: number; backtracks: number; beamWidth: number;
    budgetHit?: keyof PlanBudget; ms: number;
    /** S3.3: present only with `replan: true`. `improved` = the returned scene came from the replan phase. */
    replan?: ReplanTrace;
  };
}

/** The primary issue of an `ok:false` validation as a refusal record (same priority as `refusedPlanOutcome`). */
export function refusalOf(v: Extract<ActionPlanValidation, { ok: false }>): { code: string; detail?: string } {
  for (const code of ['STALE_REVISION', 'CONTRADICTORY_ACTIONS', 'UNSUPPORTED_OPERATION', 'UNRESOLVED_ACTION', 'AMBIGUOUS_REFERENCE', 'MISSING_REFERENCE'] as const) {
    const issue = v.issues.find(i => i.code === code);
    if (issue) return { code, ...(issue.detail ? { detail: issue.detail } : {}) };
  }
  const first = v.issues[0];
  return { code: first?.code ?? 'INVALID_PLAN', ...(first?.detail ? { detail: first.detail } : {}) };
}

/** Maps an `ok:false` validation to a refusal outcome (no scene change). Priority: stale, contradictory, unsupported, unresolved, rejected. */
export function refusedPlanOutcome(v: Extract<ActionPlanValidation, { ok: false }>): PlanOutcome {
  const codes = new Set(v.issues.map(issue => issue.code));
  if (codes.has('STALE_REVISION')) return 'stale';
  if (codes.has('CONTRADICTORY_ACTIONS')) return 'contradictory';
  if (codes.has('UNSUPPORTED_OPERATION')) return 'unsupported';
  if (codes.has('UNRESOLVED_ACTION') || codes.has('AMBIGUOUS_REFERENCE') || codes.has('MISSING_REFERENCE')) return 'unresolved';
  return 'rejected';
}

// -- internals -----------------------------------------------------------------------------------------------------------------------------

type Vec2 = [number, number];
type Geo = CandidateInput['geometric'];
const now = () => globalThis.performance?.now?.() ?? Date.now();
const r2 = (ms: number) => Math.round(ms * 100) / 100;
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const BASELINE_WALKWAY_M = 0.6;
const CELL_M = 0.1;
const ADAPTIVE_PROBES = 96;
/** Complete scenes the final verifier inspects per gate call (ranked by the objective first). */
const VERIFY_TOP = 16;
const STATUS_RANK: Readonly<Record<string, number>> = { satisfied: 2, partial: 1 };
/** The subject's own translation that counts as an executed movement: the engine's S1 progress threshold. */
const MOVED_M = TARGET_PROGRESS_M;
const DISPLAY_ROWS = 64;

interface Incumbent {
  scene: SceneDocument;
  id: string;
  key: ObjectiveKey;
  verdicts: ActionVerdict[];
  satisfied: string[];
  unmet: string[];
  geometry: PlanExecution['geometry'];
}

interface Node {
  placements: ReadonlyMap<string, Vec2>;
  scene: SceneDocument;
  id: string;
  progress: number;
  soft: number;
  disp: number;
}

interface Env {
  args: PlanExecutionArgs;
  budget: PlanBudget;
  started: number;
  evals: number;
  budgetHit: keyof PlanBudget | undefined;
  moves: readonly PlannedMove[];
  groups: readonly (readonly PlannedMove[])[];
  ctx: ObjectiveContext;
  graph: RelationGraph;
  movingOf: ReadonlyMap<string, ReadonlySet<string>>;
  baseGeo: Geo;
  baseId: string;
  baseUnreachable: ReadonlySet<string>;
  baseBlocks: number;
  geoCache: Map<string, Geo>;
  verifyCache: Map<string, { verdicts: ActionVerdict[]; unsafe: boolean }>;
  ledgerCache: Map<string, ReturnType<typeof ledgerOf>>;
  infeasible: Set<string>;
  scopeIds: ReadonlySet<string>;
  protectedIds: readonly string[];
  baseById: ReadonlyMap<string, SceneDocument['items'][number]>;
  previousAnchors: ReturnType<typeof previousAnchorsOf>;
  previousSurfaceBindings: ReturnType<typeof previousSurfaceBindingsOf>;
  /** A verified candidate satisfied at least one action but failed the final save gate (and no gate-passing incumbent beat it). */
  gateBlocked: boolean;
  physicalCache: Map<string, ReturnType<typeof finalPhysicalSafetyGate>>;
  gateReport: PlanExecution['geometry'] | undefined;
  /** S3.3 (replan only): actions whose candidate lists are widened in the current phase; items named by NEW unsafe issues of rejected candidates. */
  widen: ReadonlySet<string> | undefined;
  blockerIds: Set<string> | undefined;
  replanTrace: ReplanTrace | undefined;
}

const blocksOf = (geo: Geo) => geo.validation.issues.filter(issue => issue.severity === 'BLOCK').length;
/** BLOCK issues plus the warnings every layout selector treats as unsafe (e.g. ITEM_OVERLAP), as `isUnsafeLayoutIssue` defines them. */
const unsafeOf = (geo: Geo) => geo.validation.issues.filter(isUnsafeLayoutIssue).length;
const softOf = (geo: Geo) => unsafeOf(geo) + geo.unreachableOpeningIds.length;

/** S2.3 A2: the physical-safety gate of a complete scene (memoised by pose id). */
function physical(env: Env, scene: SceneDocument, geo: Geo, id = candidateIdOf(scene)) {
  let gate = env.physicalCache.get(id);
  if (!gate) {
    gate = finalPhysicalSafetyGate({ validation: geo.validation, unreachableOpeningIds: geo.unreachableOpeningIds, scene, room: env.args.room, products: env.args.products });
    env.physicalCache.set(id, gate);
  }
  return gate;
}

function timeLeft(env: Env) { return env.budget.maxMs - (now() - env.started); }

/** Counted validateScene call (memoised by pose id). Undefined = a budget stopped the call (recorded in `budgetHit`). */
function geometric(env: Env, scene: SceneDocument): Geo | undefined {
  const id = candidateIdOf(scene);
  const hit = env.geoCache.get(id);
  if (hit) return hit;
  if (env.evals >= env.budget.maxSceneEvaluations) { env.budgetHit ??= 'maxSceneEvaluations'; return undefined; }
  if (timeLeft(env) <= 0) { env.budgetHit ??= 'maxMs'; return undefined; }
  env.evals++;
  const { args } = env;
  const geo: Geo = {
    validation: validateScene(args.room, scene, args.products as Map<string, ProductDims>, { previousAnchors: env.previousAnchors, previousSurfaceBindings: env.previousSurfaceBindings }),
    unreachableOpeningIds: layoutUnreachableOpenings({ room: args.room, products: args.products as Map<string, ProductDims> }, scene),
  };
  env.geoCache.set(id, geo);
  return geo;
}

/** Absolute materialisation: every moving set of a placed action is shifted by that action's offset from the ORIGINAL baseline. */
function materialize(env: Env, placements: ReadonlyMap<string, Vec2>): SceneDocument {
  const delta = new Map<string, Vec2>();
  for (const [actionId, [dx, dz]] of placements) {
    if (!dx && !dz) continue;
    for (const id of env.movingOf.get(actionId) ?? []) {
      const d = delta.get(id);
      delta.set(id, d ? [d[0] + dx, d[1] + dz] : [dx, dz]);
    }
  }
  const { baseline } = env.args;
  if (!delta.size) return baseline;
  return { ...baseline, items: baseline.items.map(i => {
    const d = delta.get(i.id);
    return d ? { ...i, position: { x: i.position.x + d[0], y: i.position.y, z: i.position.z + d[1] } } : i;
  }) };
}

/** Requirement progress of the placed actions (original-baseline context; references read from `scene`). Also records evaluator-proven infeasibility. */
function progressOf(env: Env, scene: SceneDocument, actionIds: Iterable<string>): number {
  let total = 0;
  for (const actionId of actionIds) {
    const move = env.moves.find(m => m.actionId === actionId)!;
    const status = evaluateDestination(env.ctx, scene, move.targetId).status;
    if (status === 'infeasible') env.infeasible.add(actionId);
    // A `move` action whose clause is true without the subject travelling is not progress yet (it ranks like a partial).
    total += status === 'satisfied' && move.mode === 'move' && !movedBy(env, scene, move.targetId) ? STATUS_RANK['partial']! : STATUS_RANK[status] ?? 0;
  }
  return total;
}

const dispOf = (placements: ReadonlyMap<string, Vec2>) => { let t = 0; for (const [dx, dz] of placements.values()) t += Math.hypot(dx, dz); return r4(t); };
const nodeOrder = (a: Node, b: Node) => b.progress - a.progress || a.soft - b.soft || a.disp - b.disp || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function projectOnLine(p: Vec2, a: Vec2, b: Vec2): Vec2 {
  const ax = b[0] - a[0], az = b[1] - a[1], len2 = ax * ax + az * az;
  if (len2 < 1e-12) return p;
  const t = ((p[0] - a[0]) * ax + (p[1] - a[1]) * az) / len2;
  return [a[0] + t * ax, a[1] + t * az];
}

/**
 * Offsets (relative to the target's pose on the branch) for one action: context (a) = original baseline, context (b) = baseline with the
 * branch's placed poses applied (only when the branch changes a reference or carries the target). Interleaved, deduped, capped. From the
 * first backtrack on the adaptive generator adds probes. A `between` clause also gets an axis-snapped twin per point, as in S1.
 */
function offsetsFor(env: Env, move: PlannedMove, node: { placements: ReadonlyMap<string, Vec2>; scene: SceneDocument }, attempt: number): Vec2[] {
  const original = env.args.baseline.items.find(i => i.id === move.targetId);
  if (!original) return [];
  const item = node.scene.items.find(i => i.id === move.targetId) ?? original;
  const touched = [...node.placements.keys()].some(actionId => {
    const set = env.movingOf.get(actionId)!;
    return set.has(move.targetId) || move.referenceIds.some(r => set.has(r));
  });
  const contexts: ObjectiveContext[] = [env.ctx];
  if (touched) contexts.push({ ...env.ctx, baseline: node.scene });
  const lists = contexts.map(ctx => destinationOffsets(ctx, item) as Vec2[]);
  // Plain reference-directed offsets can miss a footprint-gap goal (a diagonal approach); then, and from the first backtrack on, the adaptive
  // generator (bounded probes per call) supplies the bisected poses, exactly as S1 escalates.
  const moving = env.movingOf.get(move.actionId)!;
  const reachesAlone = lists.some(list => list.some(([dx, dz]) =>
    evaluateDestination(env.ctx, translate(node.scene, moving, dx, dz), move.targetId).status === 'satisfied'));
  const wide = env.widen?.has(move.actionId) === true;
  if (attempt > 0 || !reachesAlone || wide) {
    const ctx = contexts[contexts.length - 1]!;
    let probes = 0;
    const maxProbes = wide ? ADAPTIVE_PROBES * REPLAN_WIDEN_FACTOR : ADAPTIVE_PROBES;
    const probe = () => probes < maxProbes && timeLeft(env) > 0 && (probes++, true);
    lists.push([...adaptiveDestinationOffsets(ctx, item, probe)]);
  }
  const cap = wide ? Math.min(REPLAN_WIDE_CAP_MAX, env.budget.maxCandidatesPerAction * (1 + attempt) * REPLAN_WIDEN_FACTOR) : env.budget.maxCandidatesPerAction * (1 + attempt);
  const between = move.destination.find((c): c is Extract<typeof c, { kind: 'between' }> => c.kind === 'between');
  const a = between && env.baseById.get(between.referenceId), b = between && env.baseById.get(between.otherReferenceId);
  const axis: [Vec2, Vec2] | undefined = a && b ? [[a.position.x, a.position.z], [b.position.x, b.position.z]] : undefined;
  const out: Vec2[] = [];
  const seen = new Set<string>();
  const push = (o: Vec2) => {
    const key = `${r4(o[0])},${r4(o[1])}`;
    if (out.length >= cap || seen.has(key)) return;
    seen.add(key);
    out.push(o);
  };
  const longest = Math.max(...lists.map(l => l.length));
  for (let k = 0; k < longest; k++) {
    for (const list of lists) {
      const o = list[k];
      if (!o) continue;
      push(o);
      if (axis) {
        const p = projectOnLine([item.position.x + o[0], item.position.z + o[1]], axis[0], axis[1]);
        push([p[0] - item.position.x, p[1] - item.position.z]);
      }
    }
  }
  return out;
}

/** Deterministic capped cartesian product, ordered by the sum of per-member indices (preferred offsets first). `undefined` entry = skip. */
function combinations(lists: readonly (readonly (Vec2 | undefined)[])[], cap: number): (Vec2 | undefined)[][] {
  const out: (Vec2 | undefined)[][] = [];
  const maxSum = lists.reduce((t, l) => t + l.length - 1, 0);
  for (let sum = 0; sum <= maxSum && out.length < cap; sum++) {
    const walk = (i: number, left: number, acc: (Vec2 | undefined)[]) => {
      if (out.length >= cap) return;
      if (i === lists.length) { if (left === 0) out.push([...acc]); return; }
      for (let k = 0; k <= Math.min(left, lists[i]!.length - 1); k++) { acc.push(lists[i]![k]); walk(i + 1, left - k, acc); acc.pop(); }
    };
    walk(0, sum, []);
  }
  return out;
}

/**
 * Joint group placements: first the CHAINED expansion (for each rotation of the member order, members are placed one at a time and each
 * member's offsets are derived on a partial node that already holds the partner poses placed in this chain, so a mutual constraint sees the
 * partner's candidate pose), then the independent cartesian product. Deduped by materialised pose id, capped, deterministic.
 */
function jointPlacements(env: Env, group: readonly PlannedMove[], node: { placements: ReadonlyMap<string, Vec2>; scene: SceneDocument }, attempt: number, withSkip: boolean): Map<string, Vec2>[] {
  const cap = env.budget.maxJointCombinations;
  const branch = Math.max(1, Math.ceil(cap ** (1 / group.length)));
  const out: Map<string, Vec2>[] = [];
  const seen = new Set<string>();
  const add = (placements: Map<string, Vec2>) => {
    if (out.length >= cap) return;
    if (!withSkip && group.some(m => !placements.has(m.actionId))) return;
    const id = candidateIdOf(materialize(env, placements));
    if (seen.has(id)) return;
    seen.add(id);
    out.push(placements);
  };
  for (let r = 0; r < group.length && out.length < cap; r++) {
    const order = [...group.slice(r), ...group.slice(0, r)];
    const chain = (k: number, placements: Map<string, Vec2>) => {
      if (out.length >= cap) return;
      if (k === order.length) { add(placements); return; }
      const move = order[k]!;
      const partial = { placements, scene: materialize(env, placements) };
      const options: (Vec2 | undefined)[] = offsetsFor(env, move, partial, attempt).slice(0, branch);
      if (withSkip) options.push(undefined);
      for (const o of options) {
        const next = new Map(placements);
        if (o) next.set(move.actionId, o);
        chain(k + 1, next);
      }
    };
    chain(0, new Map(node.placements));
  }
  const lists = group.map(move => { const l = offsetsFor(env, move, node, attempt) as (Vec2 | undefined)[]; return withSkip ? [...l, undefined] : l; });
  if (!lists.some(l => !l.length)) {
    for (const combo of combinations(lists, cap)) {
      const placements = new Map(node.placements);
      group.forEach((move, i) => { const o = combo[i]; if (o) placements.set(move.actionId, o); });
      add(placements);
    }
  }
  return out;
}

/** Candidate placements of one group on a node: the group's actions placed (or skipped, last) in capped combinations. */
function expand(env: Env, group: readonly PlannedMove[], node: Node, attempt: number): Map<string, Vec2>[] {
  if (group.length > 1) return jointPlacements(env, group, node, attempt, true);
  const list = [...offsetsFor(env, group[0]!, node, attempt), undefined] as (Vec2 | undefined)[];
  return list.map(o => {
    const placements = new Map(node.placements);
    if (o) placements.set(group[0]!.actionId, o);
    return placements;
  });
}

const cellKey = (env: Env, scene: SceneDocument, placements: ReadonlyMap<string, Vec2>) =>
  env.moves.map(m => {
    if (!placements.has(m.actionId)) return '-';
    const item = scene.items.find(i => i.id === m.targetId)!;
    return `${Math.round(item.position.x / CELL_M)},${Math.round(item.position.z / CELL_M)}`;
  }).join('|');

/** Structural + safety gate and verification of complete scenes. Returns the best incumbent among them (satisfied > partial > objective). */
function finalize(env: Env, scenes: readonly SceneDocument[]): Incumbent | undefined {
  const { args } = env;
  const unique = new Map<string, { scene: SceneDocument; geo: Geo }>();
  for (const scene of scenes) {
    const id = candidateIdOf(scene);
    if (unique.has(id)) continue;
    const geo = geometric(env, scene);
    if (geo) unique.set(id, { scene, geo });
  }
  if (!unique.size) return undefined;
  if (env.blockerIds) {
    const inherited = new Set(env.baseGeo.validation.issues.filter(isUnsafeLayoutIssue).map(i => `${i.code}:${[...i.itemIds].sort().join(',')}`));
    for (const { geo } of unique.values()) {
      for (const issue of geo.validation.issues) {
        if (isUnsafeLayoutIssue(issue) && !inherited.has(`${issue.code}:${[...issue.itemIds].sort().join(',')}`)) for (const id of issue.itemIds) env.blockerIds.add(id);
      }
    }
  }
  const baselineCandidate: CandidateInput<null> = {
    id: env.baseId, origins: ['baseline'], scene: args.baseline, status: 'COMPLETE', geometric: env.baseGeo, unplaced: [], isBaseline: true, payload: null,
  };
  const offered = [...unique.entries()].filter(([id]) => id !== env.baseId).map(([id, { scene, geo }]): CandidateInput<null> => ({
    id, origins: ['plan'], scene, status: 'COMPLETE', geometric: geo, unplaced: [], payload: null,
  }));
  const pool = [baselineCandidate, ...offered];
  const picked = selectLayout(pool, env.graph, args.policy, env.ctx);
  const keyOf = new Map(picked.ranked.map(r => [r.id, r.objective.key] as const));
  const admissible = (key: ObjectiveKey | undefined): key is ObjectiveKey => !!key && !key.invalid && !key.newHardIssues && !key.restrictionBreaches;
  const gated = [...unique.entries()].flatMap(([id, { scene, geo }]) => {
    const key = keyOf.get(id);
    return admissible(key) && structurallySafe(env, scene) ? [{ id, scene, geo, key }] : [];
  }).sort((a, b) => compareObjectiveKeys(a.key, b.key) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  // The S1 save gate (no BLOCK, no unreachable opening) applies to the scene that would be returned, inherited issues included.
  // S2.3 A2: ... and the physical-safety gate (inherited overlaps included).
  const passing = gated.filter(c => physical(env, c.scene, c.geo, c.id).passed);
  const blocked = gated.filter(c => !physical(env, c.scene, c.geo, c.id).passed);
  let best: Incumbent | undefined;
  for (const candidate of passing.slice(0, VERIFY_TOP)) {
    if (best && timeLeft(env) <= 0) { env.budgetHit ??= 'maxMs'; break; }
    const check = verify(env, candidate.scene, candidate.id);
    if (check.unsafe) continue;
    const satisfied = check.verdicts.filter(v => v.status === 'satisfied').map(v => v.actionId);
    if (!best || satisfied.length > best.satisfied.length) {
      best = {
        scene: candidate.scene, id: candidate.id, key: candidate.key, verdicts: check.verdicts, satisfied,
        unmet: check.verdicts.filter(v => v.status !== 'satisfied').map(v => v.actionId),
        geometry: { blockingIssues: blocksOf(candidate.geo), newHardIssues: candidate.key.newHardIssues, unreachableOpeningIds: [...candidate.geo.unreachableOpeningIds] },
      };
    }
  }
  // A verified scene that the save gate refuses is never returned and never repaired by moving unauthorised furniture; it only marks the result unsafe.
  if (!env.gateBlocked && (!best || best.satisfied.length < env.moves.length)) {
    for (const candidate of blocked.slice(0, VERIFY_TOP)) {
      if (timeLeft(env) <= 0) { env.budgetHit ??= 'maxMs'; break; }
      const check = verify(env, candidate.scene, candidate.id);
      if (check.unsafe || check.verdicts.filter(v => v.status === 'satisfied').length <= (best?.satisfied.length ?? 0)) continue;
      env.gateBlocked = true;
      env.gateReport ??= gateGeometry(physical(env, candidate.scene, candidate.geo, candidate.id));
      break;
    }
  }
  return best;
}

function gateGeometry(gate: ReturnType<typeof finalPhysicalSafetyGate>): PlanExecution['geometry'] {
  return { blockingIssues: gate.blocks.length + gate.unsafeWarnings.length, newHardIssues: 0, unreachableOpeningIds: gate.unreachableOpeningIds };
}

/** Identical id set and productIds, protected items deep-equal, every change inside the authorised scope. */
function structurallySafe(env: Env, scene: SceneDocument): boolean {
  const base = env.args.baseline;
  if (scene.items.length !== base.items.length) return false;
  const protectedIds = new Set(env.protectedIds);
  for (const item of scene.items) {
    const before = env.baseById.get(item.id);
    if (!before || before.productId !== item.productId) return false;
    if (isDeepStrictEqual(before, item)) continue;
    if (protectedIds.has(item.id) || !env.scopeIds.has(item.id)) return false;
  }
  return true;
}

/**
 * The COMPLETE verification ledger once per authority entry against the ORIGINAL baseline, reconciled per action (fail closed):
 *  - every bound (intentId, requirementId) x action target needs exactly one verdict row and it must be `satisfied`;
 *  - every prohibition row of every authority entry must be `satisfied`, and each prohibition x target must yield exactly one row;
 *  - `closer` / `farther` clauses additionally need the action's own movement (effect check).
 * Display rows are sliced only after the decision.
 */
function ledgerOf(env: Env, scene: SceneDocument, id: string): { ledgers: Map<string, { intent: ArrangeIntentLike; rows: readonly RequirementVerdict[] }>; unsafe: boolean } {
  const hit = env.ledgerCache.get(id);
  if (hit) return hit;
  const { args } = env;
  const ledgers = new Map<string, { intent: ArrangeIntentLike; rows: readonly RequirementVerdict[] }>();
  let unsafe = false;
  for (const entry of args.validation.authority) {
    const result = verifyAuthoritativeIntentComplete({
      intent: entry.intent, baseline: args.baseline, scene, room: args.room, products: args.products,
      holdOnly: entry.intent.requirements.some(r => 'clause' in r) ? entry.intent.requirements.some(r => r.source === 'prohibition' && r.rule.kind === 'noMove') : true,
      ...(args.viewHeadingRad !== undefined ? { viewHeadingRad: args.viewHeadingRad } : {}),
    });
    ledgers.set(entry.id, { intent: entry.intent, rows: result.requirements });
    if (result.requirements.some(r => (r.source === 'keep' || r.source === 'prohibition') && r.status !== 'satisfied')) unsafe = true;
    for (const requirement of entry.intent.requirements) {
      if (requirement.source !== 'prohibition') continue;
      for (const target of entry.intent.targets) {
        if (result.requirements.filter(r => r.source === 'prohibition' && r.id === requirement.id && r.itemId === target).length !== 1) unsafe = true;
      }
    }
  }
  const out = { ledgers, unsafe };
  env.ledgerCache.set(id, out);
  return out;
}

function verify(env: Env, scene: SceneDocument, id: string): { verdicts: ActionVerdict[]; unsafe: boolean } {
  const hit = env.verifyCache.get(id);
  if (hit) return hit;
  const { args } = env;
  const { ledgers, unsafe } = ledgerOf(env, scene, id);
  const verdicts: ActionVerdict[] = env.moves.map(move => {
    const action = args.validation.plan.actions.find(a => a.id === move.actionId);
    const refs = action?.requirements ?? [];
    let reconciled = refs.length > 0;
    // A1 `maintain`: the clauses must ALSO have held in the original scene (checked against the original ledger, same exact-one-row rule).
    const original = move.mode === 'maintain' ? ledgerOf(env, args.baseline, env.baseId).ledgers : undefined;
    const shown: RequirementVerdict[] = [];
    for (const ref of refs) {
      const rows = (ledgers.get(ref.intentId)?.rows ?? []).filter(r => r.id === ref.requirementId && r.itemId === move.targetId);
      shown.push(...rows);
      for (const r of rows) if (r.status === 'infeasible') env.infeasible.add(move.actionId);
      if (rows.length !== 1 || rows[0]!.status !== 'satisfied') reconciled = false;
      if (original) {
        const before = (original.get(ref.intentId)?.rows ?? []).filter(r => r.id === ref.requirementId && r.itemId === move.targetId);
        if (before.length !== 1 || before[0]!.status !== 'satisfied') reconciled = false;
      }
    }
    for (const { rows } of ledgers.values()) shown.push(...rows.filter(r => r.source === 'prohibition' && r.itemId === move.targetId));
    const moved = movedBy(env, scene, move.targetId);
    const effects = effectsOf(env, scene, move, refs);
    // A1 `move`: the subject itself must have travelled (the clause being true is not enough). `achieve` / `maintain` need no movement.
    const satisfied = reconciled && effects.every(e => e.status === 'satisfied') && (move.mode !== 'move' || moved);
    return { actionId: move.actionId, targetId: move.targetId, mode: move.mode, status: satisfied ? 'satisfied' : 'unmet', requirements: shown.slice(0, DISPLAY_ROWS),
      effect: moved ? 'moved' : 'unchanged', effects };
  });
  const out = { verdicts, unsafe };
  env.verifyCache.set(id, out);
  return out;
}

type ArrangeIntentLike = Extract<ActionPlanValidation, { ok: true }>['authority'][number]['intent'];

/** The subject itself translated (>= 5 mm) between the original and the given scene. */
function movedBy(env: Env, scene: SceneDocument, targetId: string): boolean {
  const before = env.baseById.get(targetId), after = scene.items.find(i => i.id === targetId);
  return !!before && !!after && Math.hypot(after.position.x - before.position.x, after.position.z - before.position.z) >= MOVED_M;
}

/**
 * Effect check of every `closer` / `farther` clause of an action: the clause is evaluated on a context whose baseline is the FINAL scene
 * with the action's moving set put back to its ORIGINAL poses, so "before" is subject-original versus reference-final and the translation
 * is the subject's own. Motion in the wrong direction or pure reference motion cannot satisfy it.
 */
function effectsOf(env: Env, scene: SceneDocument, move: PlannedMove, refs: readonly { intentId: string; requirementId: string }[]): ActionEffect[] {
  const clauses: { requirementId: string; clause: Extract<CanonicalDestination, { kind: 'closer' | 'farther' }> }[] = [];
  for (const ref of refs) {
    const requirement = env.args.validation.authority.find(a => a.id === ref.intentId)?.intent.requirements.find(r => r.id === ref.requirementId);
    const clause = requirement && 'clause' in requirement ? requirement.clause : undefined;
    if (clause && (clause.kind === 'closer' || clause.kind === 'farther')) clauses.push({ requirementId: ref.requirementId, clause });
  }
  if (!clauses.length) return [];
  const moving = env.movingOf.get(move.actionId) ?? new Set([move.targetId]);
  const restored: SceneDocument = { ...scene, items: scene.items.map(i => (moving.has(i.id) ? env.baseById.get(i.id) ?? i : i)) };
  return clauses.map(({ requirementId, clause }) => {
    const result = evaluateDestination(
      { ...env.ctx, baseline: restored, targetRelations: [{ item: move.targetId, destination: [clause] } as LayoutRelation], targetZones: [] }, scene, move.targetId);
    const measure = result.measures.find(m => m.operation === clause.kind);
    return { requirementId, kind: clause.kind, contributionM: r4(measure?.achievedM ?? 0), status: result.status === 'satisfied' ? 'satisfied' : 'unmet' } as ActionEffect;
  });
}

/** A group's cheap score on a scene (requirement progress of the group's own actions). */
const groupScore = (env: Env, scene: SceneDocument, group: readonly PlannedMove[], placements: ReadonlyMap<string, Vec2>) =>
  progressOf(env, scene, group.filter(m => placements.has(m.actionId)).map(m => m.actionId));

/** Intermediate scenes of the greedy baseline must be applicable on their own: no more unsafe issues (BLOCK or unsafe warnings such as
 * ITEM_OVERLAP) than the baseline and no new unreachable opening. */
const greedySafe = (env: Env, geo: Geo) => unsafeOf(geo) <= unsafeOf(env.baseGeo) && geo.unreachableOpeningIds.every(id => env.baseUnreachable.has(id));

/** Greedy sequential baseline: groups in schedule order, each committed to its best SAFE candidate given the committed scene. */
function greedy(env: Env): Incumbent | undefined {
  let placements: ReadonlyMap<string, Vec2> = new Map();
  for (const group of env.groups) {
    if (timeLeft(env) <= 0) { env.budgetHit ??= 'maxMs'; break; }
    const node = { placements, scene: materialize(env, placements) };
    const candidates = group.length > 1 ? jointPlacements(env, group, node, 0, false)
      : (offsetsFor(env, group[0]!, node, 0)).map(o => new Map(placements).set(group[0]!.actionId, o));
    const ranked = candidates.map((next, index) => {
      const scene = materialize(env, next);
      return { next, scene, index, score: groupScore(env, scene, group, next) };
    });
    // A1: an `achieve` / `maintain` action whose clauses already hold on the committed scene needs no movement: staying put competes
    // (and wins ties), so a satisfied relation is never disturbed for nothing.
    if (group.length === 1 && group[0]!.mode !== 'move') {
      const score = progressOf(env, node.scene, [group[0]!.actionId]);
      ranked.push({ next: new Map(placements), scene: node.scene, index: -1, score });
    }
    ranked.splice(0, ranked.length, ...ranked.filter(c => c.score > 0).sort((a, b) => b.score - a.score || a.index - b.index));
    for (const c of ranked) {
      const geo = geometric(env, c.scene);
      if (!geo) break;
      if (greedySafe(env, geo)) { placements = c.next; break; }
    }
  }
  return finalize(env, [materialize(env, placements)]);
}

/** One beam pass (fresh from the baseline: no progress carries across attempts). Returns every validated complete leaf. */
function beam(env: Env, attempt: number, width: number, order: readonly (readonly PlannedMove[])[] = env.groups): SceneDocument[] {
  const initial: Node = { placements: new Map(), scene: env.args.baseline, id: env.baseId, progress: 0, soft: softOf(env.baseGeo), disp: 0 };
  let states: Node[] = [initial];
  let leaves: SceneDocument[] = [];
  order.forEach((group, step) => {
    const last = step === order.length - 1;
    const seen = new Set<string>();
    const children: Node[] = [];
    for (const state of states) {
      if (timeLeft(env) <= 0) { env.budgetHit ??= 'maxMs'; break; }
      for (const placements of expand(env, group, state, attempt)) {
        const scene = materialize(env, placements);
        const id = candidateIdOf(scene);
        if (seen.has(id)) continue;
        seen.add(id);
        children.push({ placements, scene, id, progress: progressOf(env, scene, placements.keys()), soft: 0, disp: dispOf(placements) });
      }
    }
    children.sort((a, b) => b.progress - a.progress || a.disp - b.disp || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const distinct = new Set<string>();
    const shortlist: Node[] = [];
    const room = width * (last ? 6 : 3);
    for (const child of children) {
      const cell = cellKey(env, child.scene, child.placements);
      if (distinct.has(cell)) continue;
      distinct.add(cell);
      shortlist.push(child);
      if (shortlist.length >= room) break;
    }
    const validated: Node[] = [];
    for (const child of shortlist) {
      const geo = geometric(env, child.scene);
      if (!geo) break;
      validated.push({ ...child, soft: softOf(geo) });
    }
    validated.sort(nodeOrder);
    if (last) leaves = validated.map(n => n.scene);
    states = validated.slice(0, width);
  });
  return leaves;
}

// -- assembly ------------------------------------------------------------------------------------------------------------------------------

function assemble(env: Env, outcome: PlanOutcome, strategy: PlanExecution['trace']['strategy'], backtracks: number, width: number,
  incumbent: Incumbent | undefined, unmetReason?: PlanExecution['unmetReason'], refusal?: PlanExecution['refusal']): PlanExecution {
  const { args } = env;
  const actionIds = env.moves.map(m => m.actionId);
  const base: Pick<PlanExecution, 'trace'> = {
    trace: { strategy, groups: env.groups.length, evaluations: env.evals, backtracks, beamWidth: width, ...(env.budgetHit ? { budgetHit: env.budgetHit } : {}), ms: r2(now() - env.started),
      ...(env.replanTrace ? { replan: { ...env.replanTrace } } : {}) },
  };
  // S3.3: a search the replan phase could not rescue says so (a no-scene result only; partial / satisfied carry their own reasons).
  const exhausted = env.replanTrace?.attempted && !env.replanTrace.improved && (outcome === 'not_found' || outcome === 'budget_exhausted') && !refusal
    ? { code: 'REPLAN_EXHAUSTED' } : refusal;
  if (!incumbent || (outcome !== 'satisfied' && outcome !== 'partial')) {
    // Nothing safe and useful: the original scene. Requirement detail comes from the baseline measurement; no action counts as satisfied.
    const check = verify(env, args.baseline, env.baseId);
    return {
      outcome, scene: args.baseline, applicable: false, requiresApproval: false, satisfiedActionIds: [], unmetActionIds: actionIds,
      verdicts: check.verdicts.map(v => ({ ...v, status: 'unmet' as const })),
      geometry: outcome === 'unsafe' && env.gateReport ? env.gateReport : { blockingIssues: env.baseBlocks, newHardIssues: 0, unreachableOpeningIds: [...env.baseUnreachable] },
      ...(unmetReason ? { unmetReason } : {}), ...(exhausted ? { refusal: exhausted } : {}), ...base,
    };
  }
  // S3.3: a scene that came from the replan phase is never silently applicable: the user approves it (also when it satisfies every action).
  const replanned = env.replanTrace?.improved === true;
  return {
    outcome, scene: incumbent.scene, applicable: outcome === 'satisfied' && !replanned, requiresApproval: outcome === 'partial' || replanned,
    satisfiedActionIds: incumbent.satisfied, unmetActionIds: incumbent.unmet, verdicts: incumbent.verdicts, geometry: incumbent.geometry,
    ...(unmetReason ? { unmetReason } : {}), ...base,
  };
}

function decide(env: Env, incumbent: Incumbent | undefined, exhaustedByBudget: boolean): { outcome: PlanOutcome; reason?: PlanExecution['unmetReason'] } {
  const reasonFor = (unmet: readonly string[]): PlanExecution['unmetReason'] =>
    unmet.some(id => env.infeasible.has(id)) ? 'infeasible' : exhaustedByBudget ? 'budget_exhausted' : 'not_found';
  if (incumbent && incumbent.satisfied.length === env.moves.length) return { outcome: 'satisfied' };
  if (incumbent && incumbent.satisfied.length > 0) return { outcome: 'partial', reason: reasonFor(incumbent.unmet) };
  if (env.gateBlocked) return { outcome: 'unsafe' };
  if (env.infeasible.size > 0) return { outcome: 'infeasible' };
  return { outcome: exhaustedByBudget ? 'budget_exhausted' : 'not_found' };
}

function betterIncumbent(a: Incumbent | undefined, b: Incumbent | undefined): Incumbent | undefined {
  if (!a || !b) return a ?? b;
  if (a.satisfied.length !== b.satisfied.length) return b.satisfied.length > a.satisfied.length ? b : a;
  const order = compareObjectiveKeys(b.key, a.key);
  return order < 0 || (order === 0 && b.id < a.id) ? b : a;
}

function refusal(args: PlanExecutionArgs, outcome: PlanOutcome, started: number, why: { code: string; detail?: string }): PlanExecution {
  const moves = args.validation.moves;
  return {
    outcome, refusal: why, scene: args.baseline, applicable: false, requiresApproval: false, satisfiedActionIds: [], unmetActionIds: moves.map(m => m.actionId),
    verdicts: moves.map(m => ({ actionId: m.actionId, targetId: m.targetId, status: 'unmet' as const, mode: m.mode, requirements: [], effect: 'unchanged' as const, effects: [] })),
    geometry: { blockingIssues: 0, newHardIssues: 0, unreachableOpeningIds: [] },
    trace: { strategy: 'refused', groups: args.validation.groups.length, evaluations: 0, backtracks: 0, beamWidth: 0, ms: r2(now() - started),
      ...(args.replan ? { replan: { attempted: false, phases: 0, evaluations: 0, improved: false } } : {}) },
  };
}

export function executeActionPlan(args: PlanExecutionArgs): PlanExecution {
  const started = now();
  const { validation, baseline, room, products, policy } = args;
  // Immutable binding: the validation is only valid for the design, revision and scene snapshot it was computed for.
  const { binding, current } = { binding: validation.binding, current: args.current };
  if (!binding || !isDeepStrictEqual(planBindingOf(validation), binding) || current.designId !== binding.designId) return refusal(args, 'rejected', started, { code: 'BINDING', detail: 'binding' });
  if (current.version !== binding.baseVersion || sceneDigestOf(current.scene) !== binding.sceneDigest) return refusal(args, 'stale', started, { code: 'STALE', detail: 'current' });
  if (sceneDigestOf(baseline) !== binding.sceneDigest) return refusal(args, 'rejected', started, { code: 'BINDING', detail: 'baseline' });
  const checkedBudget = validatePlanBudget(args.budget);
  if (!checkedBudget.ok) return refusal(args, 'rejected', started, { code: 'INVALID_BUDGET', detail: checkedBudget.field });
  // A policy that does not cover every planned target guarantees restriction breaches: refuse instead of searching.
  if (validation.scopeIds.some(id => !policy.scope.has(id)) || (policy.targeted && validation.moves.some(m => !policy.targeted!.ids.has(m.targetId)))) {
    return refusal(args, 'rejected', started, { code: 'POLICY', detail: 'scope' });
  }
  const budget: PlanBudget = checkedBudget.budget;
  const moves = validation.moves;
  const moveOf = new Map(moves.map(m => [m.actionId, m] as const));
  const groups = validation.groups.map(g => g.actionIds.flatMap(id => moveOf.get(id) ?? []));
  const relations = moves.map(m => ({ item: m.targetId, destination: [...m.destination] }) as LayoutRelation);
  const intent = args.intent;
  const graph = buildRelationGraph({
    entities: args.entities, products, baseline, relations,
    intent: { mode: intent.mode, scopeIds: intent.scopeIds, lockedIds: intent.lockedIds, ...(intent.referenceId ? { referenceId: intent.referenceId } : {}) },
    options: DEFAULT_GRAPH_OPTIONS,
  });
  const ctx: ObjectiveContext = {
    ...(args.viewHeadingRad !== undefined ? { viewHeadingRad: args.viewHeadingRad } : {}),
    room, products, baseline, completeness: args.completeness, targetRelations: relations, targetZones: [],
  };
  const previousAnchors = previousAnchorsOf(baseline), previousSurfaceBindings = previousSurfaceBindingsOf(baseline);
  const baseGeo: Geo = {
    validation: validateScene(room, baseline, products as Map<string, ProductDims>, { previousAnchors, previousSurfaceBindings, walkwayWidth: BASELINE_WALKWAY_M }),
    unreachableOpeningIds: layoutUnreachableOpenings({ room, products: products as Map<string, ProductDims> }, baseline),
  };
  const baseId = candidateIdOf(baseline);
  const env: Env = {
    args, budget, started, evals: 1, budgetHit: undefined, moves, groups, ctx, graph,
    movingOf: new Map(moves.map(m => [m.actionId, movingSetOf(baseline, m.targetId)] as const)),
    baseGeo, baseId, baseUnreachable: new Set(baseGeo.unreachableOpeningIds), baseBlocks: blocksOf(baseGeo),
    geoCache: new Map([[baseId, baseGeo]]), verifyCache: new Map(), ledgerCache: new Map(), infeasible: new Set(),
    scopeIds: new Set(validation.scopeIds), protectedIds: validation.protectedIds, baseById: new Map(baseline.items.map(i => [i.id, i] as const)),
    previousAnchors, previousSurfaceBindings, gateBlocked: false, physicalCache: new Map(), gateReport: undefined,
    widen: undefined, blockerIds: args.replan ? new Set() : undefined,
    replanTrace: args.replan ? { attempted: false, phases: 0, evaluations: 0, improved: false } : undefined,
  };
  // Intrinsic infeasibility (the evaluator proves a clause impossible whatever the pose): read once on the unchanged scene.
  progressOf(env, baseline, moves.map(m => m.actionId));

  // The save gate applies to what could be returned. A baseline that already fails it (an inherited blocker or unreachable opening) is
  // repaired only by moving a target that is itself named by a blocker; otherwise nothing is searched and nothing unauthorised moves.
  // S2.3 A2: the gate is the physical-safety gate (inherited overlaps count), so an overlap between two fixed items refuses the plan.
  const baseGate = physical(env, baseline, baseGeo, baseId);
  if (!baseGate.passed) {
    const moving = new Set([...env.movingOf.values()].flatMap(set => [...set]));
    if (![...baseGate.blocks, ...baseGate.unsafeWarnings].some(issue => issue.itemIds.some(id => moving.has(id)))) {
      env.gateReport = gateGeometry(baseGate);
      return assemble(env, 'unsafe', 'refused', 0, 0, undefined, undefined, { code: 'UNSAFE_BASELINE' });
    }
  }

  if (moves.length === 1) {
    const move = moves[0]!;
    const exec = runTargetedExecutor({
      room, products, baseline, intent, policy, entities: args.entities, completeness: args.completeness, targets: [move.targetId], clauses: [...move.destination],
      timeLeftMs: () => timeLeft(env),
      evaluations: { remaining: () => budget.maxSceneEvaluations - env.evals, consume: () => { env.evals++; } },
      baselineGeometric: baseGeo,
      ...(args.viewHeadingRad !== undefined ? { viewHeadingRad: args.viewHeadingRad } : {}),
    });
    // The nested winner's geometry was already counted: finalisation reuses it instead of validating (and counting) it again.
    env.geoCache.set(exec.winnerId, { validation: exec.result.validation, unreachableOpeningIds: [...exec.result.unreachableOpeningIds] });
    if (exec.adaptive.status === 'deadline') env.budgetHit ??= 'maxMs';
    else if (env.evals >= budget.maxSceneEvaluations && (exec.adaptive.status === 'not_found')) env.budgetHit ??= 'maxSceneEvaluations';
    if (exec.adaptive.status === 'infeasible') env.infeasible.add(move.actionId);
    const incumbent = finalize(env, [exec.result.scene]);
    const verdict = decide(env, incumbent, env.budgetHit !== undefined);
    return assemble(env, verdict.outcome, 'fast', 0, 1, incumbent, verdict.reason);
  }

  const greedyResult = greedy(env);
  if (args.greedy || (greedyResult && greedyResult.satisfied.length === moves.length)) {
    const verdict = decide(env, greedyResult, env.budgetHit !== undefined);
    return assemble(env, verdict.outcome, 'greedy', 0, 1, greedyResult, verdict.reason);
  }
  let best = greedyResult;
  let width = budget.beamWidth, backtracks = 0;
  for (let attempt = 0; attempt <= budget.maxBacktracks; attempt++) {
    width = budget.beamWidth * 2 ** attempt;
    if (attempt > 0) backtracks++;
    best = betterIncumbent(best, finalize(env, beam(env, attempt, width)));
    if ((best && best.satisfied.length === moves.length) || env.budgetHit) break;
  }
  let verdict = decide(env, best, env.budgetHit !== undefined);
  if (env.replanTrace && replanEligible({ outcome: verdict.outcome, unmetReason: verdict.reason, budgetSpent: env.budgetHit !== undefined || timeLeft(env) <= 0 || env.evals >= budget.maxSceneEvaluations, greedyOnly: false })) {
    // The base decision is final unless the replan finds a strictly better verified incumbent: the search state the replan touches
    // (proven infeasibility, gate marks, budget marks) is restored when it does not.
    const saved = { infeasible: new Set(env.infeasible), gateBlocked: env.gateBlocked, gateReport: env.gateReport };
    const replanned = replanSearch(env, best, Math.min(32, budgetWidthOf(env)));
    if (replanned.improved) {
      best = replanned.best;
      verdict = decide(env, best, env.budgetHit !== undefined);
    } else {
      env.infeasible = saved.infeasible; env.gateBlocked = saved.gateBlocked; env.gateReport = saved.gateReport;
    }
  }
  return assemble(env, verdict.outcome, 'beam', backtracks, width, best, verdict.reason);
}

/** Width of the last base beam pass (the widest the base search used). */
const budgetWidthOf = (env: Env) => env.budget.beamWidth * 2 ** env.budget.maxBacktracks;

/**
 * S3.3: bounded replanning over the SAME search state, evaluation counter and wall clock as the base search (no fresh budget, no restart of
 * the base attempts). Evidence: the unmet actions of the incumbent (all actions without one) and the items named by NEW unsafe issues of
 * the rejected candidates mark the BLOCKED actions. Phases, each one beam pass + the unchanged final gate / verifier:
 *   1. every alternative dependency-compatible group order (blocked groups first, reversed, further topological orders; `jointWith` groups stay whole),
 *   2. widened candidate lists and adaptive probes for the blocked actions only, in the original order and in the best alternative order.
 * The incumbent is replaced only by a strictly better verified one.
 */
function replanSearch(env: Env, base: Incumbent | undefined, width: number): { best: Incumbent | undefined; improved: boolean } {
  const trace = env.replanTrace!;
  trace.attempted = true;
  const evalsBefore = env.evals;
  const blocked = new Set(base ? base.unmet : env.moves.map(m => m.actionId));
  for (const [actionId, set] of env.movingOf) if ([...(env.blockerIds ?? [])].some(id => set.has(id))) blocked.add(actionId);
  const groupMeta = env.args.validation.groups;
  const blockedGroups = new Set(env.groups.flatMap((g, i) => (g.some(m => blocked.has(m.actionId)) ? [i] : [])));
  let best = base;
  const attempt = env.budget.maxBacktracks;
  const run = (order: readonly (readonly PlannedMove[])[], widen: ReadonlySet<string> | undefined, w: number): boolean => {
    if (trace.phases >= REPLAN_MAX_PHASES || env.budgetHit || timeLeft(env) <= 0) return true;
    trace.phases++;
    env.widen = widen;
    const found = finalize(env, beam(env, attempt, w, order));
    env.widen = undefined;
    if (strictlyBetter(best, found)) best = found;
    return best !== undefined && best.satisfied.length === env.moves.length;
  };
  const orders = alternativeOrders(groupMeta, blockedGroups);
  let done = false;
  for (const order of orders) {
    if (run(order.map(i => env.groups[i]!), undefined, width)) { done = true; break; }
  }
  if (!done && !run(env.groups, blocked, Math.min(32, width * 2))) {
    if (orders[0]) run(orders[0].map(i => env.groups[i]!), blocked, Math.min(32, width * 2));
  }
  trace.evaluations = env.evals - evalsBefore;
  trace.improved = best !== base;
  return { best, improved: trace.improved };
}
