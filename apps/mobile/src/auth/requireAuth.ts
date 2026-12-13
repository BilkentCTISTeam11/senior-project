import { router } from 'expo-router';
import { useSession } from './session';
import { safeReturnTo } from './returnTo';

export type GateFeature = 'rooms' | 'favorites' | 'messages' | 'profile' | 'cart';

export function requireAuth(feature: GateFeature, returnTo: string): boolean {
  if (useSession.getState().status === 'authenticated') return true;
  router.push({ pathname: '/auth/gate', params: { feature, returnTo: safeReturnTo(returnTo) } });
  return false;
}
