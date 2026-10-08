import type { Principal } from './session';
import { safeReturnTo } from './returnTo';

export type Role = Principal['role'] | undefined;
export const isCustomer = (role: Role) => role !== 'VENDOR_USER' && role !== 'ADMIN';
export function shellHome(role: Role): '/(vendor)/vendor' | '/(admin)/admin' | '/' {
  return role === 'VENDOR_USER' ? '/(vendor)/vendor' : role === 'ADMIN' ? '/(admin)/admin' : '/';
}
export function loginDestination(role: Role, returnTo: unknown): `/${string}` {
  const destination = safeReturnTo(returnTo);
  if (role === 'VENDOR_USER' && /^\/messages\/[^/?#]+$/.test(destination) && destination !== '/messages/new') return destination;
  return isCustomer(role) ? destination : shellHome(role);
}

export function settingsDestination(role: Role): '/settings' | '/(vendor)/vendor-more' | '/(admin)/admin-more' {
  return role === 'VENDOR_USER' ? '/(vendor)/vendor-more' : role === 'ADMIN' ? '/(admin)/admin-more' : '/settings';
}
