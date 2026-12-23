import { useTranslation } from 'react-i18next';
import { cn } from '../lib/cn';
import type { SampleItem, SamplePart } from './sampleRequests.api';

/** "Keten kumaş · Gri, Meşe parke" */
export const sampleNames = (items: Pick<SampleItem, 'productName' | 'variantName'>[]) =>
  items
    .map((i) => (i.variantName ? `${i.productName} · ${i.variantName}` : i.productName))
    .join(', ');

/** Where a seller's part of the request stands, for the designer (project page and conversation). */
export function SampleStatePill({
  part,
}: {
  part: Pick<SamplePart, 'outcome'> & { vendorAvailable?: boolean };
}) {
  const { t } = useTranslation();
  const unavailable = part.outcome === null && part.vendorAvailable === false;
  return (
    <span
      className={cn(
        'rounded-full px-2 py-0.5 text-xs font-semibold',
        part.outcome === 'SENT'
          ? 'bg-emerald-100 text-emerald-700'
          : unavailable
            ? 'bg-copper-100 text-copper-600'
            : 'bg-ink-100 text-ink-700',
      )}
      data-testid="sample-state"
    >
      {unavailable
        ? t('projects.samples.vendorUnavailable')
        : t(`projects.samples.state.${part.outcome ?? 'OPEN'}`)}
    </span>
  );
}
