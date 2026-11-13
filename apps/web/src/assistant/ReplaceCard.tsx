import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, ArrowDown, Check, Repeat2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { EditorProduct } from '../editor/editor.api';
import { fetchProductsBatch } from '../editor/editor.api';
import { useEditorStore } from '../editor/editor.store';
import { replaceKey, useAiPanelStore } from '../editor/ai-panel/ai-panel.store';
import { isReplaceableProduct, replaceFitFor, type ReplaceFit } from '../editor/replaceFit';
import { cardChip, cardShell, ctaPrimary, ctaSecondary, safeImage } from './styles';
import type { Placement } from './chat.api';

type ReplacePlacement = Extract<Placement, { kind: 'replace' }>;
type Dims = { width: number; depth: number; height: number };

const dimsOf = (value: unknown): Dims | null => {
  const dims = value as Partial<Dims> | null;
  const list = [dims?.width, dims?.depth, dims?.height];
  return list.every((n) => typeof n === 'number' && Number.isFinite(n) && n > 0) ? (dims as Dims) : null;
};
const sizeText = (dims: Dims, locale: string) => [dims.width, dims.depth, dims.height].map((n) => n.toLocaleString(locale, { maximumFractionDigits: 1 })).join('×');
const sameSize = (a: Dims, b: Dims) => [a.width - b.width, a.depth - b.depth, a.height - b.height].every((n) => Math.abs(n) < 0.5);

const row = 'flex items-start gap-3 px-3 py-1.5 text-xs';
const rowLabel = 'w-12 shrink-0 font-semibold uppercase tracking-wide text-ink-600 text-[11px] leading-4';

/**
 * Replace card. Before the click it compares the current item with the new product (price and size from the server card, the fit
 * from the live scene with the editor's own replace and validation). The click applies the replacement in place and the card turns
 * into its result with an Undo for exactly that edit; the AI panel view never changes.
 */
export function ReplaceCard({ placement, label, confirm }: { placement: ReplacePlacement; label: string; confirm: () => boolean }) {
  const { t, i18n } = useTranslation();
  const { designId, itemId, product, current } = placement;
  const key = replaceKey(designId, itemId, product.id);
  const outcome = useAiPanelStore((state) => state.replaceOutcomes[key]);
  const applied = outcome?.status === 'applied' ? outcome : null;
  const live = useEditorStore((state) => state.designId === designId && !state.readOnly && Boolean(state.scene && state.room) && Boolean(state.scene?.items.some((item) => item.id === itemId)));
  const scene = useEditorStore((state) => state.scene);
  const room = useEditorStore((state) => state.room);
  const products = useEditorStore((state) => state.products);
  const validation = useEditorStore((state) => state.validation);
  const dragging = useEditorStore((state) => state.dragging);
  const itemProductId = useEditorStore((state) => (state.designId === designId ? state.scene?.items.find((item) => item.id === itemId)?.productId : undefined));
  const liveCurrent = itemProductId ? products[itemProductId] : undefined;
  // The edit is the editor's latest history step and the scene is still exactly what it left; any later edit disables Undo.
  const undoable = useEditorStore((state) => Boolean(applied) && state.designId === designId && state.scene === applied!.after && state.past[state.past.length - 1] === applied!.before);
  const inEditor = useEditorStore((state) => state.designId === designId && Boolean(state.scene));
  const revertedElsewhere = useEditorStore((state) => Boolean(applied?.before) && state.designId === designId && state.scene === applied!.before);
  useEffect(() => { if (revertedElsewhere) useAiPanelStore.getState().setReplaceOutcome(key, null); }, [revertedElsewhere, key]);

  const [editorProduct, setEditorProduct] = useState<EditorProduct | null>(null);
  const comparing = live && !applied;
  useEffect(() => {
    if (!comparing) return;
    const run = new AbortController();
    fetchProductsBatch([product.id], { signal: run.signal })
      .then((list) => { if (!run.signal.aborted) setEditorProduct(list.find((candidate) => candidate.id === product.id) ?? null); })
      .catch(() => { /* no product, no fit row */ });
    return () => run.abort();
  }, [comparing, product.id]);
  const fit = useMemo<ReplaceFit | null>(() => {
    // Not recomputed on every frame of a drag: the row is simply absent until the drop.
    if (!comparing || !editorProduct || !scene || !room || dragging) return null;
    return isReplaceableProduct(editorProduct) ? replaceFitFor(useEditorStore.getState(), itemId, editorProduct) : { kind: 'refused', reason: 'editor.no3dModel' };
    // The store snapshot is read inside; these are the inputs that change it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [comparing, editorProduct, scene, room, products, validation, dragging, itemId]);

  const locale = i18n.language;
  const nextDims = dimsOf(product.dimsCm);
  const currentDims = current?.dimsCm ?? (liveCurrent ? { width: liveCurrent.width * 100, depth: liveCurrent.depth * 100, height: liveCurrent.height * 100 } : null);
  const diff = typeof current?.price === 'number' && typeof product.price === 'number' && current.currency === product.currency ? Math.round(product.price - current.price) : null;
  const priceText = diff === null ? null : diff === 0 ? t('assistant.design.priceSame')
    : `${diff > 0 ? '+' : '−'}${Math.abs(diff).toLocaleString(locale)} ${product.currency === 'TRY' ? 'TL' : product.currency}`;
  const sizeRow = nextDims && currentDims ? (sameSize(currentDims, nextDims) ? t('assistant.design.sameSize') : `${sizeText(currentDims, locale)} → ${sizeText(nextDims, locale)} cm`) : null;
  const fitText = !fit ? null : fit.kind === 'fits'
    ? [t('assistant.design.fitOk'), fit.widthDeltaCm !== 0 ? t(fit.widthDeltaCm > 0 ? 'assistant.design.fitWider' : 'assistant.design.fitNarrower', { cm: Math.abs(fit.widthDeltaCm) }) : null].filter(Boolean).join(' · ')
    : fit.kind === 'refused' ? t(fit.reason) : t(`assistant.design.fit_${fit.kind}`);

  const onApply = () => {
    if (outcome?.status === 'applying') return;
    if (confirm()) useAiPanelStore.getState().setReplaceOutcome(key, { status: 'applying' });
  };
  const onUndo = () => {
    if (!undoable) return;
    useEditorStore.getState().undo();
    useAiPanelStore.getState().setReplaceOutcome(key, null);
  };

  return (
    <section className={cardShell} aria-label={label}>
      <div className="flex items-center gap-3">
        <span className={`${cardChip} bg-emerald-100 text-emerald-600`}><Repeat2 aria-hidden className="size-4" /></span>
        <p className="font-semibold text-ink-950">{t('assistant.design.replaceTitle')}</p>
      </div>
      <div className="mt-3 overflow-hidden rounded-xl border border-ink-200 bg-white">
        <div className="flex items-start gap-3 px-3 py-2.5">
          <span className="mt-0.5 w-12 shrink-0 text-[11px] font-semibold uppercase tracking-wide text-ink-600">{t('assistant.design.replaceCurrent')}</span>
          <span className="line-clamp-2 min-w-0 text-sm text-ink-700" title={placement.itemName}>{placement.itemName ?? t('assistant.design.item')}</span>
        </div>
        <div className="relative border-t border-ink-100">
          <span aria-hidden className="absolute -top-3 left-1/2 flex size-6 -translate-x-1/2 items-center justify-center rounded-full border border-ink-200 bg-white text-ink-600"><ArrowDown className="size-3.5" /></span>
        </div>
        <div className="flex items-start gap-3 bg-emerald-100/40 px-3 py-2.5">
          <span className="mt-0.5 w-12 shrink-0 text-[11px] font-semibold uppercase tracking-wide text-emerald-600">{t('assistant.design.replaceNew')}</span>
          {safeImage(product.image) && <img alt="" src={product.image} loading="lazy" className="size-10 shrink-0 rounded-lg bg-ink-100 object-cover" />}
          <span className="line-clamp-2 min-w-0 text-sm font-medium text-ink-950" title={product.name}>{product.name}</span>
        </div>
        {!applied && (priceText || sizeRow || fitText) && <div className="space-y-0.5 border-t border-ink-100 py-1.5 text-ink-800">
          {priceText && <p data-testid="replace-price" className={row}><span className={rowLabel}>{t('assistant.design.replacePrice')}</span><span className={`min-w-0 font-medium tabular-nums ${diff !== null && diff < 0 ? 'text-emerald-700' : ''}`}>{priceText}</span></p>}
          {sizeRow && <p data-testid="replace-size" className={row}><span className={rowLabel}>{t('assistant.design.replaceSize')}</span><span className="min-w-0 tabular-nums">{sizeRow}</span></p>}
          {fitText && fit && <p data-testid="replace-fit" className={row}><span className={rowLabel}>{t('assistant.design.replaceFit')}</span>
            <span className={`flex min-w-0 items-start gap-1 font-medium ${fit.kind === 'fits' ? 'text-emerald-700' : 'text-warning-700'}`}>
              {fit.kind === 'fits' ? <Check aria-hidden className="mt-0.5 size-3.5 shrink-0" /> : <AlertCircle aria-hidden className="mt-0.5 size-3.5 shrink-0" />}{fitText}</span></p>}
        </div>}
      </div>
      {applied ? <div className="mt-3" data-testid="replace-result">
        <div role="status" className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 font-semibold text-emerald-700"><Check aria-hidden className="size-4" />{t('assistant.design.replaceDone')}</span>
          <button type="button" disabled={!undoable} className={`${ctaSecondary} disabled:cursor-not-allowed disabled:opacity-50`} onClick={onUndo}>{t('assistant.design.replaceUndo')}</button>
        </div>
        {!undoable && <p data-testid="replace-undo-reason" className="mt-2 text-xs text-ink-700">{t(inEditor ? 'assistant.design.undoStale' : 'assistant.design.undoInEditor')}</p>}
      </div> : <>
        {outcome?.status === 'failed' && <p role="alert" data-testid="replace-failed" className="mt-3 text-xs text-warning-700">{t(outcome.reason)}</p>}
        <p className="my-3 text-xs text-ink-700">{t('assistant.design.replaceHint')}</p>
        <button type="button" aria-label={label} disabled={outcome?.status === 'applying'} className={`${ctaPrimary} w-full disabled:cursor-wait disabled:opacity-60 sm:w-auto`} onClick={onApply}>{t(outcome?.status === 'applying' ? 'assistant.design.replacing' : 'assistant.design.replaceCta')}</button>
      </>}
    </section>
  );
}
