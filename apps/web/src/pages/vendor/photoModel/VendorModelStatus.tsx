import { Link } from 'react-router';
import { cn } from '../../../lib/cn';
import { VENDOR_MODEL_JOURNEY_SENTENCES_RELEASED } from '../../../lib/unreadSentences';
import { roundMinutes, useVendorModelStatuses, type VendorModelState, type VendorModelStatus } from '../../../vendor/vendorModels.api';
import { usePhotoModelText } from './photoModelText';

const tone: Record<VendorModelState, string> = {
  WORKING: 'bg-warning-600/10 text-warning-600', PAUSED: 'bg-warning-600/10 text-warning-600', QUESTION: 'bg-copper-100 text-copper-600', READY: 'bg-copper-100 text-copper-600',
  IN_REVIEW: 'bg-ink-100 text-ink-700', APPROVED: 'bg-success-600/10 text-success-600', FAILED: 'bg-danger-600/10 text-danger-600', ENDED: 'bg-ink-100 text-ink-700',
};
/** Said on the product list: what is going on or waits for the vendor. An approved model is the 3D chip's own news. */
const ON_LIST: readonly VendorModelState[] = ['WORKING', 'PAUSED', 'QUESTION', 'READY', 'IN_REVIEW'];

/**
 * OC-37 §5: a product row's chip for its model from photos, beside the 3D chip and leading to the model. A failed model is said
 * only while the product has no 3D file (`hasAsset`): afterwards it is old news.
 */
export function VendorModelChip({ item, hasAsset }: { item: VendorModelStatus | undefined; hasAsset: boolean }) {
  const text = usePhotoModelText();
  if (!item || !(ON_LIST.includes(item.state) || (item.state === 'FAILED' && !hasAsset))) return null;
  const label = text(`journey.chip.${item.state}`);
  return label && (
    <Link to={`/vendor/products/${item.productId}/photo-model`} data-testid="vendor-model-chip" data-state={item.state}
      className={cn('inline-flex min-h-6 items-center rounded-full px-2 py-0.5 text-xs font-medium hover:underline', tone[item.state])}>
      {label}
    </Link>
  );
}

/** OC-37 §5: on the product's own pages: the state as a sentence, how long the round has run, and the way to the model. */
export function VendorModelLine({ productId, enabled = VENDOR_MODEL_JOURNEY_SENTENCES_RELEASED }: { productId: string | undefined; enabled?: boolean }) {
  const text = usePhotoModelText();
  const query = useVendorModelStatuses(productId ? [productId] : [], enabled);
  const item = productId ? query.data?.get(productId) : undefined;
  if (!enabled || !item) return null;
  const minutes = roundMinutes(item, query.dataUpdatedAt);
  const elapsed = minutes === null ? null : minutes < 60 ? text('journey.minutes', { n: Math.max(1, minutes) }) : text('journey.hours', { n: Math.floor(minutes / 60) });
  return (
    <p data-testid="vendor-model-line" data-state={item.state} className="flex flex-wrap items-center gap-x-3 rounded-[10px] border border-ink-200 bg-white px-4 py-2 text-sm text-ink-950">
      <span role="status">{[text(`journey.line.${item.state}`), elapsed].filter(Boolean).join(' ')}</span>
      <Link to={`/vendor/products/${item.productId}/photo-model`} className="inline-flex min-h-11 items-center font-semibold text-emerald-600 hover:underline">
        {text('journey.open')}
      </Link>
    </p>
  );
}
