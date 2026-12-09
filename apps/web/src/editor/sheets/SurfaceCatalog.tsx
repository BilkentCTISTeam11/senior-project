import { useQueries } from '@tanstack/react-query';
import { type MouseEvent, type ReactNode, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type MaterialRef } from '@keyif/scene-schema';
import { formatPrice, useInfiniteProducts } from '../../catalog/catalog.api';
import { DisplayOnlyBadge } from '../../components/catalog/DisplayOnlyBadge';
import { IndicativeBadge } from '../../components/catalog/IndicativeBadge';
import { cn } from '../../lib/cn';
import { catalogQueryKey, readSurfaceNav, type SurfaceMemoryKey, writeSurfaceNav } from '../catalogMemory';
import { fetchProductsBatch, type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { libraryTabHidden, SHOW_BUILTIN_FINISHES } from '../builtinFinishes';
import { materialByKey } from '../materials';
import { productSurfaceRef, resolveSurface, type SurfaceTarget } from '../surfaceProducts';
import { FreeColorField, type ZoneSuggestContext } from './FreeColorField';
import { LoadMoreFooter, useLoadMore } from './LoadMoreFooter';
import { useCatalogScrollMemory, useSheetScrollBox } from './useCatalogScrollMemory';

/** Same cache policy as the product catalogue (60-D): a reopen restores its pages without a refetch burst. */
const SURFACE_CATALOG_CACHE = { staleTime: 5 * 60_000, gcTime: 30 * 60_000 } as const;

/** The catalogue listing query of a surface target; the hide-library probe and the Katalog tab share it, so one cache entry serves both. */
const surfaceCatalogQuery = (target: SurfaceTarget, q?: string) =>
  ({ kind: 'SURFACE', surfaceTarget: target, q: q || undefined, pageSize: 24 }) as const;

interface Props {
  target: SurfaceTarget;
  current: MaterialRef;
  onPick: (material: MaterialRef) => void;
}

interface MemoryProps {
  /** 60-F: what the tab, search and scroll are remembered under; defaults to `target`. */
  memoryKey?: SurfaceMemoryKey;
  /** 60-F (S4): false for a picker inside a card of a multi-card sheet, where restoring a scroll would move the cards. */
  scrollMemory?: boolean;
  /**
   * CV2-19 C: this picker may hide its Kütüphane (built-in) tab while the catalogue has products for its target. Only the floor and
   * wall pickers opt in; the ceiling, the structure finishes and any other user keep the library. Off with `SHOW_BUILTIN_FINISHES`.
   */
  hideLibrary?: boolean;
  /** LV-8e-3: the zone this picker edits (the paint card then shows the cost estimate on the zone's net area). */
  zoneSuggest?: ZoneSuggestContext;
}

/**
 * Keep the existing library controls together; a catalog pick is one scene commit. The Kütüphane/Katalog tabs only
 * switch the list (60-F: no "Kütüphaneye dön"; a library swatch pick replaces a catalogue product). The chosen tab is
 * remembered per surface type for the browser-tab session; without a memory it opens where the current finish is.
 */
export function SurfacePicker({
  target,
  current,
  onPick,
  memoryKey = target,
  scrollMemory = true,
  hideLibrary = false,
  zoneSuggest,
  children,
}: Props & MemoryProps & { children: ReactNode }) {
  const { t } = useTranslation();
  // CV2-19 C: the probe is the catalogue tab's unfiltered query (`surfaceCatalogQuery`, one definition), so it costs no extra request once the tab is open.
  const probeOn = hideLibrary && !SHOW_BUILTIN_FINISHES;
  const probe = useInfiniteProducts(surfaceCatalogQuery(target), { ...SURFACE_CATALOG_CACHE, enabled: probeOn });
  const libraryHidden = libraryTabHidden({
    hideLibrary,
    target,
    catalogCount: probe.data ? (probe.data.pages[0]?.items.length ?? 0) : null,
    catalogError: probe.isError,
    show: SHOW_BUILTIN_FINISHES,
  });
  // While the probe is still loading nothing hidden can be decided: open the catalogue (no flash of the library, no tab bar yet).
  const probing = probeOn && probe.isPending && probe.fetchStatus === 'fetching';
  const catalogOnly = libraryHidden || probing;
  const [segment, setSegmentState] = useState<'library' | 'catalog'>(
    () => readSurfaceNav(memoryKey).segment ?? (current.productId ? 'catalog' : 'library'),
  );
  const setSegment = (value: 'library' | 'catalog') => {
    setSegmentState(value);
    writeSurfaceNav(memoryKey, { segment: value });
  };
  const id = useId();
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const products = useEditorStore((s) => s.products);
  const materialColorEnabled = useEditorStore((s) => s.materialColorEnabled);
  const resolved = resolveSurface(current, products, target);
  const segments = ['library', 'catalog'] as const;
  // The remembered segment never opens a hidden tab.
  const activeSegment = catalogOnly ? 'catalog' : segment;
  const builtinName = current.colorHex
    ? t('editor.surfaceProducts.freeColor.label', { hex: current.colorHex.toUpperCase() })
    : !current.productId && !resolved.product
      ? t(`editor.materials.${materialByKey(current.key).nameKey}`)
      : null;
  return (
    <div>
      {catalogOnly && builtinName && !probing && (
        <p data-testid="surface-current-builtin" className="mb-3 text-xs text-ink-600">
          {t('editor.surfaceProducts.currentBuiltin', { name: builtinName })}
        </p>
      )}
      {!catalogOnly && (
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
              'min-h-11 flex-1 rounded-lg px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40',
              segment === value && 'bg-white shadow-sm',
            )}
          >
            {t(`editor.surfaceProducts.${value}`)}
          </button>
        ))}
      </div>
      )}
      {/* 60-F review: the tab may open on Kütüphane (remembered) while a catalogue product is applied: name it. */}
      {activeSegment === 'library' && resolved.product && (
        <p data-testid="surface-current-product" className="mb-3 text-xs text-ink-600">
          {t('editor.surfaceProducts.current', { name: resolved.product.name })}
        </p>
      )}
      {resolved.unavailable && (
        <p role="status" className="mb-3 text-xs text-warning-600">
          {t('editor.surfaceProducts.unavailable')}
        </p>
      )}
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={catalogOnly ? undefined : `${id}-${segment}`}>
        {activeSegment === 'library' ? (
          children
        ) : (
          <SurfaceCatalog
            target={target}
            current={current}
            onPick={onPick}
            memoryKey={memoryKey}
            scrollMemory={scrollMemory}
          />
        )}
      </div>
      {/* LV-8 ADR-1 (material-color-v1): the free colour, only while the flag is on; the key remounts the field when the stored colour changes. */}
      {materialColorEnabled && <FreeColorField key={current.colorHex ?? ''} target={target} current={current} onPick={onPick} {...(zoneSuggest ? { zoneSuggest } : {})} />}
    </div>
  );
}

function SurfaceCatalog({
  target,
  current,
  onPick,
  memoryKey,
  scrollMemory,
}: Props & Required<Omit<MemoryProps, "hideLibrary" | "zoneSuggest">>) {
  const { t } = useTranslation();
  const [q, setQState] = useState(() => readSurfaceNav(memoryKey).q ?? '');
  const setQ = (value: string) => {
    setQState(value);
    writeSurfaceNav(memoryKey, { q: value });
  };
  const query = surfaceCatalogQuery(target, q);
  const listing = useInfiniteProducts(query, SURFACE_CATALOG_CACHE);
  const pages = listing.data?.pages ?? [];
  // 60-F B2: one batch query per listing page, so a new page never re-keys (and blanks) the cards already shown.
  const batches = useQueries({
    queries: pages.map((page) => {
      const ids = page.items.map((card) => card.id);
      return {
        queryKey: ['editor-surface-products', ids],
        queryFn: () => fetchProductsBatch(ids),
        enabled: ids.length > 0,
        staleTime: 60_000,
      };
    }),
  });
  // The last loaded products per page (in its listing order). A page whose ids changed on a background listing refetch
  // keeps showing these until its new products arrive (a changed query key has no data of its own).
  const [lastLoaded, setLastLoaded] = useState<Record<number, EditorProduct[]>>({});
  const loadedPages = batches.map((batch) => (batch.isSuccess ? batch.data : undefined));
  // Adjusted during render (no effect round-trip): remember each page's newest loaded products.
  if (loadedPages.some((data, index) => data && lastLoaded[index] !== data)) {
    const next = { ...lastLoaded };
    loadedPages.forEach((data, index) => {
      if (data) next[index] = data;
    });
    setLastLoaded(next);
  }
  const fallback = (index: number) => {
    const batch = batches[index];
    return batch && !batch.isSuccess && batch.isFetching ? lastLoaded[index] : undefined;
  };
  const cards = pages
    .flatMap((page, index) => fallback(index)?.map((product) => ({ id: product.id })) ?? page.items)
    .filter((card, index, all) => all.findIndex((c) => c.id === card.id) === index);
  const batchPending = batches.some(
    (batch) =>
      (batch.isPending && batch.fetchStatus !== 'idle') || (batch.isError && batch.fetchStatus === 'fetching'),
  );
  const failedBatches = batches.filter((batch) => batch.isError && batch.fetchStatus === 'idle');
  const addProducts = useEditorStore((s) => s.addProducts);
  const collapseSheetAfterPick = useEditorStore((s) => s.collapseSheetAfterPick);
  const full = new Map(
    batches.flatMap((batch, index) => batch.data ?? fallback(index) ?? []).map((product) => [product.id, product]),
  );
  const shown = (product: EditorProduct | undefined): product is EditorProduct =>
    Boolean(
      product &&
        product.available &&
        product.kind === 'SURFACE' &&
        product.surface?.targets.includes(target),
    );
  // Only cards whose products loaded and fit this surface are rendered (a failed page renders none of its cards).
  const rendered = cards.filter((card) => shown(full.get(card.id)));
  const box = useSheetScrollBox();
  const scrollKey = catalogQueryKey({ surface: memoryKey, ...query });
  const settled = Boolean(listing.data) && !listing.isPlaceholderData;
  // 60-F: the list's scroll position is remembered per exact query, like the product catalogue (60-D).
  useCatalogScrollMemory(scrollMemory ? box : null, scrollKey, listing, true, scrollKey, !batchPending);
  // Q4: the next page loads on scroll. The product batch counts as part of the load: nothing auto-loads while one is in
  // flight, and the added cards are counted (announced, the first one focused after the button) as rendered. A failed
  // batch reads as a failed page: auto-load stops, and the footer's "Tekrar dene" refetches that batch.
  const batchFailed = failedBatches.length > 0;
  const fetchNextPage = ((options?: Parameters<typeof listing.fetchNextPage>[0]) =>
    batchFailed
      ? Promise.all(failedBatches.map((batch) => batch.refetch()))
      : listing.fetchNextPage(options)) as unknown as typeof listing.fetchNextPage;
  const loadMore = useLoadMore(
    {
      ...listing,
      isFetching: listing.isFetching || batchPending,
      isFetchingNextPage: listing.isFetchingNextPage || batchPending,
      isFetchNextPageError: listing.isFetchNextPageError || batchFailed,
      hasNextPage: listing.hasNextPage || batchFailed,
      fetchNextPage,
    },
    box,
    settled,
    scrollKey,
    settled && !batchPending ? rendered.length : 0,
  );
  const pick = (event: MouseEvent, product: EditorProduct, variantId?: string) => {
    const sheet = useEditorStore.getState().sheet;
    addProducts([product]);
    onPick(productSurfaceRef(current, product.id, variantId));
    // 60-B: a pointer pick lowers the phone sheet so the new finish shows; keyboard picks (detail 0) do not (S6).
    if (event.detail > 0) collapseSheetAfterPick(sheet);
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
      {(listing.isPending || (cards.length > 0 && full.size === 0 && batchPending)) && (
        <p role="status" className="text-sm text-ink-500">
          {t('common.loading')}
        </p>
      )}
      {(listing.isError || (batchFailed && rendered.length === 0)) && (
        <p role="alert" className="text-sm text-warning-600">
          {t('common.error')}
        </p>
      )}
      <div className="grid grid-cols-2 gap-3">
        {rendered.map((card) => {
          const product = full.get(card.id)!;
          const spec = product.surface!;
          const selected = current.productId === product.id;
          const unit = spec.priceUnit === 'M2' ? 'm²' : 'L';
          // CV2-16b1b: the 512 px card thumbnail, never the 1K colour map unless there is no thumbnail.
          const cardImage =
            spec.priceUnit === 'M2' ? (product.thumbnailUrl ?? spec.colorMapUrl) : null;
          return (
            <div
              key={product.id}
              data-product-id={product.id}
              className={cn(
                'min-w-0 overflow-hidden rounded-xl bg-white ring-2',
                selected ? 'ring-emerald-500' : 'ring-ink-200',
              )}
            >
              <button
                type="button"
                aria-pressed={selected}
                onClick={(event) => pick(event, product)}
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
                    {product.displayOnly ? <DisplayOnlyBadge /> : product.priceIndicative && <IndicativeBadge />}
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
                        onClick={(event) => pick(event, product, variant.id)}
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
      <LoadMoreFooter {...loadMore} />
      <p role="status" className="sr-only">
        {loadMore.added ? t('catalog.loadedMore', { count: loadMore.added }) : ''}
      </p>
    </>
  );
}
