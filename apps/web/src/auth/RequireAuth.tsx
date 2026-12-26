import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useLocation } from 'react-router';
import { NavigateToSurface } from '../surface/crossSurface';
import { type Role, usePrincipal, useRestoringSession } from './auth.store';
import { GuestGate } from './GuestGate';

/**
 * FR-ACC-08: a guest attempting an account-only action sees the sign-in prompt that
 * explains what the account is for, then returns to the attempted action.
 */
export function RequireAuth({ children, feature }: { children: ReactNode; feature?: 'rooms' | 'messages' | 'profile' | 'favorites' | 'checkout' }) {
  const { t } = useTranslation();
  const principal = usePrincipal();
  const restoring = useRestoringSession();
  if (!principal && restoring) return <p role="status" className="p-6 text-sm text-ink-500">{t('common.loading')}</p>;
  if (!principal) return <GuestGate feature={feature ?? 'rooms'} />;
  return <>{children}</>;
}

/**
 * Vendor and admin accounts have no customer side: the storefront, rooms and the customer editor send them to their
 * own console (vendor portal or admin panel), whatever the vendor status, team role or admin role (the API refuses
 * their customer calls too). Once the hosts are split (P5) that console is on the partner or admin host.
 */
export function CommerceOnly({ children }: { children: ReactNode }) {
  const principal = usePrincipal();
  if (principal?.role === 'VENDOR_USER') return <NavigateToSurface surface="partner" to="/vendor" />;
  if (principal?.role === 'ADMIN') return <NavigateToSurface surface="admin" to="/admin" />;
  return <>{children}</>;
}

/** FR-ACC-04 on the client: wrong role → redirect (server still enforces). */
export function RequireRole({ children, roles }: { children: ReactNode; roles: Role[] }) {
  const { t } = useTranslation();
  const principal = usePrincipal();
  const restoring = useRestoringSession();
  const location = useLocation();
  if (!principal && restoring) return <p role="status" className="p-6 text-sm text-ink-500">{t('common.loading')}</p>;
  if (!principal) return <Navigate to="/login" state={{ returnTo: location.pathname }} replace />;
  if (!roles.includes(principal.role)) return <Navigate to="/" replace />;
  return <>{children}</>;
}
