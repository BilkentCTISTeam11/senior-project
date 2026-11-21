import type { components } from '../../../../packages/api-client/src/schema';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, isApiError } from '../api/client';
import { categoryTreeKey } from '../catalog/categories.api';
import { type HomeModuleType, type ModuleState, type ResolvedModule } from '../catalog/home.api';

/** Faz 4 — content & platform: categories (A12), home curation (A13), policies (A17), settings & status (A18). */

export type RoomType = components['schemas']['RoomType'];
/** Room types a category can be tied to. TERRACE and GARDEN are not listed: the catalogue maps them to OUTDOOR before category filters. */
export const CATEGORY_ROOM_TYPES: RoomType[] = ['LIVING', 'DINING', 'KITCHEN', 'BEDROOM', 'KIDS', 'BATHROOM', 'WC', 'HALLWAY', 'STUDY', 'LAUNDRY', 'ENTRANCE', 'OUTDOOR', 'OFFICE', 'RETAIL', 'HOSPITALITY', 'GYM', 'CLINIC', 'SCHOOL', 'WAREHOUSE'];
export type CategoryStatus = 'ACTIVE' | 'HIDDEN';
export type FieldType = 'SELECT' | 'MULTI_SELECT' | 'NUMBER_UNIT' | 'TEXT';
export const FIELD_TYPES: FieldType[] = ['SELECT', 'MULTI_SELECT', 'NUMBER_UNIT', 'TEXT'];

export interface AdminCategory {
  id: string;
  name: string;
  /** English name; null shows the Turkish one in English. */
  nameEn: string | null;
  roomTypes: RoomType[];
  slug: string;
  parentId: string | null;
  depth: number;
  sortOrder: number;
  status: CategoryStatus;
  products: number;
  liveProducts: number;
  fields: number;
  children: number;
}

export interface CategoryField {
  id: string;
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  options: string[];
  sortOrder: number;
}

export interface CategoryDetail extends Omit<AdminCategory, 'products' | 'liveProducts' | 'fields' | 'children'> {
  parent: { id: string; name: string } | null;
  fields: CategoryField[];
}

export type { HomeModuleType, ModuleState, ResolvedModule };
export const HOME_MODULE_TYPES: HomeModuleType[] = ['HERO', 'FEATURED_VENDORS', 'EDITORS_PICK', 'NEW_ARRIVALS', 'BY_ROOM'];
export type HomeModuleStatus = 'DRAFT' | 'ACTIVE' | 'ARCHIVED';

export interface HomeModuleConfig {
  linkUrl?: string;
  linkLabel?: string;
  vendorIds?: string[];
  productIds?: string[];
  days?: number;
  limit?: number;
  rooms?: { label: string; query: string }[];
}

export interface HomeModule {
  id: string;
  type: HomeModuleType;
  title: string;
  subtitle: string | null;
  sortOrder: number;
  status: HomeModuleStatus;
  startsAt: string | null;
  endsAt: string | null;
  config: HomeModuleConfig;
  updatedAt: string;
  state: ModuleState;
}

export interface HomeOverview {
  modules: HomeModule[];
  lookup: { products: { id: string; name: string; live: boolean }[]; vendors: { id: string; companyName: string; status: string }[] };
  checks: { missingImages: number; offlineProducts: number; expiredModules: number };
}

export interface PolicyRule {
  title: string;
  detail: string;
  required: boolean;
}

export interface PolicyVersion {
  id: string;
  policyId: string;
  version: string;
  status: 'DRAFT' | 'ACTIVE' | 'ARCHIVED';
  summary: string;
  rules: PolicyRule[];
  createdAt: string;
  publishedAt: string | null;
}

export interface PolicyRow {
  id: string;
  key: string;
  title: string;
  active: PolicyVersion | null;
  draft: PolicyVersion | null;
}

export interface PolicyDetail {
  id: string;
  key: string;
  title: string;
  versions: PolicyVersion[];
}

export interface SettingValues {
  'sla.vendorApplicationHours': number;
  'sla.productReviewHours': number;
  'sla.reportHours': number;
  'risk.highFailedChecks': number;
  'locale.default': 'tr' | 'en';
  'notify.newVendorApplication': 'email' | 'off';
  'notify.newAppeal': 'email' | 'off';
  'cost.visualSearchPer1000': number;
  'cost.aiPer1000': number;
  'cost.modelJob': number;
  'budget.aiMonthly': number;
}

export type SettingDefinition = { kind: 'int'; default: number; min: number; max: number } | { kind: 'enum'; default: string; values: string[] };

export interface SettingsResponse {
  values: SettingValues;
  definitions: Record<keyof SettingValues, SettingDefinition>;
  updated: { key: string; updatedAt: string; updatedById: string | null }[];
}

export type ServiceState = 'ok' | 'configured' | 'degraded' | 'down' | 'not_configured';
export interface SystemStatus {
  checkedAt: string;
  services: { key: string; state: ServiceState; metrics?: Record<string, number | string> }[];
}

const key = ['admin', 'content'] as const;

/** `alsoInvalidate`: other screens whose data depends on this write. */
function useContentMutation<T, R = unknown>(fn: (vars: T) => Promise<R>, scope: string, alsoInvalidate: readonly (readonly string[])[] = []) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [...key, scope] });
      for (const other of alsoInvalidate) void qc.invalidateQueries({ queryKey: other });
    },
    onError: (error) => {
      if (isApiError(error) && error.statusCode === 409) void qc.invalidateQueries({ queryKey: [...key, scope] });
    },
  });
}

// A12 — categories
/**
 * CV2-16a: a category write also refreshes the public and sparse category trees (`['categories']` and `['categories', 'sparse']`,
 * one prefix), which the catalogue, the pickers and the name lookups read.
 */
const categoryTrees = [categoryTreeKey] as const;
export const useAdminCategories = () => useQuery({ queryKey: [...key, 'categories'], queryFn: () => api<AdminCategory[]>('/admin/categories') });
export const useAdminCategory = (id: string | undefined) =>
  useQuery({ queryKey: [...key, 'categories', id], queryFn: () => api<CategoryDetail>(`/admin/categories/${id}`), enabled: Boolean(id) });

export const useCreateCategory = () =>
  useContentMutation((body: { name: string; nameEn?: string | null; roomTypes?: RoomType[]; parentId?: string | null }) => api<AdminCategory>('/admin/categories', { method: 'POST', body }), 'categories', categoryTrees);
export const useUpdateCategory = () =>
  useContentMutation(
    ({ id, ...body }: { id: string; name?: string; nameEn?: string | null; roomTypes?: RoomType[]; slug?: string; parentId?: string | null; status?: CategoryStatus }) =>
      api(`/admin/categories/${id}`, { method: 'PATCH', body }),
    'categories',
    categoryTrees,
  );
export const useReorderCategories = () => useContentMutation((ids: string[]) => api('/admin/categories/reorder', { method: 'POST', body: { ids } }), 'categories', categoryTrees);
export const useDeleteCategory = () => useContentMutation((id: string) => api(`/admin/categories/${id}`, { method: 'DELETE' }), 'categories', categoryTrees);

export type FieldInput = { key: string; label: string; type: FieldType; required: boolean; options: string[] };
export const useSaveField = () =>
  useContentMutation(
    ({ categoryId, fieldId, ...body }: FieldInput & { categoryId: string; fieldId?: string }) =>
      api(`/admin/categories/${categoryId}/fields${fieldId ? `/${fieldId}` : ''}`, { method: fieldId ? 'PATCH' : 'POST', body }),
    'categories',
  );
export const useDeleteField = () =>
  useContentMutation(({ categoryId, fieldId }: { categoryId: string; fieldId: string }) => api(`/admin/categories/${categoryId}/fields/${fieldId}`, { method: 'DELETE' }), 'categories');

// A13 — home curation
export const useHomeModules = () => useQuery({ queryKey: [...key, 'home'], queryFn: () => api<HomeOverview>('/admin/home-modules') });
export const useHomePreview = () => useQuery({ queryKey: [...key, 'home', 'preview'], queryFn: () => api<ResolvedModule[]>('/admin/home-modules/preview') });

export const useCreateHomeModule = () =>
  useContentMutation((body: { type: HomeModuleType; title: string; subtitle?: string; config: HomeModuleConfig }) => api<HomeModule>('/admin/home-modules', { method: 'POST', body }), 'home');
export const useUpdateHomeModule = () =>
  useContentMutation(
    ({ id, ...body }: { id: string; title?: string; subtitle?: string | null; config?: HomeModuleConfig; status?: HomeModuleStatus; startsAt?: string | null; endsAt?: string | null }) =>
      api<HomeModule>(`/admin/home-modules/${id}`, { method: 'PATCH', body }),
    'home',
  );
export const useReorderHomeModules = () => useContentMutation((ids: string[]) => api('/admin/home-modules/reorder', { method: 'POST', body: { ids } }), 'home');

// A17 — policies
export const usePolicies = () => useQuery({ queryKey: [...key, 'policies'], queryFn: () => api<PolicyRow[]>('/admin/policies') });
export const usePolicy = (id: string | undefined) =>
  useQuery({ queryKey: [...key, 'policies', id], queryFn: () => api<PolicyDetail>(`/admin/policies/${id}`), enabled: Boolean(id) });

export const useCreatePolicy = () =>
  useContentMutation(
    (body: { key: string; title: string; summary: string; rules: PolicyRule[] }) => api<PolicyRow & { draft: PolicyVersion }>('/admin/policies', { method: 'POST', body }),
    'policies',
  );
export const useNewPolicyDraft = () => useContentMutation((policyId: string) => api<PolicyVersion>(`/admin/policies/${policyId}/versions`, { method: 'POST' }), 'policies');
export const useEditPolicyDraft = () =>
  useContentMutation(
    ({ versionId, ...body }: { versionId: string; summary?: string; rules?: PolicyRule[] }) => api<PolicyVersion>(`/admin/policies/versions/${versionId}`, { method: 'PATCH', body }),
    'policies',
  );
export const usePublishPolicy = () =>
  useContentMutation((versionId: string) => api<PolicyVersion>(`/admin/policies/versions/${versionId}/publish`, { method: 'POST' }), 'policies');

// A18 — settings and status
export const useSettings = () => useQuery({ queryKey: [...key, 'settings'], queryFn: () => api<SettingsResponse>('/admin/settings') });
// Unit prices and the AI budget feed the cost page (A26), so a save also drops its cached months.
export const useSaveSettings = () =>
  useContentMutation((changes: Partial<SettingValues>) => api<{ values: SettingValues }>('/admin/settings', { method: 'PUT', body: changes }), 'settings', [['admin', 'costs']]);
export const useSystemStatus = () =>
  useQuery({ queryKey: [...key, 'status'], queryFn: () => api<SystemStatus>('/admin/system/status'), refetchInterval: 60_000 });
