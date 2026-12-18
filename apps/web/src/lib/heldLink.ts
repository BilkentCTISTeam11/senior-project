import { useEffect, useState } from 'react';

/**
 * A signed link, held by the identity of what it points to.
 *
 * The API signs a new link on every response (the admin model's `previewUrl`, the twelve review renders; each valid
 * for 300 s). Reading the link from the latest response would reload the model or the image on every refetch, so the
 * first link of an identity is kept and a later one is taken only:
 *   - when the identity changed (another version, another render);
 *   - after a load error (the link had expired), once: with `refresh` the holder asks for a fresh link itself, without
 *     it the holder takes the link a later response brings (it never triggers a request on its own);
 *   - with `ttlMs`, when the held link is that old and was never loaded (`onLoaded` not called): the next link offered
 *     replaces it before it is tried.
 * A second load error ends in `failed`; `retry` starts over with the next link offered.
 */
export interface HeldLink {
  identity: string;
  url: string | null;
  /** 0 for the first link of the identity, 1 for the link taken after a load error. */
  attempt: number;
  /** `waiting`: the link failed to load and the next one has not arrived. */
  state: 'ready' | 'waiting' | 'failed';
}

interface Held extends HeldLink {
  /** While `waiting`: the link that was on offer when the error happened; only a different one is the "next" link. */
  seen: string | null;
  loaded: boolean;
  expired: boolean;
}

/** What a `refresh` resolves with: the fresh link and the identity it belongs to, or null when the request failed. */
export type FreshLink = { identity: string; url: string | null } | null;

const first = (identity: string, url: string | null, attempt = 0): Held => ({ identity, url, attempt, state: 'ready', seen: null, loaded: false, expired: false });

export function useHeldLink(
  identity: string,
  offered: string | null,
  { refresh, ttlMs }: { refresh?: () => Promise<FreshLink>; ttlMs?: number } = {},
): { link: HeldLink; onLoadError: () => void; onLoaded: () => void; retry: () => void } {
  const [held, setHeld] = useState<Held>(() => first(identity, offered));
  let link = held;
  if (held.identity !== identity || (held.state === 'ready' && held.url === null && offered !== null)) {
    // Another version or render, or the first link of one that had none.
    link = first(identity, offered);
  } else if (held.state === 'waiting' && offered !== null && offered !== held.seen) {
    // The link a response brought after the load error.
    link = first(identity, offered, held.attempt + 1);
  } else if (held.state === 'ready' && held.expired && offered !== null && offered !== held.url) {
    // Never loaded and past its lifetime: not worth trying.
    link = first(identity, offered, held.attempt);
  }
  if (link !== held) setHeld(link);

  const { url, state, loaded } = link;
  useEffect(() => {
    if (!ttlMs || url === null || state !== 'ready' || loaded) return;
    const timer = setTimeout(() => setHeld((h) => (h.identity === identity && h.url === url && h.state === 'ready' && !h.loaded ? { ...h, expired: true } : h)), ttlMs);
    return () => clearTimeout(timer);
  }, [ttlMs, identity, url, state, loaded]);

  const onLoaded = () => setHeld((h) => (h.identity === identity && h.state === 'ready' && !h.loaded ? { ...h, loaded: true, expired: false } : h));

  const onLoadError = () => {
    if (link.state !== 'ready') return;
    if (link.attempt > 0) {
      setHeld({ ...link, state: 'failed' });
      return;
    }
    if (!refresh) {
      // A later response already brought a newer link: take it now. Otherwise wait for the next one.
      setHeld(offered !== null && offered !== link.url ? first(identity, offered, 1) : { ...link, state: 'waiting', seen: offered });
      return;
    }
    setHeld({ ...link, state: 'waiting', seen: offered });
    const settle = (next: (h: Held) => Held) => setHeld((h) => (h.identity === identity && h.state === 'waiting' ? next(h) : h));
    refresh().then(
      (fresh) => {
        if (!fresh) settle((h) => ({ ...h, state: 'failed' }));
        // A changed identity is picked up by the render above; only the same one takes the fresh link here.
        else if (fresh.identity === identity) settle(() => first(identity, fresh.url, 1));
      },
      () => settle((h) => ({ ...h, state: 'failed' })),
    );
  };

  /** After `failed` (or while `waiting`): start over with the next link offered. The caller asks for it (a refetch). */
  const retry = () => setHeld((h) => (h.identity === identity && h.state !== 'ready' ? { ...h, attempt: 0, state: 'waiting', seen: h.state === 'failed' ? offered : h.seen } : h));

  return { link, onLoadError, onLoaded, retry };
}
