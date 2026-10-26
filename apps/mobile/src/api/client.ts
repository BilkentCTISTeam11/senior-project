import { createKeyifClient, unwrap, type Me } from '@keyif/api-client';
import { useQuery } from '@tanstack/react-query';
import { Platform } from 'react-native';
import { queryClient } from './queryClient';
import { refetchVendorStatus } from '../vendor/status';
import { API_URL } from '../config';
import { getSessionVersion, signOutSuspended, useSession } from '../auth/session';
import { fetchWithoutNativeCacheBuster } from './nativeFetch';

export const client: ReturnType<typeof createKeyifClient> = createKeyifClient({
  baseUrl: API_URL.replace(/\/api\/v1\/?$/, ''),
  getAccessToken: () => useSession.getState().getValidAccessToken(),
  refreshAccessToken: () => useSession.getState().refresh(),
  onUnauthorized: () => useSession.getState().onUnauthorized(),
  fetch: async (input, init) => {
    const session = useSession.getState();
    const version = getSessionVersion();
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const currentRequest = session.status === 'authenticated' && !!session.accessToken &&
      headers.get('Authorization') === `Bearer ${session.accessToken}`;
    const response = await fetchWithoutNativeCacheBuster(input, init);
    if (currentRequest && version === getSessionVersion() && response.status === 403) {
      // Leave the original body for openapi-fetch/unwrap. Auth requests use the transport directly.
      const body: unknown = await response.clone().json().catch(() => null);
      if (session.principal?.role === 'VENDOR_USER') refetchVendorStatus(queryClient, response.status, body);
      if (body && typeof body === 'object' && 'code' in body && body.code === 'ACCOUNT_SUSPENDED') {
        await signOutSuspended(version);
      }
    }
    return response;
  },
});

export function useMe() {
  const authenticated = useSession((state) => state.status === 'authenticated');
  // Reattach to the new cache entry even when an account switch keeps the same role/status.
  const principal = useSession((state) => state.principal);
  return useQuery({
    queryKey: ['me'],
    queryFn: () => unwrap<Me>(client.GET('/api/v1/users/me')),
    enabled: authenticated && !!principal,
    refetchOnWindowFocus: Platform.OS === 'web' ? true : 'always',
  });
}
