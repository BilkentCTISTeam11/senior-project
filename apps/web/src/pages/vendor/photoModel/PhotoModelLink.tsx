import { Link } from 'react-router';
import { cn } from '../../../lib/cn';
import { usePhotoModel } from '../../../vendor/photoModel.api';
import { usePhotoModelText } from './photoModelText';

/**
 * The way to a product's "model from photos" page, shown only where the server lets this vendor use it (owner): the
 * run's read is asked once, without polling, and the link appears when it answers. A 403 PHOTO_MODEL_NOT_OPEN, a 503,
 * any other failure, and the time before the answer show nothing: a vendor outside the first opening never sees the
 * feature's name.
 */
export function PhotoModelLink({ productId, className }: { productId: string | undefined; className?: string }) {
  const text = usePhotoModelText();
  const model = usePhotoModel(productId, { watch: false });
  const label = text('link');
  if (!productId || !model.data || model.isError || !label) return null;
  return (
    <Link to={`/vendor/products/${productId}/photo-model`} data-testid="photo-model-link" className={cn('inline-flex min-h-11 items-center rounded-[9px] border border-ink-200 bg-white px-4 text-[13px] font-semibold text-ink-950 hover:bg-ink-100', className)}>
      {label}
    </Link>
  );
}
