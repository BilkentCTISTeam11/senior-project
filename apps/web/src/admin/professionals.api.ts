import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, isApiError } from '../api/client';
import { type ReasonCode } from './api';

/** PRO-V1-1: the verified-professional review queue (`/admin/professionals`, area `users`). */
export type ProfessionalStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'REVOKED';
export const PROFESSIONAL_STATUSES: readonly ProfessionalStatus[] = ['PENDING', 'APPROVED', 'REJECTED', 'REVOKED'];

export interface ProfessionalRow {
  userId: string;
  name: string;
  /** Masked by the API. */
  email: string;
  /** Smoke B3: an unverified e-mail cannot be approved (the API answers PROFESSIONAL_EMAIL_UNVERIFIED). */
  emailVerified: boolean;
  title: string;
  officeName: string | null;
  city: string | null;
  status: ProfessionalStatus;
  submittedAt: string;
  decidedAt: string | null;
  documentCount: number;
}

export interface ProfessionalDetail extends Omit<ProfessionalRow, 'documentCount'> {
  accountCreatedAt: string;
  registrationNo: string | null;
  websiteUrl: string | null;
  /** Sent back with approve / reject (409 PROFESSIONAL_CHANGED when the applicant edited meanwhile). */
  updatedAt: string;
  decisionReason: string | null;
  decidedBy: string | null;
  documents: { id: string; name: string; size: number; contentType: string; createdAt: string }[];
  history: { id: string; action: string; reasonCode: string | null; note: string | null; createdAt: string; actor: string | null }[];
}

export const useProfessionalCounts = () =>
  useQuery({ queryKey: ['admin', 'professionals', 'counts'], queryFn: () => api<Record<ProfessionalStatus, number>>('/admin/professionals/counts') });

export const useProfessional = (userId: string | undefined) =>
  useQuery({
    queryKey: ['admin', 'professionals', 'detail', userId],
    queryFn: () => api<ProfessionalDetail>(`/admin/professionals/${userId}`),
    enabled: Boolean(userId),
  });

export type ProfessionalDecision =
  | { userId: string; action: 'approve'; updatedAt: string; note?: string }
  | { userId: string; action: 'reject'; updatedAt: string; reason: string; reasonCode?: ReasonCode }
  | { userId: string; action: 'revoke'; reason: string; reasonCode?: ReasonCode };

export const useProfessionalDecision = () => {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ['admin', 'professionals'] });
  return useMutation({
    mutationFn: ({ userId, action, ...body }: ProfessionalDecision) =>
      api(`/admin/professionals/${userId}/${action}`, { method: 'POST', body }),
    onSuccess: () => void refresh(),
    // 409: someone else decided, or the applicant changed the data; 404: the applicant withdrew (smoke B4). Either way the
    // queue and the panel show the current state again instead of inviting a retry that cannot succeed.
    onError: (error) => {
      if (isApiError(error) && (error.statusCode === 409 || error.statusCode === 404)) void refresh();
    },
  });
};

export const professionalDocumentLink = (userId: string, documentId: string) =>
  api<{ url: string; name: string }>(`/admin/professionals/${userId}/documents/${documentId}/link`);
