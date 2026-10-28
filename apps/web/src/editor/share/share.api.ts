import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type paths as ApiPaths } from '../../../../../packages/api-client/src/schema';
import { api } from '../../api/client';

type Json<
  P extends keyof ApiPaths,
  M extends keyof ApiPaths[P],
  S extends number,
> = ApiPaths[P][M] extends { responses: { [K in S]: { content: { 'application/json': infer T } } } }
  ? T
  : never;
export type PublicShare = Json<'/api/v1/public/shares/{token}', 'get', 200>;
export type ShareCreated = Json<'/api/v1/designs/{id}/shares', 'post', 201>;
export type ShareList = Json<'/api/v1/designs/{id}/shares', 'get', 200>;
export type InviteCreated = Json<'/api/v1/designs/{id}/copy-invites', 'post', 201>;
export type InviteList = Json<'/api/v1/designs/{id}/copy-invites', 'get', 200>;
export type InvitePreview = Json<'/api/v1/copy-invites/{code}', 'get', 200>;
export type InviteAccepted = Json<'/api/v1/copy-invites/{code}/accept', 'post', 201>;

export const usePublicShare = (token?: string) =>
  useQuery({
    queryKey: ['public-share', token],
    queryFn: () =>
      api<PublicShare>(`/public/shares/${encodeURIComponent(token!)}`, { auth: false }),
    enabled: !!token,
    retry: false,
    staleTime: 0,
  });
export const useInvitePreview = (code?: string) =>
  useQuery({
    queryKey: ['invite-preview', code],
    queryFn: () => api<InvitePreview>(`/copy-invites/${encodeURIComponent(code!)}`),
    enabled: !!code,
    retry: false,
    staleTime: 0,
  });
export function useAcceptInvite(code?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<InviteAccepted>(`/copy-invites/${encodeURIComponent(code!)}/accept`, { method: 'POST' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['invite-preview', code] });
      void qc.invalidateQueries({ queryKey: ['rooms'] });
      void qc.invalidateQueries({ queryKey: ['designs'] });
    },
  });
}
export function useSharing(designId: string) {
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['shares', designId] });
    void qc.invalidateQueries({ queryKey: ['copy-invites', designId] });
  };
  const shares = useQuery({
    queryKey: ['shares', designId],
    queryFn: () => api<ShareList>(`/designs/${designId}/shares`),
  });
  const invites = useQuery({
    queryKey: ['copy-invites', designId],
    queryFn: () => api<InviteList>(`/designs/${designId}/copy-invites`),
  });
  const createShare = useMutation({
    mutationFn: (expiresInDays?: number) =>
      api<ShareCreated>(`/designs/${designId}/shares`, {
        method: 'POST',
        body: expiresInDays ? { expiresInDays } : {},
      }),
    onSuccess: refresh,
  });
  const revokeShare = useMutation({
    mutationFn: (id: string) => api<void>(`/shares/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });
  const createInvite = useMutation({
    mutationFn: () => api<InviteCreated>(`/designs/${designId}/copy-invites`, { method: 'POST' }),
    onSuccess: refresh,
  });
  const revokeInvite = useMutation({
    mutationFn: (id: string) => api<void>(`/copy-invites/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });
  return { shares, invites, createShare, revokeShare, createInvite, revokeInvite };
}

export function shareStatus(value: {
  active: boolean;
  revokedAt?: string | null;
  usedAt?: string | null;
}) {
  return value.usedAt ? 'used' : value.revokedAt ? 'revoked' : value.active ? 'active' : 'expired';
}
