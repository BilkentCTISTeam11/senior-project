import type { PlacedItem, SceneDocument } from '@keyif/scene-schema';
import { aabbOf } from '../../geometry';
import { itemDims } from '../../itemDims';
import { surfaceSpot } from '../../surfacePlacement';
import { previousAnchorsOf } from '../../anchors';
import { previousSurfaceBindingsOf } from '../../surfaceBindings';
import { validateScene } from '../../validation';
import { isUnsafeLayoutIssue, layoutUnreachableOpenings } from '../solve';
import { evaluateRelationGraph } from '../graph/evaluate';
import { destinationOffsets } from '../graph/intent';
import { layoutObjectiveOf, prepareObjective } from '../graph/objective';
import { candidateIdOf, compareObjectiveKeys } from '../graph/select';
import type { CandidateInput, ObjectiveContext, ObjectiveKey, PreservationPolicy, RelationGraph } from '../graph/types';
import { groupVariants } from './poses';
import { zonePlans, type ZoneGroup, type ZonePlan } from './zones';

export interface SearchBudget {
  zonePlans: number;
  beamWidth: number;
  groupVariants: number;
  maxExpansions: number;
  maxEvaluations: number;
  localIterations: number;
}
export const DEFAULT_SEARCH_BUDGET: Readonly<SearchBudget> = Object.freeze({
  zonePlans: 3, beamWidth: 4, groupVariants: 8, maxExpansions: 144, maxEvaluations: 36, localIterations: 2,
});
export interface OptimizationRequest {
  seed: CandidateInput<null>;
  graph: RelationGraph;
  ctx: ObjectiveContext;
  policy: PreservationPolicy;
  /** Only requests cleared for placement and left out by the geometric solve. */
  inventory?: readonly PlacedItem[];
  budget?: Partial<SearchBudget>;
  /** Absolute wall clock deadline, suitable for transport to a worker. Omit for operation-bounded replays. */
  deadlineMs?: number;
}
export interface SearchStats {
  graphHash: string;
  zonePlans: number;
  expansions: number;
  partialEvaluations: number;
  evaluations: number;
  valid: number;
  uniqueComplete: number;
  beamDiversity: number;
  localIterations: number;
  exhausted: ('deadline' | 'expansions' | 'evaluations')[];
  runtimeMs: number;
}
export interface OptimizationResult { candidates: CandidateInput<null>[]; stats: SearchStats }

const lexical = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const bounded = (n: number | undefined, fallback: number, cap: number) =>
  n === undefined || !Number.isFinite(n) ? fallback : Math.max(0, Math.min(cap, Math.floor(n)));
function limits(overrides: Partial<SearchBudget> = {}): SearchBudget {
  const limit = (key: keyof SearchBudget, cap: number) => bounded(overrides[key], DEFAULT_SEARCH_BUDGET[key], cap);
  return {
    zonePlans: limit('zonePlans', 12), beamWidth: limit('beamWidth', 16), groupVariants: limit('groupVariants', 48),
    maxExpansions: limit('maxExpansions', 2048), maxEvaluations: limit('maxEvaluations', 256), localIterations: limit('localIterations', 12),
  };
}

type PartialRank = readonly number[];
interface State { plan: ZonePlan; scene: SceneDocument; assigned: Set<string>; depth: number; rank: PartialRank; id: string; bin: string }
interface Complete { candidate: CandidateInput<null>; key: ObjectiveKey }
const order = (a: Complete, b: Complete) => compareObjectiveKeys(a.key, b.key) || lexical(a.candidate.id, b.candidate.id);
const partialOrder = (a: State, b: State) => {
  for (let i = 0; i < a.rank.length; i++) {
    const d = a.rank[i]! - b.rank[i]!;
    if (d) return d;
  }
  return lexical(a.id, b.id) || lexical(a.plan.id, b.plan.id);
};

/** Translate/rotate floor bodies with all their surface descendants. Refuse transforms that would detach a support or move a fixed body. */
function transform(scene: SceneDocument, group: ZoneGroup, dx: number, dz: number, yaw: number, policy: PreservationPolicy): SceneDocument {
  if (!dx && !dz && !yaw) return scene;
  const ids = new Set(group.ids);
  for (let count = -1; count !== ids.size;) {
    count = ids.size;
    for (const i of scene.items) if (i.parentItemId && ids.has(i.parentItemId)) ids.add(i.id);
  }
  const anchor = scene.items.find(i => i.id === group.anchorId);
  if (!anchor) return scene;
  for (const i of scene.items) {
    if (!ids.has(i.id)) continue;
    if (!policy.scope.has(i.id) || policy.locked.has(i.id) || i.runId || i.slot || i.host || i.compositionId ||
        !(i.anchor === 'FLOOR' || (i.anchor === 'SURFACE' && i.parentItemId && ids.has(i.parentItemId)))) return scene;
  }
  const c = Math.cos(yaw), s = Math.sin(yaw), pivot = anchor.position;
  return { ...scene, items: scene.items.map(i => {
    if (!ids.has(i.id)) return i;
    const x = i.position.x - pivot.x, z = i.position.z - pivot.z;
    return { ...i, position: { x: pivot.x + c*x + s*z + dx, y: i.position.y, z: pivot.z - s*x + c*z + dz }, rotationY: i.rotationY + yaw };
  }) };
}

/** An ordering heuristic on the settled subscene. Unscheduled objects cost nothing. A blocked branch may re-enter through an alternate beam state. */
function partialRank(scene: SceneDocument, assigned: Set<string>, graph: RelationGraph, ctx: ObjectiveContext, group: ZoneGroup): PartialRank {
  const partial = { ...scene, items: scene.items.filter(i => assigned.has(i.id)) };
  const issues = validateScene(ctx.room, partial, ctx.products, { skipWalkway: true }).issues;
  const ev = evaluateRelationGraph(graph, partial, { room: ctx.room, products: ctx.products, mode: 'full', intendedSubjects: true, geometric: false, seatingIntent: ctx.seatingIntent });
  const floors = new Map<string, number>();
  let preference = 0;
  for (const r of ev.edges) {
    if (r.tier === 'floor') floors.set(r.chainKey ?? r.edgeId, Math.max(floors.get(r.chainKey ?? r.edgeId) ?? 0, r.magnitude));
    if (r.tier === 'comfort' || r.tier === 'aesthetic') preference += r.magnitude / (1 + r.magnitude);
  }
  const anchor = partial.items.find(i => i.id === group.anchorId);
  const offset = anchor ? Math.hypot(anchor.position.x - group.centre[0], anchor.position.z - group.centre[1]) : 0;
  return [issues.filter(isUnsafeLayoutIssue).length, floors.size, [...floors.values()].reduce((a,b) => a+b,0), preference, offset];
}

function binOf(scene: SceneDocument, groups: readonly ZoneGroup[]): string {
  return groups.map(g => {
    const i = scene.items.find(x => x.id === g.anchorId);
    if (!i) return '-';
    return [Math.round(i.position.x), Math.round(i.position.z), ((Math.round(i.rotationY / (Math.PI/2)) % 4) + 4) % 4].join(',');
  }).join('|');
}
function diverse(states: State[], limit: number): State[] {
  states.sort(partialOrder);
  const unique = new Set<string>(), bins = new Set<string>(), retained: State[] = [], rest: State[] = [];
  for (const state of states) {
    const key = state.plan.id + '/' + state.id;
    if (unique.has(key)) continue;
    unique.add(key);
    const bin = state.plan.id + '/' + state.bin;
    if (bins.has(bin)) rest.push(state);
    else { bins.add(bin); retained.push(state); }
    if (retained.length === limit) break;
  }
  return retained.concat(rest).slice(0, limit);
}

function swapCentres(scene: SceneDocument, a: ZoneGroup, b: ZoneGroup, policy: PreservationPolicy): SceneDocument {
  const left = scene.items.find(i => i.id === a.anchorId), right = scene.items.find(i => i.id === b.anchorId);
  if (!left || !right) return scene;
  const dx = right.position.x - left.position.x, dz = right.position.z - left.position.z;
  const first = transform(scene, a, dx, dz, 0, policy);
  if (first === scene) return scene;
  const both = transform(first, b, -dx, -dz, 0, policy);
  return both === first ? scene : both;
}

/** Search generates offers only; the caller's full pool and baseline preservation policy decide which, if any, to ship. */
export function optimizeLayout(request: OptimizationRequest): OptimizationResult {
  const started = performance.now();
  const { ctx, graph, seed, policy } = request;
  const budget = limits(request.budget);
  const stats: SearchStats = { graphHash: graph.hash, zonePlans: 0, expansions: 0, partialEvaluations: 0, evaluations: 0, valid: 0, uniqueComplete: 0, beamDiversity: 0, localIterations: 0, exhausted: [], runtimeMs: 0 };
  const hits = new Set<SearchStats['exhausted'][number]>();
  const expired = () => {
    if (request.deadlineMs === undefined || Date.now() < request.deadlineMs) return false;
    hits.add('deadline');
    return true;
  };
  const best: Complete[] = [];
  const finish = (): OptimizationResult => {
    stats.exhausted = [...hits];
    stats.runtimeMs = performance.now() - started;
    return { candidates: best.map(x => x.candidate), stats };
  };
  if (expired() || !budget.maxEvaluations || !budget.beamWidth || !budget.zonePlans) return finish();
  const prep = prepareObjective(graph, policy, ctx, [seed]);
  const previousAnchors = previousAnchorsOf(ctx.baseline), previousSurfaceBindings = previousSurfaceBindingsOf(ctx.baseline);
  const products = new Map(ctx.products);
  const visited = new Set([candidateIdOf(seed.scene)]);
  function offer(scene: SceneDocument, origin: string): void {
    if (expired()) return;
    const id = candidateIdOf(scene);
    if (visited.has(id)) return;
    if (stats.evaluations >= budget.maxEvaluations) { hits.add('evaluations'); return; }
    visited.add(id);
    stats.evaluations++;
    const validation = validateScene(ctx.room, scene, products, { previousAnchors, previousSurfaceBindings });
    const unreachableOpeningIds = layoutUnreachableOpenings({ room: ctx.room, products }, scene);
    const present = new Set(scene.items.map(i => i.id));
    const unplaced = seed.unplaced.filter(u => !u.itemId || !present.has(u.itemId));
    const status = seed.status === 'PARTIAL' && seed.unplaced.length && !unplaced.length ? 'COMPLETE' : seed.status;
    const candidate: CandidateInput<null> = { id, origins: [origin], scene, status, geometric: { validation, unreachableOpeningIds }, unplaced, payload: null };
    const objective = layoutObjectiveOf(graph, candidate, prep);
    if (objective.key.invalid || objective.key.newHardIssues || objective.key.restrictionBreaches) return;
    stats.valid++;
    best.push({ candidate, key: objective.key });
    best.sort(order);
    if (best.length > budget.beamWidth) best.pop();
  }
  // Reserve a small, operation-bounded prefix for precise targeted translations.
  if (policy.targeted) {
    let directedBudget = Math.min(12, Math.ceil(budget.maxEvaluations / 3));
    const referenceScene = ctx.baseline;
    const subjects = [...policy.targeted.ids].sort(lexical);
    let combined = referenceScene;
    const moves: { item: PlacedItem; offsets: ReturnType<typeof destinationOffsets> }[] = [];
    for (const id of subjects) {
      const item = referenceScene.items.find(i => i.id === id && !policy.locked.has(i.id));
      if (!item) continue;
      const offsets = destinationOffsets(ctx, item);
      const first = offsets[0];
      if (!first) continue;
      combined = transform(combined, { ids: [id], anchorId: id, centre: [item.position.x, item.position.z] }, first[0], first[1], 0, policy);
      moves.push({ item, offsets });
    }
    const base = new Map(referenceScene.items.map(i => [i.id, i]));
    // The seed can also contain explicitly requested new items. Retain them and restore only existing poses.
    const withSeedInventory = (layout: SceneDocument) => {
      const replacement = new Map(layout.items.map(i => [i.id, i]));
      return { ...seed.scene, items: seed.scene.items.map(i => replacement.get(i.id) ?? i) };
    };
    if (moves.length > 1) {
      offer(withSeedInventory(combined), 'hierarchical:targeted');
      directedBudget--;
    }
    for (const { item, offsets } of moves) {
      for (const [dx, dz] of offsets) {
        if (directedBudget <= 0 || expired()) break;
        const candidate = transform(withSeedInventory(referenceScene), { ids: [item.id], anchorId: item.id, centre: [item.position.x, item.position.z] }, dx, dz, 0, policy);
        if (candidate.items.find(i => i.id === item.id) === base.get(item.id)) continue;
        offer(candidate, 'hierarchical:targeted');
        directedBudget--;
      }
    }
  }
  let startScene = seed.scene;
  const missed = [...(request.inventory ?? [])].filter(i => policy.scope.has(i.id) && !policy.locked.has(i.id) && !seed.scene.items.some(x => x.id === i.id));
  missed.sort((a,b) => Number(ctx.completeness.required.has(b.id))-Number(ctx.completeness.required.has(a.id)) ||
    Number(a.anchor === 'SURFACE')-Number(b.anchor === 'SURFACE') || lexical(a.id,b.id));
  for (const item of missed) {
    if (stats.evaluations >= budget.maxEvaluations || expired()) break;
    const dims = itemDims(item,products);
    if (!dims) continue;
    if (item.anchor === 'SURFACE') {
      const intendedHost = item.parentItemId ?? graph.edges.find(e => e.source === item.id && e.status === 'bound' && e.templateId === 'supportedBy:guest>host' && e.target !== 'room')?.target;
      for (const host of [...startScene.items].sort((a,b) => lexical(a.id,b.id))) {
        if (expired() || stats.evaluations >= budget.maxEvaluations) break;
        if (intendedHost && host.id !== intendedHost) continue;
        const hostDims = itemDims(host,products);
        if (!hostDims?.carriesItems) continue;
        const spot = surfaceSpot(host,hostDims,item,dims,ctx.room.floorPolygon);
        if (spot) offer({ ...startScene, items:[...startScene.items,{ ...item,parentItemId:host.id,position:spot.position,rotationY:spot.rotationY }] },'hierarchical:support');
      }
    } else if (item.anchor === 'FLOOR') {
      const old = ctx.baseline.items.find(i => i.id === item.id);
      const box = aabbOf(ctx.room.floorPolygon);
      const initial = old ?? { ...item, position:{ x:(box.minX+box.maxX)/2, y:0, z:(box.minZ+box.maxZ)/2 } };
      const inserted = { ...startScene, items:[...startScene.items,initial] };
      offer(inserted,'hierarchical:inventory');
      for (const v of groupVariants(inserted,[item.id],item.id,graph,ctx,policy,budget.groupVariants,expired)) offer(v,'hierarchical:inventory');
    }
    if (best[0]?.candidate.scene.items.some(i => i.id === item.id)) startScene = best[0].candidate.scene;
  }
  const plans = zonePlans(startScene, graph, ctx, policy, budget.zonePlans);
  stats.zonePlans = plans.length;
  if (!plans.length) return finish();
  let beam: State[] = plans.map(plan => {
    const pending = new Set(plan.groups.flatMap(g => g.ids));
    const assigned = new Set(startScene.items.filter(i => !pending.has(i.id) || policy.locked.has(i.id)).map(i => i.id));
    return { plan, scene: startScene, assigned, depth: 0, rank: [], bin: '', id: candidateIdOf(startScene) };
  });
  const maxDepth = Math.max(0, ...plans.map(p => p.groups.length));
  for (let depth = 0; depth < maxDepth && beam.length && !expired(); depth++) {
    const expanded: State[] = [];
    for (const state of beam) {
      if (expired()) break;
      const group = state.plan.groups[depth];
      const anchor = state.scene.items.find(i => i.id === group?.anchorId);
      if (!group || !anchor) { expanded.push(state); continue; }
      const shifted = transform(state.scene, group, group.centre[0] - anchor.position.x, group.centre[1] - anchor.position.z, 0, policy);
      const assigned = new Set([...state.assigned, ...group.ids]);
      const ids = new Set<string>();
      const variants = [state.scene, shifted];
      // Always explore fixing members at their original anchor, even when the zone anchor itself cannot move.
      for (const base of new Set([state.scene, shifted])) {
        if (stats.expansions >= budget.maxExpansions || expired()) break;
        variants.push(...groupVariants(base, group.ids, group.anchorId, graph, ctx, policy, budget.groupVariants, expired));
      }
      for (const scene of variants) {
        if (stats.expansions >= budget.maxExpansions) { hits.add('expansions'); break; }
        if (expired()) break;
        const id = candidateIdOf(scene);
        if (ids.has(id)) continue;
        ids.add(id);
        stats.expansions++;
        stats.partialEvaluations++;
        expanded.push({ plan: state.plan, scene, depth: depth+1, assigned, id, rank: partialRank(scene, assigned, graph, ctx, group), bin: binOf(scene, state.plan.groups.slice(0, depth+1)) });
      }
    }
    beam = diverse(expanded, budget.beamWidth);
    stats.beamDiversity = Math.max(stats.beamDiversity, new Set(beam.map(s => s.bin)).size);
    // Materialize with the seed poses of unscheduled groups. Even an interrupted later expansion retains a validated incumbent.
    for (const state of beam) offer(state.scene, 'hierarchical:beam:' + state.plan.id);
    if (stats.expansions >= budget.maxExpansions) break;
  }
  // Multi-start coordinate descent. Start with relation repairs, then rigid group/member steps. All accepted neighbours pass full validation.
  const groups = plans[0]!.groups;
  for (let pass = 0; pass < budget.localIterations && !expired() && stats.evaluations < budget.maxEvaluations; pass++) {
    stats.localIterations++;
    const starts = [best[0]?.candidate.scene ?? seed.scene, best[1]?.candidate.scene ?? seed.scene];
    const step = (policy.targeted ? 0.05 : 0.25) / (pass + 1);
    for (const scene of new Set(starts)) {
      if (groups.length > 1) offer(swapCentres(scene, groups[pass % groups.length]!, groups[(pass+1) % groups.length]!, policy), 'hierarchical:swap');
      for (const g of groups) {
        if (expired() || stats.evaluations >= budget.maxEvaluations) break;
        for (const alternative of groupVariants(scene, g.ids, g.anchorId, graph, ctx, policy, budget.groupVariants, expired)) offer(alternative, 'hierarchical:relation');
        const movers = [g, ...g.ids.filter(id => id !== g.anchorId).map(id => ({ ...g, ids: [id], anchorId: id }))];
        for (const mover of movers) {
          if (expired() || stats.evaluations >= budget.maxEvaluations) break;
          for (const [dx, dz, yaw] of [[step,0,0],[-step,0,0],[0,step,0],[0,-step,0],[0,0,Math.PI/2],[0,0,-Math.PI/2]] as const)
            offer(transform(scene, mover, dx, dz, yaw, policy), 'hierarchical:local');
        }
      }
    }
  }
  if (stats.evaluations === budget.maxEvaluations) hits.add('evaluations');
  if (stats.expansions === budget.maxExpansions) hits.add('expansions');
  stats.uniqueComplete = visited.size - 1;
  return finish();
}
