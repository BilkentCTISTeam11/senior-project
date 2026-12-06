/**
 * S4.5 Phase B: the materialized layout-alternatives pipeline (pure, deterministic apart from the wall-clock timings, bounded).
 *
 * Stages (every stage uses existing engine code; there is no second generator):
 *   1. generate   `optimizeLayout` from the current layout as an ordinary seed (`baseline: 'none'` semantics, as in pools-prime.testkit);
 *   2. band       `selectLayout` (selector head keys and near-tie band);
 *   3. v2         `compareCandidatesV2` (neutral plus profile, verifier-gated) shortlists the band;
 *   4. select     `selectAlternatives` with the `v2Comparator` re-verifies every shortlisted candidate individually (cap 3);
 *   5. suggest    `buildV2Suggestion` per alternative; an alternative with no measured gain stays, with a neutral kind and text that
 *                 never says "better".
 *
 * The result is plain JSON-clonable data (the engine's issue brands do not survive a worker boundary, so everything that needs a brand
 * happens inside this one call; a server re-verifies with `verifyCandidate` before it applies anything). `reference` is the current layout's
 * own verification report, read-only and never applicable.
 *
 * `verifyOptions` is plain data spread into the verifier context so a later `verifyCandidate` option (the Phase A policy) can be passed
 * without changing this file. Deadlines: ONE absolute deadline is taken at entry; each stage gets a share of what remains.
 */
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { validateScene, type ProductDims } from '../../validation';
import { buildRelationGraph } from '../graph/graph';
import { candidateIdOf, selectLayout } from '../graph/select';
import { DEFAULT_GRAPH_OPTIONS, type CandidateInput as GraphCandidate, type ObjectiveContext, type PreservationPolicy } from '../graph/types';
import type { DesignPreferenceProfile } from '../preferences/profile';
import { optimizeLayout, type SearchBudget } from '../search/optimizer';
import { layoutUnreachableOpenings } from '../solve';
import { buildV2Suggestion, v2Comparator, v2Measurements, type BridgeContext } from '../visual-composition/v2/alternatives-bridge';
import type { FocalDeclaration, SymmetryDeclaration } from '../visual-composition/v2/measures-v2';
import { compareCandidatesV2 } from '../visual-composition/v2/ranking';
import { VISUAL_KNOWLEDGE_V2 } from '../visual-composition/v2/knowledge-v2';
import type { CandidateConstraints } from './constraints';
import { constraintsHash } from './constraints';
import { MAX_ALTERNATIVES, selectAlternatives, type SelectedAlternative } from './select';
import { deltaOf, type MeasurementDelta, type TradeOff } from './suggestion';
import { baselineEvidenceOf, verifyCandidate, type AdvisoryReport, type CheckId, type CheckOutcome, type Contradiction, type HardReport, type RouteEvidence, type VerifyContext, type VerifyMode, type VerifyPolicy } from './verify';

/** Hard bounds; no caller input can raise them. */
export const LAYOUT_ALTERNATIVES_LIMITS = Object.freeze({ candidates: 16, finalists: 3, deadlineMs: 20_000, defaultDeadlineMs: 8_000 });
/** The offline S4.4 search budget (pools.testkit OFFLINE_BUDGET), the one the evaluation was run with. */
export const LAYOUT_ALTERNATIVES_SEARCH: Readonly<SearchBudget> = Object.freeze({
  zonePlans: 12, beamWidth: 16, groupVariants: 48, maxExpansions: 2048, maxEvaluations: 256, localIterations: 12,
});
/** Catalogue appearance tags (style, material, colour) are not populated (0 of 267 products): appearance comparison reports unavailable. */
export const LAYOUT_ALTERNATIVES_MISSING_APPEARANCE = 'appearance:catalogue_tags_unavailable' as const;

export interface LayoutAlternativesBudget {
  /** Candidate pool size including the seed, at most 16. */
  readonly candidates?: number;
  /** Stage-2 finalists, at most 3. */
  readonly finalists?: number;
  /** Whole-pipeline wall-clock budget in ms (relative; one absolute deadline is derived at entry), at most 20 000. */
  readonly deadlineMs?: number;
  /** Optional narrower search budget (clamped by the optimizer itself). */
  readonly search?: Partial<SearchBudget>;
}
export interface LayoutAlternativesInput {
  /** The room as designed (`effectiveRoom`). */
  readonly room: RoomDocument;
  readonly roomId?: string;
  readonly products: ReadonlyMap<string, ProductDims>;
  /** The normalised current scene. */
  readonly baseline: SceneDocument;
  /** Trusted constraints (server authored). `movementScopeIds` is the scope, `protectedObjectIds` the locked set. */
  readonly constraints: CandidateConstraints;
  readonly mode?: VerifyMode;
  /** Verification policy; absent = 's4.4' (unchanged). 's4.5' = hard / advisory split, analytic circulation, contradictions. Equivalent to `verifyOptions: { policy }`. */
  readonly policy?: VerifyPolicy;
  /** Plain data merged into the verifier context (pass-through of future `verifyCandidate` options). */
  readonly verifyOptions?: Readonly<Record<string, unknown>>;
  readonly profile?: DesignPreferenceProfile;
  readonly focals?: readonly FocalDeclaration[];
  readonly symmetryPairs?: readonly SymmetryDeclaration[];
  /** Default false (the catalogue carries no appearance tags). */
  readonly catalogueTagsAvailable?: boolean;
  readonly budget?: LayoutAlternativesBudget;
}

export type LayoutAlternativeKind = 'objective_improvement' | 'preference_recommendation' | 'no_measured_gain';
export interface LayoutAlternativeVerification {
  readonly verified: boolean;
  readonly verificationHash: string;
  readonly constraintsHash: string;
  readonly baselineHash: string;
  readonly mode: VerifyMode;
  readonly baseRevision: string;
  readonly checks: readonly { readonly id: CheckId; readonly outcome: CheckOutcome; readonly itemIds: readonly string[] }[];
  readonly failed: readonly CheckId[];
  readonly unmeasurable: readonly CheckId[];
  readonly preexistingIssues: number;
  /** s4.5 only (absent under s4.4, so the s4.4 JSON is unchanged). */
  readonly policy?: VerifyPolicy;
  readonly hard?: HardReport;
  readonly advisory?: AdvisoryReport;
  readonly contradictions?: readonly Contradiction[];
  readonly routes?: readonly RouteEvidence[];
}
export interface LayoutAlternative {
  readonly candidateId: string;
  readonly sceneHash: string;
  /** The exact full candidate scene (the thing that would be saved). */
  readonly scene: SceneDocument;
  readonly verification: LayoutAlternativeVerification;
  readonly changedItemIds: readonly string[];
  readonly maxDisplacementM: number;
  readonly maxRotationRad: number;
  readonly suggestion: {
    readonly kind: LayoutAlternativeKind;
    readonly text: { readonly en: string; readonly tr: string };
    readonly lines: readonly { readonly en: string; readonly tr: string }[];
    readonly improvements: readonly MeasurementDelta[];
    readonly regressions: readonly MeasurementDelta[];
    readonly unmeasured: readonly MeasurementDelta[];
    readonly tradeOffs: readonly TradeOff[];
    readonly missingEvidence: readonly string[];
    readonly noGainReason?: string;
  };
  readonly timings: { readonly reverifyMs: number; readonly suggestMs: number };
}
export interface LayoutAlternativesStageTimings {
  readonly seedMs: number; readonly generateMs: number; readonly bandMs: number; readonly v2Ms: number; readonly selectMs: number; readonly suggestMs: number;
  readonly referenceMs: number; readonly verifyEachMs: readonly number[]; readonly totalMs: number;
}
export type LayoutAlternativesStatus = 'alternatives' | 'no_satisfactory_alternative' | 'invalid_input' | 'deadline_exceeded' | 'error';
export interface LayoutAlternativesResult {
  readonly status: LayoutAlternativesStatus;
  readonly reference: {
    readonly label: 'current';
    readonly applicable: false;
    readonly sceneHash: string;
    readonly candidateId: string;
    readonly verification: LayoutAlternativeVerification;
  };
  readonly alternatives: readonly LayoutAlternative[];
  /** Counts only (never scenes): reason -> number of candidates. */
  readonly rejected: Readonly<Record<string, number>>;
  readonly diagnostics: {
    readonly poolSize: number; readonly evaluations: number; readonly selector: { readonly decidedBy: string; readonly acceptable: boolean; readonly rationale: readonly string[] };
    readonly v2: { readonly outcome: string; readonly reason: string; readonly band: number; readonly excluded: number; readonly verifyCount: number; readonly deadlineHit: boolean } | null;
    readonly baselineRetained: boolean; readonly error?: string;
  };
  readonly knowledge: { readonly visual: string; readonly visualHash: string; readonly design?: string; readonly spatial?: string };
  readonly profile?: { readonly ownerId: string; readonly revision: number };
  readonly constraintsHash: string;
  readonly missingEvidence: readonly string[];
  readonly timings: LayoutAlternativesStageTimings;
}

const clock = (): number => globalThis.performance?.now?.() ?? Date.now();
const round2 = (n: number): number => Math.round(n * 100) / 100;
const clamp = (n: number | undefined, fallback: number, max: number): number => n === undefined || !Number.isFinite(n) ? fallback : Math.max(1, Math.min(max, Math.floor(n)));

function verificationOf(report: ReturnType<typeof verifyCandidate>): LayoutAlternativeVerification {
  return {
    verified: report.verified, verificationHash: report.verificationHash, constraintsHash: report.constraintsHash, baselineHash: report.baselineHash, mode: report.mode,
    baseRevision: report.baseRevision, checks: report.checks.map((c) => ({ id: c.id, outcome: c.outcome, itemIds: [...c.itemIds] })), failed: [...report.failed],
    unmeasurable: [...report.unmeasurable], preexistingIssues: report.preexistingIssues,
    ...(report.policy === 's4.5' ? { policy: report.policy, ...(report.hard ? { hard: report.hard } : {}), ...(report.advisory ? { advisory: report.advisory } : {}),
      ...(report.contradictions ? { contradictions: report.contradictions } : {}), ...(report.routes ? { routes: [...report.routes] } : {}) } : {}),
  };
}
const NO_GAIN_TEXT_S45 = {
  en: 'Different arrangement that passes every hard safety and constraint check and adds no new advisory problem. No objective, measured improvement over the current layout was found, so it is offered for comparison only, not as a better layout. Advisory shortcomings of the current layout that are unchanged are still present. Approval is required.',
  tr: 'Tüm zorunlu güvenlik ve kısıt kontrollerini geçen ve yeni bir öneri düzeyi sorun eklemeyen farklı bir yerleşim. Mevcut yerleşime göre nesnel olarak ölçülmüş bir iyileşme bulunamadı; daha iyi bir yerleşim olarak değil, yalnızca karşılaştırma için sunulur. Mevcut yerleşimdeki değişmeyen öneri düzeyi eksikler hâlâ sürüyor. Onay gerekir.',
};
const NO_GAIN_TEXT = {
  en: 'Different arrangement that passes every safety and constraint check. No objective, measured improvement over the current layout was found, so it is offered for comparison only, not as a better layout. Approval is required.',
  tr: 'Tüm güvenlik ve kısıt kontrollerini geçen farklı bir yerleşim. Mevcut yerleşime göre nesnel olarak ölçülmüş bir iyileşme bulunamadı; daha iyi bir yerleşim olarak değil, yalnızca karşılaştırma için sunulur. Onay gerekir.',
};

export function generateLayoutAlternatives(input: LayoutAlternativesInput): LayoutAlternativesResult {
  const started = clock();
  const absoluteDeadline = Date.now() + clamp(input.budget?.deadlineMs, LAYOUT_ALTERNATIVES_LIMITS.defaultDeadlineMs, LAYOUT_ALTERNATIVES_LIMITS.deadlineMs);
  const remaining = () => absoluteDeadline - Date.now();
  const cap = clamp(input.budget?.candidates, LAYOUT_ALTERNATIVES_LIMITS.candidates, LAYOUT_ALTERNATIVES_LIMITS.candidates);
  const finalists = clamp(input.budget?.finalists, LAYOUT_ALTERNATIVES_LIMITS.finalists, LAYOUT_ALTERNATIVES_LIMITS.finalists);
  const { baseline, constraints, products, room } = input;
  const mode: VerifyMode = input.mode ?? 'absolute';
  const tagsAvailable = input.catalogueTagsAvailable ?? false;
  const timings = { seedMs: 0, generateMs: 0, bandMs: 0, v2Ms: 0, selectMs: 0, suggestMs: 0, referenceMs: 0, verifyEachMs: [] as number[], totalMs: 0 };
  const rejected: Record<string, number> = {};
  const reject = (reason: string, n = 1) => { rejected[reason] = (rejected[reason] ?? 0) + n; };
  const knowledge = { visual: VISUAL_KNOWLEDGE_V2.version, visualHash: VISUAL_KNOWLEDGE_V2.hash } as LayoutAlternativesResult['knowledge'];
  const missingEvidence = tagsAvailable ? [] : [LAYOUT_ALTERNATIVES_MISSING_APPEARANCE];
  const profileRef = input.profile ? { ownerId: input.profile.ownerId, revision: input.profile.revision } : undefined;
  let cHash = 'invalid';
  try { cHash = constraintsHash(constraints); } catch { /* reported by the verifier's constraints check */ }

  const baselineId = candidateIdOf(baseline);
  const diag: { -readonly [K in keyof LayoutAlternativesResult['diagnostics']]: LayoutAlternativesResult['diagnostics'][K] } = {
    poolSize: 0, evaluations: 0, selector: { decidedBy: 'none', acceptable: false, rationale: [] }, v2: null, baselineRetained: false,
  };
  let referenceBlock: LayoutAlternativesResult['reference'] | undefined;
  const finish = (status: LayoutAlternativesStatus, alternatives: LayoutAlternative[] = [], error?: string): LayoutAlternativesResult => {
    timings.totalMs = round2(clock() - started);
    const reference = referenceBlock ?? {
      label: 'current' as const, applicable: false as const, sceneHash: '', candidateId: baselineId,
      verification: { verified: false, verificationHash: '', constraintsHash: cHash, baselineHash: '', mode, baseRevision: constraints.baseRevision, checks: [], failed: [], unmeasurable: [], preexistingIssues: 0 },
    };
    return JSON.parse(JSON.stringify({
      status, reference, alternatives, rejected, diagnostics: { ...diag, ...(error ? { error } : {}) }, knowledge, ...(profileRef ? { profile: profileRef } : {}),
      constraintsHash: cHash, missingEvidence, timings: { ...timings, verifyEachMs: [...timings.verifyEachMs] },
    })) as LayoutAlternativesResult;
  };

  try {
    const ids = baseline.items.map((i) => i.id);
    const scope = new Set(constraints.movementScopeIds), locked = new Set(constraints.protectedObjectIds);
    // seed: the current layout as an ordinary candidate (no isBaseline flag, the policy never offers a baseline)
    const t0 = clock();
    const graph = buildRelationGraph({
      entities: baseline.items.map((i) => ({ id: i.id, productId: i.productId, anchor: i.anchor, ...(i.parentItemId ? { parentItemId: i.parentItemId } : {}),
        ...(i.config ? { config: i.config } : {}), ...(i.params ? { params: i.params } : {}) })),
      products, baseline, relations: [], intent: { mode: 'rearrange', scopeIds: scope, lockedIds: locked }, options: DEFAULT_GRAPH_OPTIONS,
    });
    // verifyOptions first, so no pass-through key can override a core field
    const verifyContext: VerifyContext = {
      ...(input.verifyOptions ?? {}), room, ...(input.roomId !== undefined ? { roomId: input.roomId } : {}), products, graph, constraints, baseline, mode,
      ...(input.policy !== undefined ? { policy: input.policy } : {}),
    };
    const policy: PreservationPolicy = { locked, preserveSatisfiedEdges: true, scopeMode: 'full', scope, baseline: 'none', requireChange: false };
    const ctx: ObjectiveContext = { room, products, baseline, completeness: { required: new Set(ids), optional: new Map() } };
    const seed: GraphCandidate<null> = {
      id: baselineId, origins: ['seed'], scene: baseline, status: 'COMPLETE',
      geometric: { validation: validateScene(room, baseline, products), unreachableOpeningIds: layoutUnreachableOpenings({ room, products }, baseline) },
      unplaced: [], payload: null,
    };
    timings.seedMs = round2(clock() - t0);

    // the reference: the current layout's own report (read-only, never applicable). Evidence is shared with the later stages' own calls.
    const tr = clock();
    const evidence = baselineEvidenceOf(verifyContext);
    const referenceReport = verifyCandidate({ ...verifyContext, candidate: { id: 'current', scene: baseline, baseRevision: constraints.baseRevision }, baselineEvidence: evidence });
    referenceBlock = { label: 'current', applicable: false, sceneHash: referenceReport.sceneHash, candidateId: baselineId, verification: verificationOf(referenceReport) };
    timings.referenceMs = round2(clock() - tr);
    cHash = referenceReport.constraintsHash === 'invalid' ? cHash : referenceReport.constraintsHash;
    if (referenceReport.failed.includes('constraints')) return finish('invalid_input');

    // 1. generate (about 45 % of the time that is left)
    const tg = clock();
    const search = { ...LAYOUT_ALTERNATIVES_SEARCH, ...(input.budget?.search ?? {}) };
    const generated = optimizeLayout({ seed, graph, ctx, policy, budget: search, deadlineMs: Date.now() + Math.max(1, Math.floor(remaining() * 0.45)) });
    const pool: GraphCandidate<null>[] = [seed, ...generated.candidates.slice(0, cap - 1)];
    diag.poolSize = pool.length; diag.evaluations = generated.stats.evaluations;
    timings.generateMs = round2(clock() - tg);
    if (generated.candidates.length > cap - 1) reject('over_pool_cap', generated.candidates.length - (cap - 1));

    // 2. band: the selector's head keys and near-tie set
    const tb = clock();
    const selection = selectLayout(pool, graph, policy, ctx);
    diag.selector = { decidedBy: String(selection.decidedBy), acceptable: selection.acceptable, rationale: [...selection.rationale] };
    timings.bandMs = round2(clock() - tb);

    // 3. v2 shortlist: neutral plus profile; the verifier gates the band
    const tv = clock();
    const v2 = compareCandidatesV2({
      selection, pool, room, products, graph, constraints: verifyContext, ...(input.profile ? { profile: input.profile } : {}),
      ...(input.focals ? { focals: input.focals } : {}), ...(input.symmetryPairs ? { symmetryPairs: input.symmetryPairs } : {}), catalogueTagsAvailable: tagsAvailable,
      budget: { candidates: cap, finalists, deadlineMs: Math.max(1, Math.floor(remaining() * 0.6)) },
    });
    timings.v2Ms = round2(clock() - tv);
    diag.v2 = { outcome: v2.outcome, reason: v2.reason, band: v2.band.length, excluded: v2.excluded.length, verifyCount: v2.counters.verifyCount, deadlineHit: v2.counters.deadlineHit };
    for (const e of v2.excluded) reject(`v2:${e.reason}`);
    const byId = new Map(pool.map((c) => [c.id, c]));
    const shortlist = v2.band.flatMap((id) => { const c = byId.get(id); return c ? [{ id, scene: c.scene, baseRevision: constraints.baseRevision }] : []; });
    if (remaining() <= 0) return finish('deadline_exceeded');
    if (shortlist.length === 0) return finish('no_satisfactory_alternative');

    // 4. select (re-verifies every shortlisted candidate individually)
    const bridge: BridgeContext = {
      room, products, graph, ...(input.focals ? { focals: input.focals } : {}), ...(input.symmetryPairs ? { symmetryPairs: input.symmetryPairs } : {}),
      ...(input.profile ? { profile: input.profile } : {}), catalogueTagsAvailable: tagsAvailable, finalists,
    };
    const ts = clock();
    const selected = selectAlternatives({ context: verifyContext, candidates: shortlist, comparator: v2Comparator({ ...bridge, candidates: shortlist }), max: MAX_ALTERNATIVES });
    timings.selectMs = round2(clock() - ts);
    diag.baselineRetained = selected.baselineRetained;
    for (const r of selected.rejected) reject(`select:${r.reason}`);
    if (selected.status === 'invalid_input') return finish('invalid_input');

    // 5. suggestions (+ an independent re-verification per alternative, timed; it must reproduce the selection's report hash)
    const out: LayoutAlternative[] = [];
    for (const alt of selected.alternatives) {
      const tr1 = clock();
      const again = verifyCandidate({ ...verifyContext, candidate: { id: alt.id, scene: alt.candidate.scene, baseRevision: constraints.baseRevision }, baselineEvidence: evidence });
      const reverifyMs = round2(clock() - tr1);
      timings.verifyEachMs.push(reverifyMs);
      if (!again.verified || again.verificationHash !== alt.candidate.report.verificationHash) { reject('reverify_mismatch'); continue; }
      const t5 = clock();
      out.push(alternativeOf(alt, bridge, verifyContext, constraints.baseRevision, again, missingEvidence, reverifyMs, () => round2(clock() - t5)));
    }
    timings.suggestMs = round2(out.reduce((s, a) => s + a.timings.suggestMs, 0));
    return finish(out.length ? 'alternatives' : 'no_satisfactory_alternative', out);
  } catch (error) {
    return finish('error', [], `${error instanceof Error ? error.name : 'Error'}: ${error instanceof Error ? error.message.slice(0, 160) : 'unknown'}`);
  }
}

function alternativeOf(
  alt: SelectedAlternative, bridge: BridgeContext, context: VerifyContext, baseRevision: string, report: ReturnType<typeof verifyCandidate>,
  missingEvidence: readonly string[], reverifyMs: number, elapsed: () => number,
): LayoutAlternative {
  const built = buildV2Suggestion({ ...bridge, alternative: alt, context, baseRevision });
  const base = {
    candidateId: alt.id, sceneHash: report.sceneHash, scene: alt.candidate.scene, verification: verificationOf(report), changedItemIds: [...alt.changedItemIds],
    maxDisplacementM: alt.maxDisplacementM, maxRotationRad: alt.maxRotationRad,
  };
  if (built.ok) {
    const s = built.suggestion;
    return { ...base, suggestion: { kind: s.kind, text: { en: s.explanation.en, tr: s.explanation.tr }, lines: s.explanation.lines.map((l) => ({ ...l })), improvements: s.improvements,
      regressions: s.regressions, unmeasured: s.unmeasured, tradeOffs: s.tradeOffs, missingEvidence: [...new Set([...s.missingEvidence, ...missingEvidence])].sort() },
      timings: { reverifyMs, suggestMs: elapsed() } };
  }
  // no measured gain (or a refused suggestion): the verified alternative stays, with the measured deltas listed and no claim of improvement
  const deltas = v2Measurements({ ...bridge, baseline: context.baseline, candidate: alt.candidate.scene }).measurements.map(deltaOf);
  return { ...base, suggestion: { kind: 'no_measured_gain', text: report.policy === 's4.5' && (report.advisory?.preexisting.length ?? 0) > 0 ? NO_GAIN_TEXT_S45 : NO_GAIN_TEXT, lines: [], improvements: deltas.filter((d) => d.direction === 'improved'),
    regressions: deltas.filter((d) => d.direction === 'regressed'), unmeasured: deltas.filter((d) => d.direction === 'unmeasured'), tradeOffs: [],
    missingEvidence: [...new Set([...missingEvidence, ...deltas.filter((d) => d.direction === 'unmeasured').map((d) => `${d.dimension}:${d.ruleId}`)])].sort(), noGainReason: built.reason },
    timings: { reverifyMs, suggestMs: elapsed() } };
}
