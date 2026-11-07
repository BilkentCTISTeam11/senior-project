import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { viewerTierUrls } from '../components/catalog/modelTier';
import {
  ProductViewerCanvas,
  ViewerBoundary,
  type ModelTier,
  type PreviewProduct,
} from '../components/catalog/ProductViewerCanvas';
import { isEmbedded, postToHost } from '../embed/host';
import { isTouchFirst } from '../lib/device';

export { LoadingBox, type PreviewProduct } from '../components/catalog/ProductViewerCanvas';

export function ProductPreviewPage() {
  const { slug } = useParams();
  return <PreviewContent key={slug} slug={slug} />;
}

function PreviewContent({ slug }: { slug?: string }) {
  const { t, i18n } = useTranslation();
  useEffect(() => {
    const lng = new URLSearchParams(window.location.search).get('lng');
    if (lng === 'tr' || lng === 'en') void i18n.changeLanguage(lng);
  }, [i18n]);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [tier, setTier] = useState<ModelTier>('low');
  const product = useQuery({
    queryKey: ['product-preview', slug],
    queryFn: async ({ signal }): Promise<PreviewProduct> => {
      const response = await fetch(`/api/v1/products/${encodeURIComponent(slug ?? '')}`, {
        signal,
        credentials: 'omit',
      });
      if (!response.ok) throw new Error('Product unavailable');
      return response.json() as Promise<PreviewProduct>;
    },
    retry: false,
  });
  const onReady = useCallback(() => {
    setReady(true);
    if (isEmbedded()) postToHost({ type: 'ready' });
  }, []);
  const onError = useCallback(() => setLoadError(true), []);
  const p = product.data;
  // The app host (native WebView or ?host=app) gets the derivative only; any other browser can upgrade to 2048.
  const urls = viewerTierUrls(p?.asset, {
    embedded: new URLSearchParams(window.location.search).get('host') === 'app' || isEmbedded(),
  });
  const url = p ? urls.initial : null;
  const failed =
    loadError ||
    product.isError ||
    (!!p && (!url || [p.width, p.depth, p.height].some((n) => !Number.isFinite(n) || n <= 0)));
  useEffect(() => {
    if (failed && isEmbedded()) postToHost({ type: 'error', message: t('productPreview.error') });
  }, [failed, t]);

  return (
    <main
      data-testid="product-preview"
      data-state={failed ? 'error' : ready ? 'ready' : 'loading'}
      data-model-tier={tier}
      style={{
        position: 'fixed',
        inset: 0,
        background: '#f2f3ef',
        color: '#24362d',
        touchAction: 'none',
      }}
    >
      {failed ? (
        <div
          role="alert"
          data-testid="product-preview-error"
          style={{ height: '100%', display: 'grid', placeItems: 'center', padding: 24 }}
        >
          {t('productPreview.error')}
        </div>
      ) : (
        <>
          {p && url && (
            <ViewerBoundary key={`${slug}:${url}`} onError={onError}>
              <ProductViewerCanvas
                product={p}
                urls={{ initial: url, upgrade: urls.upgrade }}
                autoUpgrade={!isTouchFirst()}
                environment="none"
                onReady={onReady}
                onError={onError}
                onTierChange={setTier}
              />
            </ViewerBoundary>
          )}
          {!ready && (
            <div
              role="status"
              data-testid="product-preview-loading"
              style={{
                position: 'absolute',
                top: 24,
                width: '100%',
                textAlign: 'center',
                pointerEvents: 'none',
              }}
            >
              {t('productPreview.loading')}
            </div>
          )}
          {p && (
            <div
              style={{
                position: 'absolute',
                bottom: 24,
                width: '100%',
                textAlign: 'center',
                pointerEvents: 'none',
              }}
              aria-label={t('productPreview.dimensions')}
            >
              {Math.round(p.width * 100)} × {Math.round(p.depth * 100)} ×{' '}
              {Math.round(p.height * 100)} cm
            </div>
          )}
        </>
      )}
    </main>
  );
}
