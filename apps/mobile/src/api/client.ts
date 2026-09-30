import { createKeyifClient, unwrap, type Me } from '@keyif/api-client';
import { useQuery } from '@tanstack/react-query';
import { Platform } from 'react-native';
import { API_URL } from '../config';
import { useSession } from '../auth/session';
import { fetchWithoutNativeCacheBuster } from './nativeFetch';

export const client: ReturnType<typeof createKeyifClient> = createKeyifClient({
  baseUrl: API_URL.replace(/\/api\/v1\/?$/, ''),
  getAccessToken: () => useSession.getState().getValidAccessToken(),
  refreshAccessToken: () => useSession.getState().refresh(),
  onUnauthorized: () => useSession.getState().onUnauthorized(),
  fetch: fetchWithoutNativeCacheBuster,
});

export function useMe() {
  const authenticated = useSession((state) => state.status === 'authenticated');
  return useQuery({
    queryKey: ['me'],
    queryFn: () => unwrap<Me>(client.GET('/api/v1/users/me')),
    enabled: authenticated,
    refetchOnWindowFocus: Platform.OS === 'web' ? true : 'always',
  });
}
