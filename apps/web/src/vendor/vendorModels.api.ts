import { useQuery } from '@tanstack/react-query';
import { api, isApiError } from '../api/client';

/**
 * OC-37 §5: the state of the products' models from photos (`GET vendor/photo-models`), one request for the products on
 * screen. The state is the server's own word (the phone and the mail use the same one).
 */
export const VENDOR_MODEL_STATES = ['WORKING', 'PAUSED', 'QUESTION', 'READY', 'IN_REVIEW', 'APPROVED', 'FAILED', 'ENDED'] as const;
export type VendorModelState = (typeof VENDOR_MODEL_STATES)[number];
export interface VendorModelStatus {
  productId: string;
  state: VendorModelState;
  /** When the round under way was sent; null when none is, or nothing says when. */
  roundStartedAt: string | null;
}

/** The API's cap on `productIds`; a page of the product list has 30. */
const MAX_IDS = 50;
export const VENDOR_MODELS_POLL_MS = 15_000;

export function vendorModelStatusesOf(value: unknown): Map<string, VendorModelStatus> {
  const items = (value as { items?: unknown } | null)?.items;
  const found = new Map<string, VendorModelStatus>();
  for (const item of Array.isArray(items) ? (items as Record<string, unknown>[]) : []) {
    const state = VENDOR_MODEL_STATES.find((known) => known === item?.state);
    if (!state || typeof item.productId !== 'string') continue;
    const started = typeof item.roundStartedAt === 'string' && Number.isFinite(Date.parse(item.roundStartedAt)) ? item.roundStartedAt : null;
    found.set(item.productId, { productId: item.productId, state, roundStartedAt: started });
  }
  return found;
}

export const vendorModelsKey = (ids: readonly string[]) => ['vendor', 'photo-models', ...ids] as const;

/** Nothing is retried on a refusal (the feature closed for this vendor), and a failure shows nothing. */
export function useVendorModelStatuses(productIds: readonly string[], enabled: boolean) {
  const ids = [...productIds].sort().slice(0, MAX_IDS);
  return useQuery({
    queryKey: vendorModelsKey(ids),
    queryFn: async () => vendorModelStatusesOf(await api<unknown>(`/vendor/photo-models?productIds=${ids.join(',')}`)),
    enabled: enabled && ids.length > 0,
    // The state changes away from this page (the phone, a finished round): read again whenever the page is opened.
    staleTime: 0,
    retry: (count, error) => !(isApiError(error) && error.statusCode < 500) && !(isApiError(error) && error.statusCode === 503) && count < 1,
    refetchInterval: (query) => ([...(query.state.data?.values() ?? [])].some((item) => item.state === 'WORKING' || item.state === 'PAUSED') ? VENDOR_MODELS_POLL_MS : false),
  });
}

/** Whole minutes of a round under way, for the state line; null when it is not known. */
export function roundMinutes(item: VendorModelStatus, now: number): number | null {
  if (item.state !== 'WORKING' || item.roundStartedAt === null) return null;
  return Math.max(0, Math.floor((now - Date.parse(item.roundStartedAt)) / 60_000));
}
