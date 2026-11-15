import { useQueries } from '@tanstack/react-query';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type ColorHex, type MaterialRef, type WallZone } from '@keyif/scene-schema';
import { nearestPaintProduct, normalizeColorHex, zonePaintSuggestion, type DesignRoom, type EditableZone, type PaintCandidate, type PricedProduct } from '@keyif/scene-engine';
import { useInfiniteProducts } from '../../catalog/catalog.api';
import { fetchProductsBatch, type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { nearestBuiltinKey } from '../materials';
import { formatPrice } from '../../catalog/catalog.api';
import { pricedEditorSurface, productSurfaceRef, type SurfaceTarget } from '../surfaceProducts';

/**
 * LV-8 ADR-1 §4.2: the products API has no paint or price-unit filter, so the candidates are the surface listing of this target,
 * paged client-side up to `MAX_CANDIDATE_PAGES` pages (the same query and cache as the Katalog tab) and filtered to LITRE paints.
 * Paints beyond that many pages are not suggested (documented limitation).
 */
export const MAX_CANDIDATE_PAGES = 5;
const CANDIDATE_QUERY = (target: SurfaceTarget) => ({ kind: 'SURFACE', surfaceTarget: target, pageSize: 24 }) as const;
const CACHE = { staleTime: 5 * 60_000, gcTime: 30 * 60_000 } as const;

/** A paint product is a candidate by its own `paintHex` and once per COLOUR variant whose value is a hex (the variant is then picked too). */
export function candidatesOf(products: readonly EditorProduct[]): PaintCandidate[] {
  return products.flatMap((product) => {
    const spec = product.surface;
    if (product.kind !== 'SURFACE' || !product.available || !spec || spec.priceUnit !== 'LITRE') return [];
    const base = { productId: product.id, priceUnit: 'LITRE' as const, targets: spec.targets };
    const own = normalizeColorHex(spec.paintHex ?? '');
    const variants = product.variants.flatMap((variant) => {
      const hex = variant.available && variant.type === 'COLOUR' ? normalizeColorHex(variant.value) : null;
      return hex ? [{ ...base, variantId: variant.id, paintHex: hex }] : [];
    });
    return [...(own ? [{ ...base, paintHex: own }] : []), ...variants];
  });
}

/**
 * LV-8e-3: the zone a finish picker edits. With it the paint card also shows the estimated cost on the zone's NET area (`zonePaintSuggestion`,
 * the same quantity rules as the cost lines). `room` is the EFFECTIVE room (the zone's net area is a design fact).
 */
export interface ZoneSuggestContext {
  room: DesignRoom;
  zone: EditableZone | WallZone;
}

/**
 * The free-colour field of a finish picker (capability `material-color-v1`, shown only while `features.materialColor` is on).
 * Typing or picking a colour and pressing Uygula writes `{ key: nearest built-in, colorHex }` (one commit, one undo step);
 * the colour is never priced. While a free colour is applied, the nearest paint product that declares this surface is offered:
 * the button swaps to that product through the same pick as a catalogue card.
 */
export function FreeColorField({
  target,
  current,
  onPick,
  zoneSuggest,
  noSuggest = false,
}: {
  target: SurfaceTarget;
  current: MaterialRef;
  onPick: (material: MaterialRef) => void;
  zoneSuggest?: ZoneSuggestContext;
  /** LV-8f: joinery is never priced, so it gets no paint suggestion either. */
  noSuggest?: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [text, setText] = useState(current.colorHex ?? '');
  const [invalid, setInvalid] = useState(false);
  const normalized = normalizeColorHex(text);
  const apply = () => {
    if (!normalized) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setText(normalized);
    onPick({ key: nearestBuiltinKey(normalized, target), colorHex: normalized });
  };
  return (
    <section data-testid="free-color" aria-labelledby={`${id}-title`} className="mt-4 rounded-xl border border-ink-200 bg-white p-3">
      <h3 id={`${id}-title`} className="text-sm font-medium">
        {t('editor.surfaceProducts.freeColor.title')}
      </h3>
      <div className="mt-2 flex items-center gap-2">
        <input
          type="color"
          aria-label={t('editor.surfaceProducts.freeColor.swatch')}
          value={normalized ?? current.colorHex ?? '#ffffff'}
          onChange={(event) => {
            setText(event.target.value);
            setInvalid(false);
          }}
          className="h-11 w-11 shrink-0 rounded-lg border border-ink-200 bg-white p-1"
        />
        <input
          type="text"
          inputMode="text"
          autoComplete="off"
          spellCheck={false}
          value={text}
          placeholder="#a1b2c3"
          aria-label={t('editor.surfaceProducts.freeColor.input')}
          aria-invalid={invalid}
          onChange={(event) => {
            setText(event.target.value);
            setInvalid(false);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') apply();
          }}
          className="h-11 min-w-0 flex-1 rounded-lg border border-ink-200 bg-white px-3 text-sm"
        />
        <button
          type="button"
          onClick={apply}
          className="min-h-11 shrink-0 rounded-lg bg-emerald-600 px-3 text-sm font-medium text-white"
        >
          {t('editor.surfaceProducts.freeColor.apply')}
        </button>
      </div>
      {invalid && (
        <p role="alert" className="mt-2 text-xs text-warning-600">
          {t('editor.surfaceProducts.freeColor.invalid')}
        </p>
      )}
      {current.colorHex && (
        <>
          <p data-testid="free-color-unpriced" className="mt-2 text-xs text-ink-600">
            {t('editor.surfaceProducts.freeColor.unpriced')}
          </p>
          {!noSuggest && <PaintSuggestion target={target} current={current} colorHex={current.colorHex as ColorHex} onPick={onPick} {...(zoneSuggest ? { zoneSuggest } : {})} />}
        </>
      )}
    </section>
  );
}

function PaintSuggestion({
  target,
  current,
  colorHex,
  onPick,
  zoneSuggest,
}: {
  target: SurfaceTarget;
  current: MaterialRef;
  colorHex: ColorHex;
  onPick: (material: MaterialRef) => void;
  zoneSuggest?: ZoneSuggestContext;
}) {
  const { t } = useTranslation();
  const addProducts = useEditorStore((s) => s.addProducts);
  const listing = useInfiniteProducts(CANDIDATE_QUERY(target), CACHE);
  const pages = listing.data?.pages ?? [];
  const more = Boolean(listing.hasNextPage) && pages.length < MAX_CANDIDATE_PAGES && !listing.isError;
  useEffect(() => {
    if (more && !listing.isFetchingNextPage && !listing.isFetching) void listing.fetchNextPage();
  }, [more, listing]);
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
  const loaded = batches.flatMap((batch) => batch.data ?? []);
  const waiting = listing.isPending || more || batches.some((batch) => batch.isPending && batch.fetchStatus !== 'idle');
  if (waiting && loaded.length === 0 && !listing.isError) return null;
  const candidates = candidatesOf(loaded);
  const suggestion = nearestPaintProduct(colorHex, target, candidates);
  if (!suggestion && waiting) return null;
  const wanted = suggestion?.productId;
  const product = wanted ? loaded.find((p) => p.id === wanted) : undefined;
  if (!suggestion || !product)
    return (
      <p data-testid="paint-none" className="mt-2 text-xs text-ink-600">
        {t('editor.surfaceProducts.freeColor.noPaint')}
      </p>
    );
  // LV-8e-3: the estimate on the zone's net area (absent without a zone, or when the product has no price data).
  const estimate = zoneSuggest
    ? zonePaintSuggestion(
        zoneSuggest.room,
        { ...zoneSuggest.zone, finish: { ...current, colorHex } } as EditableZone | WallZone,
        candidates,
        new Map<string, PricedProduct>([[product.id, { productId: product.id, name: product.name, price: product.price, currency: product.currency, vendor: product.vendor, variants: product.variants.map((v) => ({ id: v.id, name: v.name, priceDelta: v.priceDelta })), ...(pricedEditorSurface(product) ? { surface: pricedEditorSurface(product)! } : {}) }]]),
      )
    : null;
  return (
    <div data-testid="paint-suggestion" className="mt-2 flex items-center gap-2 text-sm">
      <span
        aria-hidden
        className="h-6 w-6 shrink-0 rounded border border-ink-200"
        style={{ backgroundColor: suggestion.paintHex }}
      />
      <span className="min-w-0 flex-1">
        {t('editor.surfaceProducts.freeColor.nearPaint', { name: product.name })}
        {estimate?.total !== undefined && estimate.quantity !== undefined && (
          <span data-testid="paint-estimate" className="block text-xs text-ink-600">
            {t('editor.design.paint.estimate', { qty: estimate.quantity, area: estimate.area.toFixed(2), total: formatPrice(estimate.total, estimate.currency) })}
          </span>
        )}
      </span>
      <button
        type="button"
        data-testid="paint-buy"
        onClick={() => {
          addProducts([product]);
          onPick(productSurfaceRef(current, product.id, suggestion.variantId));
        }}
        className="min-h-11 shrink-0 rounded-lg border border-emerald-600 px-3 text-sm font-medium text-emerald-700"
      >
        {t('editor.surfaceProducts.freeColor.buy')}
      </button>
    </div>
  );
}
