import { useCallback, useEffect, useRef, useState } from 'react';
import type { PhotoSet, PhotoUpload } from '../../../vendor/photoModel.api';

interface Held {
  /** The set the files belong to, once the page has read it; null until then. */
  setId: string | null;
  /** The set the page showed when the files were sent: a create or a replace makes another one. */
  sentTo: string | null;
  urls: ReadonlyMap<number, string>;
}

/**
 * OC-10a part 12: the photos this page uploaded, as object URLs by their number in the set, for the compare view. The
 * API has no route that serves a stored product photo to its vendor, so these files (exactly what was encoded and
 * stored) are the only pictures of the set the page can show; a photo uploaded elsewhere or before the page was opened
 * is shown by its number and view only.
 *
 * A create or a replace starts over; an append adds behind. The files belong to the set the page reads after the
 * upload: when the product's set is another one (replaced by another member, expired), they are dropped. Every URL is
 * revoked when it is dropped and when the page goes.
 */
export function useSentPhotos(set: PhotoSet | null): {
  urlOf: (index: number) => string | null;
  onSent: (mode: 'create' | 'replace' | 'append', photos: readonly PhotoUpload[], firstIndex: number) => void;
} {
  const [held, setHeld] = useState<Held | null>(null);
  const currentSet = set?.id ?? null;

  // Adopt the set the files went to, or drop them when the product's set is another one (state adjusted while rendering).
  if (held && held.setId === null && currentSet !== null && currentSet !== held.sentTo) setHeld({ ...held, setId: currentSet });
  else if (held && held.setId !== null && currentSet !== held.setId) setHeld(null);

  // What is committed, for `onSent` and for revoking: an object URL is made and revoked outside any state updater.
  const committed = useRef<Held | null>(null);
  useEffect(() => {
    const before = committed.current;
    if (before) for (const [index, url] of before.urls) if (held?.urls.get(index) !== url) URL.revokeObjectURL(url);
    committed.current = held;
  }, [held]);
  useEffect(
    () => () => {
      for (const url of committed.current?.urls.values() ?? []) URL.revokeObjectURL(url);
      committed.current = null;
    },
    [],
  );

  const onSent = useCallback(
    (mode: 'create' | 'replace' | 'append', photos: readonly PhotoUpload[], firstIndex: number) => {
      const before = committed.current;
      const urls = new Map(mode === 'append' && before ? before.urls : []);
      photos.forEach((photo, offset) => urls.set(firstIndex + offset, URL.createObjectURL(photo.blob)));
      setHeld({ setId: mode === 'append' ? before?.setId ?? currentSet : null, sentTo: currentSet, urls });
    },
    [currentSet],
  );

  const urlOf = useCallback((index: number) => (held && held.setId !== null && held.setId === currentSet ? held.urls.get(index) ?? null : null), [held, currentSet]);
  return { urlOf, onSent };
}
