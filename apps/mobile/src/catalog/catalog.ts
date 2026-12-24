import type { Category, ProductCard, ProductPage } from '@keyif/api-client';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { client } from '../api/client';
import { unwrap } from '@keyif/api-client';

export interface ProductFilters {
  q?: string;
  category?: string;
  priceMin?: number;
  priceMax?: number;
  colour?: string[];
  material?: string[];
  style?: string[];
  vendor?: string;
  city?: string;
  has3d?: boolean;
  /** An explicit kind always wins over the default listing's `OBJECT`. */
  kind?: 'OBJECT' | 'SURFACE';
  sort?: 'relevance' | 'price_asc' | 'price_desc' | 'newest';
}

export const productsKey = (filters: ProductFilters) => ['products', filters] as const;

/**
 * CV2-16b1a §8 default listing: with neither a category, search text nor a vendor filter the catalogue list asks for
 * objects only, so the paint palette does not flood it; paints stay reachable through their category (Yüzey Malzemeleri →
 * Boya) and search, and a vendor's listing shows all of its products. The caller's own `kind` always wins.
 */
export function listingQuery(filters: ProductFilters, page: number) {
  const defaultKind =
    !filters.kind && !filters.category?.trim() && !filters.q?.trim() && !filters.vendor?.trim();
  return { ...filters, ...(defaultKind ? { kind: 'OBJECT' as const } : {}), page, pageSize: 24 };
}

/** CV2-16b1a: "/L" or "/m²" after a SURFACE price; empty for an object. */
export const priceUnitSuffix = (unit: 'M2' | 'LITRE' | null | undefined): string =>
  unit === 'LITRE' ? '/L' : unit === 'M2' ? '/m²' : '';
export const nextProductPage = (page: ProductPage) =>
  page.page * page.pageSize < page.total ? page.page + 1 : undefined;

/**
 * Every loaded page as one list, one entry per product. Offset pages can overlap when rows move
 * between requests, and FlatList keys must be unique ("two children with the same key").
 */
export function flattenProductPages(pages: readonly Pick<ProductPage, 'items'>[] | undefined) {
  const seen = new Set<string>();
  return (pages ?? [])
    .flatMap((page) => page.items)
    .filter((item) => !seen.has(item.id) && !!seen.add(item.id));
}

export function useCategories() {
  return useQuery({
    queryKey: ['categories'],
    queryFn: () => unwrap<Category[]>(client.GET('/api/v1/categories')),
    staleTime: 5 * 60_000,
  });
}

export function useProductsInfinite(filters: ProductFilters) {
  return useInfiniteQuery({
    queryKey: productsKey(filters),
    initialPageParam: 1,
    queryFn: ({ pageParam }) => unwrap<ProductPage>(client.GET('/api/v1/products', {
      params: { query: listingQuery(filters, pageParam) },
    })),
    getNextPageParam: nextProductPage,
  });
}

const priceFormats = new Map<string, Intl.NumberFormat>();
function priceFormat(locale: string, currency?: string, digits = 0): Intl.NumberFormat {
  const key = `${locale.startsWith('tr') ? 'tr' : 'en'}|${currency ?? ''}|${digits}`;
  let format = priceFormats.get(key);
  if (!format) {
    const tag = locale.startsWith('tr') ? 'tr-TR' : 'en-US';
    format = new Intl.NumberFormat(tag, { ...(currency ? { style: 'currency' as const, currency } : {}), minimumFractionDigits: digits, maximumFractionDigits: digits });
    priceFormats.set(key, format);
  }
  return format;
}

export function formatPrice(amount: number, currency: string, locale: string, digits = 0): string {
  if (currency === 'TRY') {
    const number = priceFormat(locale, undefined, digits).format(amount);
    return locale.startsWith('tr') ? `${number} ₺` : `₺${number}`;
  }
  return priceFormat(locale, currency, digits).format(amount);
}

/**
 * OC-43: the price of a product and, for a set with a saving, the two amounts beside it, in one format: when any of the three has
 * kuruş, all show two decimals, so they add up on the screen (same rule as `offerPriceFormat` in `apps/web/src/catalog/catalog.api.ts`).
 */
export function offerPriceFormat(p: Pick<ProductCard, 'price' | 'currency'> & Partial<Pick<ProductCard, 'setOffer'>>, locale: string): (amount: number) => string {
  const amounts = p.setOffer ? [p.price, p.setOffer.partsTotal, p.setOffer.saving] : [];
  const digits = amounts.some((amount) => Math.round(amount * 100) % 100 !== 0) ? 2 : 0;
  return (amount) => formatPrice(amount, p.currency, locale, digits);
}
