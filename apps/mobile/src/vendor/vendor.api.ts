import { unwrap, type VendorMe } from '@keyif/api-client';
import { useQuery } from '@tanstack/react-query';
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef } from 'react';
import { client } from '../api/client';
import { useSession } from '../auth/session';
import { vendorMeKey } from './status';

export function useVendorMe() {
  const principal = useSession((state) => state.principal);
  const authenticated = useSession((state) => state.status === 'authenticated');
  const enabled = authenticated && principal?.role === 'VENDOR_USER';
  const query = useQuery({
    queryKey: vendorMeKey,
    queryFn: () => unwrap<VendorMe>(client.GET('/api/v1/vendor/me')),
    enabled,
    staleTime: 0,
    refetchOnWindowFocus: 'always',
  });
  const refetch = query.refetch;
  const firstFocus = useRef(true);
  useFocusEffect(useCallback(() => {
    if (!enabled) return;
    if (firstFocus.current) { firstFocus.current = false; return; }
    void refetch();
  }, [enabled, refetch]));
  return query;
}
