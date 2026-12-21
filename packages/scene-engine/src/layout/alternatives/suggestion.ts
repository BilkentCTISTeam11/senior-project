/**
 * Explainable suggestion contract. A suggestion is advice about a verified, materialized candidate. It is never an action: it
 * always requires approval, and approval (like sealing) happens in apps/api.
 */
import { DESIGN_KNOWLEDGE_V1 } from '../design-knowledge/catalog';
import { SPATIAL_KNOWLEDGE_V1 } from '../functional-zoning/knowledge';
import { profileHash, type DesignPreferenceProfile } from '../preferences/profile';
import { VISUAL_KNOWLEDGE_V1 } from '../visual-composition/knowledge';
import { constraintsHash } from './constraints';
import { isSelectedAlternative, poseDistance, type SelectedAlternative } from './select';
import { isIssuedReport, reportVerified, sceneHashOf, type CheckId, type CheckOutcome, type VerifyContext, type VerifyMode, type VerifyPolicy } from './verify';

export type SuggestionKind = 'preference_recommendation' | 'objective_improvement';
export type DeltaEvidence = 'objective' | 'provisional-recommendation' | 'subjective-preference' | 'unavailable';
export type DeltaDirection = 'improved' | 'regressed' | 'unchanged' | 'unmeasured';
/**
 * A measurement supplied by the caller (visual-v1/v2, spatial, V1): the baseline and the candidate numbers, measured the same way,
 * and how to read them. The DIRECTION is never supplied; it is recomputed here from the numbers and the descriptor.
 */
export interface MeasurementInput {
  readonly dimension: string;
  readonly ruleId: string;
  readonly unit: string;
  readonly baseline?: number;
  readonly candidate?: number;
  /** Larger is better (true) or smaller is better (false). Ignored when `targetBand` is given. */
  readonly higherIsBetter?: boolean;
  /** Inside the band is best; distance to the band is what is compared. */
  readonly targetBand?: { readonly min: number; readonly max: number };
  readonly evidence: DeltaEvidence;
  /** Differences within this absolute tolerance read as 'unchanged' (default: only floating-point noise). */
  readonly tolerance?: number;
  /** Required for an objective regression: why the person may still want this alternative. */
  readonly tradeOffNote?: { readonly en: string; readonly tr: string };
}
export interface MeasurementDelta extends Omit<MeasurementInput, 'higherIsBetter' | 'targetBand' | 'tradeOffNote' | 'tolerance'> { readonly direction: DeltaDirection }
export interface TradeOff { readonly gains: string; readonly costs: string; readonly note?: { readonly en: string; readonly tr: string } }
export interface DesignSuggestion {
  readonly kind: SuggestionKind;
  readonly candidateId: string;
  /** Hash of the complete candidate scene (every field). */
  readonly sceneFingerprint: string;
  readonly baseRevision: string;
  readonly mode: VerifyMode;
  readonly knowledgeVersions: { readonly design: string; readonly designHash: string; readonly spatial: string; readonly spatialHash: string; readonly visual: string; readonly visualHash: string };
  readonly profile?: { readonly ownerId: string; readonly revision: number; readonly hash: string };
  readonly verification: { readonly verificationHash: string; readonly constraintsHash: string; readonly checks: readonly { readonly id: CheckId; readonly outcome: CheckOutcome }[]; readonly preexistingIssues: number;
    /** s4.5 only. */
    readonly policy?: VerifyPolicy;
    /** s4.5 only: advisory issues of the current layout that this alternative does NOT fix (disclosed as "still present"). */
    readonly stillPresent?: readonly string[] };
  readonly changedItemIds: readonly string[];
  readonly improvements: readonly MeasurementDelta[];
  readonly regressions: readonly MeasurementDelta[];
  readonly unmeasured: readonly MeasurementDelta[];
  readonly tradeOffs: readonly TradeOff[];
  readonly missingEvidence: readonly string[];
  /** Text only; never part of any hash. */
  readonly explanation: { readonly en: string; readonly tr: string; readonly lines: readonly { readonly en: string; readonly tr: string }[] };
  readonly requiresApproval: true;
}
export interface BuildSuggestionInput {
  readonly kind: SuggestionKind;
  readonly alternative: SelectedAlternative;
  /** The same context the selection ran with (baseline, constraints, mode). */
  readonly context: VerifyContext;
  readonly baseRevision: string;
  readonly measurements: readonly MeasurementInput[];
  readonly profile?: DesignPreferenceProfile;
  readonly missingEvidence?: readonly string[];
}
export type SuggestionResult = { readonly ok: true; readonly suggestion: DesignSuggestion }
  | { readonly ok: false; readonly reason: 'not_verified' | 'inconsistent_alternative' | 'stale_revision' | 'no_profile' | 'no_improvement' | 'no_preference_evidence' | 'regression_without_tradeoff_evidence' };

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

const bandDistance = (x: number, b: { min: number; max: number }) => x < b.min ? b.min - x : x > b.max ? x - b.max : 0;
/** Recomputes the direction from the numbers. Missing numbers, a non-finite number or no descriptor = unmeasured; evidence 'unavailable' = unmeasured. */
export function deltaOf(m: MeasurementInput): MeasurementDelta {
  const { higherIsBetter, targetBand, tradeOffNote, tolerance, ...rest } = m;
  void tradeOffNote;
  let direction: DeltaDirection = 'unmeasured';
  const finite = (n: number | undefined): n is number => typeof n === 'number' && Number.isFinite(n);
  if (m.evidence !== 'unavailable' && finite(m.baseline) && finite(m.candidate) && (targetBand || typeof higherIsBetter === 'boolean')) {
    const eps = Math.max(1e-9 * Math.max(1, Math.abs(m.baseline), Math.abs(m.candidate)), typeof tolerance === 'number' && Number.isFinite(tolerance) ? tolerance : 0);
    const gain = targetBand ? bandDistance(m.baseline, targetBand) - bandDistance(m.candidate, targetBand) : (higherIsBetter ? 1 : -1) * (m.candidate - m.baseline);
    direction = gain > eps ? 'improved' : gain < -eps ? 'regressed' : 'unchanged';
  }
  return { ...rest, direction };
}

/**
 * Builds the contract for one alternative that `selectAlternatives` produced. Refuses an alternative that was not issued by selection,
 * whose report does not match it, its baseline, its constraints or the revision, a recommendation without a profile or preference
 * evidence, an objective improvement without a measured objective gain, and an objective regression without a stated trade-off.
 * Regressions are never hidden: they are listed and paired with the gains.
 */
export function buildSuggestion(input: BuildSuggestionInput): SuggestionResult {
  const { alternative, context } = input;
  const report = alternative?.candidate?.report;
  if (!isSelectedAlternative(alternative) || !isIssuedReport(report) || !reportVerified(report)) return { ok: false, reason: 'not_verified' };
  const consistent = report.candidateId === alternative.id && alternative.candidate.id === alternative.id && report.sceneHash === sceneHashOf(alternative.candidate.scene)
    && report.baselineHash === sceneHashOf(context.baseline) && report.constraintsHash === constraintsHash(context.constraints) && report.mode === (context.mode ?? 'absolute')
    && report.policy === (context.policy ?? 's4.4')
    && alternative.changedItemIds.join('|') === poseDistance(context.baseline, alternative.candidate.scene).changed.join('|');
  if (!consistent) return { ok: false, reason: 'inconsistent_alternative' };
  if (input.baseRevision !== context.constraints.baseRevision || report.baseRevision !== input.baseRevision) return { ok: false, reason: 'stale_revision' };
  const deltas = input.measurements.map(deltaOf);
  const improvements = deltas.filter((d) => d.direction === 'improved');
  const regressions = deltas.filter((d) => d.direction === 'regressed');
  const unmeasured = deltas.filter((d) => d.direction === 'unmeasured');
  if (input.kind === 'preference_recommendation') {
    if (!input.profile) return { ok: false, reason: 'no_profile' };
    if (!improvements.some((d) => d.evidence === 'subjective-preference')) return { ok: false, reason: 'no_preference_evidence' };
  } else if (!improvements.some((d) => d.evidence === 'objective')) return { ok: false, reason: 'no_improvement' };
  const noteOf = new Map(input.measurements.filter((m) => m.tradeOffNote).map((m) => [`${m.dimension}:${m.ruleId}`, m.tradeOffNote!]));
  if (regressions.some((d) => d.evidence === 'objective' && !noteOf.has(`${d.dimension}:${d.ruleId}`))) return { ok: false, reason: 'regression_without_tradeoff_evidence' };
  const tradeOffs: TradeOff[] = improvements.flatMap((g) => regressions.map((c) => ({ gains: `${g.dimension}:${g.ruleId}`, costs: `${c.dimension}:${c.ruleId}`,
    ...(noteOf.has(`${c.dimension}:${c.ruleId}`) ? { note: noteOf.get(`${c.dimension}:${c.ruleId}`)! } : {}) })));
  const lines = [...improvements, ...regressions, ...unmeasured].map((d) => ({ en: line(d, 'en'), tr: line(d, 'tr') }));
  const n = alternative.changedItemIds.length, pre = report.preexistingIssues;
  // s4.5: unchanged advisory shortcomings are listed as "still present"; the text never claims every check passed while they remain
  const still = (report.policy === 's4.5' ? (report.advisory?.preexisting ?? []) : []).map((e) => e.id);
  const stillText = (lang: 'en' | 'tr') => still.map((id) => id.replace(/^(floor|circulation):/, '')).join('; ') || (lang === 'en' ? 'none' : 'yok');
  const head = still.length > 0
    ? { en: `Alternative layout moving ${n} item(s); all hard safety and constraint checks passed and it adds no new problem, but ${still.length} advisory shortcoming(s) of the current layout are still present (${stillText('en')}). Approval is required.`,
        tr: `${n} öğeyi taşıyan alternatif yerleşim; tüm zorunlu güvenlik ve kısıt kontrolleri geçti ve yeni sorun eklemiyor, ancak mevcut yerleşimin ${still.length} öneri düzeyindeki eksiği hâlâ sürüyor (${stillText('tr')}). Onay gerekir.` }
    : pre > 0
    ? { en: `Alternative layout moving ${n} item(s); it adds no new problem, but ${pre} problem(s) already present in the current layout remain. Approval is required.`,
        tr: `${n} öğeyi taşıyan alternatif yerleşim; yeni sorun eklemiyor, ancak mevcut yerleşimdeki ${pre} sorun sürüyor. Onay gerekir.` }
    : { en: `Alternative layout moving ${n} item(s); every safety and constraint check passed. Approval is required.`,
        tr: `${n} öğeyi taşıyan alternatif yerleşim; tüm güvenlik ve kısıt kontrolleri geçti. Onay gerekir.` };
  const missing = [...new Set([...(input.missingEvidence ?? []), ...unmeasured.map((d) => `${d.dimension}:${d.ruleId}`)])].sort();
  const suggestion: DesignSuggestion = {
    kind: input.kind, candidateId: alternative.id, sceneFingerprint: report.sceneHash, baseRevision: input.baseRevision, mode: report.mode,
    knowledgeVersions: { design: DESIGN_KNOWLEDGE_V1.id, designHash: DESIGN_KNOWLEDGE_V1.hash, spatial: SPATIAL_KNOWLEDGE_V1.version, spatialHash: SPATIAL_KNOWLEDGE_V1.hash,
      visual: VISUAL_KNOWLEDGE_V1.version, visualHash: VISUAL_KNOWLEDGE_V1.hash },
    ...(input.profile ? { profile: { ownerId: input.profile.ownerId, revision: input.profile.revision, hash: profileHash(input.profile) } } : {}),
    verification: { verificationHash: report.verificationHash, constraintsHash: report.constraintsHash, checks: report.checks.map(({ id, outcome }) => ({ id, outcome })), preexistingIssues: pre,
      ...(report.policy === 's4.5' ? { policy: report.policy, stillPresent: still } : {}) },
    changedItemIds: alternative.changedItemIds, improvements, regressions, unmeasured, tradeOffs, missingEvidence: missing,
    explanation: { en: [head.en, ...lines.map((l) => l.en)].join(' '), tr: [head.tr, ...lines.map((l) => l.tr)].join(' '), lines },
    requiresApproval: true,
  };
  return { ok: true, suggestion: JSON.parse(JSON.stringify(suggestion)) as DesignSuggestion };
}
