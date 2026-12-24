import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import type { ExternalCostGroup, ExternalCostLine, HomeContents, PlanFurnitureInput, PlanFurnitureItem } from '@keyif/scene-engine';
import { api, isApiError } from '../api/client';
import { useServerCapability } from '../api/capabilities';
import { meQueryKey } from '../auth/auth.api';
import { sceneCapabilityHeaders } from '../editor/editor.api';
import { labelExternalFurniture } from './externalFurniture';
import { homeRetry } from './homes.api';

/**
 * P3-7 S3/S4 (docs/tasks/mobile/P3-7-home-wide-design.md Rev 4): named sets of per-room designs of one home.
 *
 * THE capability gate of the whole feature is `HOME_DESIGN_CAPABILITY`, read by `useHomeDesignsSupported` from `GET /health`
 * (`capabilities`) through `useServerCapability`. The API publishes the key only when `HOME_DESIGN_CAPABILITY_PUBLISHED` in
 * apps/api/src/health/capabilities.ts is flipped to true; until then the home page card and the set page stay hidden.
 */
export const HOME_DESIGN_CAPABILITY = 'home-design@1';

export const useHomeDesignsSupported = (): { supported: boolean; pending: boolean; failed: boolean; retry: () => void } => useServerCapability(HOME_DESIGN_CAPABILITY);

export interface HomeDesignMember {
  roomId: string;
  spaceId: string;
  designId: string;
  version: number;
  itemCount: number;
  updatedAt: string;
  thumbnailUrl: string | null;
}

export interface HomeDesignSet {
  id: string;
  homeId: string;
  name: string;
  members: HomeDesignMember[];
  createdAt: string;
  updatedAt: string;
}

export interface CostVendor {
  vendorId: string;
  vendorSlug: string;
  companyName: string;
  itemCount: number;
  subtotal: number;
  acceptsInquiries?: boolean;
}
export interface CostProductLine {
  productId: string;
  name: string;
  variantName?: string | null;
  vendorId: string;
  unitPrice: number;
  quantity: number;
  subtotal: number;
  roomIds: string[];
}
export interface CostSurfaceLine {
  target: string;
  productId: string;
  name: string;
  variantName?: string | null;
  vendorId: string;
  unit: 'M2' | 'LITRE';
  unitPrice: number;
  area: number;
  quantity: number;
  total: number;
  roomIds: string[];
}
export interface CostQuoteLine {
  name?: string;
  kind?: string;
  roomId?: string;
}
export interface HomeDesignCost {
  homeDesignId: string;
  currency: string;
  total: number;
  itemCount: number;
  /** `itemCount` and `total` are Renoda's; `cost.external` (PRO-V1-8) holds the room's off-platform products. */
  rooms: { roomId: string; spaceId: string; designId: string; itemCount: number; total: number; cost?: { external?: ExternalCostGroup } }[];
  vendors: CostVendor[];
  lines: CostProductLine[];
  surfaceLines: CostSurfaceLine[];
  configuredLines: CostQuoteLine[];
  runLines: CostQuoteLine[];
  unpriced: string[];
  /** PRO-V1-8: off-platform products, in no other sum of this answer; absent without any. */
  external?: Omit<ExternalCostGroup, 'lines'> & { lines: (ExternalCostLine & { roomIds: string[] })[] };
}

/** A set write moves the sets, the standalone designs (adopt, delete) and the quota on `me`. */
const invalidateSets = (queryClient: ReturnType<typeof useQueryClient>) =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: ['homes'] }),
    queryClient.invalidateQueries({ queryKey: ['home-designs'] }),
    queryClient.invalidateQueries({ queryKey: ['designs'] }),
    queryClient.invalidateQueries({ queryKey: meQueryKey }),
  ]);

export const homeDesignsKey = (homeId: string) => ['homes', homeId, 'designs'] as const;
export const homeDesignKey = (setId: string) => ['home-designs', setId] as const;

export const useHomeDesigns = (homeId: string | undefined, enabled = true) =>
  useQuery({
    queryKey: homeDesignsKey(homeId ?? ''),
    queryFn: () => api<HomeDesignSet[]>(`/homes/${homeId}/designs`),
    enabled: Boolean(homeId) && enabled,
    staleTime: 0,
  });

export const useHomeDesign = (setId: string | undefined, enabled = true) =>
  useQuery({
    queryKey: homeDesignKey(setId ?? ''),
    queryFn: () => api<HomeDesignSet>(`/home-designs/${setId}`),
    enabled: Boolean(setId) && enabled,
    staleTime: 0,
  });

/** `adopt: 'LATEST'` moves each room's newest standalone design into the set; `'NONE'` makes an empty set. */
export const useCreateHomeDesign = (homeId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: string; adopt: 'LATEST' | 'NONE' }) => api<HomeDesignSet>(`/homes/${homeId}/designs`, { method: 'POST', body: input }),
    onSettled: () => invalidateSets(queryClient),
  });
};

export const useRenameHomeDesign = (homeId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => api<HomeDesignSet>(`/home-designs/${id}`, { method: 'PATCH', body: { name } }),
    onSettled: () => Promise.all([queryClient.invalidateQueries({ queryKey: homeDesignsKey(homeId) }), queryClient.invalidateQueries({ queryKey: ['home-designs'] })]),
  });
};

export const useDeleteHomeDesign = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/home-designs/${id}`, { method: 'DELETE' }),
    onSettled: () => invalidateSets(queryClient),
  });
};

/** "Tasarla": the room's member design of the set (created empty when there is none); idempotent. */
export const ensureHomeDesignMember = (setId: string, roomId: string) =>
  api<HomeDesignMember>(`/home-designs/${setId}/members/${roomId}`, { method: 'PUT' });

/**
 * The furniture boxes of one level with this set's member edits and design items (`GET /home-designs/:id/contents?levelId=`, same body
 * as the home's). The same rules as `useHomeContents`: only for a level a view shows, a 404 is "no boxes", and the browser revalidates by
 * ETag. `enabled` is the stage rule of the caller.
 */
export const useHomeDesignContents = (setId: string | undefined, levelId: string | null | undefined, enabled = true) =>
  useQuery({
    queryKey: ['home-designs', setId ?? '', 'contents', levelId ?? ''] as const,
    queryFn: async (): Promise<HomeContents | null> => {
      try {
        return await api<HomeContents>(`/home-designs/${setId}/contents?levelId=${encodeURIComponent(levelId ?? '')}`);
      } catch (error) {
        if (isApiError(error) && error.statusCode === 404) return null;
        throw error;
      }
    },
    enabled: Boolean(setId) && Boolean(levelId) && enabled,
    staleTime: 0,
    retry: homeRetry,
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[1] === setId ? keepPreviousData(previous) : undefined),
  });

/** `roomIds`: the rooms of the scope; `null` = the whole set (no `rooms` parameter); `[]` never asks. */
export const useHomeDesignCost = (setId: string | undefined, roomIds: string[] | null, enabled = true) =>
  useQuery({
    queryKey: ['home-designs', setId ?? '', 'cost', roomIds ? [...roomIds].sort().join(',') : 'all'] as const,
    queryFn: () => api<HomeDesignCost>(`/home-designs/${setId}/cost${roomIds ? `?rooms=${roomIds.join(',')}` : ''}`),
    enabled: Boolean(setId) && enabled && (roomIds === null || roomIds.length > 0),
    staleTime: 0,
  });

/**
 * P3-7 S6: `POST /home-designs/:id/apply` (bulk finish on several rooms, all or nothing, with an inverse). Hidden behind its own key,
 * published by apps/api/src/health/capabilities.ts (`HOME_DESIGN_APPLY_CAPABILITY_PUBLISHED`).
 */
export const HOME_DESIGN_APPLY_CAPABILITY = 'home-design-apply@1';
export const useHomeDesignApplySupported = (): { supported: boolean; pending: boolean } => useServerCapability(HOME_DESIGN_APPLY_CAPABILITY);

/** PRO-V1-3: `GET /home-designs/:id/furniture` (the furniture layout plan), published by apps/api/src/health/capabilities.ts. */
export const HOME_DESIGN_FURNITURE_CAPABILITY = 'home-design-furniture@1';
export const useHomeDesignFurnitureSupported = (): { supported: boolean; pending: boolean } => useServerCapability(HOME_DESIGN_FURNITURE_CAPABILITY);

export interface HomeDesignFurniture {
  homeDesignId: string;
  items: PlanFurnitureItem[];
  skipped: { unknownProduct: number };
}

/** The set's placed products in the plan's input shape (always fresh: the plan is built from it at download time). */
export const loadHomeDesignFurniture = async (setId: string, t: TFunction): Promise<PlanFurnitureInput> => {
  const body = await api<HomeDesignFurniture>(`/home-designs/${setId}/furniture`);
  return { items: labelExternalFurniture(body.items, t), unknownProducts: body.skipped.unknownProduct };
};

export type HomeDesignApplyOp = 'SET_FLOOR' | 'SET_DEFAULT_WALL' | 'SET_CEILING' | 'SET_BASEBOARD';
export interface BulkMaterialRef {
  key: string;
  productId?: string;
  variantId?: string;
}
export interface HomeDesignApplyBody {
  op: HomeDesignApplyOp;
  /** Exactly one of `value` and `restore`. */
  value?: BulkMaterialRef;
  restore?: Record<string, unknown>;
  target: { levelId: string } | { roomIds: string[] };
  baseVersions: Record<string, number>;
  /** true: validate only, answer `preview`, write nothing. */
  dryRun?: boolean;
}
/** What an op leaves untouched in a room because it has its own finish. */
export interface HomeDesignKept {
  zones: number;
  walls: number;
  structures: number;
  baseboardOverrides: number;
}
export interface HomeDesignApplyPreviewRoom {
  roomId: string;
  designId: string | null;
  /** false: the room already holds this value, nothing would be written. */
  changed: boolean;
  /** A member design would be created. */
  created: boolean;
  kept: HomeDesignKept;
  /** Why the room cannot take the finish; null when it can. */
  block: { code: string; message: string } | null;
}
export interface HomeDesignApplyRoom {
  roomId: string;
  designId: string;
  /** The design's NEW version. */
  version: number;
  created: boolean;
  previous: Record<string, unknown> | null;
  zonesKept: number;
  kept: HomeDesignKept;
}
export interface HomeDesignApplyResult {
  homeDesignId: string;
  op: HomeDesignApplyOp;
  /** The rooms that were written (a dry run: none). */
  rooms: HomeDesignApplyRoom[];
  zonesKept: number;
  /** Target rooms whose value did not change: not written, no version bump. */
  unchanged?: string[];
  dryRun?: boolean;
  preview?: HomeDesignApplyPreviewRoom[];
}

/**
 * The dry run of an apply, fetched when the review dialog opens (`enabled`): always fresh (no cache), never retried (a 409 means the page's
 * versions are stale and the page refetches), keyed by the whole body so another material or scope asks again.
 */
export const useApplyPreview = (setId: string, body: HomeDesignApplyBody | null) => {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: ['home-design-apply-preview', setId, body],
    queryFn: async () => {
      try {
        return await api<HomeDesignApplyResult>(`/home-designs/${setId}/apply`, { method: 'POST', body: { ...body!, dryRun: true }, headers: sceneCapabilityHeaders() });
      } catch (error) {
        // A stale base version: the page's own set is stale too, refetch it (the dialog says so and stays closed to "Uygula").
        if (isApiError(error) && error.statusCode === 409) void queryClient.invalidateQueries({ queryKey: ['home-designs'] });
        throw error;
      }
    },
    enabled: body !== null,
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
};

/** An apply (or its undo) moves the set (versions, members), the cost, the contents and the standalone designs: refetch them all, on success and on a 409. */
export const useApplyHomeDesign = (setId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: HomeDesignApplyBody) => api<HomeDesignApplyResult>(`/home-designs/${setId}/apply`, { method: 'POST', body, headers: sceneCapabilityHeaders() }),
    onSettled: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: ['home-designs'] }),
      queryClient.invalidateQueries({ queryKey: ['homes'] }),
      queryClient.invalidateQueries({ queryKey: ['designs'] }),
    ]),
  });
};
