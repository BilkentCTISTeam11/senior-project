/**
 * Connects the v2 comparison to the verified-alternatives infrastructure:
 *  - `v2Comparator`: an ordering for `selectAlternatives` (all candidates it sees are already verified by selection);
 *  - `v2Measurements`: `MeasurementInput` rows (with higherIsBetter and tolerance descriptors) for `buildSuggestion`;
 *  - `buildV2Suggestion`: picks 'objective_improvement' when the improvement holds under the neutral (tier 1, profile-free) comparison,
 *    otherwise 'preference_recommendation' when it exists only under the person's profile.
 * The comparator is a pairwise tier-1 / tier-2 preorder turned into a rank by counting the candidates that beat each one; unresolved
 * pairs stay ties, and ties fall back to the candidate id inside `selectAlternatives`.
 */
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import type { ProductDims } from '../../../validation';
import type { RelationGraph } from '../../graph/types';
import type { AlternativeComparator, SelectedAlternative, VerifiedCandidate } from '../../alternatives/select';
import { buildSuggestion, type MeasurementInput, type SuggestionResult } from '../../alternatives/suggestion';
import type { VerifyContext } from '../../alternatives/verify';
import type { DesignPreferenceProfile } from '../../preferences/profile';
import { assessV2Stage1, assessV2Stage2, type VisualV2Cache, type V2Measure } from './assessment-v2';
import type { FocalDeclaration, SymmetryDeclaration } from './measures-v2';
import { profileComparisonOf, type ProfileComparison } from './profile-comparison';
import { resolveTier1, resolveTier2, tier1DimsOf, tier2Eligible, tier2DimsOf, type CandidateMeasures } from './ranking';
import { VISUAL_KNOWLEDGE_V2 as K } from './knowledge-v2';

export interface BridgeContext {
  readonly room: RoomDocument;
  readonly products: ReadonlyMap<string, ProductDims>;
  readonly graph: RelationGraph;
  readonly focals?: readonly FocalDeclaration[];
  readonly symmetryPairs?: readonly SymmetryDeclaration[];
  readonly profile?: DesignPreferenceProfile;
  readonly catalogueTagsAvailable?: boolean;
  readonly cache?: VisualV2Cache;
  /** Stage 2 (raster) runs for all compared scenes only when there are at most this many. Default 3. */
  readonly finalists?: number;
}
const measuresOf = (ctx: BridgeContext, scene: SceneDocument, pref: ProfileComparison, stage2: boolean): CandidateMeasures => {
  const s1 = assessV2Stage1({ room: ctx.room, scene, products: ctx.products, graph: ctx.graph, ...(ctx.focals ? { focals: ctx.focals } : {}),
    ...(ctx.symmetryPairs ? { symmetryPairs: ctx.symmetryPairs } : {}), ...(pref.symmetricIntent ? { symmetricIntent: true } : {}) }, ctx.cache).measures;
  return { id: '', measures: stage2 ? [...s1, ...assessV2Stage2({ room: ctx.room, scene, products: ctx.products, graph: ctx.graph }, ctx.cache).measures] : s1, stage2 };
};
const prefOf = (ctx: BridgeContext) => profileComparisonOf(ctx.profile, ctx.catalogueTagsAvailable === undefined ? {} : { catalogueTagsAvailable: ctx.catalogueTagsAvailable });

/**
 * Comparator over the scenes of the candidates that will be passed to `selectAlternatives` (same ids). Unknown ids sort last.
 * Pass only candidates that selection will consider (verified, unique ids): ranks are counted among the candidates given, so an
 * unverifiable extra candidate can change another's rank.
 */
export function v2Comparator(ctx: BridgeContext & { readonly candidates: readonly { readonly id: string; readonly scene: SceneDocument }[] }): AlternativeComparator {
  const pref = prefOf(ctx);
  const stage2 = ctx.candidates.length <= (ctx.finalists ?? 3);
  const byId = new Map(ctx.candidates.map((c) => [c.id, { ...measuresOf(ctx, c.scene, pref, stage2), id: c.id }]));
  const ids = [...byId.keys()].sort();
  const beaten = new Map(ids.map((id) => [id, 0]));
  const t1 = tier1DimsOf([...byId.values()], pref).dims;
  const t2 = tier2DimsOf(pref);
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    const pair = [ids[i]!, ids[j]!];
    let r = resolveTier1(pair, byId, t1);
    if (r.survivors.length > 1 && tier2Eligible(r.status) && t2.length) r = resolveTier2(pair, byId, t2);
    if (r.survivors.length === 1) beaten.set(pair.find((x) => x !== r.survivors[0])!, (beaten.get(pair.find((x) => x !== r.survivors[0])!) ?? 0) + 1);
  }
  return (a: VerifiedCandidate, b: VerifiedCandidate) => (beaten.get(a.id) ?? 1e9) - (beaten.get(b.id) ?? 1e9);
}

export interface V2MeasurementSet {
  /** Rows for `buildSuggestion`. */
  readonly measurements: readonly MeasurementInput[];
  /** Tier-1 (neutral) improvements and regressions beyond tolerance, for the kind decision. */
  readonly neutral: { readonly improvedObjective: number; readonly improvedProvisional: number; readonly regressed: number };
  readonly preference: { readonly improved: number; readonly regressed: number };
}
/** Baseline vs candidate on every measure that both scenes measured over the same scopes; a measure measured by only one reads as unmeasured. */
export function v2Measurements(ctx: BridgeContext & { readonly baseline: SceneDocument; readonly candidate: SceneDocument }): V2MeasurementSet {
  const pref = prefOf(ctx);
  const base = measuresOf(ctx, ctx.baseline, pref, true), cand = measuresOf(ctx, ctx.candidate, pref, true);
  const t1 = new Map(tier1DimsOf([base, cand], pref).dims.map((d) => [d.measureId, d]));
  const entries = new Map(pref.entries.filter((e) => !e.groupKind).map((e) => [e.measureId, e]));
  const rows: MeasurementInput[] = [];
  let impObj = 0, impProv = 0, reg = 0, pImp = 0, pReg = 0;
  const ids = [...new Set([...base.measures, ...cand.measures].map((m) => m.id))].sort();
  for (const id of ids) {
    const d1 = t1.get(id), e = entries.get(id);
    const direction = d1?.direction ?? e?.direction;
    if (!direction) continue;
    const def = K.measures[id];
    const pick = (c: CandidateMeasures) => c.measures.filter((m) => m.id === id && (d1?.bases ? d1.bases.includes(m.basis) : true));
    const sig = (ms: readonly V2Measure[]) => ms.map((m) => m.scopeKey).sort().join('|');
    const bm = pick(base), cm = pick(cand);
    const comparable = bm.length > 0 && cm.length > 0 && sig(bm) === sig(cm);
    const mean = (ms: readonly V2Measure[]) => ms.reduce((s, m) => s + m.value, 0) / ms.length;
    const isPref = !d1;
    // the evidence class comes from the measures actually taken (a non-TV focal cone breach is provisional); objective only if every contributing measure is
    const evidence = isPref ? 'subjective-preference' as const : [...bm, ...cm].every((m) => m.evidence === 'objective') ? 'objective' as const : 'provisional-recommendation' as const;
    const row: MeasurementInput = { dimension: def.dimension, ruleId: id, unit: def.unit, ...(comparable ? { baseline: mean(bm), candidate: mean(cm) } : {}),
      higherIsBetter: direction === 'higher', tolerance: def.tolerance, evidence: comparable ? evidence : 'unavailable' };
    rows.push(row);
    if (!comparable) continue;
    const gain = (direction === 'higher' ? 1 : -1) * (mean(cm) - mean(bm));
    if (Math.abs(gain) <= def.tolerance) continue;
    if (isPref) { if (gain > 0) pImp++; else pReg++; }
    else if (gain > 0) { if (evidence === 'objective') impObj++; else impProv++; } else reg++;
  }
  // an objective regression must carry a stated trade-off (generated from its own numbers, never hidden)
  const withNotes = rows.map((r) => {
    if (r.baseline === undefined || r.candidate === undefined || r.higherIsBetter === undefined) return r;
    const worse = (r.higherIsBetter ? -1 : 1) * (r.candidate - r.baseline) > (r.tolerance ?? 0);
    if (!worse) return r;
    const name = K.measures[r.ruleId as keyof typeof K.measures]?.labels;
    const n = (x: number) => String(Math.round(x * 100) / 100);
    return { ...r, tradeOffNote: { en: `${name?.en ?? r.ruleId} gets worse (${n(r.baseline)} to ${n(r.candidate)}) in this alternative.`, tr: `${name?.tr ?? r.ruleId} bu alternatifte kötüleşiyor (${n(r.baseline)} → ${n(r.candidate)}).` } };
  });
  return { measurements: withNotes, neutral: { improvedObjective: impObj, improvedProvisional: impProv, regressed: reg }, preference: { improved: pImp, regressed: pReg } };
}

export type V2SuggestionResult = SuggestionResult | { readonly ok: false; readonly reason: 'no_improvement_in_either_tier' };
/**
 * 'objective_improvement' when the neutral comparison already finds a measured objective gain and no neutral regression;
 * 'preference_recommendation' when the gain exists only through the profile (tier 2) and nothing neutral got worse.
 */
export function buildV2Suggestion(ctx: BridgeContext & { readonly alternative: SelectedAlternative; readonly context: VerifyContext; readonly baseRevision: string }): V2SuggestionResult {
  const set = v2Measurements({ ...ctx, baseline: ctx.context.baseline, candidate: ctx.alternative.candidate.scene });
  const objective = set.neutral.improvedObjective > 0 && set.neutral.regressed === 0;
  const preference = !objective && set.preference.improved > 0 && set.preference.regressed === 0 && set.neutral.regressed === 0 && !!ctx.profile;
  if (!objective && !preference) return { ok: false, reason: 'no_improvement_in_either_tier' };
  return buildSuggestion({ kind: objective ? 'objective_improvement' : 'preference_recommendation', alternative: ctx.alternative, context: ctx.context, baseRevision: ctx.baseRevision,
    measurements: set.measurements, ...(ctx.profile ? { profile: ctx.profile } : {}) });
}
