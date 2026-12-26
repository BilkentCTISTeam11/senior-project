import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { formatPrice } from '../catalog/catalog.api';
import { cn } from '../lib/cn';
import { useMediaQuery } from '../lib/useMediaQuery';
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

/**
 * `placement="footer"` (09m4, storage only): the same estimate as a quiet line "Tahmini ₺63.200–94.900" for the wardrobe editor's sticky footer
 * (tap: the cost summary). The floating pill steps aside while that editor is open (it would sit under the sheet on a phone and repeat the footer).
 * Below 400 px the floating storage pill is shortened to "~₺63–95 bin" so it never reaches the buttons beside it.
 */
export function KitchenEstimateChip({ family = 'kitchen', placement = 'floating' }: { family?: EstimateFamily; placement?: 'floating' | 'footer' } = {}) {
  const { t, i18n } = useTranslation();
  const openSheet = useEditorStore((s) => s.openSheet);
  const range = useFamilyRange(family);
  const narrow = useMediaQuery('(max-width: 399px)');
  const editorOpen = useEditorStore((s) => s.sheet === 'kitchen' && !!s.storageTool?.runId);
  if (!range || (family === 'storage' && placement === 'floating' && editorOpen)) return null;
  const text = (name: string, options?: Record<string, string>) =>
    family === 'storage' ? t([`editor.storage.estimate.${name}`, `editor.kitchen.estimate.${name}`], options) : t(`editor.kitchen.estimate.${name}`, options);
  const high = new Intl.NumberFormat('tr-TR').format(range.high);
  const sr = text('chipSr', { low: spokenNumber(i18n.language, range.low), high: spokenNumber(i18n.language, range.high) });
  if (placement === 'footer') {
    return (
      <button
        type="button"
        onClick={() => openSheet('cost')}
        data-testid="storage-estimate-line"
        title={t('editor.storage.estimate.label')}
        aria-label={sr}
        className="min-h-11 min-w-0 flex-1 whitespace-pre-line rounded-lg px-1 text-left text-xs leading-tight text-ink-700 transition-[transform,background-color] active:scale-95 active:bg-ink-200 motion-reduce:active:scale-100"
      >
        <span aria-hidden="true">{t('editor.storage.editor.estimateLine', { low: formatPrice(range.low), high })}</span>
      </button>
    );
  }
  const short = family === 'storage' && narrow;
  return (
    <button
      type="button"
      onClick={() => openSheet('cost')}
      data-testid={family === 'storage' ? 'running-total-storage' : 'running-total-kitchen'}
      title={family === 'storage' ? t('editor.storage.estimate.label') : undefined}
      aria-label={sr}
      className={cn(
        'pointer-events-auto flex min-h-11 flex-wrap items-center gap-x-1.5 rounded-full bg-ink-50 px-3.5 py-1 text-xs font-semibold md:h-12 md:shrink-0 md:flex-col md:flex-nowrap md:items-start md:justify-center md:whitespace-nowrap md:leading-tight',
        // 09m4: below md the pill sits under the total, where the tool rail starts at the right edge; the storage pill keeps left of it.
        family === 'storage' && 'max-md:mr-14',
        FLOAT_SHADOW,
      )}
    >
      <span aria-hidden="true">
        {short
          ? t('editor.storage.estimate.chipShort', { low: Math.round(range.low / 1000), high: Math.round(range.high / 1000) })
          : text('chip', { low: formatPrice(range.low), high })}
      </span>
      {!short && (
        <span aria-hidden="true" className="font-normal text-ink-700 md:text-[11px]">
          {t('editor.kitchen.estimate.vat')}
        </span>
      )}
    </button>
  );
}
