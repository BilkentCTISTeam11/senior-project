import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { formatPrice } from '../catalog/catalog.api';
import { cn } from '../lib/cn';
import { FLOAT_SHADOW } from './chrome/Fab';
import { TOTAL_STEP_TRY, displayTry, spokenNumber } from './kitchenPrice';
import { useEditorStore } from './editor.store';
import { useCostSummary } from './sheets/CostSheet';

/**
 * CV3-05a5d: the indicative kitchen estimate ("+ Mutfak ~₺62.000–72.000 tahmini", "KDV dahil") beside the vendor running
 * total, never added to it (spec §5.3). It appears only when the scene has kitchen modules. It reads the cost summary,
 * whose scene and run lines are frozen during a run drag, so a drag evaluates and renders nothing here.
 */
export function KitchenEstimateChip({ readOnly }: { readOnly: boolean }) {
  const { t, i18n } = useTranslation();
  const cost = useCostSummary();
  const openSheet = useEditorStore((s) => s.openSheet);
  const range = useMemo(() => {
    const e = cost?.estimate;
    return e && e.lines.some((l) => l.kind === 'module') ? { low: displayTry(e.low, TOTAL_STEP_TRY), high: displayTry(e.high, TOTAL_STEP_TRY) } : null;
  }, [cost]);
  if (!range) return null;
  return (
    <button
      type="button"
      onClick={() => openSheet('cost')}
      data-testid="running-total-kitchen"
      aria-label={t('editor.kitchen.estimate.chipSr', { low: spokenNumber(i18n.language, range.low), high: spokenNumber(i18n.language, range.high) })}
      className={cn(
        'absolute right-3 z-10 flex min-h-11 flex-wrap items-center gap-x-1.5 rounded-full bg-ink-50 px-3.5 py-1 text-xs font-semibold md:right-8',
        readOnly ? 'top-32' : 'top-[3.75rem] md:top-[5.25rem]',
        FLOAT_SHADOW,
      )}
    >
      <span aria-hidden="true">{t('editor.kitchen.estimate.chip', { low: formatPrice(range.low), high: new Intl.NumberFormat('tr-TR').format(range.high) })}</span>
      <span aria-hidden="true" className="font-normal text-ink-700">{t('editor.kitchen.estimate.vat')}</span>
    </button>
  );
}
