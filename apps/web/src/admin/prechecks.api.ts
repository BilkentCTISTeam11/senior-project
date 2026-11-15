import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';

/**
 * OC-09 W8: a product's pre-check history for the reviewing admin (`admin-capture-prechecks.controller.ts`): what the
 * model read from the photos and what the vendor was told of it. Admins only: the model's own route, the ratio, the
 * prompt version and the model name never reach a vendor.
 */
export interface AdminPrecheckRead {
  /** The model's own route; the proposal after the blocker rule is `vendor.route`. */
  route: string;
  complexity: string | null;
  reflective: string | null;
  blockers: string[];
  frontal: boolean | null;
  /** Width over height of the front face as read from the first photo. */
  frontRatio: number | null;
  conditions: string[];
  photoSlots: (string | null)[];
}

/** The vendor projection itself (`vendorPrecheck`): exactly what the vendor is told, with the size declared now. */
export interface AdminPrecheckVendor {
  id: string | null;
  createdAt: string;
  source: string;
  route: string;
  scanWarning: boolean;
  blockers: string[];
  size: string;
  advice: unknown;
  photos: { slots: (string | null)[]; missingFromThese: string[][] };
}

export interface AdminPrecheck {
  id: string | null;
  createdAt: string;
  source: 'PHOTOS' | 'SCAN_FRAMES' | null;
  promptVersion: string;
  model: string;
  /** Null for a row that cannot be read back. */
  read: AdminPrecheckRead | null;
  vendor: AdminPrecheckVendor | null;
  /** The two declared ratios `read.frontRatio` is compared with now. */
  declaredRatios: { widthOverHeight: number; depthOverHeight: number } | null;
}

export interface AdminPrecheckHistory {
  productId: string;
  /** The size declared now, in metres: what every `vendor.size` was compared with. */
  declared: { width: number; depth: number; height: number };
  limit: number;
  /** Newest first. */
  prechecks: AdminPrecheck[];
}

export const PRECHECK_HISTORY_LIMIT = 20;

export const useProductPrechecks = (productId: string) =>
  useQuery({
    queryKey: ['admin', 'catalog', 'product', productId, 'capture-prechecks'],
    queryFn: () => api<AdminPrecheckHistory>(`/admin/products/${productId}/capture-prechecks?limit=${PRECHECK_HISTORY_LIMIT}`),
  });
