import { unwrap } from '@keyif/api-client';
import { useQuery } from '@tanstack/react-query';
import { client } from '../api/client';
import { useSession } from '../auth/session';
import type { AdminArea } from './tools';

export function usePanelAdminMe() {
  const principal = useSession((state) => state.principal);
  return useQuery({
    queryKey: ['admin', 'me'],
    // This endpoint's response has no DTO in the generated schema; keep its web contract local.
    queryFn: async () => await unwrap<unknown>(client.GET('/api/v1/admin/me', {})) as { areas: AdminArea[]; readOnly: boolean },
    enabled: principal?.role === 'ADMIN',
    staleTime: 60_000,
  });
}
