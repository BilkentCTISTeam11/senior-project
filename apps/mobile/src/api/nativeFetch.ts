import { Platform } from 'react-native';

// React Native's fetch polyfill turns `cache: no-store` into an `_` query parameter.
// Strict catalog endpoints reject unknown query keys, so remove that transport-only key.
const REQUEST_TIMEOUT_MS = 20_000;
/** A request may ask for a longer client timeout (an AI draft can take two model calls). Never sent to the server. */
export const CLIENT_TIMEOUT_HEADER = 'X-Client-Timeout-Ms';
const MAX_TIMEOUT_MS = 300_000;

/** Reads and removes the per-request timeout header; the request is rebuilt only when the header is present. */
function takeTimeout(input: Parameters<typeof globalThis.fetch>[0], init: RequestInit | undefined) {
  const initHeaders = init?.headers ? new Headers(init.headers) : undefined;
  const fromRequest = input instanceof Request ? input.headers.get(CLIENT_TIMEOUT_HEADER) : null;
  const raw = initHeaders?.get(CLIENT_TIMEOUT_HEADER) ?? fromRequest;
  if (raw === null || raw === undefined) return { input, init, timeout: REQUEST_TIMEOUT_MS };
  const parsed = Number(raw);
  const timeout = Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, MAX_TIMEOUT_MS) : REQUEST_TIMEOUT_MS;
  if (initHeaders?.has(CLIENT_TIMEOUT_HEADER)) {
    initHeaders.delete(CLIENT_TIMEOUT_HEADER);
    init = { ...init, headers: initHeaders };
  }
  if (input instanceof Request && fromRequest !== null) {
    const headers = new Headers(input.headers);
    headers.delete(CLIENT_TIMEOUT_HEADER);
    input = new Request(input, { headers });
  }
  return { input, init, timeout };
}

// Without a timeout a request on a dead connection hangs forever (a message stays "Sending…").
function withTimeout(send: typeof globalThis.fetch): typeof globalThis.fetch {
  return (original, originalInit) => {
    const { input, init, timeout } = takeTimeout(original, originalInit);
    const controller = new AbortController();
    const upstream = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const forward = () => controller.abort();
    if (upstream?.aborted) controller.abort();
    else upstream?.addEventListener('abort', forward);
    const timer = setTimeout(() => controller.abort(), timeout);
    return send(input, { ...init, signal: controller.signal }).finally(() => {
      clearTimeout(timer);
      upstream?.removeEventListener('abort', forward);
    });
  };
}

const rawFetch: typeof globalThis.fetch = (input, init) => {
  if (Platform.OS === 'web') return globalThis.fetch(input, init);
  const request = input instanceof Request ? input : new Request(input, init);
  if (request.method !== 'GET' && request.method !== 'HEAD') return globalThis.fetch(input, init);
  const url = new URL(request.url);
  if (!/^\d+$/.test(url.searchParams.get('_') ?? '')) return globalThis.fetch(input, init);
  url.searchParams.delete('_');
  const headers = new Headers(request.headers);
  headers.set('Cache-Control', 'no-store');
  return globalThis.fetch(new Request(url.toString(), {
    method: request.method, headers, credentials: request.credentials, signal: request.signal,
  }));
};

export const fetchWithoutNativeCacheBuster = withTimeout(rawFetch);
