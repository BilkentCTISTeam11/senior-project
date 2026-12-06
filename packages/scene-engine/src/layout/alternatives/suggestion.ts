/**
 * Explainable suggestion contract. A suggestion is advice about a verified, materialized candidate. It is never an action: it
 * always requires approval, and approval (like sealing) happens in apps/api.
 */
import { DESIGN_KNOWLEDGE_V1 } from '../design-knowledge/catalog';
import { SPATIAL_KNOWLEDGE_V1 } from '../functional-zoning/knowledge';
import { hashOf } from '../graph/hash';
import { poseHashOf } from '../graph/select';
import { profileHash, type DesignPreferenceProfile } from '../preferences/profile';
import { VISUAL_KNOWLEDGE_V1 } from '../visual-composition/knowledge';
import type { SelectedAlternative } from './select';
import type { CheckId, CheckOutcome } from './verify';

export type SuggestionKind = 'preference_recommendation' | 'objective_improvement';
export type DeltaEvidence = 'objective' | 'provisional-recommendation' | 'subjective-preference' | 'unavailable';
export type DeltaDirection = 'improved' | 'regressed' | 'unchanged' | 'unmeasured';
/** A measurement supplied by the caller (visual-v1/v2, spatial, V1). The baseline and the candidate are measured the same way. */
export interface MeasurementDelta {
  readonly dimension: string;
  readonly ruleId: string;
  readonly unit: string;
  readonly baseline?: number;
  readonly candidate?: number;
  readonly direction: DeltaDirection;
  readonly evidence: DeltaEvidence;
}
export interface TradeOff { readonly gains: string; readonly costs: string }
export interface DesignSuggestion {
  readonly kind: SuggestionKind;
  readonly candidateId: string;
  readonly sceneFingerprint: string;
  readonly baseRevision: string;
  readonly knowledgeVersions: { readonly design: string; readonly designHash: string; readonly spatial: string; readonly spatialHash: string; readonly visual: string; readonly visualHash: string };
  readonly profile?: { readonly ownerId: string; readonly revision: number; readonly hash: string };
  readonly verification: { readonly verificationHash: string; readonly constraintsHash: string; readonly checks: readonly { readonly id: CheckId; readonly outcome: CheckOutcome }[] };
  readonly changedItemIds: readonly string[];
  readonly improvements: readonly MeasurementDelta[];
  readonly regressions: readonly MeasurementDelta[];
  readonly unmeasured: readonly MeasurementDelta[];
  readonly tradeOffs: readonly TradeOff[];
  readonly missingEvidence: readonly string[];
  readonly explanation: { readonly en: string; readonly tr: string; readonly lines: readonly { readonly en: string; readonly tr: string }[] };
  readonly requiresApproval: true;
}
export interface BuildSuggestionInput {
  readonly kind: SuggestionKind;
  readonly alternative: SelectedAlternative;
  readonly baseRevision: string;
  readonly deltas: readonly MeasurementDelta[];
  readonly profile?: DesignPreferenceProfile;
  readonly missingEvidence?: readonly string[];
}
export type SuggestionResult = { readonly ok: true; readonly suggestion: DesignSuggestion } | { readonly ok: false; readonly reason: 'not_verified' | 'no_profile' | 'no_improvement' | 'no_preference_evidence' | 'regression_without_tradeoff_evidence' };

const nf = { en: new Intl.NumberFormat('en', { maximumFractionDigits: 3 }), tr: new Intl.NumberFormat('tr', { maximumFractionDigits: 3 }) };
const dimension: Record<string, { en: string; tr: string }> = {
  alignment: { en: 'alignment', tr: 'hizalama' }, cohesion: { en: 'group cohesion', tr: 'grup bütünlüğü' }, visualWeight: { en: 'visual-weight distribution', tr: 'görsel ağırlık dağılımı' },
  proportion: { en: 'proportion', tr: 'oran' }, negativeSpace: { en: 'negative space', tr: 'boş alan' }, focal: { en: 'focal organisation', tr: 'odak organizasyonu' },
  balance: { en: 'balance', tr: 'denge' }, rhythm: { en: 'rhythm', tr: 'ritim' }, appearance: { en: 'appearance data', tr: 'görünüm verisi' },
};
const label = (d: string, lang: 'en' | 'tr') => dimension[d]?.[lang] ?? d;
function line(delta: MeasurementDelta, lang: 'en' | 'tr'): string {
  const unit = delta.unit === 'm' ? ' m' : delta.unit === 'deg' ? '°' : delta.unit === 'm2' ? ' m²' : '';
  const v = (n?: number) => n === undefined ? '–' : `${nf[lang].format(n)}${unit}`;
  const verb = { improved: { en: 'improves', tr: 'iyileşiyor' }, regressed: { en: 'worsens', tr: 'kötüleşiyor' }, unchanged: { en: 'is unchanged', tr: 'değişmiyor' }, unmeasured: { en: 'could not be compared', tr: 'karşılaştırılamadı' } }[delta.direction][lang];
  const basis = { objective: { en: 'measured', tr: 'ölçüldü' }, 'provisional-recommendation': { en: 'provisional band', tr: 'geçici aralık' }, 'subjective-preference': { en: 'preference-based', tr: 'tercihe dayalı' }, unavailable: { en: 'no data', tr: 'veri yok' } }[delta.evidence][lang];
  return `${label(delta.dimension, lang)} ${verb}: ${v(delta.baseline)} → ${v(delta.candidate)} (${basis}).`;
}

/**
 * Builds the contract for one verified alternative. Rejects an unverified alternative, a preference recommendation without a
 * profile or without preference-based evidence, and an objective improvement without a measured improvement. Regressions are never
 * hidden: they are listed and paired with the gains as trade-offs.
 */
export function buildSuggestion(input: BuildSuggestionInput): SuggestionResult {
  const { alternative, deltas } = input;
  const report = alternative.candidate.report;
  if (!report.verified || report.poseHash !== poseHashOf(alternative.candidate.scene)) return { ok: false, reason: 'not_verified' };
  const improvements = deltas.filter((d) => d.direction === 'improved');
  const regressions = deltas.filter((d) => d.direction === 'regressed');
  const unmeasured = deltas.filter((d) => d.direction === 'unmeasured' || d.evidence === 'unavailable');
  if (input.kind === 'preference_recommendation') {
    if (!input.profile) return { ok: false, reason: 'no_profile' };
    if (!improvements.some((d) => d.evidence === 'subjective-preference')) return { ok: false, reason: 'no_preference_evidence' };
  } else if (!improvements.some((d) => d.evidence === 'objective')) return { ok: false, reason: 'no_improvement' };
  const tradeOffs = improvements.flatMap((g) => regressions.map((c) => ({ gains: `${g.dimension}:${g.ruleId}`, costs: `${c.dimension}:${c.ruleId}` })));
  const lines = [...improvements, ...regressions, ...unmeasured.filter((d) => !improvements.includes(d) && !regressions.includes(d))].map((d) => ({ en: line(d, 'en'), tr: line(d, 'tr') }));
  const head = {
    en: `Alternative layout moving ${alternative.changedItemIds.length} item(s); every safety and constraint check passed. Approval is required.`,
    tr: `${alternative.changedItemIds.length} öğeyi taşıyan alternatif yerleşim; tüm güvenlik ve kısıt kontrolleri geçti. Onay gerekir.`,
  };
  const missing = [...new Set([...(input.missingEvidence ?? []), ...unmeasured.map((d) => `${d.dimension}:${d.ruleId}`)])].sort();
  const suggestion: DesignSuggestion = {
    kind: input.kind, candidateId: alternative.id, sceneFingerprint: hashOf(poseHashOf(alternative.candidate.scene)), baseRevision: input.baseRevision,
    knowledgeVersions: { design: DESIGN_KNOWLEDGE_V1.id, designHash: DESIGN_KNOWLEDGE_V1.hash, spatial: SPATIAL_KNOWLEDGE_V1.version, spatialHash: SPATIAL_KNOWLEDGE_V1.hash,
      visual: VISUAL_KNOWLEDGE_V1.version, visualHash: VISUAL_KNOWLEDGE_V1.hash },
    ...(input.profile ? { profile: { ownerId: input.profile.ownerId, revision: input.profile.revision, hash: profileHash(input.profile) } } : {}),
    verification: { verificationHash: report.verificationHash, constraintsHash: report.constraintsHash, checks: report.checks.map(({ id, outcome }) => ({ id, outcome })) },
    changedItemIds: alternative.changedItemIds, improvements, regressions, unmeasured, tradeOffs, missingEvidence: missing,
    explanation: { en: [head.en, ...lines.map((l) => l.en)].join(' '), tr: [head.tr, ...lines.map((l) => l.tr)].join(' '), lines },
    requiresApproval: true,
  };
  return { ok: true, suggestion };
}
