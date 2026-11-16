import { useQuery } from '@tanstack/react-query';
import { API_BASE } from './client';

/**
 * The server's build-time capability keys (`<name>@<version>`) from the public `GET /health` (`capabilities`), the same list the phone app
 * reads (apps/mobile/src/api/serverCapabilities.ts). Read once per app run; a failed or key-less answer is an empty list, so a feature
 * behind a key stays hidden rather than half-shown. Plain `fetch`: the route is public and must not trigger a token refresh.
 */
export const capabilitiesKey = ['server', 'capabilities'] as const;

async function fetchCapabilities(): Promise<string[]> {
  const res = await fetch(`${API_BASE}/health`, { credentials: 'omit' });
  if (!res.ok) throw new Error(`health ${res.status}`);
  const body: unknown = await res.json();
  const list = body && typeof body === 'object' && 'capabilities' in body ? (body as { capabilities: unknown }).capabilities : undefined;
  return Array.isArray(list) ? list.filter((key): key is string => typeof key === 'string') : [];
}

export function useServerCapability(key: string): { supported: boolean; pending: boolean } {
  const query = useQuery({ queryKey: capabilitiesKey, queryFn: fetchCapabilities, staleTime: Infinity, retry: 1 });
  return { supported: query.data?.includes(key) ?? false, pending: query.isPending };
}
