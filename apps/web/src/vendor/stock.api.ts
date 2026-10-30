import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { API_BASE, api, apiUpload } from '../api/client';
import { useAuthStore } from '../auth/auth.store';

export type StockStatus = 'UNTRACKED' | 'OUT' | 'CRITICAL' | 'LIMIT' | 'OK';

export interface StockRow {
  kind: 'VARIANT' | 'PRODUCT';
  id: string;
  productId: string;
  productName: string;
  productSku: string | null;
  variantName: string | null;
  sku: string | null;
  stock: number | null;
  minStock: number | null;
  leadTimeDays: number | null;
  available: boolean | null;
  status: StockStatus;
}

export interface StockPage {
  items: StockRow[];
  page: number;
  pageSize: number;
  total: number;
  metrics: { totalSku: number; critical: number; outOfStock: number; madeToOrder: number };
}

export interface StockQuery {
  status?: StockStatus;
  q?: string;
  page?: number;
}

export interface StockUpdate {
  variantId?: string;
  productId?: string;
  stock?: number | null;
  minStock?: number | null;
  leadTimeDays?: number | null;
  available?: boolean;
}

const stockKey = ['vendor', 'stock'] as const;

export function useStock(query: StockQuery) {
  const params = new URLSearchParams();
  Object.entries(query).forEach(([key, value]) => {
    if (value !== undefined && value !== '') params.set(key, String(value));
  });
  const qs = params.toString();
  return useQuery({
    queryKey: [...stockKey, query],
    queryFn: () => api<StockPage>(`/vendor/stock${qs ? `?${qs}` : ''}`),
    placeholderData: keepPreviousData,
  });
}

export function useUpdateStock() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (items: StockUpdate[]) =>
      api<{ updated: number }>('/vendor/stock', { method: 'PATCH', body: { items } }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: stockKey });
      void client.invalidateQueries({ queryKey: ['vendor', 'products'] });
    },
  });
}

// ── CSV import (V20) ────────────────────────────────────────────────────────

export type ImportField =
  | 'name'
  | 'sku'
  | 'price'
  | 'stock'
  | 'category'
  | 'description'
  | 'brand'
  | 'widthCm'
  | 'depthCm'
  | 'heightCm'
  | 'minStock'
  | 'leadTimeDays';
export type ImportMapping = Partial<Record<ImportField, string>>;

export interface ImportColumns {
  fields: ImportField[];
  required: ImportField[];
  requiredForNewProducts: ImportField[];
}

export interface ImportUpload {
  id: string;
  filename: string;
  headers: string[];
  totalRows: number;
  suggestedMapping: ImportMapping;
  sample: string[][];
}

export interface ImportRowReport {
  line: number;
  sku: string | null;
  name: string | null;
  action: 'CREATE' | 'UPDATE_PRODUCT' | 'UPDATE_VARIANT' | null;
  level: 'OK' | 'WARNING' | 'ERROR';
  issues: { code: string; field?: ImportField }[];
}

export interface ImportValidation {
  id: string;
  counts: { total: number; ok: number; warning: number; error: number };
  creates: number;
  updates: number;
  problems: ImportRowReport[];
  preview: ImportRowReport[];
}

export interface ImportHistoryItem {
  id: string;
  filename: string;
  status: 'UPLOADED' | 'VALIDATED' | 'COMPLETED' | 'FAILED';
  totalRows: number;
  okRows: number;
  warningRows: number;
  errorRows: number;
  createdAt: string;
  completedAt: string | null;
}

const importsKey = ['vendor', 'imports'] as const;

export const useImportColumns = () =>
  useQuery({
    queryKey: [...importsKey, 'columns'],
    queryFn: () => api<ImportColumns>('/vendor/imports/columns'),
    staleTime: Infinity,
  });

export const useImportHistory = () =>
  useQuery({
    queryKey: importsKey,
    queryFn: () => api<ImportHistoryItem[]>('/vendor/imports'),
  });

export function useUploadImport() {
  return useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append('file', file);
      return apiUpload<ImportUpload>('/vendor/imports', form);
    },
  });
}

export function useValidateImport() {
  return useMutation({
    mutationFn: ({ id, mapping }: { id: string; mapping: ImportMapping }) =>
      api<ImportValidation>(`/vendor/imports/${id}/validate`, {
        method: 'POST',
        body: { mapping },
      }),
  });
}

export function useCommitImport() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<{ id: string; applied: number; counts: ImportValidation['counts'] }>(
        `/vendor/imports/${id}/commit`,
        { method: 'POST' },
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: importsKey });
      void client.invalidateQueries({ queryKey: stockKey });
      void client.invalidateQueries({ queryKey: ['vendor', 'products'] });
    },
  });
}

/** The template is a CSV, not JSON, and needs the bearer token, so it is fetched and saved as a file. */
export async function downloadImportTemplate(): Promise<void> {
  const token = useAuthStore.getState().accessToken;
  const res = await fetch(`${API_BASE}/vendor/imports/template`, {
    credentials: 'include',
    headers: token ? { authorization: `Bearer ${token}` } : undefined,
  });
  if (!res.ok) throw new Error('TEMPLATE_FAILED');
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = 'renoda-urun-sablonu.csv';
  link.click();
  URL.revokeObjectURL(url);
}
