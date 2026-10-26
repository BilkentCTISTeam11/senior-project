import { createContext, type ReactNode, useContext } from 'react';
import { type AccountStatus } from '../components/ui/StatusBadge';
import { type VendorMe } from './vendor.api';

/**
 * What the current vendor account may do. Mirrors the API's TenantGuard (which stays the authority):
 *  - draft work (create/edit products, locations) needs PENDING or APPROVED; REJECTED and SUSPENDED are read-only,
 *  - publishing needs APPROVED,
 *  - owner-only settings (plan, store identity, team) need the OWNER role.
 */
export interface VendorAccess {
  vendor: VendorMe;
  status: AccountStatus;
  canWrite: boolean;
  canPublish: boolean;
  readOnly: boolean;
  isOwner: boolean;
}

export function accessFor(vendor: VendorMe): VendorAccess {
  const { status } = vendor;
  return {
    vendor,
    status,
    canWrite: status === 'PENDING' || status === 'APPROVED',
    canPublish: status === 'APPROVED',
    readOnly: status === 'REJECTED' || status === 'SUSPENDED',
    isOwner: vendor.memberRole === 'OWNER',
  };
}

const Ctx = createContext<VendorAccess | null>(null);

export function VendorAccessProvider({
  vendor,
  children,
}: {
  vendor: VendorMe;
  children: ReactNode;
}) {
  return <Ctx.Provider value={accessFor(vendor)}>{children}</Ctx.Provider>;
}

/** For components shared with the end-user app (e.g. the message thread): null outside the vendor portal. */
export const useOptionalVendorAccess = (): VendorAccess | null => useContext(Ctx);

export function useVendorAccess(): VendorAccess {
  const value = useContext(Ctx);
  if (!value) throw new Error('useVendorAccess must be used inside the vendor portal layout');
  return value;
}
