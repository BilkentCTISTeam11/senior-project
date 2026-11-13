import { useEffect } from 'react';
import { Check, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useEditorStore } from '../editor/editor.store';
import { removeKey, useAiPanelStore } from '../editor/ai-panel/ai-panel.store';
import { cardChip, cardShell, ctaPrimary, ctaSecondary, safeImage } from './styles';
import type { Placement, RemoveItemCard } from './chat.api';

type RemovePlacement = Extract<Placement, { kind: 'remove' }>;

const money = (amount: number, currency: string | undefined, locale: string) => `${Math.round(amount).toLocaleString(locale)} ${!currency || currency === 'TRY' ? 'TL' : currency}`;

function ItemRow({ item, currency, locale }: { item: RemoveItemCard; currency?: string; locale: string }) {
  return (
    <li className="flex items-center gap-3 px-3 py-2">
      {safeImage(item.image) ? <img alt="" src={item.image} loading="lazy" className="size-10 shrink-0 rounded-lg bg-ink-100 object-cover" /> : <span aria-hidden className="size-10 shrink-0 rounded-lg bg-ink-100" />}
      <span className="line-clamp-2 min-w-0 flex-1 text-sm font-medium text-ink-950" title={item.name}>{item.name}</span>
      {typeof item.price === 'number' && <span className="shrink-0 text-xs tabular-nums text-ink-700">{money(item.price, currency, locale)}</span>}
    </li>
  );
}

/**
 * Remove card. The click removes the items through the editor's own delete (what rests on them goes along, one undo step) and the card
 * turns into its result with an Undo for exactly that edit; the AI panel view never changes.
 */
export function RemoveCard({ placement, label, confirm }: { placement: RemovePlacement; label: string; confirm: () => boolean }) {
  const { t, i18n } = useTranslation();
  const { designId, items, alsoRemoved, saving, currency } = placement;
  const key = removeKey(designId, items.map((item) => item.itemId));
  const outcome = useAiPanelStore((state) => state.replaceOutcomes[key]);
  const applied = outcome?.status === 'applied' ? outcome : null;
  // The edit is the editor's latest history step and the scene is still exactly what it left; any later edit disables Undo.
  const undoable = useEditorStore((state) => Boolean(applied) && state.designId === designId && state.scene === applied!.after && state.past[state.past.length - 1] === applied!.before);
  const inEditor = useEditorStore((state) => state.designId === designId && Boolean(state.scene));
  const revertedElsewhere = useEditorStore((state) => Boolean(applied?.before) && state.designId === designId && state.scene === applied!.before);
  useEffect(() => { if (revertedElsewhere) useAiPanelStore.getState().setReplaceOutcome(key, null); }, [revertedElsewhere, key]);

  const locale = i18n.language;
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
        <span className={`${cardChip} bg-emerald-100 text-emerald-600`}><Trash2 aria-hidden className="size-4" /></span>
        <p className="font-semibold text-ink-950">{t('assistant.design.removeTitle')}</p>
      </div>
      <div className="mt-3 overflow-hidden rounded-xl border border-ink-200 bg-white">
        <ul data-testid="remove-items" className="divide-y divide-ink-100">{items.map((item) => <ItemRow key={item.itemId} item={item} currency={currency} locale={locale} />)}</ul>
        {alsoRemoved && alsoRemoved.length > 0 && <div data-testid="remove-also" className="border-t border-ink-100 bg-ink-50">
          <p className="px-3 pt-2 text-[11px] font-semibold uppercase tracking-wide text-ink-600">{t('assistant.design.removeAlso')}</p>
          <ul className="divide-y divide-ink-100">{alsoRemoved.map((item) => <ItemRow key={item.itemId} item={item} currency={currency} locale={locale} />)}</ul>
        </div>}
        {typeof saving === 'number' && saving > 0 && <p data-testid="remove-saving" className="flex items-center justify-between gap-3 border-t border-ink-100 px-3 py-2 text-xs">
          <span className="font-semibold uppercase tracking-wide text-ink-600 text-[11px]">{t('assistant.design.removeSaving')}</span>
          <span className="font-medium tabular-nums text-emerald-700">{`−${money(saving, currency, locale)}`}</span>
        </p>}
      </div>
      {applied ? <div className="mt-3" data-testid="remove-result">
        <div role="status" className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 font-semibold text-emerald-700"><Check aria-hidden className="size-4" />{t('assistant.design.removeDone')}</span>
          <button type="button" disabled={!undoable} className={`${ctaSecondary} disabled:cursor-not-allowed disabled:opacity-50`} onClick={onUndo}>{t('assistant.design.replaceUndo')}</button>
        </div>
        {!undoable && <p data-testid="remove-undo-reason" className="mt-2 text-xs text-ink-700">{t(inEditor ? 'assistant.design.undoStale' : 'assistant.design.undoInEditor')}</p>}
      </div> : <>
        {outcome?.status === 'failed' && <p role="alert" data-testid="remove-failed" className="mt-3 text-xs text-warning-700">{t(outcome.reason)}</p>}
        <p className="my-3 text-xs text-ink-700">{t('assistant.design.removeHint')}</p>
        <button type="button" aria-label={label} disabled={outcome?.status === 'applying'} className={`${ctaPrimary} w-full disabled:cursor-wait disabled:opacity-60 sm:w-auto`} onClick={onApply}>{t(outcome?.status === 'applying' ? 'assistant.design.removing' : 'assistant.design.removeCta')}</button>
      </>}
    </section>
  );
}
