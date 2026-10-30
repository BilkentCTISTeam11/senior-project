import type { Category, ProductPage } from '@keyif/api-client';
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
  sort?: 'relevance' | 'price_asc' | 'price_desc' | 'newest';
}

export const productsKey = (filters: ProductFilters) => ['products', filters] as const;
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
      params: { query: { ...filters, page: pageParam, pageSize: 24 } },
    })),
    getNextPageParam: nextProductPage,
  });
}

const priceFormats = new Map<string, Intl.NumberFormat>();
function priceFormat(locale: string, currency?: string): Intl.NumberFormat {
  const key = `${locale.startsWith('tr') ? 'tr' : 'en'}|${currency ?? ''}`;
  let format = priceFormats.get(key);
  if (!format) {
    const tag = locale.startsWith('tr') ? 'tr-TR' : 'en-US';
    format = new Intl.NumberFormat(tag, currency ? { style: 'currency', currency, maximumFractionDigits: 0 } : { maximumFractionDigits: 0 });
    priceFormats.set(key, format);
  }
  return format;
}

export function formatPrice(amount: number, currency: string, locale: string): string {
  if (currency === 'TRY') {
    const number = priceFormat(locale).format(amount);
    return locale.startsWith('tr') ? `${number} ₺` : `₺${number}`;
  }
  return priceFormat(locale, currency).format(amount);
}
