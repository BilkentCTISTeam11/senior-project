import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { formatPrice } from '../catalog/catalog.api';
import { cn } from '../lib/cn';
import { FLOAT_SHADOW } from './chrome/Fab';
import { TOTAL_STEP_TRY, displayTry, familyBand, inFamily, spokenNumber, type EstimateFamily } from './kitchenPrice';
import { useEditorStore } from './editor.store';
import { useCostSummary } from './sheets/CostSheet';

/**
 * CV3-05a5d: the indicative kitchen estimate ("+ Mutfak ~₺62.000–72.000 tahmini", "KDV dahil") beside the vendor running
 * total, never added to it (spec §5.3). It appears only when the scene has kitchen modules. It reads the cost summary,
 * whose scene and run lines are frozen during a run drag, so a drag evaluates and renders nothing here.
 *
 * CV3-09j: the same chip for the storage family ("+ Dolap ~₺X–Y tahmini", `family="storage"`), from the storage band of the
 * estimate and its own texts (`editor.storage.estimate.*`, the kitchen's for what they share). In a scene with both, each chip shows
 * its own family's band; neither is added to the vendor total.
 */
/** The family's estimate band in whole lira steps (null while the scene has no module of it): what the chip and the storage editor's footer show. */
export function useFamilyRange(family: EstimateFamily): { low: number; high: number } | null {
  const cost = useCostSummary();
  return useMemo(() => {
    const e = cost?.estimate;
    if (!e || !e.lines.some((l) => l.kind === 'module' && inFamily(l, family))) return null;
    const band = familyBand(e, family);
    return { low: displayTry(band.low, TOTAL_STEP_TRY), high: displayTry(band.high, TOTAL_STEP_TRY) };
  }, [cost, family]);
}

export function KitchenEstimateChip({ family = 'kitchen' }: { family?: EstimateFamily } = {}) {
  const { t, i18n } = useTranslation();
  const openSheet = useEditorStore((s) => s.openSheet);
  const range = useFamilyRange(family);
  // The wardrobe editor's footer shows the same band; on a phone the sheet would cover half of the chip, so the storage chip steps aside while it is open.
  const editorOpen = useEditorStore((s) => s.sheet === 'kitchen' && !!s.storageTool?.runId);
  if (!range || (family === 'storage' && editorOpen)) return null;
  const text = (name: string, options?: Record<string, string>) =>
    family === 'storage' ? t([`editor.storage.estimate.${name}`, `editor.kitchen.estimate.${name}`], options) : t(`editor.kitchen.estimate.${name}`, options);
  return (
    <button
      type="button"
      onClick={() => openSheet('cost')}
      data-testid={family === 'storage' ? 'running-total-storage' : 'running-total-kitchen'}
      title={family === 'storage' ? t('editor.storage.estimate.label') : undefined}
      aria-label={text('chipSr', {
        low: spokenNumber(i18n.language, range.low),
        high: spokenNumber(i18n.language, range.high),
      })}
      className={cn(
        'pointer-events-auto flex min-h-11 flex-wrap items-center gap-x-1.5 rounded-full bg-ink-50 px-3.5 py-1 text-xs font-semibold',
        FLOAT_SHADOW,
      )}
    >
      <span aria-hidden="true">
        {text('chip', {
          low: formatPrice(range.low),
          high: new Intl.NumberFormat('tr-TR').format(range.high),
        })}
      </span>
      <span aria-hidden="true" className="font-normal text-ink-700">
        {t('editor.kitchen.estimate.vat')}
      </span>
    </button>
  );
}
