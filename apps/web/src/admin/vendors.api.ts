import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, isApiError } from '../api/client';
import { type ReasonCode } from './api';

export type VendorStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED';
export type VendorAction = 'approve' | 'reject' | 'suspend' | 'reinstate' | 'reopen';
export type DocumentKind = 'TAX_CERTIFICATE' | 'SIGNATURE_CIRCULAR' | 'AUTHORIZED_ID' | 'OTHER';
export type ChecklistItem = 'contact' | 'tax' | 'location' | 'catalog';

export const CHECKLIST_ITEMS: ChecklistItem[] = ['contact', 'tax', 'location', 'catalog'];

/** Which decisions each status offers; the server enforces the same table (409 VENDOR_TRANSITION otherwise). */
export const VENDOR_ACTIONS: Record<VendorStatus, VendorAction[]> = {
  PENDING: ['reject', 'approve'],
  APPROVED: ['suspend'],
  REJECTED: ['reopen'],
  SUSPENDED: ['reinstate'],
};

export interface AdminVendorRow {
  id: string;
  companyName: string;
  status: VendorStatus;
  decisionReason: string | null;
  decidedAt: string | null;
  createdAt: string;
  lastActivityAt: string;
  documentsRequestedAt: string | null;
  user: { email: string; name: string; emailVerified: boolean };
  locations: { id: string; name: string; city: string; district: string | null }[];
  _count: { products: number; documents: number };
  /** CV3-01b: the platform line owner (always SUSPENDED; its status never changes from the console). */
  isPlatform?: boolean;
}

export interface AdminLocation {
  id: string;
  name: string;
  address: string;
  city: string;
  district: string | null;
  latitude: number | null;
  longitude: number | null;
  pinDeviationM: number | null;
  verifiedAt: string | null;
}

export interface VendorDocumentMeta {
  id: string;
  kind: DocumentKind;
  name: string;
  size: number;
  contentType: string;
  createdAt: string;
}

export interface ChecklistEntry {
  checked: boolean;
  byId: string;
  at: string;
}

export interface AdminNoteView {
  id: string;
  body: string;
  createdAt: string;
  author: { id: string; name: string | null };
}

export interface AdminVendorDetail {
  id: string;
  companyName: string;
  slug: string;
  taxId: string;
  description: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  websiteUrl: string | null;
  status: VendorStatus;
  decisionReason: string | null;
  decidedAt: string | null;
  createdAt: string;
  reviewChecklist: Partial<Record<ChecklistItem, ChecklistEntry>> | null;
  documentsRequestedAt: string | null;
  documentsRequestNote: string | null;
  user: { email: string; name: string; emailVerified: boolean; createdAt: string };
  locations: AdminLocation[];
  plan: { code: string; name: string };
  decidedBy: { id: string; name: string } | null;
  documents: VendorDocumentMeta[];
  latestAppeal: { id: string; status: string; submittedAt: string | null } | null;
  notes: AdminNoteView[];
  _count: { products: number };
  /** CV3-01b: the platform line owner (always SUSPENDED; its status never changes from the console). */
  isPlatform?: boolean;
  planAssignmentAllowed: boolean;
}

export type AccountHealth = 'GOOD' | 'ATTENTION' | 'RISK';

export interface AdminVendorOverview {
  vendor: {
    id: string;
    companyName: string;
    slug: string;
    status: VendorStatus;
    logoUrl: string | null;
    createdAt: string;
    decidedAt: string | null;
    plan: { code: string; name: string };
    documentCount: number;
  };
  lastActivityAt: string;
  health: AccountHealth;
  healthReasons: string[];
  stats: {
    activeProducts: number;
    averageRating: number;
    ratingCount: number;
    openInquiries: number;
    averageReplyMinutes: number | null;
    repliedThreads: number;
  };
  locations: AdminLocation[];
  quotas: { key: 'products' | 'ai' | 'models' | 'visualSearch'; used: number; limit: number | null }[];
  violations: { rejectedAssets: number; rejectedReplies: number; takenDownProducts: number; messageViolations: number; decidedAppeals: number; windowDays: number };
  openAppeals: number;
  activity: { at: string; kind: string; label: string | null }[];
}

const vendorsKey = ['admin', 'vendors'] as const;

export const useVendorCounts = () =>
  useQuery({
    queryKey: [...vendorsKey, 'counts'],
    queryFn: () => api<Record<VendorStatus, number>>('/admin/vendors/counts'),
  });

export const useVendorDetail = (id: string | undefined) =>
  useQuery({
    queryKey: [...vendorsKey, 'detail', id],
    queryFn: () => api<AdminVendorDetail>(`/admin/vendors/${id}`),
    enabled: Boolean(id),
  });

export const useVendorOverview = (id: string | undefined, enabled = true) =>
  useQuery({
    queryKey: [...vendorsKey, 'overview', id],
    queryFn: () => api<AdminVendorOverview>(`/admin/vendors/${id}/overview`),
    enabled: Boolean(id) && enabled,
  });

/** Every vendor mutation refreshes the lists, the counters and the open record. */
function useVendorMutation<TVars, TResult = unknown>(fn: (vars: TVars) => Promise<TResult>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => void qc.invalidateQueries({ queryKey: vendorsKey }),
    // 409: another admin acted first; refresh so the screen shows the current state.
    onError: (error) => {
      if (isApiError(error) && error.statusCode === 409) void qc.invalidateQueries({ queryKey: vendorsKey });
    },
  });
}

export const useVendorDecision = () =>
  useVendorMutation(
    ({ id, action, reasonCode, note }: { id: string; action: VendorAction; reasonCode?: ReasonCode; note: string }) =>
      api(`/admin/vendors/${id}/${action}`, { method: 'POST', body: { reason: note || undefined, reasonCode } }),
  );

export const useChecklist = (id: string) =>
  useVendorMutation(({ item, checked }: { item: ChecklistItem; checked: boolean }) =>
    api(`/admin/vendors/${id}/checklist`, { method: 'PATCH', body: { item, checked } }),
  );

export const useAddNote = (id: string) =>
  useVendorMutation((body: string) => api<AdminNoteView>(`/admin/vendors/${id}/notes`, { method: 'POST', body: { body } }));

export const useRequestDocuments = (id: string) =>
  useVendorMutation(({ note, reasonCode }: { note: string; reasonCode?: ReasonCode }) =>
    api(`/admin/vendors/${id}/request-documents`, { method: 'POST', body: { note, reasonCode } }),
  );

/** Each call issues a 5-minute link and is written to the audit log; fetch it only when the admin opens a document. */
export const fetchDocumentLink = (vendorId: string, documentId: string) =>
  api<{ url: string; name: string; contentType: string }>(`/admin/vendors/${vendorId}/documents/${documentId}/link`);

export const fetchNextApplication = (after?: string) =>
  api<{ id: string | null }>(`/admin/vendors/next${after ? `?after=${after}` : ''}`);
