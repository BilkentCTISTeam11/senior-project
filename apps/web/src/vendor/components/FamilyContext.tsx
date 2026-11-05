import { useTranslation } from 'react-i18next';
import { Card } from '../../components/ui/Card';
import { type VendorFamilyContext } from '../products.api';

/** "Aile: Gri (4 seçenek)": the one-line form used in the product list. */
export function familyLineText(t: (key: string, options?: Record<string, unknown>) => string, family: VendorFamilyContext): string {
  return t('vendor.family.line', { label: family.label, count: family.memberCount });
}

/**
 * CV2-05v-3c: read-only family context on the vendor's product page. The options of a family (labels, swatch colours, order and
 * default) are managed by the Renoda team; a vendor sees where the listing sits and why it cannot become a bundle.
 */
export function VendorFamilyCard({ family, bundleNoteId }: { family: VendorFamilyContext; bundleNoteId?: string }) {
  const { t } = useTranslation();
  return (
    <Card className="mb-5 p-4" data-testid="vendor-family-card" role="region" aria-labelledby="vendor-family-title">
      <h2 id="vendor-family-title" className="text-[13px] font-semibold text-emerald-600">
        {t('vendor.family.title')}
      </h2>
      <p className="mt-1 text-sm font-semibold text-ink-950" data-testid="vendor-family-line">
        {familyLineText(t, family)}
      </p>
      <p className="mt-1 text-sm text-ink-700">{t('vendor.family.hint')}</p>
      <p id={bundleNoteId} className="mt-1 text-sm text-ink-700">
        {t('vendor.family.noBundle')}
      </p>
    </Card>
  );
}
