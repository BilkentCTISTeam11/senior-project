import { useCallback, useEffect, useState } from 'react';
import { API_URL } from '../config';
import { fetchWithoutNativeCacheBuster } from './nativeFetch';

/**
 * P3-2g-i (R5): the server's build-time capability keys from `GET /api/v1/health` (`capabilities`, `<name>@<version>`).
 * One fetch per app run is shared; a failed one (error, non-200, timeout) is not remembered, so the next sheet asks again.
 * A successful response without `capabilities` is remembered for the app run as an empty list. A client shows a
 * feature that needs the server (the "hangs from the ceiling" switch) only when its key is listed.
 */
export const STRUCTURE_DROP_CAPABILITY = 'structure-drop@1';
/** P3-4d: `POST /homes/:id/spaces/:spaceId/merge` ("Tek oda yap") exists. */
export const HOME_MERGE_CAPABILITY = 'home-merge@1';
/**
 * P3-5b: `home.spaces[].sessionPose`, `sessionPose`/`levelElevation`/`elevation` on a `placed: false` capture-layout item and
 * `PUT /homes/:id/capture-blocks/:sessionKey/placement`. An older API rejects the unknown keys with 400, so the uploader sends them only when listed.
 */
export const CAPTURE_BLOCKS_CAPABILITY = 'capture-blocks@1';

/**
 * P3-8a Rev 3 R3-3/R3-4: `GET /buildings/:id/massing`, the unit warnings and the room summary on `GET /buildings/:id`. The phone's building
 * entry (the "Binalarım" row, the list and the building screen) appears only when the server lists it, so an older API is never asked for buildings.
 */
export const BUILDING_MASSING_CAPABILITY = 'building-massing@1';

/** A hung request rejects after this long, which also clears the cache so the next sheet asks again. */
export const CAPABILITIES_TIMEOUT_MS = 8000;

/** `{ refresh: true }` re-reads the list at most this often (an upgraded server is noticed without a restart, a nudge loop does not hammer `/health`). */
export const CAPABILITIES_REFRESH_MIN_MS = 30_000;

let cached: Promise<readonly string[]> | null = null;
let cachedAt = 0;

/**
 * `refresh` (opt-in, for a caller that acted on an OLD answer and wants to know whether the server has been upgraded since: the uploader's
 * degraded layout body): when the shared answer is older than `CAPABILITIES_REFRESH_MIN_MS` it is read again and replaces the cache; a failed
 * re-read rejects for this caller only and leaves the previous answer in place. Everything else shares one answer per app run.
 */
export async function fetchServerCapabilities(options: { refresh?: boolean } = {}): Promise<readonly string[]> {
  if (options.refresh && cached && Date.now() - cachedAt >= CAPABILITIES_REFRESH_MIN_MS) {
    const previous = cached;
    const previousAt = cachedAt;
    cached = null;
    try {
      return await readCapabilities();
    } catch (error) {
      cached = previous;
      cachedAt = previousAt;
      throw error;
    }
  }
  return readCapabilities();
}

function readCapabilities(): Promise<readonly string[]> {
  if (!cached) cachedAt = Date.now();
  cached ??= (async () => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error('health timeout')); }, CAPABILITIES_TIMEOUT_MS);
    });
    let body: unknown;
    try {
      body = await Promise.race([(async () => {
        const response = await fetchWithoutNativeCacheBuster(`${API_URL}/health`, { signal: controller.signal });
        if (!response.ok) throw new Error(`health ${response.status}`);
        return (await response.json()) as unknown;
      })(), timeout]);
    } finally { clearTimeout(timer); }
    const list = body && typeof body === 'object' && 'capabilities' in body ? body.capabilities : undefined;
    return Array.isArray(list) ? list.filter((key): key is string => typeof key === 'string') : [];
  })().catch((error: unknown) => { cached = null; throw error; });
  return cached;
}

/** Tests: forget the shared answer. */
export function resetServerCapabilities(): void { cached = null; cachedAt = 0; }

/** True once the server reports `key`; false while loading, when the request fails or the key is missing. */
export function useServerCapability(key: string): boolean {
  const [has, setHas] = useState(false);
  useEffect(() => {
    let live = true;
    fetchServerCapabilities().then((keys) => { if (live) setHas(keys.includes(key)); }, () => { if (live) setHas(false); });
    return () => { live = false; };
  }, [key]);
  return has;
}

/**
 * `useServerCapability` cannot tell "still reading" from "absent" (both false). A screen that must not ask an old API for anything at all, and must
 * not spin forever either (the buildings list reached by a deep link), needs the states: `loading` until the shared read ends, then `present` or
 * `absent` (the server answered and does not list the key). A failed read (network error, non-200, timeout) is `error`: nothing is known, so the
 * screen offers a retry instead of claiming the server lacks the feature.
 */
export type CapabilityRead = 'loading' | 'present' | 'absent' | 'error';
export type CapabilityStatus = 'loading' | 'present' | 'absent';
export function useServerCapabilityRead(key: string): { status: CapabilityRead; retry: () => void } {
  const [status, setStatus] = useState<CapabilityRead>('loading');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    fetchServerCapabilities().then((keys) => { if (live) setStatus(keys.includes(key) ? 'present' : 'absent'); }, () => { if (live) setStatus('error'); });
    return () => { live = false; };
  }, [key, attempt]);
  const retry = useCallback(() => { setStatus('loading'); setAttempt((n) => n + 1); }, []);
  return { status, retry };
}

/** The three-state read for a caller that treats a failed read as absent. */
export function useServerCapabilityStatus(key: string): CapabilityStatus {
  const { status } = useServerCapabilityRead(key);
  return status === 'error' ? 'absent' : status;
}
