import { Platform } from 'react-native';

// React Native's fetch polyfill turns `cache: no-store` into an `_` query parameter.
// Strict catalog endpoints reject unknown query keys, so remove that transport-only key.
const REQUEST_TIMEOUT_MS = 20_000;

// Without a timeout a request on a dead connection hangs forever (a message stays "Sending…").
function withTimeout(send: typeof globalThis.fetch): typeof globalThis.fetch {
  return (input, init) => {
    const controller = new AbortController();
    const upstream = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    if (upstream?.aborted) controller.abort();
    else upstream?.addEventListener('abort', () => controller.abort());
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    return send(input, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer));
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
