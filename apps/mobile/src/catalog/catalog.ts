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

export function formatPrice(amount: number, currency: string, locale: string): string {
  if (currency === 'TRY') {
    const number = new Intl.NumberFormat(locale.startsWith('tr') ? 'tr-TR' : 'en-US', {
      maximumFractionDigits: 0,
    }).format(amount);
    return locale.startsWith('tr') ? `${number} ₺` : `₺${number}`;
  }
  return new Intl.NumberFormat(locale.startsWith('tr') ? 'tr-TR' : 'en-US', {
    style: 'currency', currency, maximumFractionDigits: 0,
  }).format(amount);
}
