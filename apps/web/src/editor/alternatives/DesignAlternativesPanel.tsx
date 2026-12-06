import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useEditorStore } from '../editor.store';
import { alternativesEnabled, movesOf } from './alternatives.api';
import { useAlternativesStore } from './alternatives.store';
import { ALT_PRESETS, ALT_PROFILES, type AltCandidate, type AltCheck, type AltDelta, type AltKind, type AltView } from './alternatives.types';

const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600';
const btn = `min-h-11 rounded-lg px-3 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${focus}`;
const KIND_KEY: Record<AltKind, string> = { objective_improvement: 'measured', preference_recommendation: 'preference', no_measured_gain: 'noGain' };
const shortId = (id: string) => (id.length > 24 ? `${id.slice(0, 22)}…` : id);

/** Checks of a verification that are NOT a pass: disclosed pre-existing / unmeasured shortcomings (never reported as "satisfied"). */
export const disclosedChecks = (checks: readonly AltCheck[]): AltCheck[] => checks.filter((c) => c.outcome !== 'pass');

function Deltas({ title, items, testid }: { title: string; items: readonly AltDelta[]; testid: string }) {
  const { t } = useTranslation();
  if (!items.length) return null;
  const num = (v?: number) => (v === undefined ? '–' : String(Math.round(v * 1000) / 1000));
  return <div data-testid={testid}><p className="text-xs font-semibold">{title}</p>
    <ul className="list-disc pl-5 text-xs text-ink-700">{items.map((d) => <li key={`${d.dimension}:${d.ruleId}`}>{d.dimension} ({d.unit}): {num(d.baseline)} → {num(d.candidate)} · {t(`editor.alternatives.evidence.${d.evidence}`, { defaultValue: d.evidence })}</li>)}</ul></div>;
}

function Card({ alt, index, view, selected, onSelect, name }: { alt: AltCandidate; index: number; view: AltView; selected: boolean; onSelect: () => void; name: string }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language?.startsWith('en') ? 'en' : 'tr';
  const base = useAlternativesStore((s) => s.base);
  const products = useEditorStore((s) => s.products);
  const s = alt.suggestion;
  const moves = base ? movesOf(base, alt.scene) : [];
  const shortcomings = disclosedChecks(alt.verification.checks);
  const missing = [...new Set([...s.missingEvidence, ...view.missingEvidence])];
  const sym = (id: string) => products[id]?.name ?? id;
  return <li className={`rounded-xl border p-3 ${selected ? 'border-emerald-600 bg-emerald-50' : 'border-ink-200 bg-ink-50'}`}>
    <label className="flex cursor-pointer items-start gap-2">
      <input type="radio" name={name} data-testid={`alt-option-${index}`} checked={selected} onChange={onSelect} className="mt-1 size-4" />
      <span className="min-w-0 flex-1">
        <strong data-testid={`alt-kind-${index}`} className="block text-sm">{t(`editor.alternatives.kind.${KIND_KEY[s.kind]}`)}</strong>
        <span className="block text-xs text-ink-700">{s.text[lang]}</span>
      </span>
    </label>
    <div className="mt-2 space-y-2 pl-6" data-testid={`alt-details-${index}`}>
      <p data-testid={`alt-preview-${index}`} className="text-xs" aria-live="polite">{selected ? t('editor.alternatives.previewOn') : t('editor.alternatives.previewOff')}</p>
      <div data-testid={`alt-moves-${index}`}><p className="text-xs font-semibold">{t('editor.alternatives.moved', { n: moves.length })}</p>
        {moves.length > 0 && <ul className="list-disc pl-5 text-xs text-ink-700">{moves.map((m) => <li key={m.itemId}>{sym(m.productId)} ({shortId(m.itemId)}): {m.distanceM >= 0.005 ? t('editor.alternatives.distance', { cm: Math.round(m.distanceM * 100) }) : ''}{m.rotated ? ` ${t('editor.alternatives.turned')}` : ''}</li>)}</ul>}</div>
      <Deltas testid={`alt-improvements-${index}`} title={t('editor.alternatives.improvements')} items={s.improvements} />
      <Deltas testid={`alt-regressions-${index}`} title={t('editor.alternatives.regressions')} items={s.regressions} />
      <Deltas testid={`alt-unmeasured-${index}`} title={t('editor.alternatives.unmeasured')} items={s.unmeasured} />
      {s.tradeOffs.length > 0 && <div data-testid={`alt-tradeoffs-${index}`}><p className="text-xs font-semibold">{t('editor.alternatives.tradeoffs')}</p>
        <ul className="list-disc pl-5 text-xs text-ink-700">{s.tradeOffs.map((x, i) => <li key={i}>{t('editor.alternatives.tradeoffLine', { gains: x.gains, costs: x.costs })}{x.note ? ` ${x.note[lang]}` : ''}</li>)}</ul></div>}
      {s.noGainReason && <p data-testid={`alt-reason-${index}`} className="text-xs text-ink-700">{t(`editor.alternatives.reason.${s.noGainReason}`, { defaultValue: t('editor.alternatives.reason.other') })}</p>}
      <div data-testid={`alt-shortcomings-${index}`}><p className="text-xs font-semibold">{t('editor.alternatives.shortcomings', { n: alt.verification.preexistingIssues })}</p>
        {shortcomings.length > 0 && <ul className="list-disc pl-5 text-xs text-ink-700">{shortcomings.map((c) => <li key={c.id}>{t(`editor.alternatives.check.${c.id}`, { defaultValue: c.id })}: {t(`editor.alternatives.outcome.${c.outcome}`)}</li>)}</ul>}</div>
      {missing.length > 0 && <div data-testid={`alt-missing-${index}`}><p className="text-xs font-semibold">{t('editor.alternatives.missing')}</p>
        <ul className="list-disc pl-5 text-xs text-ink-700">{missing.map((m) => <li key={m}>{t(`editor.alternatives.evidenceCode.${m.replace(/[.:]/g, '_')}`, { defaultValue: m })}</li>)}</ul></div>}
      {view.profile && <p data-testid={`alt-profile-${index}`} className="text-xs text-ink-700">{t(s.kind === 'preference_recommendation' ? 'editor.alternatives.profileChanged' : 'editor.alternatives.profileUnchanged', { id: view.profile.id })}</p>}
    </div>
  </li>;
}

function Reference({ view }: { view: AltView }) {
  const { t } = useTranslation();
  const list = disclosedChecks(view.reference.verification.checks);
  return <section data-testid="alt-reference" aria-label={t('editor.alternatives.reference')} className="rounded-xl border border-dashed border-ink-300 p-3">
    <h4 className="text-sm font-semibold">{t('editor.alternatives.reference')}</h4>
    <p className="text-xs text-ink-700">{t('editor.alternatives.referenceHint')}</p>
    <p className="mt-1 text-xs font-semibold">{t('editor.alternatives.shortcomings', { n: view.reference.verification.preexistingIssues })}</p>
    {list.length > 0 && <ul className="list-disc pl-5 text-xs text-ink-700">{list.map((c) => <li key={c.id}>{t(`editor.alternatives.check.${c.id}`, { defaultValue: c.id })}: {t(`editor.alternatives.outcome.${c.outcome}`)}</li>)}</ul>}
  </section>;
}

function Panel() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const group = useId();
  const st = useAlternativesStore();
  const designId = useEditorStore((s) => s.designId);
  const dirty = useEditorStore((s) => s.dirty);
  useEffect(() => () => useAlternativesStore.getState().reset(), []);
  useEffect(() => { if (st.designId && designId !== st.designId) useAlternativesStore.getState().reset(); }, [designId, st.designId]);
  const view = st.view;
  const alt = st.selected === null ? undefined : view?.alternatives[st.selected];
  const blocked = view !== null && view.applyGate !== 'open';
  const canApprove = Boolean(alt?.applicable) && st.phase === 'ready' && !st.busy;
  const status = st.error ? t(`editor.alternatives.errors.${st.error}`, { defaultValue: t('editor.alternatives.errors.UNKNOWN') })
    : st.phase === 'loading' ? t('editor.alternatives.loading') : st.phase === 'none' ? t('editor.alternatives.none')
    : st.phase === 'applied' ? t('editor.alternatives.applied', { n: st.appliedVersion }) : st.phase === 'undone' ? t('editor.alternatives.undone', { n: st.appliedVersion })
    : dirty ? t('editor.alternatives.errors.DIRTY') : '';
  return <section data-testid="alt-panel" aria-label={t('editor.alternatives.title')} className="mb-4 space-y-3 rounded-xl border border-amber-500 bg-ink-50 p-3">
    <h3 className="text-sm font-bold">{t('editor.alternatives.title')}</h3>
    <div className="flex flex-wrap items-center gap-2">
      <label className="text-xs">{t('editor.alternatives.preset')}
        <select data-testid="alt-preset" className={`ml-1 min-h-11 rounded border border-ink-300 bg-ink-50 px-2 ${focus}`} value={st.preset} onChange={(e) => st.setPreset(e.target.value as never)}>
          {ALT_PRESETS.map((p) => <option key={p} value={p}>{t(`editor.alternatives.presets.${p}`)}</option>)}</select></label>
      <label className="text-xs">{t('editor.alternatives.profile')}
        <select data-testid="alt-profile" className={`ml-1 min-h-11 rounded border border-ink-300 bg-ink-50 px-2 ${focus}`} value={st.profile} onChange={(e) => st.setProfile(e.target.value as never)}>
          <option value="">{t('editor.alternatives.profileNone')}</option>{ALT_PROFILES.map((p) => <option key={p} value={p}>{t(`editor.alternatives.profiles.${p}`)}</option>)}</select></label>
      <button type="button" data-testid="alt-generate" disabled={st.busy || dirty || !designId} className={`${btn} bg-emerald-600 text-ink-50 hover:bg-emerald-500`} onClick={() => designId && void st.generate(designId)}>{t('editor.alternatives.generate')}</button>
    </div>
    <p data-testid="alt-status" role="status" className="text-xs">{status}</p>
    {st.phase === 'applied' && <p data-testid="alt-applied-version" className="text-xs font-semibold">{t('editor.alternatives.applied', { n: st.appliedVersion })}</p>}
    {view && st.phase === 'ready' && <>
      <Reference view={view} />
      <fieldset className="space-y-2"><legend className="text-xs font-semibold">{t('editor.alternatives.options', { n: view.alternatives.length })}</legend>
        <ul className="space-y-2" role="radiogroup" aria-label={t('editor.alternatives.options', { n: view.alternatives.length })}>
          {view.alternatives.map((a, i) => <Card key={a.candidateId} alt={a} index={i} view={view} selected={st.selected === i} name={group} onSelect={() => st.select(i)} />)}</ul></fieldset>
      {blocked && <p data-testid="alt-blocked" className="text-xs font-semibold text-amber-700">{t('editor.alternatives.blocked')}</p>}
    </>}
    {view && st.phase === 'none' && <Reference view={view} />}
    <div className="flex flex-wrap gap-2">
      {st.phase === 'ready' && <>
        <button type="button" data-testid="alt-approve" disabled={!canApprove} className={`${btn} bg-emerald-600 text-ink-50 hover:bg-emerald-500`} onClick={() => void st.approve(qc)}>{t('editor.alternatives.approve')}</button>
        <button type="button" data-testid="alt-reject" disabled={st.busy} className={`${btn} border border-ink-300 hover:bg-ink-100`} onClick={() => void st.reject()}>{t('editor.alternatives.reject')}</button></>}
      {st.phase === 'applied' && <button type="button" data-testid="alt-undo" disabled={st.busy} className={`${btn} border border-ink-300 hover:bg-ink-100`} onClick={() => void st.undo(qc)}>{t('editor.alternatives.undo')}</button>}
    </div>
  </section>;
}

/** The dev-only grouped panel. The flag check runs before ANY hook or request, so with the flag off nothing renders and nothing is fetched. */
export function DesignAlternativesPanel() {
  if (!alternativesEnabled()) return null;
  return <Panel />;
}
