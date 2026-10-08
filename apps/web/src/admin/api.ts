import { useInfiniteQuery } from '@tanstack/react-query';
import { api } from '../api/client';

/** Every admin list answers this shape; the server filters, counts and pages (limit ≤ 200). */
export interface Paged<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export const ADMIN_PAGE_SIZE = 50;

export type ListParams = Record<string, string | undefined>;

const queryString = (params: ListParams, offset: number): string => {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) qs.set(key, value);
  qs.set('limit', String(ADMIN_PAGE_SIZE));
  if (offset) qs.set('offset', String(offset));
  return qs.toString();
};

/**
 * A paged admin list with "Daha fazla göster": each page is fetched with the next offset and kept, so the list
 * grows past the 200-row server cap instead of being cut. Changing a filter starts over.
 */
export function useAdminList<T>(key: readonly unknown[], path: string, params: ListParams = {}) {
  const query = useInfiniteQuery({
    queryKey: ['admin', ...key, params],
    queryFn: ({ pageParam }) => api<Paged<T>>(`${path}?${queryString(params, pageParam)}`),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.hasMore ? last.offset + last.items.length : undefined),
  });
  const pages = query.data?.pages ?? [];
  return {
    query,
    items: pages.flatMap((p) => p.items),
    total: pages[0]?.total ?? 0,
  };
}

/** Mirrors `REASON_CODES` in apps/api/src/audit/reason-codes.ts; labels are admin.reasons.<CODE>. */
export const VENDOR_REASONS = [
  'DOCUMENTS_MISSING',
  'DOCUMENTS_INVALID',
  'INFO_MISMATCH',
  'LOCATION_UNVERIFIED',
  'FRAUD_SUSPECTED',
  'CUSTOMER_COMPLAINTS',
  'POLICY_VIOLATION',
  'RESOLVED',
  'OTHER',
] as const;

export const CONTENT_REASONS = [
  'MISLEADING',
  'SPAM',
  'ABUSIVE',
  'PERSONAL_DATA',
  'OFF_TOPIC',
  'COPYRIGHT',
  'QUALITY',
  'POLICY_VIOLATION',
  'OTHER',
] as const;

export type ReasonCode = (typeof VENDOR_REASONS)[number] | (typeof CONTENT_REASONS)[number];
