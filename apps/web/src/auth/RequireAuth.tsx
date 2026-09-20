import { type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';
import { type Role, usePrincipal } from './auth.store';
import { GuestGate } from './GuestGate';

/**
 * FR-ACC-08: a guest attempting an account-only action sees the sign-in prompt that
 * explains what the account is for, then returns to the attempted action.
 */
export function RequireAuth({ children, feature }: { children: ReactNode; feature?: 'rooms' | 'messages' | 'profile' | 'favorites' }) {
  const principal = usePrincipal();
  if (!principal) return <GuestGate feature={feature ?? 'rooms'} />;
  return <>{children}</>;
}

/** FR-ACC-04 on the client: wrong role → redirect (server still enforces). */
export function RequireRole({ children, roles }: { children: ReactNode; roles: Role[] }) {
  const principal = usePrincipal();
  const location = useLocation();
  if (!principal) return <Navigate to="/login" state={{ returnTo: location.pathname }} replace />;
  if (!roles.includes(principal.role)) return <Navigate to="/" replace />;
  return <>{children}</>;
}
