import { type InfiniteData, type QueryClient, type UseInfiniteQueryResult, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, isApiError } from '../api/client';
import { type Paged } from './api';
import { type AdminVendorRow } from './vendors.api';

/**
 * MOD-2 §7: the admin API of modular systems (apps/api/src/modular-systems). The interfaces are hand-written (the web does
 * not import @keyif/api-client); `modular.api.test.ts` asserts that their keys match the generated schema.
 */
export type ModularStatus = 'DRAFT' | 'ACTIVE' | 'HIDDEN';
export type ProductStatus = 'DRAFT' | 'ACTIVE' | 'INACTIVE' | 'DELETED';

export interface ModularSystem {
  id: string;
  vendorId: string;
  slug: string;
  name: string;
  kind: 'SOFA' | 'WARDROBE' | 'STORAGE';
  categoryId: string;
  status: ModularStatus;
  currentRev: number | null;
  publishedRev: number | null;
  contentVersion: number;
  moderatedVersion: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ModularSystemSummary extends ModularSystem {
  mappingCount: number;
  vendorName: string;
}

export interface ModularSystemPage {
  items: ModularSystemSummary[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ModularRevision {
  rev: number;
  payloadVersion: number;
  payload: Record<string, unknown>;
  createdAt: string;
  createdById: string;
}

/** `GET /admin/modular-systems/:id/revisions/:rev`: one revision of a system in any status. */
export interface ModularRevisionRead {
  rev: number;
  payloadVersion: number;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface ModularRevisionListItem {
  rev: number;
  createdAt: string;
}

export interface ModularMappingVariant {
  id: string;
  name: string;
  available: boolean;
}

/** Metres. The media fields are the current asset (MOD-2 §6) and are admin-only. */
export interface ModularMappingProduct {
  id: string;
  name: string;
  width: number;
  depth: number;
  height: number;
  status: ProductStatus;
  deletedAt?: string | null;
  takenDownAt?: string | null;
  price: number;
  thumbnailUrl: string | null;
  glbUrl: string | null;
  mobileGlbUrl: string | null;
}

export interface ModularMappingRow {
  moduleKey: string;
  finishKey: string;
  productId: string;
  variantId: string | null;
  product: ModularMappingProduct;
  variant: ModularMappingVariant | null;
}

export interface ModularSystemDetail extends ModularSystem {
  currentRevision: ModularRevision | null;
  revisions: ModularRevisionListItem[];
  mapping: ModularMappingRow[];
}

export interface ModularCandidateMappedAt {
  moduleKey: string;
  finishKey: string;
}

export interface ModularCandidate {
  id: string;
  name: string;
  status: ProductStatus;
  width: number;
  depth: number;
  price: number;
  thumbnailUrl: string | null;
  glbUrl: string | null;
  mobileGlbUrl: string | null;
  variants: ModularMappingVariant[];
  mappedAt?: ModularCandidateMappedAt;
}

export interface ModularCandidatePage {
  items: ModularCandidate[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ModularMappingWriteResult extends ModularSystem {
  changed: boolean;
}

export interface ModularRevisionCreated {
  systemId: string;
  currentRev: number;
  contentVersion: number;
}

// ───────────────────────── validate ─────────────────────────

export interface ModularPresetModule {
  itemId: string;
  moduleKey: string;
  x: number;
  z: number;
  rotationY: number;
  mapped: boolean;
}

export interface ModularBoundsRect {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

export interface ModularBoundsMember {
  itemId: string;
  cx: number;
  cz: number;
  width: number;
  depth: number;
  rotationY: number;
}

export interface ModularBounds {
  rect: ModularBoundsRect;
  members: ModularBoundsMember[];
}

export interface ModularPresetLayout {
  key: string;
  ok: boolean;
  reasons: string[];
  modules: ModularPresetModule[];
  bounds: ModularBounds | null;
}

export interface ModularFootprintDelta {
  dw: number;
  dd: number;
}

export interface ModularCoverageCell {
  moduleKey: string;
  finishKey: string;
  state: 'mapped' | 'missing';
  productId?: string;
  variantId?: string | null;
  productName?: string;
  footprintDeltaCm?: ModularFootprintDelta | null;
  problems?: string[];
}

export interface ModularRetiredRow {
  moduleKey: string;
  finishKey: string;
  productId: string;
  variantId: string | null;
}

export interface ModularValidateResult {
  systemId: string;
  status: ModularStatus;
  currentRev: number | null;
  issues: string[];
  presets: ModularPresetLayout[];
  coverage: ModularCoverageCell[];
  retired: ModularRetiredRow[];
}

// ───────────────────────── requests ─────────────────────────

export interface CreateModularSystemBody {
  vendorId: string;
  name: string;
  slug: string;
  categoryId: string;
  /** MOD-9a: SOFA when omitted; immutable afterwards. */
  kind?: 'SOFA' | 'STORAGE';
}

export interface UpdateModularSystemBody {
  contentVersion: number;
  name?: string;
  status?: ModularStatus;
}

export interface CreateModularRevisionBody {
  baseRev: number | null;
  payload: Record<string, unknown>;
}

export interface ModularMappingSetEntry {
  moduleKey: string;
  finishKey: string;
  productId: string;
  variantId: string | null;
}

export interface ModularMappingRemoveEntry {
  moduleKey: string;
  finishKey: string;
}

export interface PutModularMappingBody {
  contentVersion: number;
  set: ModularMappingSetEntry[];
  remove: ModularMappingRemoveEntry[];
}

/** `details.entries` of 422 MODULAR_MAPPING_INVALID: `index` points into the sent `set`; `dw`/`dd` (cm) come with `footprint`. */
export interface ModularMappingIssue {
  index?: number;
  reason: string;
  dw?: number;
  dd?: number;
}

// ───────────────────────── hooks ─────────────────────────

export const modularKey = ['admin', 'modular-systems'] as const;

export interface ModularListParams {
  status?: ModularStatus;
  vendorId?: string;
}

/** The system list in the shape `AdminTable` takes (it pages by page number; mapped to the shared `Paged` offsets). */
export function useModularSystems(params: ModularListParams) {
  const query: UseInfiniteQueryResult<InfiniteData<Paged<ModularSystemSummary>, number>> = useInfiniteQuery({
    queryKey: [...modularKey, 'list', params],
    queryFn: async ({ pageParam }): Promise<Paged<ModularSystemSummary>> => {
      const qs = new URLSearchParams({ page: String(pageParam) });
      if (params.status) qs.set('status', params.status);
      if (params.vendorId) qs.set('vendorId', params.vendorId);
      const res = await api<ModularSystemPage>(`/admin/modular-systems?${qs.toString()}`);
      return {
        items: res.items,
        total: res.total,
        limit: res.pageSize,
        offset: (res.page - 1) * res.pageSize,
        hasMore: res.page * res.pageSize < res.total,
      };
    },
    initialPageParam: 1,
    getNextPageParam: (last) => (last.hasMore ? Math.floor(last.offset / last.limit) + 2 : undefined),
  });
  const pages = query.data?.pages ?? [];
  return { query, items: pages.flatMap((p) => p.items), total: pages[0]?.total ?? 0 };
}

export const useModularSystem = (id: string) =>
  useQuery({ queryKey: [...modularKey, 'detail', id], queryFn: ({ signal }) => api<ModularSystemDetail>(`/admin/modular-systems/${id}`, { signal }) });

export const useModularCandidates = (id: string, q: string, page: number, enabled = true) =>
  useQuery({
    queryKey: [...modularKey, 'candidates', id, q, page],
    queryFn: ({ signal }) => {
      const qs = new URLSearchParams({ page: String(page) });
      if (q) qs.set('q', q);
      return api<ModularCandidatePage>(`/admin/modular-systems/${id}/candidates?${qs.toString()}`, { signal });
    },
    enabled,
  });

/** Vendor search of the create form and the list filter (the admin vendors list, by name). */
export const useVendorSearch = (q: string) =>
  useQuery({
    queryKey: ['admin', 'vendor-search', q],
    queryFn: ({ signal }) => api<Paged<AdminVendorRow>>(`/admin/vendors?q=${encodeURIComponent(q)}&limit=20`, { signal }),
    enabled: q.length >= 2,
  });

/** The list and detail reads only: revision payloads are immutable and the candidates refetch when the picker opens. */
const invalidateModular = (qc: QueryClient) =>
  qc.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] === modularKey[0] && queryKey[1] === modularKey[1] && (queryKey[2] === 'list' || queryKey[2] === 'detail') });

/** Invalidate on success, and again on a 409 so the page reloads what changed elsewhere (the `products.api.ts` rule). */
function useModularMutation<T, R = unknown>(fn: (vars: T) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => void invalidateModular(qc),
    onError: (error) => {
      if (isApiError(error) && error.statusCode === 409) void invalidateModular(qc);
    },
  });
}

export const useCreateModularSystem = () =>
  useModularMutation((body: CreateModularSystemBody) => api<ModularSystem>('/admin/modular-systems', { method: 'POST', body }));

export const useUpdateModularSystem = (id: string) =>
  useModularMutation((body: UpdateModularSystemBody) => api<ModularSystem>(`/admin/modular-systems/${id}`, { method: 'PATCH', body }));

export const useCreateModularRevision = (id: string) =>
  useModularMutation((body: CreateModularRevisionBody) => api<ModularRevisionCreated>(`/admin/modular-systems/${id}/revisions`, { method: 'POST', body }));

export const usePutModularMapping = (id: string) =>
  useModularMutation((body: PutModularMappingBody) => api<ModularMappingWriteResult>(`/admin/modular-systems/${id}/mapping`, { method: 'PUT', body }));

/** A POST that writes nothing (MOD-1b §4): it computes the layouts and coverage. ANALYST is refused, so the page does not call it. */
export const useValidateModularSystem = (id: string) =>
  useMutation({ mutationFn: () => api<ModularValidateResult>(`/admin/modular-systems/${id}/validate`, { method: 'POST' }) });

/** A past revision's payload (the admin revision read, any status, DRAFT systems included). */
export const useModularRevisionPayload = (systemId: string, rev: number, enabled: boolean) =>
  useQuery({
    queryKey: [...modularKey, 'revision', systemId, rev],
    queryFn: async ({ signal }) => {
      const row = await api<ModularRevisionRead>(`/admin/modular-systems/${systemId}/revisions/${rev}`, { signal });
      return row.payload;
    },
    enabled,
    staleTime: Infinity,
    retry: false,
  });
