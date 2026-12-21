/**
 * AI-33 Phase 3, agent A (design phase3/design.md section 3): the Global Layout Objective. Pure and deterministic: no env, no observers,
 * no clock. Scores one COMPLETE candidate scene against the immutable intended graph (built by the caller with DEFAULT_GRAPH_OPTIONS, O6).
 * It adds no furniture rule: every limit comes from the templates / DESIGN_STANDARDS through `evaluateRelationGraph`; this module only
 * de-duplicates, scopes, demotes, saturates and aggregates the evaluator's `EdgeResult`s, and adds the request-level levels
 * (validity, restrictions, completeness, movement).
 *
 * Per candidate (design 3.3-3.5):
 *   1. terms: one per bound edge result (na / out of scope skipped; targeted / place: new-or-worse by exact edgeId against the baseline
 *      evaluation; floor demoted to comfort for uncertain bindings / a deferred focal; `unplaced` is never floor);
 *   2. chain de-duplication by `EdgeResult.chainKey` (the key FQ's else-if chains collapse on): highest severity and magnitude represent each subject, with legacy order resolving ties;
 *   3. saturation s(m) = m / (m + k) over normalised excess units (raw magnitude kept on the term);
 *   4. cells = (groupKey, family): agg = alpha * max + (1 - alpha) * mean, so more chairs never dominate and one bad chair never hides;
 *   5. key: L1 validity, L2 restrictions, L3 completeness, L4 floor (cells, subjects, regressions, quantised excess), L5 comfort,
 *      L6 displacement; plus the legacy parity key and the derived 0..100 presentation score.
 */
import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import { placedItemRotationY } from '../../geometry';
import { validateScene, type ValidationResult } from '../../validation';
import { appendLayoutVolumeIssues, isUnsafeLayoutIssue, layoutUnreachableOpenings } from '../solve';
import { evaluateRelationGraph } from './evaluate';
import { edgeIdOf } from './graph';
import { stableJSON } from './hash';
import { evaluateDestination, heldStill, prohibitionBreach, TARGET_PROGRESS_M } from './intent';
import { RANK } from './measures';
import { OBJECTIVE_CONFIG, validateObjectiveConfig } from './objective.config';
import { comparePair } from './select';
import { TEMPLATE_INDEX, templateById } from './templates';
import { classify } from './tiers';
import type {
  CandidateInput, EdgeResult, EvidenceCode, GraphEvaluation, IntendedEdge, LayoutComparison, LayoutObjective, ObjectiveBreakdown,
  IntentMeasure, ObjectiveCell, ObjectiveConfig, ObjectiveContext, ObjectiveDemotion, ObjectiveFamily, ObjectiveKey,
  ObjectiveTerm, PreparedObjective, PreservationPolicy, RelationGraph, RelationTemplate,
} from './types';

export { OBJECTIVE_CONFIG, validateObjectiveConfig } from './objective.config';

/** S1.2: the intent-preference level is quantised to 1 cm of |achieved - preferred| movement. */
const INTENT_PREFERENCE_EPS_M = 0.01;
const lexical = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const isGroupId = (id: string) => id.startsWith('g:');
const NON_NODE = new Set(['room', 'wall']);
/** Focal evidence that pins WHICH focal a group watches (USER_INTENT_* only says "a TV", not which one). */
const FOCAL_PINNING = (c: EvidenceCode) => c === 'BASELINE_VIEW' || c === 'USER_REFERENCE' || c.startsWith('LLM_');
/** Rounding applied before quantisation and to the continuous levels: float summation noise below 1e-9 never moves a key. */
const clean = (x: number) => Math.round(x * 1e9) / 1e9;
const quantise = (x: number, eps: number) => Math.round(clean(clean(x) / eps));

/** The family of a template id (`config.familyOf`; default `OBJECTIVE_CONFIG`). Throws for an unmapped id (init check covers the registry). */
export function familyOf(templateId: string, config: ObjectiveConfig = OBJECTIVE_CONFIG): ObjectiveFamily {
  const f = config.familyOf[templateId];
  if (f === undefined) throw new Error(`objective: template ${templateId} has no family (objective.config.ts familyOf)`);
  return f;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Preparation (once per selection)
// ---------------------------------------------------------------------------------------------------------------------------------

/** Cached, per-graph facts of one (bound or deferred-virtual) edge. */
interface EdgeInfo {
  edge: Pick<IntendedEdge, 'id' | 'templateId' | 'source' | 'target' | 'groupId' | 'crossGroup'>;
  template: RelationTemplate;
  templateIndex: number;
  chain: number;
  family: ObjectiveFamily;
  groupKey: string;
  /** Node ends + anchors / members of group ends (scope). */
  touch: readonly string[];
  /** Node ends only (excluded / heuristic). */
  ends: readonly string[];
  uncertain: boolean;
  focalTarget: boolean;
}

interface Index {
  edges: Map<string, EdgeInfo>;
  heuristic: Set<string>;
  groupAnchors: Map<string, readonly string[]>;
  baseItems: Map<string, PlacedItem>;
  baseBlocks: Set<string>;
  baseUnreachable: Set<string>;
  /** E-filtered completeness. */
  required: readonly string[];
  optional: readonly [string, number][];
}

const INDEX = new WeakMap<PreparedObjective, Index>();

const blockKey = (issue: ValidationResult['issues'][number]) =>
  JSON.stringify([issue.code, [...issue.itemIds].sort(), (issue as { details?: { kind?: unknown } }).details?.kind]);

function unsafeIssues(ctx: ObjectiveContext, scene: CandidateInput['scene'], validation: ValidationResult) {
  const issues = validation.issues.filter(isUnsafeLayoutIssue);
  appendLayoutVolumeIssues(scene, ctx.products, ctx.room.floorPolygon, issues);
  return issues;
}

function buildIndex(prep: PreparedObjective, baseGeo: { validation: ValidationResult; unreachableOpeningIds: readonly string[] }): Index {
  const { graph, config } = prep;
  const groupById = new Map(graph.groups.map((g) => [g.id, g]));
  const groupMembers = (gid: string) => { const g = groupById.get(gid); return g ? [...g.anchorIds, ...g.members.map((m) => m.nodeId)] : []; };
  const nodeEnds = (e: EdgeInfo['edge']) => [e.source, e.target].filter((id) => !isGroupId(id) && !NON_NODE.has(id));
  const demoteCodes = new Set(config.demoteUnresolved);
  const unresolved = graph.unresolved.filter((u) => demoteCodes.has(u.code));
  // Focal-count for the extra focal-uncertainty rule: focal-kind nodes that stand on their own (a TV on a unit counts once, as the unit).
  const focalNodes = graph.nodes.filter((n) => n.caps.layoutKinds.includes('focal') && n.caps.placedAnchor !== 'SURFACE').length;
  const focalEvidence = new Map(graph.roles.filter((r) => r.role === 'focal').map((r) => [r.nodeId, r.evidence]));

  const infoOf = (edge: EdgeInfo['edge']): EdgeInfo => {
    const template = templateById(edge.templateId);
    const family = familyOf(edge.templateId, config);
    const ends = nodeEnds(edge);
    const touch = new Set(ends);
    for (const id of [edge.source, edge.target]) if (isGroupId(id)) for (const m of groupMembers(id)) touch.add(m);
    const groupKey = edge.groupId ?? (edge.crossGroup ? `x:${[edge.source, edge.target].sort(lexical).join('|')}` : 'u');
    // Uncertainty (design 3.2 step 2): an Unresolved decision on a direct node end. FOCAL_TIE only concerns which focal is watched, so
    // it demotes the seating.view family only (coffee / zones edges of the same sofa stay certain).
    let uncertain = unresolved.some((u) => (u.code !== 'FOCAL_TIE' || family === 'seating.view')
      && u.nodeIds.some((id) => ends.includes(id) || (u.code === 'FOCAL_TIE' && isGroupId(edge.source) && touch.has(id))));
    if (!uncertain && family === 'seating.view' && focalNodes >= 2 && edge.groupId) {
      const focalId = groupById.get(edge.groupId)?.focalId;
      if (focalId !== undefined && !(focalEvidence.get(focalId) ?? []).some(FOCAL_PINNING)) uncertain = true;
    }
    const focalTarget = typeof template.target !== 'string' && template.target.role === 'focal';
    return {
      edge, template, templateIndex: TEMPLATE_INDEX.get(edge.templateId) ?? Number.MAX_SAFE_INTEGER, chain: template.legacy?.chain ?? 0,
      family, groupKey, touch: [...touch].sort(lexical), ends, uncertain, focalTarget,
    };
  };

  const edges = new Map<string, EdgeInfo>();
  for (const e of graph.edges) if (e.status === 'bound') edges.set(e.id, infoOf(e));
  if (prep.deferredFocal) {
    // Deferred focal: the evaluator adds per-scene virtual edges (same ids graph.ts would bind). Index every possible one, so a virtual
    // result is attributed to its template and group, and demoted identically for every candidate.
    const seatingTemplates = [...TEMPLATE_INDEX.keys()].filter((id) => { const f = familyOf(id, config); return f === 'seating.view' || f === 'seating.coffee'; });
    for (const g of graph.groups) {
      if (g.kind !== 'seating' || g.focalId !== undefined) continue;
      const sources = [...g.anchorIds, ...g.members.map((m) => m.nodeId)];
      const targets = [...graph.nodes.map((n) => n.id), g.id];
      for (const templateId of seatingTemplates) for (const source of sources) for (const target of targets) {
        const id = edgeIdOf(templateId, source, target);
        if (!edges.has(id)) edges.set(id, infoOf({ id, templateId, source, target, groupId: g.id, crossGroup: false }));
      }
    }
  }
  const heuristic = new Set(graph.nodes.filter((n) => n.confidence === 'heuristic').map((n) => n.id));
  const groupAnchors = new Map(graph.groups.map((g) => [g.id, g.anchorIds]));
  const baseItems = new Map(prep.ctx.baseline.items.map((i) => [i.id, i]));
  return {
    edges, heuristic, groupAnchors, baseItems,
    baseBlocks: new Set(unsafeIssues(prep.ctx, prep.ctx.baseline, baseGeo.validation).map(blockKey)),
    baseUnreachable: new Set(baseGeo.unreachableOpeningIds),
    required: [...prep.ctx.completeness.required].sort(lexical),
    optional: [...prep.ctx.completeness.optional].filter(([id]) => !prep.ctx.completeness.required.has(id)).sort((a, b) => lexical(a[0], b[0])),
  };
}

/**
 * One-time preparation of a selection (design 3.2): baseline evaluation, excluded set, per-graph demotion (`deferredFocal`). Never mutates
 * the graph. `candidates` are the deduped candidates of this selection (for the excluded set and the baseline's hard check).
 */
export function prepareObjective(
  graph: RelationGraph, policy: PreservationPolicy, ctx: ObjectiveContext, candidates: readonly CandidateInput[],
): PreparedObjective {
  const config = ctx.config ?? OBJECTIVE_CONFIG;
  if (config !== OBJECTIVE_CONFIG) {
    const problems = validateObjectiveConfig(config);
    if (problems.length) throw new Error(`objective: invalid ObjectiveContext.config: ${problems.join('; ')}`);
  }
  // Search exhaustion is not a geometric impossibility certificate.
  const excluded = new Set<string>();
  const base = evaluateRelationGraph(graph, ctx.baseline, {
    room: ctx.room, products: ctx.products, mode: 'full', intendedSubjects: true, geometric: false, ...(ctx.seatingIntent ? { seatingIntent: ctx.seatingIntent } : {}),
  });
  const baselineCand = [...candidates].filter((c) => c.isBaseline).sort((a, b) => lexical(a.id, b.id))[0];
  const baseGeo = baselineCand?.geometric ?? {
    validation: validateScene(ctx.room, ctx.baseline, ctx.products as Map<string, never>),
    unreachableOpeningIds: layoutUnreachableOpenings({ room: ctx.room, products: ctx.products as Map<string, never> }, ctx.baseline),
  };
  const baselineAdmissible = unsafeIssues(ctx, ctx.baseline, baseGeo.validation).length === 0 && baseGeo.unreachableOpeningIds.length === 0;
  const prep: PreparedObjective = Object.freeze({
    graph, policy, ctx, config,
    excluded: excluded as ReadonlySet<string>,
    baseEdges: new Map(base.edges.map((r) => [r.edgeId, r])) as ReadonlyMap<string, EdgeResult>,
    baselineAdmissible,
    deferredFocal: graph.focalBinding === 'deferred',
  });
  INDEX.set(prep, buildIndex(prep, baseGeo));
  return prep;
}

function indexOf(prep: PreparedObjective): Index {
  let ix = INDEX.get(prep);
  if (!ix) {
    // A PreparedObjective not made by prepareObjective (e.g. a spread copy): rebuild the private index from its public fields.
    const ctx = prep.ctx;
    ix = buildIndex(prep, {
      validation: validateScene(ctx.room, ctx.baseline, ctx.products as Map<string, never>),
      unreachableOpeningIds: layoutUnreachableOpenings({ room: ctx.room, products: ctx.products as Map<string, never> }, ctx.baseline),
    });
    INDEX.set(prep, ix);
  }
  return ix;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Per-candidate objective
// ---------------------------------------------------------------------------------------------------------------------------------

/** Horizontal distance (m) and wrapped turn (deg) between two poses of the same item. */
function moveOf(a: PlacedItem, b: PlacedItem, polygon: readonly Vec2[]): { m: number; deg: number; rad: number } {
  const m = Math.hypot(a.position.x - b.position.x, a.position.z - b.position.z);
  let d = Math.abs(placedItemRotationY(a, polygon) - placedItemRotationY(b, polygon)) % (2 * Math.PI);
  if (d > Math.PI) d = 2 * Math.PI - d;
  return { m, deg: (d * 180) / Math.PI, rad: d };
}

interface RawTerm extends ObjectiveTerm { info: EdgeInfo; scored: boolean }

/**
 * The objective of one candidate (design 3.3-3.5). `evaluation` = `evaluateRelationGraph(graph, candidate.scene, {room, products,
 * mode: 'full', intendedSubjects: true, geometric: candidate.geometric, seatingIntent})`; when omitted the objective computes it (the selector passes it so it can
 * time evaluation separately).
 */
export function layoutObjectiveOf(
  graph: RelationGraph, candidate: CandidateInput, prep: PreparedObjective, evaluation?: GraphEvaluation,
): LayoutObjective {
  if (graph !== prep.graph && graph.hash !== prep.graph.hash) throw new Error('objective: candidate graph differs from the prepared graph');
  const { policy, ctx, config } = prep;
  const ix = indexOf(prep);
  const ev = evaluation ?? evaluateRelationGraph(graph, candidate.scene, {
    room: ctx.room, products: ctx.products, mode: 'full', intendedSubjects: true, geometric: candidate.geometric, ...(ctx.seatingIntent ? { seatingIntent: ctx.seatingIntent } : {}),
  });
  const k = config.saturationK;
  const s = (m: number) => (m > 0 ? m / (m + k) : 0);
  const items = new Map(candidate.scene.items.map((i) => [i.id, i]));
  const counts = { edges: ev.edges.length, scored: 0, na: 0, unplaced: 0, outOfScope: 0, preexisting: 0, extras: 0, demoted: 0 };
  const relative = policy.scopeMode !== 'full';
  const polygon = ctx.room.floorPolygon as readonly Vec2[];

  // ---- step 1: terms ------------------------------------------------------------------------------------------------------------
  const raw: RawTerm[] = [];
  for (const r of ev.edges) {
    const info = ix.edges.get(r.edgeId);
    if (!info || r.tier === 'na' || info.ends.some((id) => prep.excluded.has(id))) { counts.na++; continue; }
    if (!info.touch.some((id) => policy.scope.has(id))) { counts.outOfScope++; continue; }
    let tier: ObjectiveTerm['tier'] = r.tier;
    let magnitude = tier === 'ok' || tier === 'unplaced' ? 0 : Math.max(0, r.magnitude);
    let status: ObjectiveTerm['status'];
    if (relative && tier !== 'ok' && tier !== 'unplaced') {
      const b = prep.baseEdges.get(r.edgeId);
      if (!b || b.tier === 'ok' || b.tier === 'na' || b.tier === 'unplaced') status = 'new';
      else if (RANK[tier] > RANK[b.tier] || magnitude > b.magnitude + config.worseEps[r.unit]) status = 'worse';
      else { status = 'preexisting'; tier = 'ok'; magnitude = 0; counts.preexisting++; }
    }
    let demoted: ObjectiveDemotion | undefined;
    if (tier === 'floor' && prep.deferredFocal && info.focalTarget) { tier = 'comfort'; demoted = 'deferredFocal'; }
    else if (tier === 'floor' && info.uncertain) { tier = 'comfort'; demoted = 'unresolved'; }
    else if (tier === 'comfort' && r.measured !== undefined && [...info.ends, r.head ?? ''].some((id) => ix.heuristic.has(id))) {
      // The evaluator already demoted a heuristic floor breach to comfort; record it when the floor band (non-computed) is breached.
      const floor = info.template.tiers.floor;
      if (floor && !('computed' in floor) && classify(r.measured, { floor }).tier === 'floor') demoted = 'heuristic';
    }
    if (demoted) counts.demoted++;
    const subjectId = r.head ?? info.edge.source;
    const expand = (id: string) => (isGroupId(id) ? [...(ix.groupAnchors.get(id) ?? [])] : NON_NODE.has(id) ? [] : [id]);
    const itemIds = [...new Set([...expand(subjectId), ...expand(info.edge.target), ...(isGroupId(info.edge.source) ? expand(info.edge.source) : [])])];
    const fw = config.familyWeight[info.family];
    const value01 = tier === 'ok' ? 0 : tier === 'unplaced' ? 1 : s(magnitude);
    raw.push({
      info, scored: info.family !== 'extra' && fw > 0,
      edgeId: r.edgeId, templateId: info.edge.templateId, family: info.family, groupKey: info.groupKey, chainKey: r.chainKey ?? r.edgeId,
      subjectId, itemIds, tier, magnitude, value01,
      weight: tier === 'ok' ? 0 : config.tierWeight[tier] * fw,
      ...(r.measured !== undefined ? { measured: r.measured } : {}), ...(r.limit !== undefined ? { limit: r.limit } : {}), unit: r.unit,
      ...(demoted ? { demoted } : {}), ...(status ? { status } : {}),
    });
  }

  // ---- step 2: chain de-duplication -----------------------------------------------------------------------------------------------
  const chains = new Map<string, RawTerm>();
  /** Severity and magnitude take precedence over legacy chain order. */
  const better = (a: RawTerm, b: RawTerm): boolean => {
    const severity = { ok: 0, unplaced: 1, aesthetic: 2, comfort: 3, floor: 4 };
    if (a.tier !== b.tier) return severity[a.tier] > severity[b.tier];
    if (a.magnitude !== b.magnitude) return a.magnitude > b.magnitude;
    return (a.info.chain - b.info.chain || a.info.templateIndex - b.info.templateIndex || lexical(a.edgeId, b.edgeId)) < 0;
  };
  for (const t of raw) { const had = chains.get(t.chainKey); if (!had || better(t, had)) chains.set(t.chainKey, t); }
  const deduped = [...chains.values()].sort((a, b) => a.info.templateIndex - b.info.templateIndex || lexical(a.chainKey, b.chainKey) || lexical(a.edgeId, b.edgeId));
  for (const t of deduped) { if (t.tier === 'unplaced') counts.unplaced++; if (t.info.family === 'extra') counts.extras++; else if (t.scored) counts.scored++; }

  // ---- step 3-4: cells ------------------------------------------------------------------------------------------------------------
  const alpha = config.aggregationAlpha;
  const byCell = new Map<string, RawTerm[]>();
  for (const t of deduped) if (t.scored) (byCell.get(`${t.groupKey}|${t.family}`) ?? byCell.set(`${t.groupKey}|${t.family}`, []).get(`${t.groupKey}|${t.family}`)!).push(t);
  const aggOf = (xs: number[]) => { const max = Math.max(0, ...xs); const mean = xs.reduce((a, b) => a + b, 0) / xs.length; return { max, mean, agg: alpha * max + (1 - alpha) * mean }; };
  const cells: ObjectiveCell[] = [];
  let comfort = 0, aesthetic = 0, floorExcess = 0, totalWeight = 0;
  const floorCellKeys: string[] = [];
  for (const key of [...byCell.keys()].sort(lexical)) {
    const ts = byCell.get(key)!;
    const w = config.familyWeight[ts[0]!.family];
    const x = aggOf(ts.map((t) => (t.tier === 'ok' ? 0 : config.tierWeight[t.tier] * t.value01)));
    const y = aggOf(ts.map((t) => (t.tier === 'floor' ? t.value01 : 0)));
    const z = aggOf(ts.map((t) => (t.tier === 'aesthetic' ? config.tierWeight.aesthetic * t.value01 : 0)));
    cells.push({ groupKey: ts[0]!.groupKey, family: ts[0]!.family, n: ts.length, max: x.max, mean: x.mean, agg: x.agg, weight: w, floor: y.agg });
    comfort += w * x.agg; aesthetic += w * z.agg; floorExcess += w * y.agg; totalWeight += w;
    if (ts.some((t) => t.tier === 'floor')) floorCellKeys.push(key);
  }
  const floorTerms = deduped.filter((t) => t.scored && t.tier === 'floor');
  const regressions = policy.preserveSatisfiedEdges && prep.baselineAdmissible
    ? floorTerms.filter((t) => prep.baseEdges.get(t.edgeId)?.tier === 'ok').map((t) => t.edgeId).sort(lexical) : [];

  // ---- L1 validity ----------------------------------------------------------------------------------------------------------------
  const lostIds = [...ix.baseItems.keys()].filter((id) => !items.has(id)).sort(lexical);
  const ownBlocks = unsafeIssues(ctx, candidate.scene, candidate.geometric.validation);
  // Full-room candidates pay every hard issue. Scoped changes can inherit issues on unrelated furniture.
  const newBlocks = [...new Set(ownBlocks.filter(issue => !relative || !ix.baseBlocks.has(blockKey(issue)) || issue.itemIds.some(id => policy.scope.has(id))).map(blockKey))].sort(lexical);
  const newUnreachable = [...new Set(candidate.geometric.unreachableOpeningIds.filter((id) => !relative || !ix.baseUnreachable.has(id)))].sort(lexical);
  const invalid: 0 | 1 = candidate.status === 'INVALID_INPUT' || candidate.status === 'BASELINE_BLOCKED' || lostIds.length > 0 ? 1 : 0;

  // ---- L2 restrictions ------------------------------------------------------------------------------------------------------------
  const P = config.preservation;
  const moved = (id: string, epsM: number, epsRad: number) => {
    const a = ix.baseItems.get(id), b = items.get(id);
    if (!a || !b) return false;
    const mv = moveOf(a, b, polygon);
    return mv.m > epsM || Math.abs(a.position.y - b.position.y) > epsM || mv.rad > epsRad
      || a.anchor !== b.anchor || a.parentItemId !== b.parentItemId || a.wallIndex !== b.wallIndex
      || a.runId !== b.runId || a.runOffset !== b.runOffset
      || stableJSON(a.host ?? null) !== stableJSON(b.host ?? null) || stableJSON(a.slot ?? null) !== stableJSON(b.slot ?? null);
  };
  const lockedMoved = [...policy.locked].filter((id) => moved(id, P.lockedPoseEpsM, P.lockedPoseEpsRad)).sort(lexical);
  const targetedLeak: string[] = [];
  if (policy.scopeMode === 'targeted' && policy.targeted) {
    const targets = policy.targeted.ids;
    const underTarget = (it: PlacedItem): boolean => {
      for (let cur: PlacedItem | undefined = it, guard = 0; cur && guard < 16; guard++) {
        if (targets.has(cur.id)) return true;
        cur = cur.parentItemId ? ix.baseItems.get(cur.parentItemId) : undefined;
      }
      return false;
    };
    for (const it of candidate.scene.items) if (!underTarget(ix.baseItems.get(it.id) ?? it) && !policy.locked.has(it.id) && moved(it.id, P.lockedPoseEpsM, P.lockedPoseEpsRad)) targetedLeak.push(it.id);
    targetedLeak.sort(lexical);
  }
  // S1.2.1: a user prohibition (noMove / notCloser / notFarther / notDirection) is a restriction, never a preference: a candidate that
  // violates one can never win, so the baseline (or a candidate that obeys) stays. Only targets are judged (the rest is locked).
  const safety = policy.scopeMode === 'targeted' ? policy.targeted?.safety : undefined;
  const prohibited: string[] = [];
  if (safety && policy.targeted) {
    for (const id of policy.targeted.ids) {
      if (!ix.baseItems.has(id) || !items.has(id)) continue;
      if (prohibitionBreach(ctx, candidate.scene, id, safety, policy.targeted.referenceId, moved(id, P.lockedPoseEpsM, P.lockedPoseEpsRad))) prohibited.push(id);
    }
    prohibited.sort(lexical);
  }
  const displacementCap = Object.entries(policy.maxDisplacementM ?? {})
    .filter(([id, cap]) => { const a = ix.baseItems.get(id), b = items.get(id); return !!a && !!b && moveOf(a, b, polygon).m > cap + 1e-9; })
    .map(([id]) => id).sort(lexical);

  // ---- L3 completeness ------------------------------------------------------------------------------------------------------------
  const changed = (id: string, minM: number, minDeg: number) => {
    const before = ix.baseItems.get(id), after = items.get(id);
    if (!before || !after) return false;
    const move = moveOf(before, after, polygon);
    return move.m >= minM - 1e-9 || move.deg >= minDeg - 1e-9 || Math.abs(before.position.y - after.position.y) >= minM - 1e-9
      || before.anchor !== after.anchor || before.parentItemId !== after.parentItemId || before.wallIndex !== after.wallIndex;
  };
  type Completeness = ObjectiveBreakdown['completeness'];
  let requestUnmet: Completeness['requestUnmet'];
  let targetStatus: Completeness['targetStatus'];
  const unsupportedPredicates = new Set<string>();
  const intentMeasures: IntentMeasure[] = [];
  let preferenceErrorM = 0;
  if (policy.scopeMode === 'targeted' && policy.targeted) {
    const present = [...policy.targeted.ids].filter(id => ix.baseItems.has(id) && items.has(id));
    // S1.2.1: a target that is held still (noMove / recovery) has no destination to evaluate; staying put is what was asked.
    const held = heldStill(safety);
    const targets = held ? [] : present;
    // A prohibition removes the implicit proximity to the reference: "do not move it closer" must never add "near the reference".
    const implicitNear = policy.targeted.implicitNear === false || !!safety?.prohibitions.length ? undefined : policy.targeted.referenceId;
    const evaluations = targets.map(id => evaluateDestination(ctx, candidate.scene, id, implicitNear));
    for (const evaluation of evaluations) {
      for (const field of evaluation.unsupportedPredicates) unsupportedPredicates.add(field);
      intentMeasures.push(...evaluation.measures);
      preferenceErrorM += evaluation.preferenceErrorM;
    }
    const statuses = evaluations.map(e => e.status);
    if (statuses.includes('infeasible')) {
      targetStatus = 'infeasible';
      requestUnmet = 'INFEASIBLE_DESTINATION';
    } else if (statuses.includes('unsupported')) {
      targetStatus = 'unsupported';
      requestUnmet = 'UNSUPPORTED_DESTINATION';
    } else if (statuses.some(status => status !== 'satisfied') || (!targets.length && !held)) {
      targetStatus = statuses.some(status => status === 'satisfied' || status === 'partial') ? 'partial' : 'unmet';
      requestUnmet = 'REFERENCE_UNSATISFIED';
    } else if (policy.requireChange && targets.some(id => !ctx.targetRelations?.find(r => r.item === id)?.destination?.length
        && !changed(id, TARGET_PROGRESS_M, 1))) {
      targetStatus = 'unmet';
      requestUnmet = 'TARGET_NOT_MOVED';
    } else {
      targetStatus = 'satisfied';
    }
  } else if (policy.requireChange && ![...policy.scope].some(id => changed(id, P.minChangeM, P.minChangeDeg))) {
    requestUnmet = 'NO_CHANGE';
  }
  const missingRequired = ix.required.filter((id) => !items.has(id));
  const missingOptional = ix.optional.filter(([id]) => !items.has(id));

  // ---- L6 displacement ------------------------------------------------------------------------------------------------------------
  const unit = P.displacementUnit;
  const ds = [...policy.scope].filter((id) => ix.baseItems.has(id) && items.has(id)).sort(lexical)
    .map((id) => { const mv = moveOf(ix.baseItems.get(id)!, items.get(id)!, polygon); return s(mv.m / unit.m + mv.deg / unit.deg); });
  const displacement = ds.length ? clean(ds.reduce((a, b) => a + b, 0) / ds.length) : 0;

  const key: ObjectiveKey = {
    invalid,
    newHardIssues: newBlocks.length + newUnreachable.length,
    restrictionBreaches: lockedMoved.length + targetedLeak.length + displacementCap.length + prohibited.length,
    requestUnmet: requestUnmet ? 1 : 0,
    missingRequired: missingRequired.length,
    missingOptional: missingOptional.length,
    missingOptionalWeightQ: quantise(missingOptional.reduce((a, [, w]) => a + w, 0), config.epsilon.optionalWeight),
    floorCells: floorCellKeys.length,
    floorSubjects: floorTerms.length,
    regressions: regressions.length,
    floorExcessQ: quantise(floorExcess, config.epsilon.floorExcess),
    intentPreferenceQ: quantise(preferenceErrorM, INTENT_PREFERENCE_EPS_M),
    comfort: clean(comfort),
    displacement,
  };
  const breakdown: ObjectiveBreakdown = {
    validity: { status: candidate.status, lostIds, newBlocks, newUnreachable },
    restrictions: { lockedMoved, targetedLeak, displacementCap, ...(prohibited.length ? { prohibited } : {}) },
    completeness: {
      required: { placed: ix.required.length - missingRequired.length, total: ix.required.length, missing: missingRequired },
      optional: { placed: ix.optional.length - missingOptional.length, total: ix.optional.length, missing: missingOptional.map(([id]) => id) },
      excluded: [...prep.excluded].sort(lexical),
      ...(requestUnmet ? { requestUnmet } : {}),
      ...(targetStatus ? { targetStatus } : {}),
      ...(unsupportedPredicates.size ? { unsupportedPredicates: [...unsupportedPredicates].sort(lexical) } : {}),
      ...(intentMeasures.length ? { intent: intentMeasures } : {}),
    },
    floor: { cells: floorCellKeys, subjects: floorTerms.length, regressions, excess: clean(floorExcess) },
    families: cells,
    comfort: key.comfort, aesthetic: clean(aesthetic), displacement,
    counts,
  };
  const measuredTerms = deduped.filter(t => t.scored && t.measured !== undefined && !t.demoted).length;
  const unsupportedIds = graph.nodes.filter(n => policy.scope.has(n.id) && (!n.caps.registered || n.unknown)).map(n => n.id).sort(lexical);
  const unresolvedAssignments = graph.unresolved.filter(u => u.nodeIds.some(id => policy.scope.has(id))).length;
  const missing = new Set([...missingRequired, ...missingOptional.map(([id]) => id)]);
  // Necessary condition for any upright pose, independent of search discretization or candidate count.
  const provenInfeasible = graph.nodes.filter(n => missing.has(n.id) && n.caps.h > ctx.room.ceilingHeight + 1e-6).map(n => n.id).sort(lexical);
  const notFound = [...missing].filter(id => !provenInfeasible.includes(id)).sort(lexical);
  const outcome = provenInfeasible.some(id => ix.required.includes(id)) ? 'infeasible'
    : key.invalid || key.newHardIssues || key.restrictionBreaches || key.requestUnmet || key.missingRequired || key.floorSubjects ? 'unresolved'
    : !measuredTerms || unsupportedIds.length || unresolvedAssignments ? 'partial' : 'acceptable';
  const m = ev.report.metrics;
  return {
    key,
    coverage: { outcome, measuredTerms, unsupportedIds, unresolvedAssignments, provenInfeasible, notFound },
    legacyKey: [ev.report.geometric.ok ? 1 : 0, m.floorCount, m.floorExcess, m.comfortCount],
    terms: deduped.map(({ info: _i, scored: _s, ...t }) => t),
    breakdown,
    comfortScore: key.comfort,
    aestheticScore: breakdown.aesthetic,
    total: key.comfort,
    presentation: presentationOf(key, measuredTerms ? totalWeight : 0),
  };
}

/** Design 3.9: 0..100, banded by level (0 invalid / restricted, 1-39 request or required unmet, 40-59 floor, 60-100 acceptable). */
export function presentationOf(key: ObjectiveKey, totalCellWeight: number): number {
  if (totalCellWeight <= 0) return 0; // no measured quality evidence; see coverage.outcome
  const cNorm = Math.min(1, Math.max(0, key.comfort / Math.max(1e-9, totalCellWeight)));
  const q = 1 - cNorm;
  if (key.invalid || key.newHardIssues > 0 || key.restrictionBreaches > 0) return 0;
  if (key.requestUnmet || key.missingRequired > 0) return Math.round(1 + 38 * q);
  if (key.floorSubjects > 0) return Math.round(40 + 19 * q);
  return Math.round(60 + 40 * q);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Pairwise comparison
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * Pairwise comparison (design 3.7), defined as `selectLayout([a, b])` so pairwise and set selection never disagree: delegates to the
 * selector's `comparePair` (graph/select.ts), which runs exactly that selection and maps it to a `LayoutComparison`.
 */
export function compareLayouts(
  graph: RelationGraph, a: CandidateInput, b: CandidateInput, policy: PreservationPolicy, ctx: ObjectiveContext,
): LayoutComparison {
  return comparePair(graph, a, b, policy, ctx);
}
