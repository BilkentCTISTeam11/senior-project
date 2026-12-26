import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiUpload } from '../api/client';
import { meQueryKey } from '../auth/auth.api';

/** Mirrors `ProfessionalTitle` (apps/api/prisma/schema.prisma). The public badge never shows it (regulated titles). */
export const PROFESSIONAL_TITLES = ['INTERIOR_ARCHITECT', 'INTERIOR_DESIGNER', 'ARCHITECT', 'OTHER'] as const;
export type ProfessionalTitle = (typeof PROFESSIONAL_TITLES)[number];
export type ProfessionalStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'REVOKED';

export interface ProfessionalDocument {
  id: string;
  name: string;
  size: number;
  contentType: string;
  createdAt: string;
}

/** `GET /users/me/professional` (PRO-V1-1). */
export interface OwnProfessionalProfile {
  title: ProfessionalTitle;
  officeName: string | null;
  city: string | null;
  registrationNo: string | null;
  websiteUrl: string | null;
  status: ProfessionalStatus;
  /** APPROVED only: the verified-professional badge. */
  verified: boolean;
  submittedAt: string;
  decidedAt: string | null;
  /** Reason of a rejection or revocation. */
  decisionReason: string | null;
  documents: ProfessionalDocument[];
  maxDocuments: number;
  editable: boolean;
  documentsEditable: boolean;
}

export interface ProfessionalInput {
  title: ProfessionalTitle;
  officeName?: string;
  city?: string;
  registrationNo?: string;
  websiteUrl?: string;
}

export const professionalQueryKey = ['me', 'professional'] as const;

export const useOwnProfessional = (enabled = true) =>
  useQuery({
    queryKey: professionalQueryKey,
    queryFn: async () => (await api<{ profile: OwnProfessionalProfile | null }>('/users/me/professional')).profile,
    enabled,
  });

/** Every change refreshes the profile and `/users/me` (its `verifiedProfessional` drives the badge). */
function useProfessionalMutation<T, R = unknown>(fn: (vars: T) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: professionalQueryKey }), qc.invalidateQueries({ queryKey: meQueryKey, exact: true })]),
  });
}

export const useSubmitProfessional = () =>
  useProfessionalMutation((body: ProfessionalInput) => api<{ profile: OwnProfessionalProfile }>('/users/me/professional', { method: 'PUT', body }));

export const useWithdrawProfessional = () => useProfessionalMutation(() => api('/users/me/professional', { method: 'DELETE' }));

export const useUploadProfessionalDocument = () =>
  useProfessionalMutation((file: File) => {
    const form = new FormData();
    form.append('file', file);
    return apiUpload<ProfessionalDocument>('/users/me/professional/documents', form);
  });

export const useRemoveProfessionalDocument = () =>
  useProfessionalMutation((id: string) => api(`/users/me/professional/documents/${id}`, { method: 'DELETE' }));

export const fetchProfessionalDocumentLink = (id: string) =>
  api<{ url: string; name: string }>(`/users/me/professional/documents/${id}/link`);
