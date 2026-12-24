import { Trans, useTranslation } from 'react-i18next';
import { offerPriceFormat, type ProductCard } from '../../catalog/catalog.api';
import { cn } from '../../lib/cn';

/**
 * OC-43: under the price of a set, what its pieces cost bought singly (struck through, owner 2026-12-24) and what the set saves, both
 * from the API's `setOffer` and never worked out here. The amount is today's sum of the pieces, not a former price, so its label is
 * part of the sentence and is not struck; the strike is only a style, so a screen reader hears "Parçalar tek tek: ₺113.640".
 */
export function SetSaving({ product, className }: { product: Pick<ProductCard, 'price' | 'currency' | 'setOffer'>; className?: string }) {
  const { t } = useTranslation();
  const offer = product.setOffer;
  if (!offer) return null;
  const format = offerPriceFormat(product);
  const amount = format(offer.saving);
  return (
    <div data-testid="set-offer" className={cn('mt-0.5 text-xs', className)}>
      <p className="font-normal text-ink-500">
        <Trans
          i18nKey="catalog.set.partsTotal"
          values={{ amount: format(offer.partsTotal) }}
          components={{ struck: <span className="line-through" /> }}
        />
      </p>
      <p className="font-semibold text-emerald-700">
        {offer.savingPercent === null
          ? t('catalog.set.savingNoPercent', { amount })
          : t('catalog.set.saving', { amount, percent: offer.savingPercent })}
      </p>
    </div>
  );
}
