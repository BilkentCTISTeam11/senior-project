import { useTranslation } from 'react-i18next';
import { formatTry, type Checkout } from './buyer-commerce';

export type ClaimRefundReceipt = NonNullable<Checkout['orders'][number]['verifiedClaimRefund']>;

export function VerifiedClaimRefund({ receipt }: { receipt?: ClaimRefundReceipt | null }) {
  const { t, i18n } = useTranslation();
  if (!receipt) return null;
  return <section className="space-y-1" aria-label={t('commerce.claim.refundOutcome.title')}>
    <p className="text-sm font-semibold">{t(`commerce.claim.refundOutcome.${receipt.kind}`, {
      amount: formatTry(BigInt(receipt.amountMinor), i18n.language),
    })}</p>
    <p className="text-sm">{t(`commerce.claim.refundOutcome.disposition.${receipt.disposition}`)}</p>
    <time className="text-sm" dateTime={receipt.verifiedAt}>{new Date(receipt.verifiedAt).toLocaleString(i18n.language)}</time>
  </section>;
}
