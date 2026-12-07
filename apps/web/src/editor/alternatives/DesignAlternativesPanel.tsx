import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { effectiveProduct } from '@keyif/scene-engine';
import type { SceneDocument } from '@keyif/scene-schema';
import { useAuthStore } from '../../auth/auth.store';
import { useEditorStore } from '../editor.store';
import { alternativesEnabled, movesOf } from './alternatives.api';
import { canApplyAlternative, useAlternativesStore } from './alternatives.store';
import { ALT_PRESETS, ALT_PROFILES, type AltAdvisoryEntry, type AltCandidate, type AltDelta, type AltKind, type AltPolicy, type AltView, type LayoutAlternativesRequest } from './alternatives.types';

const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600';
const btn = `min-h-11 rounded-lg px-3 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${focus}`;
const KIND_KEY: Record<AltKind, string> = { objective_improvement: 'measured', preference_recommendation: 'preference', no_measured_gain: 'noGain' };
const shortId = (id: string) => (id.length > 24 ? `${id.slice(0, 22)}…` : id);

/** Only a hard pass can ever be approved (the server enforces the same rule; this keeps the UI from offering what it would refuse). */
export const isBlocked = (p: Pick<AltPolicy, 'hard'> & { verification?: { verified: boolean } }): boolean => p.hard.status !== 'pass' || p.verification?.verified === false;

function Names({ ids, productOf }: { ids: readonly string[]; productOf: (id: string) => string }) { return <>{ids.map(productOf).join(', ')}</>; }

/** The item ids a floor-space advisory entry refers to (`floor:<rule>|<id>,<id>`); circulation entries carry opening/zone ids too, so none are listed. */
const floorItemIds = (e: AltAdvisoryEntry): string[] => (e.kind === 'floor' ? (e.id.split('|')[1] ?? '').split(',').filter(Boolean) : []);

function AdvisoryList({ title, entries, testid, note, total }: { title: string; entries: readonly AltAdvisoryEntry[]; testid: string; note?: string; total?: number }) {
  const { t } = useTranslation();
  const products = useEditorStore((s) => s.products);
  const scene = useEditorStore((s) => s.scene);
  if (!entries.length) return null;
  const num = (v?: number) => (v === undefined ? '–' : String(Math.round(v * 1000) / 1000));
  const productOf = (itemId: string) => { const it = scene?.items.find((i) => i.id === itemId); return it ? (products[it.productId]?.name ?? t('editor.alternatives.itemUnknown')) : t('editor.alternatives.itemUnknown'); };
  return <div data-testid={testid}><p className="text-xs font-semibold">{title}</p>
    {note && <p className="text-xs text-ink-700">{note}</p>}
    <ul className="list-disc pl-5 text-xs text-ink-700">{entries.map((e) => <li key={e.id}>{t(`editor.alternatives.advisoryKind.${e.kind}`)}
      {floorItemIds(e).length > 0 && <> (<Names ids={floorItemIds(e)} productOf={productOf} />)</>}: {num(e.baseline)} → {num(e.candidate)} {e.unit}</li>)}</ul>
    {total !== undefined && total > entries.length && <p data-testid={`${testid}-more`} className="text-xs text-ink-700">{t('editor.alternatives.advisory.truncated', { shown: entries.length, total })}</p>}</div>;
}

/** The hard-check block of a layout: its status, the failed / undecided checks, contradictions and the route diagnostics. Never a raw code. */
function HardBlock({ policy, index, current, advisoryBlocked }: { policy: AltPolicy; index: number | 'ref'; current?: boolean; advisoryBlocked?: boolean }) {
  const { t } = useTranslation();
  const products = useEditorStore((s) => s.products);
  const scene = useEditorStore((s) => s.scene);
  const productOf = (itemId: string) => { const it = scene?.items.find((i) => i.id === itemId); return it ? (products[it.productId]?.name ?? t('editor.alternatives.itemUnknown')) : t('editor.alternatives.itemUnknown'); };
  const h = policy.hard;
  const checks = [...new Set([...h.failed, ...h.uncertain, ...h.contradictory])];
  const bad = policy.routes.filter((r) => r.verdict !== 'pass');
  const badTotal = policy.routesFailing + policy.routesUncertain;
  const cm = (m: number) => Math.round(m * 100);
  return <div data-testid={`alt-hard-${index}`} data-hard={h.status} className={h.status === 'pass' ? 'text-xs' : 'rounded border border-red-300 bg-red-50 p-2 text-xs'}>
    <p className="font-semibold">{t('editor.alternatives.hard.title')}: {t(`editor.alternatives.hard.status.${h.status}`)}</p>
    {h.status !== 'pass' && !current && <p data-testid={`alt-blocked-${index}`} role="alert" className="font-semibold text-red-800">{t(`editor.alternatives.hard.blocked.${h.status}`)}</p>}
    {h.status === 'pass' && advisoryBlocked && <p data-testid={`alt-blocked-${index}`} role="alert" className="font-semibold text-red-800">{t('editor.alternatives.hard.blocked.advisory')}</p>}
    {checks.length > 0 && <ul className="list-disc pl-5 text-ink-700">{checks.map((c) => <li key={c}>{t(`editor.alternatives.check.${c}`, { defaultValue: t('editor.alternatives.check.other') })}</li>)}</ul>}
    {policy.contradictions.length > 0 && <ul data-testid={`alt-contradictions-${index}`} className="list-disc pl-5 text-ink-700">{policy.contradictions.map((c) => <li key={`${c.itemId}:${c.regionId}`}>{t('editor.alternatives.hard.contradiction', { item: productOf(c.itemId) })}</li>)}</ul>}
    {policy.routesTotal > 0 && <div data-testid={`alt-routes-${index}`}>
      <p className="font-semibold">{t('editor.alternatives.routes.title', { ok: policy.routesTotal - badTotal, n: policy.routesTotal })}{policy.routesTruncated ? ` ${t('editor.alternatives.routes.truncated')}` : ''}</p>
      {bad.length > 0 && <><ul className="list-disc pl-5 text-ink-700">{bad.slice(0, 6).map((r, i) => <li key={`${r.item}:${r.door}:${i}`}>{t('editor.alternatives.routes.line', { item: productOf(r.item), cm: cm(r.widthM), verdict: t(`editor.alternatives.routes.verdict.${r.verdict}`) })}
        {r.pinch ? ` ${t('editor.alternatives.routes.pinch', { cm: cm(r.pinch.clearanceM) })}` : ''}</li>)}</ul>
        {badTotal > Math.min(bad.length, 6) && <p data-testid={`alt-routes-more-${index}`} className="text-ink-700">{t('editor.alternatives.routes.more', { n: badTotal - Math.min(bad.length, 6) })}</p>}</>}</div>}
  </div>;
}

function Deltas({ title, items, testid }: { title: string; items: readonly AltDelta[]; testid: string }) {
  const { t } = useTranslation();
  if (!items.length) return null;
  const num = (v?: number) => (v === undefined ? '–' : String(Math.round(v * 1000) / 1000));
  return <div data-testid={testid}><p className="text-xs font-semibold">{title}</p>
    <ul className="list-disc pl-5 text-xs text-ink-700">{items.map((d) => <li key={`${d.dimension}:${d.ruleId}`}>{d.dimension} ({d.unit}): {num(d.baseline)} → {num(d.candidate)} · {t(`editor.alternatives.evidence.${d.evidence}`, { defaultValue: d.evidence })}</li>)}</ul></div>;
}

function Card({ alt, index, view, selected, onSelect, name, base, disabled, chat }: {
  alt: AltCandidate; index: number; view: AltView; selected: boolean; onSelect: () => void; name: string;
  base: SceneDocument | null; disabled: boolean; chat: boolean;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language?.startsWith('en') ? 'en' : 'tr';
  const products = useEditorStore((s) => s.products);
  const s = alt.suggestion;
  const blocked = isBlocked(alt);
  const label = blocked ? 'editor.alternatives.diagnosticOnly'
    : chat && s.kind === 'preference_recommendation' ? 'editor.alternatives.chat.preference'
    : `editor.alternatives.kind.${KIND_KEY[s.kind]}`;
  const moves = base ? movesOf(base, alt.scene) : [];
  const missing = [...new Set([...s.missingEvidence, ...view.missingEvidence])];
  const sym = (id: string) => products[id]?.name ?? id;
  return <li className={`rounded-xl border p-3 ${selected ? 'border-emerald-600 bg-emerald-50' : 'border-ink-200 bg-ink-50'}`}>
    <label className="flex cursor-pointer items-start gap-2">
      <input type="radio" name={name} data-testid={`alt-option-${index}`} checked={selected} onChange={onSelect} disabled={disabled} className="mt-1 size-4" />
      <span className="min-w-0 flex-1">
        <strong data-testid={`alt-kind-${index}`} className="block text-sm">{t(label)}</strong>
        {!blocked && <span className="block text-xs text-ink-700">{s.text[lang]}</span>}
      </span>
    </label>
    <div className="mt-2 space-y-2 pl-6" data-testid={`alt-details-${index}`}>
      <p data-testid={`alt-preview-${index}`} className="text-xs" aria-live="polite">{selected ? t('editor.alternatives.previewOn') : t('editor.alternatives.previewOff')}</p>
      <div data-testid={`alt-moves-${index}`}><p className="text-xs font-semibold">{t('editor.alternatives.moved', { n: moves.length })}</p>
        {moves.length > 0 && <ul className="list-disc pl-5 text-xs text-ink-700">{moves.map((m) => <li key={m.itemId}>{sym(m.productId)} ({shortId(m.itemId)}): {m.distanceM >= 0.005 ? t('editor.alternatives.distance', { cm: Math.round(m.distanceM * 100) }) : ''}{m.rotated ? ` ${t('editor.alternatives.turned')}` : ''}</li>)}</ul>}</div>
      {!blocked && <Deltas testid={`alt-improvements-${index}`} title={t('editor.alternatives.improvements')} items={s.improvements} />}
      <Deltas testid={`alt-regressions-${index}`} title={t('editor.alternatives.regressions')} items={s.regressions} />
      <Deltas testid={`alt-unmeasured-${index}`} title={t('editor.alternatives.unmeasured')} items={s.unmeasured} />
      {s.tradeOffs.length > 0 && <div data-testid={`alt-tradeoffs-${index}`}><p className="text-xs font-semibold">{t('editor.alternatives.tradeoffs')}</p>
        <ul className="list-disc pl-5 text-xs text-ink-700">{s.tradeOffs.map((x, i) => <li key={i}>{t('editor.alternatives.tradeoffLine', { gains: x.gains, costs: x.costs })}{x.note ? ` ${x.note[lang]}` : ''}</li>)}</ul></div>}
      {!blocked && s.noGainReason && <p data-testid={`alt-reason-${index}`} className="text-xs text-ink-700">{t(`editor.alternatives.reason.${s.noGainReason}`, { defaultValue: t('editor.alternatives.reason.other') })}</p>}
      <HardBlock policy={alt} index={index} advisoryBlocked={alt.verification.verified === false} />
      {!blocked && <AdvisoryList testid={`alt-resolved-${index}`} total={alt.advisory.counts.resolved} title={t('editor.alternatives.advisory.resolved', { n: alt.advisory.counts.resolved })} entries={alt.advisory.resolved} />}
      <AdvisoryList testid={`alt-introduced-${index}`} total={alt.advisory.counts.introduced} title={t('editor.alternatives.advisory.introduced', { n: alt.advisory.counts.introduced })} entries={alt.advisory.introduced} note={t('editor.alternatives.advisory.tradeoffNote')} />
      <AdvisoryList testid={`alt-worsened-${index}`} total={alt.advisory.counts.worsened} title={t('editor.alternatives.advisory.worsened', { n: alt.advisory.counts.worsened })} entries={alt.advisory.worsened} note={t('editor.alternatives.advisory.tradeoffNote')} />
      {!blocked && alt.advisory.tradeOff && <p data-testid={`alt-advisory-tradeoff-${index}`} className="text-xs text-ink-700">{t('editor.alternatives.advisory.tradeoffLine', { a: alt.advisory.tradeOff.resolved.length, b: alt.advisory.tradeOff.introducedOrWorsened.length })}</p>}
      <div data-testid={`alt-shortcomings-${index}`}><p className="text-xs font-semibold">{t('editor.alternatives.advisory.preexisting', { n: alt.advisory.counts.preexisting })}</p>
        {alt.advisory.preexisting.length > 0 && <AdvisoryList testid={`alt-preexisting-${index}`} total={alt.advisory.counts.preexisting} title={t('editor.alternatives.advisory.preexistingHint')} entries={alt.advisory.preexisting} />}</div>
      {(alt.advisory.unmeasured.length > 0 || alt.advisory.status === 'unmeasured') && <div data-testid={`alt-advisory-unmeasured-${index}`}><p className="text-xs font-semibold">{t('editor.alternatives.advisory.unmeasured')}</p>
        <ul className="list-disc pl-5 text-xs text-ink-700">{(alt.advisory.unmeasured.length ? alt.advisory.unmeasured : ['advisory']).map((u) => <li key={u}>{t(`editor.alternatives.advisory.part.${u}`, { defaultValue: t('editor.alternatives.advisory.part.other') })}</li>)}</ul></div>}
      {missing.length > 0 && <div data-testid={`alt-missing-${index}`}><p className="text-xs font-semibold">{t('editor.alternatives.missing')}</p>
        <ul className="list-disc pl-5 text-xs text-ink-700">{missing.map((m) => <li key={m}>{t(`editor.alternatives.evidenceCode.${m.replace(/[.:]/g, '_')}`, { defaultValue: m })}</li>)}</ul></div>}
      {!chat && !blocked && view.profile && <p data-testid={`alt-profile-${index}`} className="text-xs text-ink-700">{t(s.kind === 'preference_recommendation' ? 'editor.alternatives.profileChanged' : 'editor.alternatives.profileUnchanged', { id: view.profile.id })}</p>}
    </div>
  </li>;
}

function Reference({ view }: { view: AltView }) {
  const { t } = useTranslation();
  const ref = view.reference;
  return <section data-testid="alt-reference" aria-label={t('editor.alternatives.reference')} className="rounded-xl border border-dashed border-ink-300 p-3">
    <h4 className="text-sm font-semibold">{t('editor.alternatives.reference')}</h4>
    <p className="text-xs text-ink-700">{t('editor.alternatives.referenceHint')}</p>
    <HardBlock policy={ref} index="ref" current />
    <p data-testid="alt-reference-shortcomings" className="mt-1 text-xs font-semibold">{t('editor.alternatives.currentShortcomings', { n: ref.advisory.counts.preexisting })}</p>
    <AdvisoryList testid="alt-reference-preexisting" total={ref.advisory.counts.preexisting} title={t('editor.alternatives.advisory.preexistingHint')} entries={ref.advisory.preexisting} />
    {(ref.advisory.unmeasured.length > 0 || ref.advisory.status === 'unmeasured') && <p data-testid="alt-reference-unmeasured" className="text-xs text-ink-700">{t('editor.alternatives.advisory.unmeasured')}: {(ref.advisory.unmeasured.length ? ref.advisory.unmeasured : ['advisory']).map((u) => t(`editor.alternatives.advisory.part.${u}`, { defaultValue: t('editor.alternatives.advisory.part.other') })).join(', ')}</p>}
  </section>;
}

function ChatScope({ request, showPreferenceChoice, includePreference, onPreference }: {
  request: LayoutAlternativesRequest; showPreferenceChoice: boolean; includePreference: boolean; onPreference: (include: boolean) => void;
}) {
  const { t } = useTranslation();
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  return <div className="space-y-2 text-xs">
    <div><p className="font-semibold">{t('editor.alternatives.chat.request')}</p>
      <blockquote data-testid="alt-chat-request-text" className="whitespace-pre-wrap break-words">{request.requestText}</blockquote></div>
    <p>{t('editor.alternatives.chat.scope')}</p>
    <p className="font-semibold">{t('editor.alternatives.chat.protected', { count: request.protectedItemIds.length })}</p>
    {request.protectedItemIds.length > 0 && <ul data-testid="alt-chat-protected" className="list-disc break-all pl-5">
      {request.protectedItemIds.map((id) => {
        const item = scene?.items.find((entry) => entry.id === id);
        const name = item ? effectiveProduct(item, products[item.productId])?.name : undefined;
        return <li key={id}>{name ? `${name} (${id})` : id}</li>;
      })}
    </ul>}
    {showPreferenceChoice && request.preferences && <label className="flex min-h-11 cursor-pointer items-center gap-2">
      <input type="checkbox" data-testid="alt-chat-balance" className="size-4" checked={includePreference} onChange={(event) => onPreference(event.target.checked)} />
      {t(`editor.alternatives.chat.balance.${request.preferences.balance}`)}
    </label>}
  </div>;
}

interface PanelProps { request?: LayoutAlternativesRequest; turnPending?: boolean }

function Panel({ request, turnPending = false }: PanelProps) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const group = useId();
  const [includePreference, setIncludePreference] = useState(false);
  const st = useAlternativesStore();
  const designId = useEditorStore((s) => s.designId);
  const version = useEditorStore((s) => s.version);
  const dirty = useEditorStore((s) => s.dirty);
  const editorUnavailable = useEditorStore((s) => s.readOnly || s.aiPhase !== 'idle' || s.roomSavePending || s.scene === null);
  const userId = useAuthStore((s) => s.principal?.id ?? null);
  const requestId = request?.requestId ?? null;
  const ownsReview = st.designId === designId && st.ownerId === userId && st.requestId === requestId;
  const phase = ownsReview ? st.phase : 'idle';
  const view = ownsReview ? st.view : null;
  const error = ownsReview ? st.error : null;
  const selected = ownsReview ? st.selected : null;
  const staleRequest = request && (request.designId !== designId || request.baseVersion !== version);
  useEffect(() => () => {
    const current = useAlternativesStore.getState();
    if (current.designId !== designId || current.ownerId !== userId || current.requestId !== requestId) return;
    if (requestId) current.clearPreview();
    else current.reset();
  }, [designId, requestId, userId]);
  const alt = selected === null ? undefined : view?.alternatives[selected];
  const blocked = view !== null && view.applyGate !== 'open';
  const selectedBlocked = alt ? isBlocked(alt) : false;
  const unavailable = dirty || editorUnavailable || turnPending || st.busy;
  const canApprove = canApplyAlternative(view, alt) && phase === 'ready' && !unavailable && version === view?.baseVersion;
  const canUndo = phase === 'applied' && !unavailable && version === st.appliedVersion
    && !['ALT_UNDO_STALE', 'ALT_UNDO_BLOCKED', 'ALT_NOT_ACCEPTED', 'ALT_TAMPERED'].some((code) => code === error);
  const invalidRequest = error === 'ALT_CHAT_REQUEST_NOT_FOUND' || error === 'ALT_NOT_OPEN' || error === 'ALT_STALE';
  const status = request && error === 'ALT_STALE' ? t('editor.alternatives.chat.stale')
    : request && error === 'ALT_NOT_OPEN' ? t('editor.alternatives.chat.closed')
    : error ? t(`editor.alternatives.errors.${error}`, { defaultValue: t('editor.alternatives.errors.UNKNOWN') })
    : phase === 'loading' ? t('editor.alternatives.loading')
    : phase === 'checking' ? t('editor.alternatives.chat.checking')
    : phase === 'none' ? t(blocked && request ? 'editor.alternatives.blocked' : 'editor.alternatives.none')
    : phase === 'applied' ? t(version === st.appliedVersion ? 'editor.alternatives.applied' : 'editor.alternatives.errors.ALT_UNDO_STALE', { n: st.appliedVersion })
    : phase === 'undone' ? t('editor.alternatives.undone', { n: st.appliedVersion })
    : phase === 'rejected' ? t('editor.alternatives.chat.rejected')
    : staleRequest ? t('editor.alternatives.chat.stale')
    : dirty ? t('editor.alternatives.errors.DIRTY')
    : request && editorUnavailable ? t('editor.alternatives.chat.editorUnavailable')
    : request && phase === 'idle' ? t('editor.alternatives.chat.pendingConsent') : '';
  const title = t(request ? 'editor.alternatives.chat.title' : 'editor.alternatives.title');
  if (request && (!userId || request.designId !== designId)) return null;
  return <section data-testid="alt-panel" data-request-id={requestId ?? undefined} aria-label={title} className="mb-4 space-y-3 rounded-xl border border-amber-500 bg-ink-50 p-3">
    <h3 className="text-sm font-bold">{title}</h3>
    {request ? <>
      <ChatScope request={request} showPreferenceChoice={phase === 'idle' && !staleRequest}
        includePreference={includePreference} onPreference={setIncludePreference} />
      {phase === 'idle' && <button type="button" data-testid="alt-chat-confirm" disabled={Boolean(staleRequest) || unavailable || invalidRequest}
        className={`${btn} bg-emerald-600 text-ink-50 hover:bg-emerald-500`} onClick={() => void st.generate(request.designId, request, includePreference)}>{t('editor.alternatives.chat.confirm')}</button>}
      {phase === 'idle' && staleRequest && <button type="button" data-testid="alt-chat-previous" disabled={unavailable || error === 'NOT_FOUND'}
        className={`${btn} border border-ink-300 hover:bg-ink-100`} onClick={() => void st.readPrevious(request)}>{t('editor.alternatives.chat.readPrevious')}</button>}
    </> : <div className="flex flex-wrap items-center gap-2">
      <label className="text-xs">{t('editor.alternatives.preset')}
        <select data-testid="alt-preset" className={`ml-1 min-h-11 rounded border border-ink-300 bg-ink-50 px-2 ${focus}`} value={st.preset} onChange={(e) => st.setPreset(e.target.value as never)}>
          {ALT_PRESETS.map((p) => <option key={p} value={p}>{t(`editor.alternatives.presets.${p}`)}</option>)}</select></label>
      <label className="text-xs">{t('editor.alternatives.profile')}
        <select data-testid="alt-profile" className={`ml-1 min-h-11 rounded border border-ink-300 bg-ink-50 px-2 ${focus}`} value={st.profile} onChange={(e) => st.setProfile(e.target.value as never)}>
          <option value="">{t('editor.alternatives.profileNone')}</option>{ALT_PROFILES.map((p) => <option key={p} value={p}>{t(`editor.alternatives.profiles.${p}`)}</option>)}</select></label>
      <button type="button" data-testid="alt-generate" disabled={unavailable || !designId} className={`${btn} bg-emerald-600 text-ink-50 hover:bg-emerald-500`} onClick={() => designId && void st.generate(designId)}>{t('editor.alternatives.generate')}</button>
    </div>}
    <p data-testid="alt-status" role="status" className="text-xs">{status}</p>
    {phase === 'applied' && <p data-testid="alt-applied-version" className="text-xs font-semibold">{t('editor.alternatives.applied', { n: st.appliedVersion })}</p>}
    {view && phase === 'ready' && <>
      <Reference view={view} />
      {request && selected !== null && <button type="button" data-testid="alt-chat-reference" className={`${btn} border border-ink-300`} disabled={unavailable}
        onClick={st.clearPreview}>{t('editor.alternatives.chat.showCurrent')}</button>}
      <fieldset className="space-y-2"><legend className="text-xs font-semibold">{t('editor.alternatives.options', { n: view.alternatives.length })}</legend>
        <ul className="space-y-2" role="radiogroup" aria-label={t('editor.alternatives.options', { n: view.alternatives.length })}>
          {view.alternatives.map((a, i) => <Card key={a.candidateId} alt={a} index={i} view={view} base={st.base} chat={Boolean(request)} disabled={unavailable} selected={selected === i} name={group} onSelect={() => st.select(i)} />)}</ul></fieldset>
      {blocked && <p data-testid="alt-blocked" className="text-xs font-semibold text-amber-700">{t('editor.alternatives.blocked')}</p>}
    </>}
    {view && phase === 'none' && <Reference view={view} />}
    <div className="flex flex-wrap gap-2">
      {phase === 'ready' && <>
        {!selectedBlocked && <button type="button" data-testid="alt-approve" disabled={!canApprove} className={`${btn} bg-emerald-600 text-ink-50 hover:bg-emerald-500`} onClick={() => void st.approve(qc)}>{t('editor.alternatives.approve')}</button>}
        <button type="button" data-testid="alt-reject" disabled={unavailable} className={`${btn} border border-ink-300 hover:bg-ink-100`} onClick={() => void st.reject()}>{t('editor.alternatives.reject')}</button></>}
      {phase === 'applied' && <button type="button" data-testid="alt-undo" disabled={!canUndo} className={`${btn} border border-ink-300 hover:bg-ink-100`} onClick={() => void st.undo(qc)}>{t('editor.alternatives.undo')}</button>}
    </div>
  </section>;
}

/** The dev-only grouped panel. The flag check runs before ANY hook or request, so with the flag off nothing renders and nothing is fetched. */
export function DesignAlternativesPanel(props: PanelProps = {}) {
  if (!alternativesEnabled()) return null;
  return <Panel key={props.request?.requestId ?? 'manual'} {...props} />;
}
