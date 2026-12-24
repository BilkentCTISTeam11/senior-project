import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/cn';

/**
 * S5 "Gösterim ürünü · satışta değil": a display product (Renoda Açık Katalog / ABO data, CC BY 4.0) is shown in designs
 * but never sold, quoted or inquired about. Replaces the "Tahmini" badge (whose hint says "ask the vendor for a quote");
 * the tooltip/screen-reader text says why.
 */
export function DisplayOnlyBadge({ className }: { className?: string }) {
  const { t } = useTranslation();
  return (
    <span
      data-testid="display-only"
      title={t('catalog.displayOnlyHint')}
      className={cn(
        'ml-1.5 inline-flex items-center rounded bg-ink-100 px-1.5 py-px align-middle text-[11px] font-medium text-ink-700',
        className,
      )}
    >
      {t('catalog.displayOnly')}
      <span className="sr-only"> — {t('catalog.displayOnlyHint')}</span>
    </span>
  );
}
