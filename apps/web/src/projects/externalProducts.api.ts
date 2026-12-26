import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';

/** PRO-V1-8: a project's products from outside Renoda (shapes follow `ExternalProductResponse` in packages/api-client). */
export const EXTERNAL_KINDS = ['GENERAL', 'RUG', 'TABLE', 'CHAIR'] as const;
export type ExternalKind = (typeof EXTERNAL_KINDS)[number];
export const EXTERNAL_ANCHORS = ['FLOOR', 'WALL', 'CEILING'] as const;
export type ExternalAnchor = (typeof EXTERNAL_ANCHORS)[number];

/** What the form writes; sizes in metres, price in TRY. */
export interface ExternalProductBody {
  name: string;
  kind: ExternalKind;
  anchor: ExternalAnchor;
  width: number;
  depth: number;
  height: number;
  price: number | null;
  supplierName: string | null;
  link: string | null;
}
export interface ExternalProduct extends ExternalProductBody {
  id: string;
  linkHost: string | null;
  photoUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

const base = (projectId: string) => `/projects/${projectId}/external-products`;
const key = (projectId: string) => ['projects', projectId, 'external-products'] as const;

export const useExternalProducts = (projectId: string, enabled: boolean, options: { refetchOnWindowFocus?: 'always' } = {}) =>
  useQuery({ queryKey: key(projectId), queryFn: () => api<ExternalProduct[]>(base(projectId)), enabled, ...options });

function useWrite<V, R>(projectId: string, fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: key(projectId) }),
        // PRO-V1-24: a moodboard tile shows its name and photo, and goes with it. Read again only where a board is on the screen.
        qc.invalidateQueries({ queryKey: ['projects', projectId, 'moodboard'] }),
        // The editor reads the same products per design (`designExternalKey`); never the design itself, which may be open with unsaved work.
        qc.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] === 'design' && queryKey[2] === 'external-products' }),
      ]),
  });
}

/** Creates without an id, edits with one. */
export const useSaveExternalProduct = (projectId: string) =>
  useWrite(projectId, ({ id, body }: { id: string | null; body: ExternalProductBody }) =>
    id
      ? api<ExternalProduct>(`${base(projectId)}/${id}`, { method: 'PATCH', body })
      : api<ExternalProduct>(base(projectId), { method: 'POST', body }),
  );
export const useDeleteExternalProduct = (projectId: string) =>
  useWrite(projectId, (id: string) => api<void>(`${base(projectId)}/${id}`, { method: 'DELETE' }));
export const useUploadExternalPhoto = (projectId: string) =>
  useWrite(projectId, ({ id, file }: { id: string; file: File }) => {
    const form = new FormData();
    form.append('photo', file, file.name);
    return api<ExternalProduct>(`${base(projectId)}/${id}/photo`, { method: 'PUT', body: form });
  });
export const useDeleteExternalPhoto = (projectId: string) =>
  useWrite(projectId, (id: string) => api<void>(`${base(projectId)}/${id}/photo`, { method: 'DELETE' }));
