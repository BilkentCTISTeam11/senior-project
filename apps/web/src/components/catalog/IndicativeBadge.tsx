import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/cn';

/**
 * CV2-16b1a "Tahmini": the price of an importer-bound vendor is an estimate (the vendor confirms it on a quote request).
 * Rendered next to the price; the tooltip/screen-reader text says why.
 */
export function IndicativeBadge({ className }: { className?: string }) {
  const { t } = useTranslation();
  return (
    <span
      data-testid="price-indicative"
      title={t('catalog.indicativeHint')}
      className={cn(
        'ml-1.5 inline-flex items-center rounded bg-warning-600/10 px-1.5 py-px align-middle text-[11px] font-medium text-warning-700',
        className,
      )}
    >
      {t('catalog.indicative')}
      <span className="sr-only"> — {t('catalog.indicativeHint')}</span>
    </span>
  );
}
