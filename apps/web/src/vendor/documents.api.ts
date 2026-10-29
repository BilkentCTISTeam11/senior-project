import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiUpload } from '../api/client';

export type VendorDocumentKind = 'TAX_CERTIFICATE' | 'SIGNATURE_CIRCULAR' | 'AUTHORIZED_ID' | 'OTHER';

export const DOCUMENT_KINDS: VendorDocumentKind[] = ['TAX_CERTIFICATE', 'SIGNATURE_CIRCULAR', 'AUTHORIZED_ID', 'OTHER'];

export interface VendorDocument {
  id: string;
  kind: VendorDocumentKind;
  name: string;
  size: number;
  contentType: string;
  createdAt: string;
}

export interface VendorDocumentsOverview {
  documents: VendorDocument[];
  maxDocuments: number;
  /** Uploads and removals are allowed only while the application is pending. */
  editable: boolean;
  /** Set when the Renoda team asked for (more) documents. */
  request: { at: string; note: string | null } | null;
}

const key = ['vendor', 'documents'] as const;

export const useVendorDocuments = () =>
  useQuery({ queryKey: key, queryFn: () => api<VendorDocumentsOverview>('/vendor/documents') });

function useDocumentsMutation<T>(fn: (vars: T) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => void qc.invalidateQueries({ queryKey: key }) });
}

export const useUploadVendorDocument = () =>
  useDocumentsMutation(({ file, kind }: { file: File; kind: VendorDocumentKind }) => {
    const form = new FormData();
    form.append('kind', kind);
    form.append('file', file);
    return apiUpload('/vendor/documents', form);
  });

export const useRemoveVendorDocument = () =>
  useDocumentsMutation((id: string) => api(`/vendor/documents/${id}`, { method: 'DELETE' }));

export const fetchVendorDocumentLink = (id: string) =>
  api<{ url: string; name: string }>(`/vendor/documents/${id}/link`);
