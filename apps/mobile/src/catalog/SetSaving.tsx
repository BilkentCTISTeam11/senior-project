import type { ProductCard } from '@keyif/api-client';
import type { TFunction } from 'i18next';
import { Trans, useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { colors, typography } from '../theme';
import { offerPriceFormat } from './catalog';

type OfferProduct = Pick<ProductCard, 'price' | 'currency'> & Partial<Pick<ProductCard, 'setOffer'>>;

function savingText(product: OfferProduct, locale: string, t: TFunction): string {
  const offer = product.setOffer!;
  const amount = offerPriceFormat(product, locale)(offer.saving);
  return offer.savingPercent === null ? t('catalog.set.savingNoPercent', { amount }) : t('catalog.set.saving', { amount, percent: offer.savingPercent });
}

/** The two sentences for a card whose own label replaces its content for a screen reader; empty without a saving. */
export function setSavingLabel(product: OfferProduct, locale: string, t: TFunction): string {
  if (!product.setOffer) return '';
  const partsTotal = t('catalog.set.partsTotal', { amount: offerPriceFormat(product, locale)(product.setOffer.partsTotal) }).replace(/<\/?struck>/g, '');
  return `, ${partsTotal}, ${savingText(product, locale, t)}`;
}

/**
 * OC-43: under the price of a set, what its pieces cost bought singly (struck through) and what the set saves, both from the API's
 * `setOffer` and never worked out here. It is today's sum of the pieces, not a former price, so its label is not struck. Mirrors
 * `apps/web/src/components/catalog/SetSaving.tsx`.
 */
export function SetSaving({ product }: { product: OfferProduct }) {
  const { t, i18n } = useTranslation();
  if (!product.setOffer) return null;
  return <View testID="set-offer" style={{ marginTop: 2, gap: 2 }}>
    <Text testID="set-parts-total" style={{ color: colors.ink[500], fontSize: typography.sizes[12] }}>
      <Trans i18nKey="catalog.set.partsTotal" values={{ amount: offerPriceFormat(product, i18n.language)(product.setOffer.partsTotal) }} components={{ struck: <Text testID="set-struck" style={{ textDecorationLine: 'line-through' }} /> }} />
    </Text>
    <Text testID="set-saving" style={{ color: colors.emerald[700], fontSize: typography.sizes[12], fontWeight: typography.weights.semibold }}>{savingText(product, i18n.language, t)}</Text>
  </View>;
}
