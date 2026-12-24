import { useTranslation } from 'react-i18next';
import { formatPrice, type SetOffer } from '../../catalog/catalog.api';
import { cn } from '../../lib/cn';

/**
 * OC-43: the saving of a set, from the API's `setOffer` (never worked out here). The parts total is today's sum of the pieces, not
 * a former price, so it is a plain sentence and is not struck through.
 */
export function SetSavingBadge({ offer, currency, className }: { offer: SetOffer | null | undefined; currency: string; className?: string }) {
  const { t } = useTranslation();
  if (!offer) return null;
  return (
    <p data-testid="set-saving" className={cn('text-xs font-semibold text-emerald-700', className)}>
      {t('catalog.set.savingShort', { amount: formatPrice(offer.saving, currency) })}
    </p>
  );
}

export function SetSavingLines({ offer, currency }: { offer: SetOffer | null | undefined; currency: string }) {
  const { t } = useTranslation();
  if (!offer) return null;
  const amount = formatPrice(offer.saving, currency);
  return (
    <div data-testid="set-offer" className="mt-1 text-sm">
      <p className="text-ink-600">{t('catalog.set.partsTotal', { amount: formatPrice(offer.partsTotal, currency) })}</p>
      <p className="font-semibold text-emerald-700">
        {offer.savingPercent === null
          ? t('catalog.set.savingNoPercent', { amount })
          : t('catalog.set.saving', { amount, percent: offer.savingPercent })}
      </p>
    </div>
  );
}
