import { useQuery } from '@tanstack/react-query';
import { formatPrice, priceUnitSuffix } from '../../catalog/catalog.api';
import { type EditorProduct, fetchProductsBatch } from '../../editor/editor.api';
import { type ExternalProduct, useExternalProducts } from '../externalProducts.api';
import type { Tile } from './moodboard.api';

export type FactsStatus = 'loading' | 'failed' | 'ready';
export interface BoardFacts {
  status: FactsStatus;
  products: ReadonlyMap<string, EditorProduct>;
  /** The products an answer was asked for; one that is missing in it is gone from the catalogue. */
  asked: ReadonlySet<string>;
  external: ReadonlyMap<string, ExternalProduct>;
  retry: () => void;
  externalFailed: boolean;
  retryExternal: () => void;
}

/** What a tile says about the thing behind it. A price only stands here when it comes from a current answer. */
export interface TileFacts {
  name: string | null;
  image: string | null;
  slug: string | null;
  vendor: string | null;
  variant: string | null;
  price: string | null;
  mark: 'displayOnly' | 'indicative' | null;
  notice: 'notOffered' | 'removed' | 'variantGone' | null;
}

const NOTHING: TileFacts = { name: null, image: null, slug: null, vendor: null, variant: null, price: null, mark: null, notice: null };

/** D4: nothing but the names is stored with a tile, so the rest is read when the board opens and again when its window gets the focus. */
export function useBoardFacts(projectId: string, tiles: readonly Tile[], externalOn: boolean): BoardFacts {
  const ids = [...new Set(tiles.flatMap((i) => i.productId ?? []))].sort();
  const products = useQuery({
    queryKey: ['moodboard-products', ids],
    queryFn: async ({ signal }) => ({ asked: ids, found: await fetchProductsBatch(ids, { saved: true, signal }) }),
    enabled: ids.length > 0,
    staleTime: 0,
    gcTime: 0, // a board that is opened again starts without yesterday's prices
    refetchOnWindowFocus: 'always',
    placeholderData: (previous) => previous,
  });
  const external = useExternalProducts(projectId, externalOn && tiles.some((i) => i.externalProduct), { refetchOnWindowFocus: 'always' });
  return {
    status: products.isError ? 'failed' : products.data ? 'ready' : 'loading',
    products: new Map(products.data?.found.map((p) => [p.id, p])),
    asked: new Set(products.data?.asked),
    external: new Map(external.isError ? [] : external.data?.map((p) => [p.id, p])),
    retry: () => void products.refetch(),
    externalFailed: external.isError,
    retryExternal: () => void external.refetch(),
  };
}

export function factsOf(tile: Tile, facts: BoardFacts): TileFacts {
  if (tile.kind === 'EXTERNAL') {
    const { id, name, photoUrl } = tile.externalProduct!;
    const price = facts.external.get(id)?.price ?? null;
    return { ...NOTHING, name, image: photoUrl, price: price === null ? null : formatPrice(price) };
  }
  if (tile.kind !== 'PRODUCT') return NOTHING;
  const stored: TileFacts = { ...NOTHING, name: tile.productName, variant: tile.variantName };
  if (tile.productId === null) return { ...stored, notice: 'removed' };
  if (facts.status !== 'ready' || !facts.asked.has(tile.productId)) return stored;
  const product = facts.products.get(tile.productId);
  if (!product) return { ...stored, notice: 'removed' };
  const known: TileFacts = { ...stored, name: product.name, image: product.thumbnailUrl, vendor: product.vendor.companyName };
  if (!product.available) return { ...known, notice: 'notOffered' };
  const offered: TileFacts = { ...known, slug: product.slug, mark: product.displayOnly ? 'displayOnly' : product.priceIndicative ? 'indicative' : null };
  const variant = product.variants.find((v) => v.id === tile.variantId && v.available);
  if (tile.variantName !== null && !variant) return { ...offered, mark: null, notice: 'variantGone' };
  return {
    ...offered,
    variant: variant?.name ?? null,
    price: formatPrice(product.price + (variant?.priceDelta ?? 0), product.currency) + priceUnitSuffix(product.surface?.priceUnit),
  };
}
