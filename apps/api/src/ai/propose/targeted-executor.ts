import {
  adaptiveDestinationCandidates, buildRelationGraph, candidateIdOf, convexCorners, footprintCorners, footprintOf, itemDims, polygonDistance, DEFAULT_GRAPH_OPTIONS, DESIGN_STANDARDS, destinationCandidates, evaluateDestination, intentOutcomeOf, layoutUnreachableOpenings,
  previousAnchorsOf, previousSurfaceBindingsOf, selectLayout, templateById, validateScene, wrapAngle,
  type CandidateInput, type DestinationCandidate, type CompletenessSpec, type GraphEntity, type IntentOutcome, type LayoutRelation, type LayoutResult, type ObjectiveContext,
  type PreservationPolicy, type ProductDims, type RelationGraph, type CanonicalDestination,
} from '@keyif/scene-engine';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import type { ArrangeIntent } from './arrange-intent';
import { AiProposalFailedException } from './propose.errors';

/**
 * S1.4 W2: the TARGETED EXECUTOR. Direct, bounded execution of a fully specified targeted move, with NO relations (A5) call and NO
 * dependence on the experimental hierarchical optimizer (`AI_HIERARCHICAL_LAYOUT`).
 *
 * Why: the legacy solver never reads `destination`; destinations are realised only by the hierarchical optimizer, which the env schema
 * forbids in production. So a structured destination that the chat tool already resolved (`canonicalDestination`) was not executed at all
 * outside dev/bench. The executor closes that gap with existing pieces only: `destinationOffsets` (reference-directed translations), the
 * engine's own validation (`validateScene` + `layoutUnreachableOpenings`), the objective (`prepareObjective` through `selectLayout`)
 * and the same targeted `PreservationPolicy` (locks, prohibitions, requireChange) the pool uses. Candidates are the baseline plus the
 * target(s) (and everything resting on them) translated; every other item keeps its exact pose by construction.
 *
 * Env `AI_TARGETED_EXECUTOR` = on (default when unset) | shadow | off (the kill switch). off: nothing runs. shadow: the legacy path decides, the executor runs on the side
 * and only a trace comparison is recorded. on: for an ELIGIBLE request the executor's winner is the applied result (A5 is skipped).
 * Production-allowed and ON by default (owner decision 2026-12-09: production runs the measured configuration); `off` is the kill switch.
 */
export type TargetedExecutorMode = 'off' | 'shadow' | 'on';
export function targetedExecutorMode(env: NodeJS.ProcessEnv = process.env): TargetedExecutorMode {
  const v = (env.AI_TARGETED_EXECUTOR ?? '').trim().toLowerCase();
  // Owner decision 2026-12-09: ON unless set. `off` (and `shadow`) stay honoured everywhere as the kill switch; any other value reads as off (the env schema fails startup first).
  if (v === '') return 'on';
  return v === 'shadow' || v === 'on' ? v : 'off';
}

/**
 * The destination kinds the executor realises. (`DestinationSchema` has no zone / centeredOn-item clause: those stay with A5.)
 * FIX-01 Part 5: facing / beside / against_wall / rotate turn the target, so a candidate is a RIGID motion (turn about the target's
 * centre, then translate) of the target and everything resting on it.
 */
export const EXECUTOR_KINDS: ReadonlySet<string> = new Set(['closer', 'farther', 'near', 'distance', 'displacement', 'between', 'facing', 'beside', 'against_wall', 'rotate', 'in_front_of', 'corner', 'opposite', 'away_from_wall']);
/** Hard bound on the candidates one execution may evaluate (baseline included). */
export const EXECUTOR_MAX_CANDIDATES = 96;
/** Candidates reserved for the +-1 / 2.5 cm refinement around the first winner (per target). */
const REFINE_STEPS_M: readonly number[] = [-0.025, -0.01, 0.01, 0.025];
const BASELINE_WALKWAY_M = 0.6;
export const EXECUTOR_ADAPTIVE_MAX_PROBES = 96;
export const EXECUTOR_ADAPTIVE_MAX_CANDIDATES = 32;
const ADAPTIVE_RANK_BATCH = 3;

const now = () => globalThis.performance?.now?.() ?? Date.now();
const r2 = (ms: number) => Math.round(ms * 100) / 100;
type Vec2 = [number, number];

export type ExecutorIneligible = 'NO_CANONICAL' | 'EXTRA_CONSTRAINTS' | 'REQUESTED_ADDITIONS' | 'UNSUPPORTED_KIND' | 'NO_TARGET' | 'TARGET_NOT_MOVABLE' | 'REFERENCE_MISSING' | 'REFERENCE_IS_TARGET' | 'BETWEEN_SAME_REFERENCE' | 'BESIDE_BOTH_COUNT' | 'CORNER_INVALID';
export interface ExecutorEligibility { eligible: boolean; reason?: ExecutorIneligible; clauses: CanonicalDestination[]; targets: string[] }

const referenceIdsOf = (clauses: readonly CanonicalDestination[]): string[] =>
  [...new Set(clauses.flatMap((c) => [('referenceId' in c ? c.referenceId : undefined), ('otherReferenceId' in c ? c.otherReferenceId : undefined)]).filter((x): x is string => typeof x === 'string'))];

/** The moving set of a target: itself and everything resting on it (parentItemId chain). */
export function movingSetOf(scene: SceneDocument, id: string): Set<string> {
  const ids = new Set([id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const i of scene.items) if (i.parentItemId && ids.has(i.parentItemId) && !ids.has(i.id)) { ids.add(i.id); grew = true; }
  }
  return ids;
}

/**
 * Whether the request is FULLY SPECIFIED for the executor: a canonical destination of supported kinds for every target, no spatial
 * constraint left over (`extraConstraints` needs A5), every reference a present item that is not itself moving, and targets the engine's
 * own translation may move (a FLOOR item that is not part of a run / slot / host / composition). Pure.
 */
export function executorEligibility(args: {
  canonicalDestination?: readonly CanonicalDestination[]; extraConstraints?: readonly string[]; moveItemIds?: readonly string[]; working: SceneDocument;
  requestedAdditions?: boolean;
  /** FIX-01 Part 7: the room's wall openings; an `openingId` the room lacks is `REFERENCE_MISSING`. Absent: not checked. */
  openings?: readonly { id: string }[];
  /** FIX-01 Part 9: the room polygon; a `corner` clause must name a convex vertex of it. Absent: not checked. */
  floorPolygon?: readonly (readonly [number, number])[];
}): ExecutorEligibility {
  const clauses = [...(args.canonicalDestination ?? [])];
  const out = (reason: ExecutorIneligible, targets: string[] = []): ExecutorEligibility => ({ eligible: false, reason, clauses, targets });
  if (!clauses.length) return out('NO_CANONICAL');
  if (args.extraConstraints?.length) return out('EXTRA_CONSTRAINTS');
  if (args.requestedAdditions) return out('REQUESTED_ADDITIONS');
  if (clauses.some((c) => !EXECUTOR_KINDS.has(c.kind))) return out('UNSUPPORTED_KIND');
  const targets = [...new Set(args.moveItemIds ?? [])].filter((id) => args.working.items.some((i) => i.id === id));
  if (!targets.length || targets.length !== new Set(args.moveItemIds ?? []).size) return out('NO_TARGET', targets);
  const moving = new Set(targets.flatMap((t) => [...movingSetOf(args.working, t)]));
  for (const id of targets) {
    const item = args.working.items.find((i) => i.id === id)!;
    if (item.anchor !== 'FLOOR' || item.runId || item.slot || item.host || item.compositionId) return out('TARGET_NOT_MOVABLE', targets);
  }
  for (const id of moving) {
    const item = args.working.items.find((i) => i.id === id)!;
    if (!targets.includes(id) && !(item.anchor === 'SURFACE' && item.parentItemId && moving.has(item.parentItemId))) return out('TARGET_NOT_MOVABLE', targets);
  }
  for (const ref of referenceIdsOf(clauses)) {
    if (!args.working.items.some((i) => i.id === ref)) return out('REFERENCE_MISSING', targets);
    if (moving.has(ref)) return out('REFERENCE_IS_TARGET', targets);
  }
  if (args.openings && clauses.some((c) => 'openingId' in c && c.openingId !== undefined && !args.openings!.some((o) => o.id === c.openingId))) return out('REFERENCE_MISSING', targets);
  if (clauses.some((c) => c.kind === 'between' && c.referenceId === c.otherReferenceId)) return out('BETWEEN_SAME_REFERENCE', targets);
  // FIX-01 Part 9: `beside both` is for exactly two targets (one per side); a corner index must be a convex vertex of the room.
  if (clauses.some((c) => c.kind === 'beside' && c.side === 'both') && targets.length !== 2) return out('BESIDE_BOTH_COUNT', targets);
  if (args.floorPolygon && clauses.some((c) => c.kind === 'corner' && c.cornerIndex !== undefined && !convexCorners(args.floorPolygon as never).includes(c.cornerIndex))) return out('CORNER_INVALID', targets);
  return { eligible: true, clauses, targets };
}

export function translate(scene: SceneDocument, moving: ReadonlySet<string>, dx: number, dz: number): SceneDocument {
  if (!dx && !dz) return scene;
  return { ...scene, items: scene.items.map((i) => (moving.has(i.id) ? { ...i, position: { x: i.position.x + dx, y: i.position.y, z: i.position.z + dz } } : i)) };
}

/**
 * FIX-01 Part 5: the rigid motion of a target and what rests on it. Every member of `moving` is turned by `rotation` radians about
 * the centre of `pivotId` (rotationY += rotation, in the engine's convention that an item faces (sin r, cos r), so a plan vector
 * (x, z) becomes (x cos a + z sin a, -x sin a + z cos a)), then the whole set is translated by (dx, dz). SURFACE children keep their
 * offset in the parent's frame and turn with it. Heights are untouched. Without a turn this is exactly `translate`.
 */
export function rigidMove(scene: SceneDocument, moving: ReadonlySet<string>, pivotId: string, dx: number, dz: number, rotation = 0): SceneDocument {
  if (!rotation) return translate(scene, moving, dx, dz);
  const pivot = scene.items.find((i) => i.id === pivotId);
  if (!pivot) return scene;
  const sin = Math.sin(rotation), cos = Math.cos(rotation);
  const px = pivot.position.x, pz = pivot.position.z;
  return { ...scene, items: scene.items.map((i) => {
    if (!moving.has(i.id)) return i;
    const vx = i.position.x - px, vz = i.position.z - pz;
    return { ...i, rotationY: wrapAngle(i.rotationY + rotation), position: { x: px + dx + vx * cos + vz * sin, y: i.position.y, z: pz + dz - vx * sin + vz * cos } };
  }) };
}

/** Footprint-free projection of `p` onto the line through `a` and `b` (centres). */
function projectOnLine(p: Vec2, a: Vec2, b: Vec2): Vec2 {
  const ax = b[0] - a[0], az = b[1] - a[1], len2 = ax * ax + az * az;
  if (len2 < 1e-12) return p;
  const t = ((p[0] - a[0]) * ax + (p[1] - a[1]) * az) / len2;
  return [a[0] + t * ax, a[1] + t * az];
}

export interface ExecutorArgs {
  room: RoomDocument;
  products: ReadonlyMap<string, ProductDims>;
  baseline: SceneDocument;
  intent: ArrangeIntent;
  policy: PreservationPolicy;
  entities: readonly GraphEntity[];
  completeness: CompletenessSpec;
  targets: readonly string[];
  clauses: readonly CanonicalDestination[];
  viewHeadingRad?: number;
  seatingIntent?: 'tv' | 'conversation';
  maxCandidates?: number;
  /** Shares the proposal's clock and remaining deadline. */
  timeLeftMs?: () => number;
  /**
   * S2.2: a shared scene-evaluation counter. When present every `validateScene` call of the executor consumes one unit and none
   * happens at `remaining() <= 0`. Absent: S1 behaviour (only the candidate cap bounds the work).
   */
  evaluations?: { remaining(): number; consume(): void };
  /** S2.2: the already validated geometry of `baseline` (same options as the executor's own: walkway 0.6); it is reused, not recomputed. */
  baselineGeometric?: CandidateInput['geometric'];
}

interface AdaptiveSearchTrace {
  probes: number;
  validated: number;
  status: 'fast' | 'found' | 'not_found' | 'deadline' | 'infeasible' | 'unsupported' | 'held';
}

export interface ExecutorTrace {
  mode?: TargetedExecutorMode;
  eligible: boolean;
  ineligible?: ExecutorIneligible;
  winnerId?: string;
  baselineId?: string;
  legacyId?: string;
  /** The winner IS the baseline (nothing moved). */
  heldStill?: boolean;
  outcome?: string;
  candidates?: number;
  refined?: number;
  ms?: number;
  adaptive?: AdaptiveSearchTrace;
  extrasDropped?: { itemId: string; fields: string[] }[];
  failed?: string;
}

export interface ExecutorReport { warnings: { code: string; itemIds: string[] }[]; intentOutcome?: IntentOutcome }

export interface TargetedExecution {
  result: LayoutResult;
  relations: { zones: []; items: LayoutRelation[] };
  winnerId: string;
  baselineId: string;
  /** Candidates validated and scored (baseline included). */
  candidates: number;
  refined: number;
  ms: number;
  adaptive: AdaptiveSearchTrace;
  /** The S1.2 report (warnings and `intentOutcome`) of the SHIPPED scene (after finishes and the lock): same logic as `CandidatePool.finalSearchReport`. */
  report(scene: SceneDocument, geometric: CandidateInput['geometric']): ExecutorReport;
}

/**
 * Runs the executor. Never mutates its inputs. Throws only on a programming error (the pipeline catches and falls back to the legacy path).
 * A request nothing in the room can satisfy returns the baseline as the winner (the objective's `fallbackOnly` baseline rule), exactly
 * like the experimental pool: the report then says infeasible / unsupported / partial and the scene is unchanged.
 */
export function runTargetedExecutor(args: ExecutorArgs): TargetedExecution {
  const started = now();
  const { room, products, baseline, policy, intent } = args;
  const cap = Math.max(2, Math.min(args.maxCandidates ?? EXECUTOR_MAX_CANDIDATES, EXECUTOR_MAX_CANDIDATES));
  const inTime = () => (args.timeLeftMs?.() ?? Infinity) > 0;
  const relationItems: LayoutRelation[] = args.targets.map((id) => ({ item: id, destination: [...args.clauses] }) as LayoutRelation);
  const graph: RelationGraph = buildRelationGraph({
    entities: args.entities, products, baseline, relations: relationItems,
    intent: { mode: intent.mode, scopeIds: intent.scopeIds, lockedIds: intent.lockedIds, ...(intent.referenceId ? { referenceId: intent.referenceId } : {}), ...(args.seatingIntent ? { seatingIntent: args.seatingIntent } : {}) },
    options: DEFAULT_GRAPH_OPTIONS,
  });
  const ctx: ObjectiveContext = {
    ...(args.viewHeadingRad !== undefined ? { viewHeadingRad: args.viewHeadingRad } : {}),
    room, products, baseline, completeness: args.completeness, targetRelations: relationItems, targetZones: [],
    ...(args.seatingIntent ? { seatingIntent: args.seatingIntent } : {}),
  };
  const productMap = products as Map<string, ProductDims>;
  const previousAnchors = previousAnchorsOf(baseline), previousSurfaceBindings = previousSurfaceBindingsOf(baseline);
  const geometricOf = (scene: SceneDocument, walkwayWidth?: number) => ({
    validation: validateScene(room, scene, productMap, { previousAnchors, previousSurfaceBindings, ...(walkwayWidth !== undefined ? { walkwayWidth } : {}) }),
    unreachableOpeningIds: layoutUnreachableOpenings({ room, products: productMap }, scene),
  });
  const budgetLeft = () => !args.evaluations || args.evaluations.remaining() > 0;
  const base = args.baselineGeometric ?? (() => {
    const geo = geometricOf(baseline, BASELINE_WALKWAY_M);
    if (args.evaluations && budgetLeft()) args.evaluations.consume();
    return geo;
  })();
  const baselineId = candidateIdOf(baseline);
  const candidate = (id: string, origin: string, scene: SceneDocument, geometric: CandidateInput['geometric'], isBaseline = false): CandidateInput<null> => ({
    id, origins: [origin], scene, status: 'COMPLETE', geometric, unplaced: [], ...(isBaseline ? { isBaseline: true as const } : {}), payload: null,
  });
  const pool = new Map<string, CandidateInput<null>>([[baselineId, candidate(baselineId, 'baseline', baseline, base, true)]]);
  const offer = (scene: SceneDocument, origin: string): CandidateInput<null> | undefined => {
    if (pool.size >= cap || !inTime() || !budgetLeft()) return;
    const id = candidateIdOf(scene);
    if (pool.has(id)) return;
    args.evaluations?.consume();
    const entry = candidate(id, origin, scene, geometricOf(scene));
    pool.set(id, entry);
    return entry;
  };

  const byId = new Map(baseline.items.map((i) => [i.id, i]));
  const movingOf = new Map(args.targets.map((t) => [t, movingSetOf(baseline, t)] as const));
  const sorted = [...args.targets].sort();
  const offsetsOf = new Map<string, DestinationCandidate[]>();
  for (const id of sorted) {
    if (!inTime()) break;
    const item = byId.get(id);
    if (item) offsetsOf.set(id, destinationCandidates(ctx, item));
  }
  // A between clause keeps the target on the reference axis: every generated point also gets an axis-snapped twin, so a compound request
  // ("keep it between the sofa and the TV, a bit closer to the TV") cannot drift off the axis it was told to keep.
  const between = args.clauses.find((c): c is Extract<CanonicalDestination, { kind: 'between' }> => c.kind === 'between');
  const axis = between && byId.get(between.referenceId) && byId.get(between.otherReferenceId)
    ? [[byId.get(between.referenceId)!.position.x, byId.get(between.referenceId)!.position.z], [byId.get(between.otherReferenceId)!.position.x, byId.get(between.otherReferenceId)!.position.z]] as [Vec2, Vec2]
    : undefined;
  const reserve = Math.min(cap - 1, args.targets.length * REFINE_STEPS_M.length);
  const generationCap = Math.max(1, cap - reserve);
  const offerOffset = (id: string, dx: number, dz: number, origin: string, rotation?: number) => {
    if (pool.size >= generationCap) return;
    const item = byId.get(id)!;
    const moving = movingOf.get(id)!;
    offer(rigidMove(baseline, moving, id, dx, dz, rotation), origin);
    if (axis) {
      const p = projectOnLine([item.position.x + dx, item.position.z + dz], axis[0], axis[1]);
      if (pool.size < generationCap) offer(rigidMove(baseline, moving, id, p[0] - item.position.x, p[1] - item.position.z, rotation), `${origin}:axis`);
    }
  };
  // 1. every target's own offsets, one target at a time (everything else stays at its input pose).
  for (const id of sorted) {
    const offsets = offsetsOf.get(id) ?? [];
    for (let k = 0; k < offsets.length; k++) offerOffset(id, offsets[k]!.offset[0], offsets[k]!.offset[1], `executor:offset:${id}:${k}`, offsets[k]!.rotation);
  }
  // 2. several targets: the combination of every target's first (preferred) offset, as the optimizer's directed prefix does.
  if (sorted.length > 1) {
    let combined = baseline;
    for (const id of sorted) {
      const first = offsetsOf.get(id)?.[0];
      if (first) combined = rigidMove(combined, movingOf.get(id)!, id, first.offset[0], first.offset[1], first.rotation);
    }
    if (combined !== baseline) offer(combined, 'executor:combined');
  }
  // FIX-01 live run 2 (D1: two lamps near one door): the best single poses of several targets can coincide. Bounded depth-first joint search: each target takes
  // a candidate that was valid and satisfied on its own (offered in step 1) and keeps 2 cm clear of the targets already placed; backtracks over earlier choices.
  if (sorted.length > 1 && sorted.length <= 4) {
    const cornersIn = (scene: SceneDocument, id: string) => { const it = scene.items.find((i) => i.id === id), dims = it && itemDims(it, products); return it && dims ? footprintCorners(footprintOf(it, dims, room.floorPolygon)) : undefined; };
    // An unnamed `corner` is judged jointly (distinct corners); a single target is judged on its own here and the joint scene is verified when offered.
    const perTarget = args.clauses.some((c) => c.kind === 'corner' && c.cornerIndex === undefined);
    const soloCtx = (id: string): ObjectiveContext => perTarget ? { ...ctx, completeness: { ...ctx.completeness, required: new Set([id]) } } : ctx;
    const usable = new Map<string, DestinationCandidate[]>();
    for (const id of sorted) {
      usable.set(id, (offsetsOf.get(id) ?? []).filter((c) => {
        const single = pool.get(candidateIdOf(rigidMove(baseline, movingOf.get(id)!, id, c.offset[0], c.offset[1], c.rotation)));
        return !!single && !single.geometric.unreachableOpeningIds.length && !single.geometric.validation.issues.some((issue) => issue.severity === 'BLOCK')
          && evaluateDestination(soloCtx(id), single.scene, id).status === 'satisfied';
      }));
    }
    let tries = 0;
    const search = (k: number, scene: SceneDocument, placedIds: string[]): SceneDocument | undefined => {
      if (k === sorted.length) return scene;
      const id = sorted[k]!;
      for (const c of usable.get(id) ?? []) {
        if (++tries > 400) return undefined;
        const next = rigidMove(scene, movingOf.get(id)!, id, c.offset[0], c.offset[1], c.rotation);
        const mine = cornersIn(next, id);
        if (!mine || !placedIds.every((other) => { const theirs = cornersIn(next, other); return !theirs || polygonDistance(mine as never, theirs as never) >= 0.02; })) continue;
        const done = search(k + 1, next, [...placedIds, id]);
        if (done) return done;
      }
      return undefined;
    };
    const joint = search(0, baseline, []);
    if (joint && joint !== baseline) offer(joint, 'executor:joint-search');
  }
  // FIX-01 Part 9: `beside both` is a JOINT request (one lamp per side): when the first combination is blocked, offer the cross product of each target's
  // top two poses (the two assigned-side poses of every target) as joint candidates.
  if (sorted.length === 2 && args.clauses.some((c) => c.kind === 'beside' && c.side === 'both')) {
    const [a, b] = sorted as [string, string];
    const top = (id: string) => (offsetsOf.get(id) ?? []).slice(0, 2);
    for (const oa of top(a)) for (const ob of top(b)) {
      let joint = rigidMove(baseline, movingOf.get(a)!, a, oa.offset[0], oa.offset[1], oa.rotation);
      joint = rigidMove(joint, movingOf.get(b)!, b, ob.offset[0], ob.offset[1], ob.rotation);
      offer(joint, 'executor:joint');
    }
  }
  const clearGeometry = ({ geometric }: CandidateInput<null>) => !geometric.unreachableOpeningIds.length
    && !geometric.validation.issues.some(issue => issue.severity === 'BLOCK');
  const select = () => {
    const all = [...pool.values()];
    const safe = all.filter(clearGeometry);
    if (safe.length > 0) {
      const picked = selectLayout(safe, graph, policy, ctx);
      if (!picked.winner.objective.key.invalid && !picked.winner.objective.key.restrictionBreaches) return picked;
    }
    return selectLayout(all, graph, policy, ctx);
  };
  let sel = select();
  // 3. a small bounded refinement (+-1 / 2.5 cm along the direction already chosen) around the first winner.
  let refined = 0;
  // An exact-pose clause (flush to a wall, beside a reference) has nothing to refine: scaling its translation would only push the pose off the
  // alignment it was built to hit. facing / rotate refine fine: the turn is kept and only the length varies.
  const exactPose = args.clauses.some((c) => c.kind === 'against_wall' || c.kind === 'beside' || c.kind === 'in_front_of' || c.kind === 'corner' || c.kind === 'opposite');
  if (!sel.winner.isBaseline && !exactPose) {
    const winnerScene = sel.winner.scene;
    for (const id of sorted) {
      const start = byId.get(id), now2 = winnerScene.items.find((i) => i.id === id);
      if (!start || !now2) continue;
      const dx = now2.position.x - start.position.x, dz = now2.position.z - start.position.z, len = Math.hypot(dx, dz);
      if (len < 1e-6) continue; // a turn in place has nothing to scale
      // The winner's turn is kept on every refinement: only the length of the translation is varied.
      const turn = wrapAngle(now2.rotationY - start.rotationY);
      for (const step of REFINE_STEPS_M) {
        if (len + step <= 0.004) continue;
        const k = (len + step) / len;
        const scene = rigidMove(baseline, movingOf.get(id)!, id, dx * k, dz * k, turn);
        if (offer(scene, `executor:refine:${id}`)) refined++;
      }
    }
    if (refined) sel = select();
  }
  const complete = () => clearGeometry(sel.winner) && sel.winner.objective.key.requestUnmet === 0
    && sel.winner.objective.key.restrictionBreaches === 0;
  let probes = 0, validated = 0;
  const fastStatus = sel.winner.objective.breakdown.completeness.targetStatus;
  let adaptiveStatus: AdaptiveSearchTrace['status'] = 'not_found';
  if (policy.targeted?.safety?.recovery || policy.targeted?.safety?.prohibitions.some(p => p.kind === 'noMove' && !p.turnOk)) adaptiveStatus = 'held';
  else if (fastStatus === 'infeasible' || fastStatus === 'unsupported') adaptiveStatus = fastStatus;
  else if (complete()) adaptiveStatus = 'fast';
  else {
    const canProbe = () => inTime() && budgetLeft() && probes < EXECUTOR_ADAPTIVE_MAX_PROBES
      && pool.size < cap && validated < EXECUTOR_ADAPTIVE_MAX_CANDIDATES;
    const consumeProbe = () => {
      if (!canProbe()) return false;
      probes++;
      return true;
    };
    const seed = clearGeometry(sel.winner) && !sel.winner.objective.key.restrictionBreaches ? sel.winner.scene : baseline;
    let batch = 0, pending = false;
    for (const id of sorted) {
      const item = byId.get(id), seedItem = seed.items.find(i => i.id === id);
      if (!item || !seedItem || !canProbe()) continue;
      for (const { offset: [dx, dz], rotation } of adaptiveDestinationCandidates(ctx, item, consumeProbe)) {
        const adjX = item.position.x + dx - seedItem.position.x, adjZ = item.position.z + dz - seedItem.position.z;
        // The candidate's turn is relative to the BASELINE pose; the seed may already be turned, so turn by the difference.
        const scene = rigidMove(seed, movingOf.get(id)!, id, adjX, adjZ, rotation === undefined ? 0 : wrapAngle(item.rotationY + rotation - seedItem.rotationY));
        const entry = offer(scene, `executor:adaptive:${id}`);
        if (!entry) continue;
        validated++;
        pending = true;
        if (clearGeometry(entry) && sorted.every(target => evaluateDestination(ctx, scene, target).status === 'satisfied')) batch++;
        if (batch < ADAPTIVE_RANK_BATCH || !inTime()) continue;
        sel = select();
        pending = false;
        if (complete()) break;
        batch = 0;
      }
      if (complete()) break;
    }
    if (pending && inTime()) sel = select();
    adaptiveStatus = complete() ? 'found' : !inTime() ? 'deadline' : 'not_found';
  }
  const winner = sel.winner;
  const scope = policy.scope;
  const result: LayoutResult = {
    status: 'COMPLETE', scene: winner.scene, placed: winner.scene.items.filter((i) => scope.has(i.id)), unplaced: [],
    validation: winner.geometric.validation, unreachableOpeningIds: [...winner.geometric.unreachableOpeningIds], relationErrors: [],
    litFixtureItemIds: [], unlitFixtureItemIds: [], search: { cost: pool.size, total: pool.size },
  };
  const ms = r2(now() - started);

  // Mirrors `CandidatePool.finalSearchReport` for the scene that is finally returned (after finishes / lock / schema normalisation).
  const report = (scene: SceneDocument, geometric: CandidateInput['geometric']): ExecutorReport => {
    const final: CandidateInput<null> = { id: candidateIdOf(scene), origins: ['final'], scene, geometric, status: winner.status, unplaced: winner.unplaced, payload: null };
    const picked = selectLayout([final], graph, policy, ctx);
    const obj = picked.winner.objective;
    const warnings: ExecutorReport['warnings'] = [];
    if (obj.key.invalid || obj.key.newHardIssues || obj.key.restrictionBreaches) {
      throw new AiProposalFailedException('SAVE_RULES', { stage: 'VALIDATION', issueCodes: ['LAYOUT_UNSAFE_FINAL_SCENE'] });
    }
    const graphFloors = picked.unresolved.filter((v) => v.kind === 'floor' && v.templateId && !templateById(v.templateId).legacy);
    if (graphFloors.length) warnings.push({ code: 'LAYOUT_QUALITY_FLOOR', itemIds: [...new Set(graphFloors.flatMap((v) => v.itemIds))].slice(0, 20) });
    const { targetStatus, requestUnmet, intent: measures } = obj.breakdown.completeness;
    const raw = intentOutcomeOf(targetStatus, measures ?? []);
    const outcome = raw && { ...raw, items: raw.items.slice(0, 40) };
    if (obj.key.requestUnmet) {
      const itemIds = [...scope].slice(0, 20);
      warnings.push({ code: 'LAYOUT_INTENT_UNRESOLVED', itemIds });
      if (targetStatus === 'partial') warnings.push({ code: 'LAYOUT_INTENT_PARTIAL', itemIds });
      else if (targetStatus === 'unsupported' || requestUnmet === 'UNSUPPORTED_DESTINATION') warnings.push({ code: 'LAYOUT_INTENT_UNSUPPORTED', itemIds });
      else if (targetStatus === 'infeasible' || requestUnmet === 'INFEASIBLE_DESTINATION') warnings.push({ code: 'LAYOUT_INTENT_INFEASIBLE', itemIds });
    } else if (outcome?.status === 'reduced') {
      const share = DESIGN_STANDARDS.targeted.reducedBelowShare;
      const itemIds = [...new Set(outcome.items.filter((m) => m.preferredM !== undefined && m.achievedM + 1e-9 < share * m.preferredM).map((m) => m.itemId))].slice(0, 20);
      warnings.push({ code: 'LAYOUT_INTENT_REDUCED', itemIds });
    }
    if (obj.coverage.outcome === 'partial') warnings.push({ code: 'LAYOUT_PARTIALLY_EVALUATED', itemIds: obj.coverage.unsupportedIds.slice(0, 20) });
    if (obj.key.missingRequired) warnings.push({ code: 'LAYOUT_REQUIRED_MISSING', itemIds: obj.breakdown.completeness.required.missing.slice(0, 20) });
    return { warnings, ...(outcome ? { intentOutcome: outcome } : {}) };
  };
  return { result, relations: { zones: [], items: relationItems }, winnerId: winner.id, baselineId, candidates: pool.size, refined, ms,
    adaptive: { probes, validated, status: adaptiveStatus }, report };
}

// -- canonical authority over A5 (the non-eligible path) -------------------------------------------------------------------------------------

const ENTRY_RANK = { satisfied: 2, partial: 1, unmet: 0, infeasible: 0, unsupported: 0 } as const;

/**
 * Whether A5's positional extras for a canonical item (zone, beside, against, under, facing ...) can stand next to the canonical
 * clauses: over the same bounded candidate set the executor would use (the baseline and the canonical offsets), the best verdict of
 * `evaluateDestination` with the extras must be as good as without them. An extra that makes the request strictly less satisfiable
 * everywhere contradicts it and is dropped (the canonical clause is authoritative). `extras` is a relation in REAL ids with `zones`.
 */
export function canonicalExtrasCompatible(args: {
  room: RoomDocument; products: ReadonlyMap<string, ProductDims>; baseline: SceneDocument; itemId: string; clauses: readonly CanonicalDestination[];
  extras: Omit<LayoutRelation, 'item' | 'destination'>; zones: readonly { id: string; polygon: Vec2[] }[]; viewHeadingRad?: number;
}): boolean {
  const item = args.baseline.items.find((i) => i.id === args.itemId);
  if (!item) return true;
  const alone: LayoutRelation = { item: args.itemId, destination: [...args.clauses] } as LayoutRelation;
  const completeness: CompletenessSpec = { required: new Set([args.itemId]), optional: new Map() };
  const ctxOf = (relation: LayoutRelation): ObjectiveContext => ({
    ...(args.viewHeadingRad !== undefined ? { viewHeadingRad: args.viewHeadingRad } : {}),
    room: args.room, products: args.products, baseline: args.baseline, completeness, targetRelations: [relation], targetZones: [...args.zones],
  });
  const moving = movingSetOf(args.baseline, args.itemId);
  const scenes = [args.baseline, ...destinationCandidates(ctxOf(alone), item).slice(0, 24).map(({ offset: [dx, dz], rotation }) => rigidMove(args.baseline, moving, args.itemId, dx, dz, rotation))];
  const best = (relation: LayoutRelation) => Math.max(...scenes.map((s) => ENTRY_RANK[evaluateDestination(ctxOf(relation), s, args.itemId).status]));
  const combined = { ...args.extras, item: args.itemId, destination: [...args.clauses] } as LayoutRelation;
  return best(combined) >= best(alone);
}

/** The positional / structural fields A5 may carry besides `destination` (what a canonical clause makes authoritative). */
export const A5_EXTRA_FIELDS = ['zone', 'centeredOn', 'beside', 'against', 'under', 'above', 'onSurface', 'onWindow', 'facing'] as const;
