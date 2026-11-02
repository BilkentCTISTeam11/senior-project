import { X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isTouchFirst } from '../../lib/device';
import type { ViewerTierUrls } from './modelTier';
import {
  ProductViewerCanvas,
  ViewerBoundary,
  type ModelTier,
  type PreviewProduct,
} from './ProductViewerCanvas';

interface Props {
  product: PreviewProduct;
  urls: ViewerTierUrls;
  alt: string;
  onClose: () => void;
}

const noop = () => {};
/** The modal fits with more air around the model (the hint pill sits below it) than /embed's 1.3. */
const MODAL_MARGIN = 1.6;

/**
 * Full-screen GLB preview for the product page's "3D model available" badge (FR-CAT-03 / FR-AST-05). CV2-15: opens on
 * the 1024 derivative and upgrades to the primary on close-up (desktop) or the HD button; lit by local lights and an
 * in-process RoomEnvironment instead of drei `Stage`'s remote HDR.
 */
export function ModelViewer({ product, urls, alt, onClose }: Props) {
  const { t } = useTranslation();
  const [tier, setTier] = useState<ModelTier>('low');
  const [failed, setFailed] = useState(false);
  const onError = useCallback(() => setFailed(true), []);
  const closeRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useCallback(() => closeRef.current?.focus(), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const initial = urls.initial;
  const dims = [product.width, product.depth, product.height];
  const validDims = dims.every((n) => Number.isFinite(n) && n > 0);
  const extent = validDims ? Math.max(...dims) : 1;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={alt}
      data-testid="product-model-viewer"
      data-model-tier={tier}
      className="fixed inset-0 z-50 flex flex-col bg-ink-950 text-ink-50"
    >
      <div className="relative min-h-0 flex-1">
        {failed || !initial || !validDims ? (
          <p role="alert" className="flex h-full items-center justify-center p-6 text-sm">
            {t('productPreview.error')}
          </p>
        ) : (
          <ViewerBoundary key={initial} onError={onError}>
            <ProductViewerCanvas
              product={product}
              urls={{ initial, upgrade: urls.upgrade }}
              autoUpgrade={!isTouchFirst()}
              environment="room"
              onReady={noop}
              onError={onError}
              onTierChange={setTier}
              // Closer inspection than /embed (0.7 × extent): the close-up is what the 2048 model is for.
              minDistance={Math.max(extent * 0.25, 0.1)}
              margin={MODAL_MARGIN}
              restoreFocus={restoreFocus}
            />
          </ViewerBoundary>
        )}
        <button
          type="button"
          ref={closeRef}
          onClick={onClose}
          aria-label={t('common.close')}
          className="absolute right-4 top-4 flex size-11 items-center justify-center rounded-full bg-ink-900/80 hover:bg-ink-700"
        >
          <X className="size-5" />
        </button>
        <p className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-ink-900/80 px-3 py-1.5 text-xs">
          {t('catalog.modelViewerHint')}
        </p>
      </div>
    </div>
  );
}
