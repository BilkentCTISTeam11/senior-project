import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type MaterialRef } from '@keyif/scene-schema';
import { formatPrice, useInfiniteProducts } from '../../catalog/catalog.api';
import { IndicativeBadge } from '../../components/catalog/IndicativeBadge';
import { cn } from '../../lib/cn';
import { fetchProductsBatch, type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { productSurfaceRef, resolveSurface, type SurfaceTarget } from '../surfaceProducts';

interface Props {
  target: SurfaceTarget;
  current: MaterialRef;
  onPick: (material: MaterialRef) => void;
}

/** Keep the existing library controls together; a catalog pick is one scene commit. */
export function SurfacePicker({
  target,
  current,
  onPick,
  children,
}: Props & { children: ReactNode }) {
  const { t } = useTranslation();
  const [segment, setSegment] = useState<'library' | 'catalog'>(() =>
    current.productId ? 'catalog' : 'library',
  );
  const id = useId();
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const products = useEditorStore((s) => s.products);
  const resolved = resolveSurface(current, products, target);
  const segments = ['library', 'catalog'] as const;
  return (
    <div>
      <div
        role="tablist"
        aria-label={t('editor.surfaceProducts.source')}
        className="mb-3 flex rounded-xl bg-ink-200 p-1"
      >
        {segments.map((value, index) => (
          <button
            key={value}
            ref={(node) => {
              tabs.current[index] = node;
            }}
            type="button"
            role="tab"
            id={`${id}-${value}`}
            aria-controls={`${id}-panel`}
            aria-selected={segment === value}
            tabIndex={segment === value ? 0 : -1}
            onClick={() => setSegment(value)}
            onKeyDown={(event) => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - index;
              setSegment(segments[next]!);
              tabs.current[next]?.focus();
            }}
            className={cn(
              'min-h-11 flex-1 rounded-lg px-3 text-sm font-medium',
              segment === value && 'bg-white shadow-sm',
            )}
          >
            {t(`editor.surfaceProducts.${value}`)}
          </button>
        ))}
      </div>
      {resolved.unavailable && (
        <p role="status" className="mb-3 text-xs text-warning-600">
          {t('editor.surfaceProducts.unavailable')}
        </p>
      )}
      {current.productId && (
        <button
          type="button"
          className="mb-3 min-h-11 text-sm font-medium text-emerald-700 underline"
          onClick={() => {
            onPick({ key: current.key });
            setSegment('library');
          }}
        >
          {t('editor.surfaceProducts.returnToLibrary')}
        </button>
      )}
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${segment}`}>
        {segment === 'library' ? (
          children
        ) : (
          <SurfaceCatalog target={target} current={current} onPick={onPick} />
        )}
      </div>
    </div>
  );
}

function SurfaceCatalog({ target, current, onPick }: Props) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const listing = useInfiniteProducts({
    kind: 'SURFACE',
    surfaceTarget: target,
    q: q || undefined,
    pageSize: 24,
  });
  const cards = listing.data?.pages.flatMap((page) => page.items) ?? [];
  const ids = cards.map((card) => card.id);
  const batch = useQuery({
    queryKey: ['editor-surface-products', ids],
    queryFn: () => fetchProductsBatch(ids),
    enabled: ids.length > 0,
    staleTime: 60_000,
  });
  const addProducts = useEditorStore((s) => s.addProducts);
  const full = new Map(batch.data?.map((product) => [product.id, product]));
  const pick = (product: EditorProduct, variantId?: string) => {
    addProducts([product]);
    onPick(productSurfaceRef(current, product.id, variantId));
  };
  return (
    <>
      <input
        type="search"
        value={q}
        onChange={(event) => setQ(event.target.value)}
        placeholder={t('catalog.searchPlaceholder')}
        aria-label={t('editor.surfaceProducts.search')}
        className="mb-3 h-11 w-full rounded-lg border border-ink-200 bg-white px-3 text-sm"
      />
      {(listing.isPending || (ids.length > 0 && batch.isPending)) && (
        <p role="status" className="text-sm text-ink-500">
          {t('common.loading')}
        </p>
      )}
      {(listing.isError || batch.isError) && (
        <p role="alert" className="text-sm text-warning-600">
          {t('common.error')}
        </p>
      )}
      <div className="grid grid-cols-2 gap-3">
        {cards.map((card) => {
          const product = full.get(card.id);
          const spec = product?.surface;
          if (
            !product ||
            !product.available ||
            product.kind !== 'SURFACE' ||
            !spec?.targets.includes(target)
          )
            return null;
          const selected = current.productId === product.id;
          const unit = spec.priceUnit === 'M2' ? 'm²' : 'L';
          // CV2-16b1b: the 512 px card thumbnail, never the 1K colour map unless there is no thumbnail.
          const cardImage =
            spec.priceUnit === 'M2' ? (product.thumbnailUrl ?? spec.colorMapUrl) : null;
          return (
            <div
              key={product.id}
              className={cn(
                'min-w-0 overflow-hidden rounded-xl bg-white ring-2',
                selected ? 'ring-emerald-500' : 'ring-ink-200',
              )}
            >
              <button
                type="button"
                aria-pressed={selected}
                onClick={() => pick(product)}
                className="w-full text-left"
              >
                {cardImage ? (
                  <img
                    src={cardImage}
                    alt=""
                    data-testid="surface-card-thumb"
                    loading="lazy"
                    className="aspect-square w-full object-cover"
                  />
                ) : (
                  <div
                    aria-hidden
                    data-testid="surface-paint-swatch"
                    className="aspect-square w-full"
                    style={{ backgroundColor: spec.paintHex ?? '#e5e7eb' }}
                  />
                )}
                <div className="p-2">
                  <p className="text-[13px] font-medium">{product.name}</p>
                  <p className="text-xs text-ink-500">{product.vendor.companyName}</p>
                  <p className="mt-1 text-[13px] font-semibold" data-testid="surface-card-price">
                    {formatPrice(product.price, product.currency)}/{unit}
                    {product.priceIndicative && <IndicativeBadge />}
                  </p>
                </div>
              </button>
              {product.variants.some((v) => v.available) && (
                <div
                  className="flex flex-wrap gap-1 px-2 pb-2"
                  aria-label={t('editor.surfaceProducts.variants')}
                >
                  {product.variants
                    .filter((v) => v.available)
                    .map((variant) => (
                      <button
                        key={variant.id}
                        type="button"
                        aria-pressed={selected && current.variantId === variant.id}
                        onClick={() => pick(product, variant.id)}
                        className={cn(
                          'min-h-11 rounded-lg border px-2 text-xs',
                          selected && current.variantId === variant.id
                            ? 'border-emerald-500 bg-emerald-50'
                            : 'border-ink-200',
                        )}
                      >
                        {variant.name}
                      </button>
                    ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {listing.data && cards.length === 0 && (
        <p className="text-sm text-ink-500">{t('editor.surfaceProducts.empty')}</p>
      )}
      {listing.hasNextPage && (
        <button
          type="button"
          onClick={() => void listing.fetchNextPage()}
          disabled={listing.isFetchingNextPage}
          className="mt-3 min-h-11 w-full rounded-lg border border-ink-200 text-sm font-medium disabled:opacity-50"
        >
          {listing.isFetchingNextPage ? t('common.loading') : t('catalog.showMore')}
        </button>
      )}
    </>
  );
}
