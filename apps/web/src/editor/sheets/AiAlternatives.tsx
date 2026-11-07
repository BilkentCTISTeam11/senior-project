import { Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { formatPrice } from '../../catalog/catalog.api';
import { cn } from '../../lib/cn';
import { useAiStore } from '../ai/ai.store';
import { type ReviewRow } from '../ai/aiReview';
import { useEditorStore } from '../editor.store';

/** The "Başka öner" cards of one row: code-only alternatives, trial-swapped on the client. */
export function AiAlternatives({ row }: { row: ReviewRow }) {
  const { t } = useTranslation();
  const state = useAiStore((s) => s.alts[row.id]);
  const load = useAiStore((s) => s.loadAlternatives);
  const choose = useAiStore((s) => s.chooseAlternative);
  const products = useEditorStore((s) => s.products);
  if (!state) return null;
  return (
    <div className="mt-2 space-y-2 rounded-xl bg-ink-100 p-2" data-testid={`ai-alts-${row.id}`}>
      {state.status === 'error' && (
        <p className="text-sm text-ink-700">
          {state.noTarget ? t('editor.ai.alternatives.noTarget') : t('editor.ai.alternatives.error')}
        </p>
      )}
      {state.cards.map((card) => {
        const product = products[card.productId];
        return (
          <button
            key={card.productId}
            type="button"
            disabled={!card.fits}
            onClick={() => choose(row.id, card.productId)}
            data-testid={`ai-alt-${card.productId}`}
            className={cn(
              'flex min-h-14 w-full items-center gap-3 rounded-lg bg-white p-2 text-left',
              !card.fits && 'opacity-60',
            )}
          >
            <span className="size-10 shrink-0 overflow-hidden rounded-md bg-ink-100">
              {product?.thumbnailUrl && <img src={product.thumbnailUrl} alt="" className="size-full object-cover" />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-ink-950">{product?.name ?? card.productId}</span>
              <span className="block text-xs text-ink-500">
                {formatPrice(card.unitPrice, product?.currency)}
                {card.fits && card.deltaTry !== null && (
                  <span className={cn('ml-2', card.overBudget ? 'text-warning-600' : 'text-ink-700')}>
                    {card.overBudget
                      ? t('editor.ai.alternatives.overBudget', { amount: formatPrice(Math.abs(card.deltaTry)) })
                      : t('editor.ai.alternatives.delta', { amount: `${card.deltaTry >= 0 ? '+' : '-'}${formatPrice(Math.abs(card.deltaTry))}` })}
                  </span>
                )}
              </span>
              {!card.fits && <span className="block text-xs text-danger-600">{t('editor.ai.alternatives.noFit')}</span>}
            </span>
          </button>
        );
      })}
      {state.status === 'loading' && <Loader2 className="mx-auto size-4 animate-spin text-ink-500" aria-label={t('common.loading')} />}
      {state.status === 'ready' && state.cards.length === 0 && (
        <p className="text-sm text-ink-700">{t('editor.ai.alternatives.none')}</p>
      )}
      {state.status !== 'loading' && state.more && (
        <button type="button" className="min-h-11 px-2 text-sm font-medium text-emerald-600" onClick={() => void load(row.id, true)}>
          {t('editor.ai.alternatives.more')}
        </button>
      )}
    </div>
  );
}
