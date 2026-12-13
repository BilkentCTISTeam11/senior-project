import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { type AccountStatus } from '../components/ui/StatusBadge';

export type VendorMemberRole = 'OWNER' | 'MEMBER';

export interface VendorMe {
  id: string;
  companyName: string;
  slug: string;
  status: AccountStatus;
  decisionReason: string | null;
  decidedAt: string | null;
  memberRole: VendorMemberRole;
  commerceAvailable?: boolean;
  locations: {
    id: string;
    name: string;
    address: string;
    city: string;
    district: string | null;
    latitude: number | null;
  }[];
  _count: { products: number; inquiries: number };
  entitlements: {
    plan: { name: string; code: string };
    /** S4-01: the panel shows no plan name or price (the panel demo store). */
    planHidden?: boolean;
    activeListings: { used: number; limit: number | null };
  };
}

export const vendorMeKey = ['vendor', 'me'] as const;
export const useVendorMe = () =>
  useQuery({ queryKey: vendorMeKey, queryFn: () => api<VendorMe>('/vendor/me') });
