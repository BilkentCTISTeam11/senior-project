import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatPrice } from '../../catalog/catalog.api';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { useAiStore } from '../ai/ai.store';
import { useEditorStore } from '../editor.store';
import { OpeningResizeCards } from './AiOpeningResize';
import { useAiAllowance } from './AiUpsell';

/**
 * After "Uygula": the summary, "Geri al" (while the apply is still the last step; an approved opening change makes it go, AI-07
 * E6f), the nearest-size opening suggestions and the PICK_ONLY leftovers.
 */
export function AiApplied({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const applied = useAiStore((s) => s.applied);
  const resizes = useAiStore((s) => s.proposal?.openingResizes);
  const placePicked = useAiStore((s) => s.placePicked);
  const backToForm = useAiStore((s) => s.backToForm);
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const undo = useEditorStore((s) => s.undo);
  const addItem = useEditorStore((s) => s.addItem);
  const allowance = useAiAllowance();
  const [added, setAdded] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  if (!applied) return null;
  const canUndo = scene === applied.scene;
  const picked = applied.picked.filter((row) => row.productId && products[row.productId]);
  return (
    <div className="space-y-4" data-testid="ai-applied">
      <p className="text-[15px] font-medium text-ink-950">
        {t('editor.ai.applied', { items: applied.itemCount, finishes: applied.finishCount })}
      </p>
      {applied.suggestionCount > 0 && (
        <p className="text-sm text-ink-700" data-testid="ai-applied-suggestions">
          {t('editor.ai.suggestions.applied', { count: applied.suggestionCount })}
        </p>
      )}
      {canUndo && (
        <Button type="button" variant="secondary" className="min-h-11" onClick={undo} data-testid="ai-undo">
          {t('editor.ai.undo')}
        </Button>
      )}
      {resizes && resizes.length > 0 && <OpeningResizeCards resizes={resizes} />}
      {picked.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold text-ink-950">{t('editor.ai.groups.picked')}</h3>
          <ul className="space-y-1.5">
            {picked.map((row) => {
              const product = products[row.productId!]!;
              return (
                <li key={row.id} className="flex items-center gap-3 rounded-xl bg-white p-2.5 text-sm ring-1 ring-ink-200">
                  <span className="min-w-0 flex-1 truncate">{product.name}</span>
                  <span className="text-xs text-ink-500">{formatPrice(product.price, product.currency)}</span>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    className="min-h-11"
                    disabled={added.has(row.id)}
                    data-testid={`ai-add-${row.id}`}
                    onClick={() => {
                      // The AI did not place it, so the item is the user's own (origin MANUAL).
                      const result = addItem(product);
                      if (result && typeof result === 'object' && result.ok) setAdded(new Set([...added, row.id]));
                    }}
                  >
                    {t('editor.ai.add')}
                  </Button>
                </li>
              );
            })}
          </ul>
          {confirming ? (
            <Alert tone="warning">
              <p>{t('editor.ai.confirm.placeAll')}</p>
              {allowance.roomDesignCost !== null && <p>{t('editor.ai.costLine', { n: allowance.roomDesignCost, mode: t('plans.mode.auto') })}</p>}
              <div className="mt-2 flex gap-2">
                <Button type="button" size="sm" className="min-h-11" onClick={placePicked} data-testid="ai-place-all-confirm">
                  {t('editor.ai.placeAll')}
                </Button>
                <Button type="button" size="sm" variant="secondary" className="min-h-11" onClick={() => setConfirming(false)}>
                  {t('editor.ai.consent.no')}
                </Button>
              </div>
            </Alert>
          ) : (
            <Button type="button" className="min-h-11" onClick={() => setConfirming(true)} data-testid="ai-place-all">
              {t('editor.ai.placeAll')}
            </Button>
          )}
        </section>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" className="min-h-11" onClick={backToForm}>
          {t('editor.ai.newProposal')}
        </Button>
        <Button type="button" variant="ghost" className="min-h-11" onClick={onClose}>
          {t('common.close')}
        </Button>
      </div>
    </div>
  );
}
