import { useEffect, useRef, useState } from 'react';
import { apiBlob } from '../api/client';

/**
 * A private file of the API, held by the identity of what it is (the sibling of `heldLink.ts` for files that need the
 * bearer token: OC-10a's renders and GLB, which are never storage links).
 *
 * An `<img>` or a loader cannot ask for such a path, so the bytes are fetched once per identity into an object URL:
 *   - a rerender or a poll that brings the same file again (even under another path) fetches nothing;
 *   - another identity aborts the pending fetch, revokes the old object URL and fetches the new file;
 *   - unmounting aborts and revokes;
 *   - a failed fetch ends in `failed`; `retry` asks once more. It never retries by itself.
 * `apiPath` null (or `enabled: false`) holds nothing: `idle`.
 */
export interface HeldBlob {
  url: string | null;
  state: 'idle' | 'loading' | 'ready' | 'failed';
  /** The failure, for a caller that tells a missing file (404) from a fault. */
  error: unknown;
  retry: () => void;
}

interface Held {
  identity: string;
  url: string | null;
  state: 'loading' | 'ready' | 'failed';
  error: unknown;
}

export function useHeldBlob(identity: string, apiPath: string | null, { enabled = true }: { enabled?: boolean } = {}): HeldBlob {
  const wanted = enabled && apiPath !== null;
  const [held, setHeld] = useState<Held | null>(null);
  const [attempt, setAttempt] = useState(0);
  // The path of the moment a fetch starts; a later path for the same identity is not a reason to fetch again.
  // Kept current by an effect declared before the fetch's, so it runs first in the same commit.
  const path = useRef(apiPath);
  useEffect(() => {
    path.current = apiPath;
  });

  useEffect(() => {
    if (!wanted || path.current === null) return;
    const controller = new AbortController();
    let url: string | null = null;
    let live = true;
    setHeld({ identity, url: null, state: 'loading', error: null });
    apiBlob(path.current, { signal: controller.signal }).then(
      (blob) => {
        if (!live) return;
        url = URL.createObjectURL(blob);
        setHeld({ identity, url, state: 'ready', error: null });
      },
      (error: unknown) => {
        if (live) setHeld({ identity, url: null, state: 'failed', error });
      },
    );
    return () => {
      live = false;
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [identity, wanted, attempt]);

  // What is held belongs to an earlier identity until the effect above has run: never show it under the new one.
  const current = wanted && held?.identity === identity ? held : null;
  return {
    url: current?.url ?? null,
    state: !wanted ? 'idle' : current?.state ?? 'loading',
    error: current?.error ?? null,
    retry: () => setAttempt((n) => n + 1),
  };
}
