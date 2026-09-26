import createClient from 'openapi-fetch';
import type { paths, components } from './schema';

export type ProductCard = components['schemas']['ProductCardResponse'];
export type ProductDetail = components['schemas']['ProductDetailResponse'];
export type ProductPage = components['schemas']['ProductPageResponse'];
export type ProductFacets = components['schemas']['ProductFacetsResponse'];
export type ProductBatch = components['schemas']['ProductBatchResponse'];
export type Category = components['schemas']['CategoryResponse'];
export type VendorProfile = components['schemas']['VendorProfileResponse'];
export type MapLocation = components['schemas']['MapLocationResponse'];
export type Me = components['schemas']['MeResponseDto'];
export type TokenPair = components['schemas']['TokenPairResponse'];
export type Session = components['schemas']['SessionResponse'];
export type Plan = components['schemas']['PlanResponse'];
export type UserEntitlements = components['schemas']['UserEntitlementsResponse'];
export type ReverseGeocode = components['schemas']['ReverseGeocodeResponse'];
export type FavoriteAdded = components['schemas']['FavoriteAddedResponse'];
export type ApiErrorBody = components['schemas']['ApiErrorDto'];
export type ApiPaths = paths;

export interface KeyifClientOptions {
  baseUrl: string;
  getAccessToken: () => string | null | undefined | Promise<string | null | undefined>;
  refreshAccessToken: () => string | null | undefined | Promise<string | null | undefined>;
  onUnauthorized: () => void | Promise<void>;
  fetch?: typeof globalThis.fetch;
}

// `cache` is standard Fetch but missing from the Node RequestInit typings used to build this package.
const NO_STORE = { cache: 'no-store' } as unknown as RequestInit;

export function createKeyifClient(options: KeyifClientOptions) {
  const client = createClient<paths>({
    baseUrl: options.baseUrl,
    fetch: options.fetch,
    credentials: 'omit',
    // Server state is cached by the app (TanStack Query). Browser HTTP caching would turn repeat GETs into
    // conditional requests whose 304 responses openapi-fetch reports as errors (seen on Expo web).
    ...NO_STORE,
  });
  const replayRequests = new Map<string, Request>();
  client.use({
    async onRequest({ id, request }) {
      const token = await options.getAccessToken();
      const headers = new Headers(request.headers);
      if (token) headers.set('Authorization', `Bearer ${token}`);
      const authorized = new Request(request, { headers, credentials: 'omit', ...NO_STORE });
      replayRequests.set(id, authorized.clone());
      return authorized;
    },
    async onResponse({ id, response }) {
      const replay = replayRequests.get(id);
      replayRequests.delete(id);
      if (response.status !== 401 || !replay?.headers.has('Authorization')) return response;
      let token: string | null | undefined;
      try {
        const current = await options.getAccessToken();
        if (current && replay.headers.get('Authorization') !== `Bearer ${current}`) {
          // Another request already rotated the token while this response was in flight.
          token = current;
        } else {
          token = await options.refreshAccessToken();
        }
      } catch {
        await options.onUnauthorized();
        return response;
      }
      if (!token) {
        await options.onUnauthorized();
        return response;
      }
      const headers = new Headers(replay.headers);
      headers.set('Authorization', `Bearer ${token}`);
      const retry = await (options.fetch ?? globalThis.fetch)(
        new Request(replay, { headers, credentials: 'omit', ...NO_STORE }),
      );
      if (retry.status === 401) await options.onUnauthorized();
      return retry;
    },
    onError({ id }) {
      replayRequests.delete(id);
    },
  });
  return client;
}

export class ApiError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function unwrap<T>(
  result:
    | Promise<{ data?: T; error?: unknown; response?: Response }>
    | { data?: T; error?: unknown; response?: Response },
): Promise<T> {
  let resolved: { data?: T; error?: unknown; response?: Response };
  try {
    resolved = await result;
  } catch (error) {
    throw new ApiError(
      0,
      'NETWORK_ERROR',
      error instanceof Error ? error.message : 'Network request failed.',
    );
  }
  if (resolved.response?.ok) return resolved.data as T;
  const status = resolved.response?.status ?? 0;
  const body = resolved.error;
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const record = body as Record<string, unknown>;
    if (typeof record.code === 'string' && typeof record.message === 'string') {
      throw new ApiError(
        typeof record.statusCode === 'number' ? record.statusCode : status,
        record.code,
        record.message,
        record.details,
      );
    }
  }
  if (!resolved.response) throw new ApiError(0, 'NETWORK_ERROR', 'Network request failed.');
  throw new ApiError(status, `HTTP_${status}`, resolved.response.statusText || `HTTP ${status}`);
}
