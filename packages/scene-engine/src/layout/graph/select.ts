/**
 * AI-33 Phase 3, agent B (design phase3/design.md section 4): unified candidate selection. Pure (no env, no observers; the clock is read only
 * for `ms`), deterministic and order-independent:
 *   - candidates are deduped by pose hash and sorted by id (`'c:' + fnv1a(poseHash)`), so input order never matters;
 *   - the head (L1..L4) is 11 integers, compared exactly and lexicographically (transitive);
 *   - the comfort near-tie set is anchored at the head set's MINIMUM comfort (never a pairwise epsilon comparator in a sort);
 *   - the final tiebreak is quantised displacement, quantised comfort, then the pose-hash id.
 * Baseline preservation (design 4.3 / 4.4, orchestrator O4 / O5): an inadmissible baseline never wins; a `fallbackOnly` baseline wins only
 * as the sole head-set member; a GOOD (acceptable) baseline gets the extra hysteresis margin tauB; when nothing in the head set is
 * acceptable, a valid baseline that satisfies the request and ties the best head is kept (NO_ACCEPTABLE_BASELINE); a bad baseline gets no
 * margin and no at-input exemption.
 */
import type { SceneDocument } from '@keyif/scene-schema';
import type { LayoutQualityReport, QualityViolation } from '../functionalQuality';
import { evaluateRelationGraph } from './evaluate';
import { fnv1a, stableJSON } from './hash';
import { comfortTiebreakEpsilonOf } from './objective.config';
import { layoutObjectiveOf, prepareObjective } from './objective';
import { TEMPLATE_INDEX, templateById } from './templates';
import type {
  CandidateInput, GraphEvaluation, LayoutComparison, LayoutObjective, ObjectiveContext, ObjectiveKey, ObjectiveLevel, ObjectiveRationale,
  ObjectiveTerm, PreparedObjective, PreservationPolicy, RankedCandidate, RelationGraph, SelectionResult, SelectionUnresolved,
} from './types';

const now = () => globalThis.performance?.now?.() ?? Date.now();
const lexical = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** Rounded to 1e-4, with -0 normalised to 0 (so a mirrored zero never changes the hash). */
const round4 = (v: number) => {
  const r = Math.round(v * 1e4) / 1e4;
  return r === 0 ? 0 : r;
};

/**
 * Pose identity of a scene: `stableJSON(items sorted by id as [id, productId, anchor, parentItemId ?? null, round4(x), round4(y),
 * round4(z), round4(rotationY)])`. Positions in metres, rotation in radians, rounded to 1e-4.
 */
export function poseHashOf(scene: SceneDocument): string {
  const rows = [...scene.items]
    .sort((a, b) => lexical(a.id, b.id))
    .map((i) => [i.id, i.productId, i.anchor, i.parentItemId ?? null, i.wallIndex ?? null, i.host ?? null, i.runId ?? null, i.runOffset ?? null, i.slot ?? null, round4(i.position.x), round4(i.position.y), round4(i.position.z), round4(i.rotationY)]);
  return stableJSON(rows);
}

/** Candidate id: `'c:' + fnv1a(poseHashOf(scene))`. */
export function candidateIdOf(scene: SceneDocument): string {
  return `c:${fnv1a(poseHashOf(scene))}`;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Head, admissibility, acceptability (design 3.5)
// ---------------------------------------------------------------------------------------------------------------------------------

/** The head integers in contract order (L1..L4, then S1.2's intent-preference level, still before comfort). */
const HEAD_FIELDS = [
  'invalid', 'newHardIssues', 'restrictionBreaches', 'requestUnmet', 'missingRequired', 'floorCells', 'floorSubjects', 'regressions', 'floorExcessQ',
  'missingOptional', 'missingOptionalWeightQ', 'intentPreferenceQ',
] as const satisfies readonly (keyof ObjectiveKey)[];
const HEAD_LEVEL: readonly ObjectiveLevel[] = [
  'validity', 'validity', 'restrictions', 'completeness', 'completeness', 'floor', 'floor', 'floor', 'floor', 'completeness', 'completeness', 'intent',
];
const REQUEST_INDEX = 3, REGRESSION_INDEX = HEAD_FIELDS.indexOf('regressions');

const headOf = (k: ObjectiveKey): number[] => HEAD_FIELDS.map((f) => k[f] ?? 0);
/** Lexicographic comparison of two integer heads; returns the first differing index (or -1) and the sign. */
function compareHeads(a: readonly number[], b: readonly number[]): { index: number; sign: number } {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return { index: i, sign: a[i]! < b[i]! ? -1 : 1 };
  return { index: -1, sign: 0 };
}

interface Entry<P> {
  cand: CandidateInput<P>;
  obj: LayoutObjective;
  head: number[];
  /** invalid = 0, newHardIssues = 0, restrictionBreaches = 0, and (baseline only) the baseline hard check is clean. */
  admissible: boolean;
  /** admissible, requestUnmet = 0, missingRequired = 0, floorSubjects = 0. */
  acceptable: boolean;
  /** Quantised L6 / L5 tiebreak values (integers). */
  dispQ: number;
  comfortQ: number;
}

function entryOf<P>(cand: CandidateInput<P>, obj: LayoutObjective, prep: PreparedObjective): Entry<P> {
  const k = obj.key, eps = prep.config.epsilon;
  const admissible = k.invalid === 0 && k.newHardIssues === 0 && k.restrictionBreaches === 0 && (!cand.isBaseline || prep.baselineAdmissible);
  return {
    cand, obj, head: headOf(k), admissible,
    acceptable: obj.coverage.outcome === 'acceptable' && admissible && k.requestUnmet === 0 && k.missingRequired === 0 && k.floorSubjects === 0,
    dispQ: Math.round(k.displacement / eps.displacement),
    comfortQ: Math.round(k.comfort / comfortTiebreakEpsilonOf(prep.config)),
  };
}

/**
 * Total order of two objective keys (lower = better): the 11 head integers lexicographically, then comfort, then displacement (raw values,
 * no epsilon). Used for diagnostic hypothesis comparisons and search incumbents.
 */
export function compareObjectiveKeys(a: ObjectiveKey, b: ObjectiveKey): number {
  const h = compareHeads(headOf(a), headOf(b));
  if (h.sign) return h.sign;
  return Math.sign(a.comfort - b.comfort) || Math.sign(a.displacement - b.displacement);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The decision core (design 4.2), shared by set selection and pairwise comparison
// ---------------------------------------------------------------------------------------------------------------------------------

type Branch = 'nearTieBaseline' | 'noAcceptableBaseline' | 'unmetTarget' | 'plain';
interface Decision<P> {
  winner: Entry<P>;
  decidedBy: ObjectiveLevel;
  rationale: ObjectiveRationale[];
  headSet: ReadonlySet<string>;
  nearTie: ReadonlySet<string>;
}

/** Total order inside the near-tie set: quantised displacement, quantised comfort, id (all exact). */
const nearTieOrder = <P>(a: Entry<P>, b: Entry<P>) => a.dispQ - b.dispQ || a.comfortQ - b.comfortQ || lexical(a.cand.id, b.cand.id);

/** `entries` are deduped and sorted by id. */
function decide<P>(entries: readonly Entry<P>[], policy: PreservationPolicy, prep: PreparedObjective): Decision<P> {
  const cfg = prep.config;
  // Exclude an unsafe baseline when a safe alternative exists. Otherwise compare residual defects on equal terms.
  const isBadBaseline = (e: Entry<P>) => !!e.cand.isBaseline && !prep.baselineAdmissible;
  const contenders = entries.some((e) => e.admissible) ? entries.filter((e) => !isBadBaseline(e)) : [...entries];

  let hmin = contenders[0]!.head;
  for (const e of contenders) if (compareHeads(e.head, hmin).sign < 0) hmin = e.head;
  const headSet = contenders.filter((e) => compareHeads(e.head, hmin).sign === 0);
  // fallbackOnly: the baseline competes only when it is the sole head-set member.
  const S = policy.baseline === 'fallbackOnly' && headSet.length > 1 ? headSet.filter((e) => !e.cand.isBaseline) : headSet;

  let cmin = Infinity;
  for (const e of S) cmin = Math.min(cmin, e.obj.key.comfort);
  const tau = Math.max(cfg.epsilon.comfortAbs, cfg.epsilon.comfortRel * cmin);
  const b = S.find((e) => e.cand.isBaseline);
  const bGood = !!b && b.acceptable;
  let tauB = Math.max(cfg.preservation.baselineMarginAbs, cfg.preservation.baselineMarginRel * cmin);
  const polish = cfg.preservation.goodBaselineComfort;
  if (bGood && polish && !policy.requireChange) {
    // Comfort is a sum of weighted family cells. Keep the input if even a perfect
    // challenger could only remove a small fraction of that room's measured comfort range.
    // The absolute cap prevents unrelated satisfied cells from hiding a substantial defect.
    const weight = b.obj.breakdown.families.reduce((sum, cell) => sum + cell.weight, 0);
    const allowance = Math.min(polish.maxTotal, polish.maxFraction * weight);
    if (b.obj.key.comfort <= allowance) tauB = Math.max(tauB, allowance);
  }
  const N0 = S.filter((e) => e.obj.key.comfort <= cmin + tau);
  const N = b && bGood && !N0.includes(b) && b.obj.key.comfort <= cmin + tauB ? [...N0, b].sort((x, y) => lexical(x.cand.id, y.cand.id)) : N0;

  // The ordinary winner: argmin over the anchored near-tie set WITHOUT the baseline's extra margin.
  const plain = [...N0].sort(nearTieOrder)[0]!;
  let winner: Entry<P>, branch: Branch;
  // A targeted request no candidate can meet must not relocate the item for unrelated reasons: keep an admissible baseline.
  const base = entries.find((e) => e.cand.isBaseline);
  // A 'partial' target status is measurable progress toward the request, so such a candidate may still win.
  const noProgress = (e: Entry<P>) => e.obj.key.requestUnmet > 0 && e.obj.breakdown.completeness.targetStatus !== 'partial';
  const nobodyMeetsTarget = policy.scopeMode === 'targeted' && !!base && base.admissible && entries.every((e) => e === base || noProgress(e));
  if (nobodyMeetsTarget) {
    winner = base!; branch = 'unmetTarget';
  } else if (b && !S.some((e) => e.acceptable) && b.admissible && b.obj.key.requestUnmet === 0 && b.obj.key.missingRequired === 0) {
    winner = b; branch = 'noAcceptableBaseline';                 // O5: keep the user's layout on a head tie, report honestly
  } else if (b && bGood && N.includes(b)) {
    winner = b; branch = 'nearTieBaseline';                      // no meaningful improvement over a good baseline (hysteresis tauB)
  } else {
    winner = plain; branch = 'plain';
  }

  const inS = new Set(S.map((e) => e.cand.id)), inN = new Set(N.map((e) => e.cand.id));
  // Runner-up: the best non-winner (contention first, then head, head set, near-tie set, tiebreak values, id).
  const runnerKey = (e: Entry<P>) => [isBadBaseline(e) && contenders.length < entries.length ? 1 : 0, ...e.head, inS.has(e.cand.id) ? 0 : 1, inN.has(e.cand.id) ? 0 : 1];
  const others = entries.filter((e) => e !== winner).sort((x, y) => {
    const c = compareHeads(runnerKey(x), runnerKey(y)).sign;
    return c || nearTieOrder(x, y);
  });
  const r = others[0];

  let decidedBy: ObjectiveLevel, headIndex = -1;
  if (!r) decidedBy = 'tie';
  else if (isBadBaseline(r) && contenders.length < entries.length) decidedBy = 'validity';
  else {
    const h = compareHeads(winner.head, r.head);
    if (branch === 'unmetTarget') decidedBy = 'baselineNearTie';             // kept on purpose although a candidate scores better elsewhere
    else if (h.index >= 0) { decidedBy = HEAD_LEVEL[h.index]!; headIndex = h.index; }
    else if (!inS.has(r.cand.id)) decidedBy = 'baselineNearTie';            // fallbackOnly baseline set aside on a head tie
    else if (branch !== 'plain' && plain !== winner) decidedBy = 'baselineNearTie';
    else if (!inN.has(r.cand.id)) decidedBy = 'comfort';
    else if (winner.dispQ !== r.dispQ) decidedBy = 'displacement';
    else if (winner.comfortQ !== r.comfortQ) decidedBy = 'comfort';
    else decidedBy = 'id';
  }

  const rationale: ObjectiveRationale[] = [];
  switch (decidedBy) {
    case 'tie': rationale.push('ONLY_CANDIDATE'); break;
    case 'validity': rationale.push('LEVEL_VALIDITY'); break;
    case 'restrictions': rationale.push('LEVEL_RESTRICTIONS'); break;
    case 'completeness': rationale.push(headIndex === REQUEST_INDEX ? 'LEVEL_REQUEST' : 'LEVEL_COMPLETENESS'); break;
    case 'floor': rationale.push(headIndex === REGRESSION_INDEX ? 'LEVEL_REGRESSION' : 'LEVEL_FLOOR'); break;
    case 'intent': rationale.push('LEVEL_INTENT'); break;
    case 'comfort': rationale.push('LEVEL_COMFORT'); break;
    case 'baselineNearTie': if (branch === 'nearTieBaseline') rationale.push('NEAR_TIE_BASELINE'); break;
    case 'displacement': rationale.push('NEAR_TIE_DISPLACEMENT'); break;
    case 'id': rationale.push('ID_TIEBREAK'); break;
  }
  if (!winner.acceptable) rationale.push(winner.cand.isBaseline && branch !== 'plain' ? 'NO_ACCEPTABLE_BASELINE' : 'NO_ACCEPTABLE_BEST');
  else if (branch === 'noAcceptableBaseline') rationale.push('NO_ACCEPTABLE_BASELINE');
  if (demotionChangedWinner(contenders, winner)) rationale.push('UNCERTAIN_DEMOTED');

  return { winner, decidedBy, rationale, headSet: new Set(headSet.map((e) => e.cand.id)), nearTie: inN };
}

/**
 * UNCERTAIN_DEMOTED: re-count L4 floorCells / floorSubjects as if the 'unresolved' / 'deferredFocal' demotions had not happened (heuristic
 * demotions are the evaluator's own and stay). True when the winner would then not have the minimal head.
 */
function demotionChangedWinner<P>(contenders: readonly Entry<P>[], winner: Entry<P>): boolean {
  const demotedOf = (e: Entry<P>) => e.obj.terms.filter((t) => t.weight > 0 && (t.demoted === 'unresolved' || t.demoted === 'deferredFocal'));
  if (!contenders.some((e) => demotedOf(e).length > 0)) return false;
  const counterfactual = (e: Entry<P>) => {
    const extra = demotedOf(e);
    const h = [...e.head];
    if (!extra.length) return h;
    const cells = new Set(e.obj.terms.filter((t) => t.tier === 'floor').map((t) => `${t.groupKey}|${t.family}`));
    const added = new Set(extra.map((t) => `${t.groupKey}|${t.family}`).filter((c) => !cells.has(c)));
    h[HEAD_FIELDS.indexOf('floorCells')]! += added.size;
    h[HEAD_FIELDS.indexOf('floorSubjects')]! += extra.length;
    return h;
  };
  const heads = new Map(contenders.map((e) => [e, counterfactual(e)]));
  let min = heads.get(contenders[0]!)!;
  for (const h of heads.values()) if (compareHeads(h, min).sign < 0) min = h;
  return compareHeads(heads.get(winner)!, min).sign !== 0;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Dedupe (order-independent)
// ---------------------------------------------------------------------------------------------------------------------------------

/** Payload / field precedence among same-pose entries: the legacy winner, then the baseline, then origins and status (lexical). */
const mergeKey = (c: CandidateInput<unknown>) => [c.isLegacyWinner ? 0 : 1, c.isBaseline ? 0 : 1, stableJSON(c.origins), c.status, stableJSON(c.unplaced)].join('\u0000');

function dedupe<P>(pool: readonly CandidateInput<P>[]): CandidateInput<P>[] {
  const byId = new Map<string, CandidateInput<P>[]>();
  for (const c of pool) {
    const id = candidateIdOf(c.scene);
    const list = byId.get(id);
    if (list) list.push(c); else byId.set(id, [c]);
  }
  const out: CandidateInput<P>[] = [];
  for (const [id, list] of byId) {
    const sorted = [...list].sort((a, b) => lexical(mergeKey(a), mergeKey(b)));
    const first = sorted[0]!;
    const origins: string[] = [];
    for (const c of sorted) for (const o of c.origins) if (!origins.includes(o)) origins.push(o);
    const merged: CandidateInput<P> = { ...first, id, origins };
    delete merged.isBaseline; delete merged.isLegacyWinner;
    if (list.some((c) => c.isBaseline)) merged.isBaseline = true;
    if (list.some((c) => c.isLegacyWinner)) merged.isLegacyWinner = true;
    out.push(merged);
  }
  return out.sort((a, b) => lexical(a.id, b.id));
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Honest report of the winner
// ---------------------------------------------------------------------------------------------------------------------------------

const byEdge = (a: ObjectiveTerm, b: ObjectiveTerm) => lexical(a.edgeId, b.edgeId);
const floorTerms = (o: LayoutObjective) => o.terms.filter((t) => t.tier === 'floor').sort(byEdge);

function unresolvedOf(obj: LayoutObjective, policy: PreservationPolicy): SelectionUnresolved[] {
  const out: SelectionUnresolved[] = floorTerms(obj).map((t) => ({
    kind: 'floor' as const, templateId: t.templateId, edgeId: t.edgeId, itemIds: [...t.itemIds],
    ...(t.measured !== undefined ? { measured: t.measured } : {}), ...(t.limit !== undefined ? { limit: t.limit } : {}), unit: t.unit,
    magnitude: t.magnitude,
  }));
  for (const id of [...obj.breakdown.completeness.required.missing].sort(lexical)) out.push({ kind: 'missingRequired', itemIds: [id] });
  if (obj.key.requestUnmet) {
    const ids = policy.scopeMode === 'targeted' && policy.targeted ? [...policy.targeted.ids].sort(lexical) : [];
    out.push({ kind: 'requestUnmet', itemIds: ids });
  }
  return out;
}

/**
 * A FQ-shaped report of the winner's floor terms (absolute, no exemption) for the experimental LAYOUT_QUALITY_FLOOR warning. Only
 * legacy-mapped templates can enter a `LayoutQualityReport` (graph-only extras have no `ruleId`, and weigh 0 anyway).
 */
function floorReportOf(obj: LayoutObjective, cand: CandidateInput<unknown>, graph: RelationGraph): LayoutQualityReport {
  const violations: QualityViolation[] = [];
  const edgeById = new Map(graph.edges.map((e) => [e.id, e]));
  for (const t of floorTerms(obj)) {
    const legacy = TEMPLATE_INDEX.has(t.templateId) ? templateById(t.templateId).legacy : undefined;
    if (!legacy) continue;
    const edge = edgeById.get(t.edgeId);
    violations.push({
      ruleId: legacy.ruleId, severity: 'floor', itemIds: [...t.itemIds],
      evidence: { measured: t.measured ?? 0, limit: t.limit ?? 0, unit: t.unit },
      templateId: t.templateId, edgeId: t.edgeId, magnitude: t.magnitude,
      ...(edge?.groupId ? { groupId: edge.groupId } : {}), ...(edge ? { provenance: edge.provenance } : {}),
    });
  }
  const issues = [
    ...cand.geometric.validation.issues.filter((i) => i.severity === 'BLOCK').map((i) => ({ code: i.code, itemIds: [...i.itemIds] })),
    ...cand.geometric.unreachableOpeningIds.map((id) => ({ code: 'UNREACHABLE_OPENING', itemIds: [id] })),
  ];
  const count = (tier: ObjectiveTerm['tier']) => obj.terms.filter((t) => t.tier === tier && t.weight > 0).length;
  return {
    geometric: { ok: issues.length === 0, issues },
    functional: { ok: violations.length === 0, violations, ignored: [] },
    metrics: {
      floorCount: violations.length, comfortCount: count('comfort'), aestheticCount: count('aesthetic'),
      floorExcess: violations.reduce((s, v) => s + (v.magnitude ?? 0), 0), groups: graph.groups.length,
    },
  };
}

/** Chains ok in `a` whose term in `b` is floor (b's representative edge ids, sorted): the regressions of b relative to a (O4, traced). */
export function regressedEdgesOf(a: LayoutObjective, b: LayoutObjective): string[] {
  const okInA = new Set(a.terms.filter((t) => t.tier === 'ok').map((t) => t.chainKey));
  return b.terms.filter((t) => t.tier === 'floor' && okInA.has(t.chainKey)).map((t) => t.edgeId).sort(lexical);
}

function comparisonOf<P>(a: Entry<P>, b: Entry<P>, policy: PreservationPolicy, prep: PreparedObjective): LayoutComparison {
  const pair = [a, b].sort((x, y) => lexical(x.cand.id, y.cand.id));
  const d = decide(pair, policy, prep);
  return {
    a: a.obj, b: b.obj, winner: d.decidedBy === 'tie' ? 'tie' : d.winner === a ? 'a' : 'b', decidedBy: d.decidedBy,
    regressedEdges: regressedEdgesOf(a.obj, b.obj), rationale: d.rationale,
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// selectLayout
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * AI-33 Phase 3 review fix (graph mismatch). Optional selector inputs that are not part of the frozen contract (./types.ts).
 *   ownGraphsOf  the graph(s) a candidate was SOLVED under (its own relations), when they can differ from the selection's reference graph.
 *                Mismatching assignment hashes produce independent diagnostics. The reference assignment ranks every candidate.
 *                Preparations are cached by hash for the duration of this selection.
 */
export interface SelectLayoutOptions<P> {
  ownGraphsOf?: (candidate: CandidateInput<P>) => readonly RelationGraph[] | undefined;
}

/** One candidate evaluated under an own graph different from the reference (capture-safe: ids and hashes only). */
export interface GraphMismatch {
  id: string;
  /** Hash of the selection's reference graph. */
  reference: string;
  /** Hash of the candidate's own graph. */
  own: string;
  /** Which evaluation found worse defects. Ranking always uses the reference graph. */
  worse: 'reference' | 'own' | 'equal';
}

/** `SelectionResult` plus the mismatch record (present, possibly empty, only when `ownGraphsOf` was given). */
export type SelectionResultWithGraphs<P> = SelectionResult<P> & { graphMismatch?: GraphMismatch[] };

/**
 * Selects the winner of a candidate pool (design 4.2): dedupe, head set, near-tie set, baseline preservation (good-baseline margin,
 * `fallbackOnly`, O5 no-acceptable baseline), L6 / id tiebreak. Throws on an empty pool (the caller always adds the legacy winner).
 * `vsBaseline` = compare(a: baseline, b: winner) and `vsLegacy` = compare(a: legacy winner, b: winner), each decided exactly as
 * `selectLayout([a, b])` with this selection's preparation, so `regressedEdges` lists the winner's regressions against that candidate.
 */
export function selectLayout<P>(
  pool: readonly CandidateInput<P>[], graph: RelationGraph, policy: PreservationPolicy, objective: ObjectiveContext,
  options?: SelectLayoutOptions<P>,
): SelectionResultWithGraphs<P> {
  const offered = policy.baseline === 'none' ? pool.filter((c) => !c.isBaseline) : pool;
  if (offered.length === 0) throw new Error('selectLayout: empty candidate pool (the legacy winner must always be offered)');
  const candidates = dedupe(offered);

  const t0 = now();
  const prep = prepareObjective(graph, policy, objective, candidates);
  const t1 = now();
  let evalMs = 0;
  const objectiveUnder = (g: RelationGraph, p: PreparedObjective, cand: CandidateInput<P>): LayoutObjective => {
    const te = now();
    const ev: GraphEvaluation = evaluateRelationGraph(g, cand.scene, {
      room: objective.room, products: objective.products, mode: 'full', intendedSubjects: true, geometric: cand.geometric,
      ...(objective.seatingIntent ? { seatingIntent: objective.seatingIntent } : {}),
    });
    evalMs += now() - te;
    return layoutObjectiveOf(g, cand, p, ev);
  };
  // Own-graph preparations, one per distinct hash (same candidate set, so `excluded` and the baseline index match the reference's).
  const preps = new Map<string, PreparedObjective>([[graph.hash, prep]]);
  const mismatches: GraphMismatch[] | undefined = options?.ownGraphsOf ? [] : undefined;

  const entries = candidates.map((cand) => {
    const obj = objectiveUnder(graph, prep, cand);
    const owns = options?.ownGraphsOf?.(cand) ?? [];
    const seen = new Set<string>([graph.hash]);
    for (const own of [...owns].sort((a, b) => lexical(a.hash, b.hash))) {
      if (seen.has(own.hash)) continue;
      seen.add(own.hash);
      let p = preps.get(own.hash);
      if (!p) { p = prepareObjective(own, policy, objective, candidates); preps.set(own.hash, p); }
      const alt = objectiveUnder(own, p, cand);
      const c = compareObjectiveKeys(alt.key, obj.key);
      mismatches!.push({ id: cand.id, reference: graph.hash, own: own.hash, worse: c > 0 ? 'own' : c < 0 ? 'reference' : 'equal' });
      // Alternate graph hashes name diagnostic hypotheses. Only the common reference ranks poses.
    }

    return entryOf(cand, obj, prep);
  });
  const t2 = now();

  const d = decide(entries, policy, prep);
  const w = d.winner;
  const ranked: RankedCandidate[] = entries.map((e) => ({ id: e.cand.id, objective: e.obj, inHeadSet: d.headSet.has(e.cand.id), inNearTie: d.nearTie.has(e.cand.id) }));
  const baseline = entries.find((e) => e.cand.isBaseline);
  const legacy = entries.find((e) => e.cand.isLegacyWinner);
  const result: SelectionResultWithGraphs<P> = {
    winner: { ...w.cand, objective: w.obj },
    ranked, decidedBy: d.decidedBy, rationale: d.rationale, acceptable: w.acceptable,
    unresolved: unresolvedOf(w.obj, policy),
    ...(baseline && baseline !== w ? { vsBaseline: comparisonOf(baseline, w, policy, prep) } : {}),
    ...(legacy && legacy !== w ? { vsLegacy: comparisonOf(legacy, w, policy, prep) } : {}),
    ...(w.obj.key.floorSubjects > 0 ? { floorReport: floorReportOf(w.obj, w.cand, graph) } : {}),
    graphHash: graph.hash,
    ms: { prepare: t1 - t0, evaluate: evalMs, select: 0 },
    ...(mismatches ? { graphMismatch: mismatches } : {}),
  };
  result.ms.select = Math.max(0, now() - t2);
  return result;
}

/**
 * Pairwise comparison helper for `compareLayouts` (agent A, design 3.7): exactly `selectLayout([a, b])`, mapped to a `LayoutComparison`
 * (`winner` 'tie' when both are the same pose). `regressedEdges` = chains ok in `a` that are floor in `b`.
 */
export function comparePair<P>(
  graph: RelationGraph, a: CandidateInput<P>, b: CandidateInput<P>, policy: PreservationPolicy, ctx: ObjectiveContext,
): LayoutComparison {
  const sel = selectLayout([a, b], graph, policy, ctx);
  const ida = candidateIdOf(a.scene), idb = candidateIdOf(b.scene);
  const objOf = (id: string) => sel.ranked.find((r) => r.id === id)?.objective;
  const oa = objOf(ida), ob = objOf(idb);
  if (!oa || !ob) throw new Error('comparePair: a candidate was dropped (policy.baseline = none?)');
  return {
    a: oa, b: ob, winner: ida === idb ? 'tie' : sel.winner.id === ida ? 'a' : 'b', decidedBy: sel.decidedBy,
    regressedEdges: regressedEdgesOf(oa, ob), rationale: sel.rationale,
  };
}
