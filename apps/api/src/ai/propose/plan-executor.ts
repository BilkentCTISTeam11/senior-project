import { isDeepStrictEqual } from 'node:util';
import {
  adaptiveDestinationOffsets, buildRelationGraph, candidateIdOf, compareObjectiveKeys, DEFAULT_GRAPH_OPTIONS, destinationOffsets, evaluateDestination,
  isUnsafeLayoutIssue, layoutUnreachableOpenings, previousAnchorsOf, previousSurfaceBindingsOf, selectLayout, validateScene,
  type CandidateInput, type CompletenessSpec, type GraphEntity, type LayoutRelation, type ObjectiveContext, type ObjectiveKey,
  type PreservationPolicy, type ProductDims, type RelationGraph,
} from '@keyif/scene-engine';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import type { ActionPlanValidation, PlannedMove } from './action-plan';
import type { ArrangeIntent } from './arrange-intent';
import { verifyAuthoritativeIntent, type RequirementVerdict } from './authoritative-intent';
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

export interface PlanExecutionArgs {
  validation: Extract<ActionPlanValidation, { ok: true }>;
  currentVersion: number;
  currentScene: SceneDocument;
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
}

export type PlanOutcome =
  | 'satisfied' | 'partial' | 'infeasible' | 'not_found' | 'budget_exhausted'
  | 'unsupported' | 'contradictory' | 'unresolved' | 'stale' | 'rejected';

export interface ActionVerdict {
  actionId: string;
  targetId: string;
  status: 'satisfied' | 'unmet';
  requirements: readonly RequirementVerdict[];
}

export interface PlanExecution {
  outcome: PlanOutcome;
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
  };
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
  infeasible: Set<string>;
  scopeIds: ReadonlySet<string>;
  protectedIds: readonly string[];
  baseById: ReadonlyMap<string, SceneDocument['items'][number]>;
  previousAnchors: ReturnType<typeof previousAnchorsOf>;
  previousSurfaceBindings: ReturnType<typeof previousSurfaceBindingsOf>;
}

const blocksOf = (geo: Geo) => geo.validation.issues.filter(issue => issue.severity === 'BLOCK').length;
/** BLOCK issues plus the warnings every layout selector treats as unsafe (e.g. ITEM_OVERLAP), as `isUnsafeLayoutIssue` defines them. */
const unsafeOf = (geo: Geo) => geo.validation.issues.filter(isUnsafeLayoutIssue).length;
const softOf = (geo: Geo) => unsafeOf(geo) + geo.unreachableOpeningIds.length;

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
    total += STATUS_RANK[status] ?? 0;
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
  if (attempt > 0 || !reachesAlone) {
    const ctx = contexts[contexts.length - 1]!;
    let probes = 0;
    const probe = () => probes < ADAPTIVE_PROBES && timeLeft(env) > 0 && (probes++, true);
    lists.push([...adaptiveDestinationOffsets(ctx, item, probe)]);
  }
  const cap = env.budget.maxCandidatesPerAction * (1 + attempt);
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
  let best: Incumbent | undefined;
  for (const candidate of gated.slice(0, VERIFY_TOP)) {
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
  return best;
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

/** `verifyAuthoritativeIntent` once per authority entry against the ORIGINAL baseline; verdicts mapped to actions by target. */
function verify(env: Env, scene: SceneDocument, id: string): { verdicts: ActionVerdict[]; unsafe: boolean } {
  const hit = env.verifyCache.get(id);
  if (hit) return hit;
  const { args } = env;
  const results = args.validation.authority.map(entry => ({
    id: entry.id,
    result: verifyAuthoritativeIntent({
      intent: entry.intent, baseline: args.baseline, scene, room: args.room, products: args.products,
      holdOnly: entry.intent.requirements.some(r => 'clause' in r) ? entry.intent.requirements.some(r => r.source === 'prohibition' && r.rule.kind === 'noMove') : true,
      ...(args.viewHeadingRad !== undefined ? { viewHeadingRad: args.viewHeadingRad } : {}),
    }),
  }));
  const unsafe = results.some(({ result }) => result.requirements.some(r => (r.source === 'keep' || r.source === 'prohibition') && r.status === 'unmet'));
  const verdicts: ActionVerdict[] = env.moves.map(move => {
    const action = args.validation.plan.actions.find(a => a.id === move.actionId);
    const bound = new Set((action?.requirements ?? []).map(ref => JSON.stringify([ref.intentId, ref.requirementId])));
    const requirements = results.flatMap(({ id: intentId, result }) => result.requirements.filter(r =>
      r.itemId === move.targetId && (r.source === 'prohibition' || bound.has(JSON.stringify([intentId, r.id])))));
    for (const r of requirements) if (r.status === 'infeasible') env.infeasible.add(move.actionId);
    const satisfied = requirements.length > 0 && requirements.every(r => r.status === 'satisfied');
    return { actionId: move.actionId, targetId: move.targetId, status: satisfied ? 'satisfied' : 'unmet', requirements };
  });
  const out = { verdicts, unsafe };
  env.verifyCache.set(id, out);
  return out;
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
    const node = { placements, scene: materialize(env, placements) };
    const candidates = group.length > 1 ? jointPlacements(env, group, node, 0, false)
      : (offsetsFor(env, group[0]!, node, 0)).map(o => new Map(placements).set(group[0]!.actionId, o));
    const ranked = candidates.map((next, index) => {
      const scene = materialize(env, next);
      return { next, scene, index, score: groupScore(env, scene, group, next) };
    }).filter(c => c.score > 0).sort((a, b) => b.score - a.score || a.index - b.index);
    for (const c of ranked) {
      const geo = geometric(env, c.scene);
      if (!geo) break;
      if (greedySafe(env, geo)) { placements = c.next; break; }
    }
  }
  return finalize(env, [materialize(env, placements)]);
}

/** One beam pass (fresh from the baseline: no progress carries across attempts). Returns every validated complete leaf. */
function beam(env: Env, attempt: number, width: number): SceneDocument[] {
  const initial: Node = { placements: new Map(), scene: env.args.baseline, id: env.baseId, progress: 0, soft: softOf(env.baseGeo), disp: 0 };
  let states: Node[] = [initial];
  let leaves: SceneDocument[] = [];
  env.groups.forEach((group, step) => {
    const last = step === env.groups.length - 1;
    const seen = new Set<string>();
    const children: Node[] = [];
    for (const state of states) {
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
  incumbent: Incumbent | undefined, unmetReason?: PlanExecution['unmetReason']): PlanExecution {
  const { args } = env;
  const actionIds = env.moves.map(m => m.actionId);
  const base: Pick<PlanExecution, 'trace'> = {
    trace: { strategy, groups: env.groups.length, evaluations: env.evals, backtracks, beamWidth: width, ...(env.budgetHit ? { budgetHit: env.budgetHit } : {}), ms: r2(now() - env.started) },
  };
  if (!incumbent || (outcome !== 'satisfied' && outcome !== 'partial')) {
    // Nothing safe and useful: the original scene. Requirement detail comes from the baseline measurement; no action counts as satisfied.
    const check = verify(env, args.baseline, env.baseId);
    return {
      outcome, scene: args.baseline, applicable: false, requiresApproval: false, satisfiedActionIds: [], unmetActionIds: actionIds,
      verdicts: check.verdicts.map(v => ({ ...v, status: 'unmet' as const })),
      geometry: { blockingIssues: env.baseBlocks, newHardIssues: 0, unreachableOpeningIds: [...env.baseUnreachable] },
      ...(unmetReason ? { unmetReason } : {}), ...base,
    };
  }
  return {
    outcome, scene: incumbent.scene, applicable: outcome === 'satisfied', requiresApproval: outcome === 'partial',
    satisfiedActionIds: incumbent.satisfied, unmetActionIds: incumbent.unmet, verdicts: incumbent.verdicts, geometry: incumbent.geometry,
    ...(unmetReason ? { unmetReason } : {}), ...base,
  };
}

function decide(env: Env, incumbent: Incumbent | undefined, exhaustedByBudget: boolean): { outcome: PlanOutcome; reason?: PlanExecution['unmetReason'] } {
  const reasonFor = (unmet: readonly string[]): PlanExecution['unmetReason'] =>
    unmet.some(id => env.infeasible.has(id)) ? 'infeasible' : exhaustedByBudget ? 'budget_exhausted' : 'not_found';
  if (incumbent && incumbent.satisfied.length === env.moves.length) return { outcome: 'satisfied' };
  if (incumbent && incumbent.satisfied.length > 0) return { outcome: 'partial', reason: reasonFor(incumbent.unmet) };
  if (env.infeasible.size > 0) return { outcome: 'infeasible' };
  return { outcome: exhaustedByBudget ? 'budget_exhausted' : 'not_found' };
}

function betterIncumbent(a: Incumbent | undefined, b: Incumbent | undefined): Incumbent | undefined {
  if (!a || !b) return a ?? b;
  if (a.satisfied.length !== b.satisfied.length) return b.satisfied.length > a.satisfied.length ? b : a;
  const order = compareObjectiveKeys(b.key, a.key);
  return order < 0 || (order === 0 && b.id < a.id) ? b : a;
}

function refusal(args: PlanExecutionArgs, outcome: PlanOutcome, started: number): PlanExecution {
  const moves = args.validation.moves;
  return {
    outcome, scene: args.baseline, applicable: false, requiresApproval: false, satisfiedActionIds: [], unmetActionIds: moves.map(m => m.actionId),
    verdicts: moves.map(m => ({ actionId: m.actionId, targetId: m.targetId, status: 'unmet' as const, requirements: [] })),
    geometry: { blockingIssues: 0, newHardIssues: 0, unreachableOpeningIds: [] },
    trace: { strategy: 'refused', groups: args.validation.groups.length, evaluations: 0, backtracks: 0, beamWidth: 0, ms: r2(now() - started) },
  };
}

export function executeActionPlan(args: PlanExecutionArgs): PlanExecution {
  const started = now();
  const { validation, baseline, room, products, policy } = args;
  if (args.currentVersion !== validation.plan.baseVersion || !isDeepStrictEqual(args.currentScene, baseline)) return refusal(args, 'stale', started);
  // A policy that does not cover every planned target guarantees restriction breaches: refuse instead of searching.
  if (validation.scopeIds.some(id => !policy.scope.has(id)) || (policy.targeted && validation.moves.some(m => !policy.targeted!.ids.has(m.targetId)))) {
    return refusal(args, 'rejected', started);
  }
  const budget: PlanBudget = { ...DEFAULT_PLAN_BUDGET, ...args.budget };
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
    geoCache: new Map([[baseId, baseGeo]]), verifyCache: new Map(), infeasible: new Set(),
    scopeIds: new Set(validation.scopeIds), protectedIds: validation.protectedIds, baseById: new Map(baseline.items.map(i => [i.id, i] as const)),
    previousAnchors, previousSurfaceBindings,
  };
  // Intrinsic infeasibility (the evaluator proves a clause impossible whatever the pose): read once on the unchanged scene.
  progressOf(env, baseline, moves.map(m => m.actionId));

  if (moves.length === 1) {
    const move = moves[0]!;
    const exec = runTargetedExecutor({
      room, products, baseline, intent, policy, entities: args.entities, completeness: args.completeness, targets: [move.targetId], clauses: [...move.destination],
      timeLeftMs: () => timeLeft(env),
      ...(args.viewHeadingRad !== undefined ? { viewHeadingRad: args.viewHeadingRad } : {}),
    });
    env.evals += exec.candidates;
    if (exec.adaptive.status === 'deadline') env.budgetHit ??= 'maxMs';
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
  const verdict = decide(env, best, env.budgetHit !== undefined);
  return assemble(env, verdict.outcome, 'beam', backtracks, width, best, verdict.reason);
}
