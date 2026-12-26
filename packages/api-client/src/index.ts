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
export type ProductCredits = components['schemas']['ProductCreditsResponse'];
export type CatalogCredits = components['schemas']['CatalogCreditsResponse'];
export type ModelCredit = components['schemas']['ModelCreditResponse'];
export type CreditItem = components['schemas']['CreditItemResponse'];
export type TextureCredit = components['schemas']['TextureCreditResponse'];
export type TextureCreditGroup = components['schemas']['TextureCreditGroupResponse'];
export type Me = components['schemas']['MeResponseDto'];
export type Room = components['schemas']['RoomResponse'];
export type CaptureRoomBody = components['schemas']['CaptureRoomDto'];
export type Design = components['schemas']['DesignResponse'];
export type DesignListItem = components['schemas']['DesignListItemResponse'];
export type DesignSave = components['schemas']['DesignDetailResponse'];
export type TokenPair = components['schemas']['TokenPairResponse'];
export type Session = components['schemas']['SessionResponse'];
export type Plan = components['schemas']['PlanResponse'];
export type PlanCatalogue = components['schemas']['PlanListResponse'];
export { quotaParams, quotaUsage, isPlanCatalogue, parsePlanCatalogue, groupPlans, planCreditCost, planJobs, planModes } from './plans';
export type UserEntitlements = components['schemas']['UserEntitlementsResponse'];
export type ReverseGeocode = components['schemas']['ReverseGeocodeResponse'];
export type FavoriteAdded = components['schemas']['FavoriteAddedResponse'];
export type ApiErrorBody = components['schemas']['ApiErrorDto'];
export type ThreadSummary = components['schemas']['ThreadSummaryResponse'];
export type ThreadDetail = components['schemas']['ThreadDetailResponse'];
export type MessageView = components['schemas']['MessageResponse'];
export type InquiryUnread = components['schemas']['InquiryUnreadResponse'];
export type OpenThreadInput = components['schemas']['OpenThreadDto'];
export type ReplyInput = components['schemas']['InquiryReplyDto'];
export type VendorMe = components['schemas']['VendorMeResponse'];
export type InboxItem = components['schemas']['InboxItemResponse'];
export type InboxMetrics = components['schemas']['InboxMetricsResponse'];
export type InboxOverview = components['schemas']['InboxOverviewResponse'];
export type InboxContext = components['schemas']['InboxContextResponse'];
export type InquiryReport = components['schemas']['InquiryReportResponse'];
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

function bearerOf(request: Request): string | null {
  const value = request.headers.get('Authorization');
  return value?.startsWith('Bearer ') ? value.slice(7) : null;
}

/** openapi-fetch only accepts global Response instances from middleware; React Native fetch returns its own class. */
async function toGlobalResponse(response: Response): Promise<Response> {
  if ((response as unknown) instanceof Response) return response;
  const body = response.status === 204 || response.status === 304 ? null : await response.text();
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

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
      // Return undefined when the response is unchanged: openapi-fetch requires a returned response to be an
      // instance of the global Response, and React Native's fetch responses are not (seen on iOS).
      const replay = replayRequests.get(id);
      replayRequests.delete(id);
      if (response.status !== 401 || !replay) return undefined;
      const sentToken = bearerOf(replay);
      if (!sentToken) return undefined;
      const current = await options.getAccessToken();
      let token: string | null | undefined;
      if (current && current !== sentToken) {
        token = current;
      } else {
        try {
          token = await options.refreshAccessToken();
        } catch {
          await options.onUnauthorized();
          return undefined;
        }
      }
      if (!token) {
        await options.onUnauthorized();
        return undefined;
      }
      const headers = new Headers(replay.headers);
      headers.set('Authorization', `Bearer ${token}`);
      const retry = await (options.fetch ?? globalThis.fetch)(
        new Request(replay, { headers, credentials: 'omit', ...NO_STORE }),
      );
      if (retry.status === 401) await options.onUnauthorized();
      return toGlobalResponse(retry);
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
