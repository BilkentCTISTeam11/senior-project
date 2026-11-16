import { useQuery } from '@tanstack/react-query';
import { API_BASE } from './client';

/**
 * The server's build-time capability keys (`<name>@<version>`) from the public `GET /health` (`capabilities`), the same list the phone app
 * reads (apps/mobile/src/api/serverCapabilities.ts). Read once per app run; a failed or key-less answer is an empty list, so a feature
 * behind a key stays hidden rather than half-shown. Plain `fetch`: the route is public and must not trigger a token refresh.
 */
export const capabilitiesKey = ['server', 'capabilities'] as const;

/** A hung `/health` must not leave a page on "loading" for ever: after this the capability counts as unavailable for now. */
export const CAPABILITIES_TIMEOUT_MS = 8000;

class CapabilitiesTimeout extends Error {}

async function fetchCapabilities(): Promise<string[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CAPABILITIES_TIMEOUT_MS);
  try {
    return await readCapabilities(controller.signal);
  } catch (error) {
    if (controller.signal.aborted) throw new CapabilitiesTimeout('health timeout');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function readCapabilities(signal: AbortSignal): Promise<string[]> {
  const res = await fetch(`${API_BASE}/health`, { credentials: 'omit', signal });
  if (!res.ok) throw new Error(`health ${res.status}`);
  const body: unknown = await res.json();
  const list = body && typeof body === 'object' && 'capabilities' in body ? (body as { capabilities: unknown }).capabilities : undefined;
  return Array.isArray(list) ? list.filter((key): key is string => typeof key === 'string') : [];
}

/** `failed`: the read failed or timed out (the key is unknown, not absent); `retry` asks again, once per press. */
export function useServerCapability(key: string): { supported: boolean; pending: boolean; failed: boolean; retry: () => void } {
  const query = useQuery({
    queryKey: capabilitiesKey,
    queryFn: fetchCapabilities,
    staleTime: Infinity,
    // One quick retry for a network blip, none after a timeout (that is already 8 s): no request storm.
    retry: (count, error) => count < 1 && !(error instanceof CapabilitiesTimeout),
  });
  return { supported: query.data?.includes(key) ?? false, pending: query.isPending, failed: query.isError, retry: () => void query.refetch() };
}
