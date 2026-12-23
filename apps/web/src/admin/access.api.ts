import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { type AdminArea } from './nav';

export type AdminRole = 'SUPER_ADMIN' | 'MODERATOR' | 'VENDOR_OPS' | 'CONTENT_EDITOR' | 'ANALYST';
export const ADMIN_ROLES: AdminRole[] = ['SUPER_ADMIN', 'MODERATOR', 'VENDOR_OPS', 'CONTENT_EDITOR', 'ANALYST'];

export interface AdminMe {
  id: string;
  name: string;
  role: AdminRole;
  areas: AdminArea[];
  readOnly: boolean;
  commerceAvailable?: boolean;
  /** PRO-V1-8: present only while off-platform products are on. */
  externalProductsEnabled?: boolean;
}

/** A14: the signed-in admin's role and the console areas it covers (read live by the API on every request). */
export const useAdminMe = () => useQuery({ queryKey: ['admin', 'me'], queryFn: () => api<AdminMe>('/admin/me'), staleTime: 60_000 });
