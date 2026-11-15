import { useCallback, useEffect, useRef, useState } from 'react';
import type { PhotoSet, PhotoUpload } from '../../../vendor/photoModel.api';

interface Held {
  /** The set the files belong to: the one the upload's answer named. */
  setId: string;
  /** The set the page showed when the files were sent (a create or a replace makes another one); null for none. */
  sentFrom: string | null;
  urls: ReadonlyMap<number, string>;
}

/**
 * OC-10a part 12: the photos this page uploaded, as object URLs by their number in the set, for the compare view. These
 * files are exactly what was encoded and stored, so the compare view shows them first and fetches nothing for them; a
 * photo uploaded elsewhere or before the page was opened is fetched from the API's photo route (`PhotoModelCompare`).
 *
 * Review of f25b24c6 (m2): the files belong to the set the upload's answer names, and to no other. They are shown only
 * while the page's set is that set; until the page has read it, the page may still show the set from before the upload
 * (or none), and the files wait. Once the page shows a third set (replaced by another member, expired), they are dropped.
 * An upload whose answer names no set holds nothing. An append to the held set adds behind; any other upload starts over.
 * Every URL is revoked when it is dropped and when the page goes.
 */
export function useSentPhotos(set: PhotoSet | null): {
  urlOf: (index: number) => string | null;
  onSent: (mode: 'create' | 'replace' | 'append', photos: readonly PhotoUpload[], firstIndex: number, setId: string | null) => void;
} {
  const [held, setHeld] = useState<Held | null>(null);
  const currentSet = set?.id ?? null;

  // Drop the files once the page shows a set that is neither theirs nor the one from before the upload (state adjusted
  // while rendering).
  if (held && currentSet !== held.setId && currentSet !== held.sentFrom) setHeld(null);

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
    (mode: 'create' | 'replace' | 'append', photos: readonly PhotoUpload[], firstIndex: number, setId: string | null) => {
      if (setId === null) {
        setHeld(null);
        return;
      }
      const before = committed.current;
      const urls = new Map(mode === 'append' && before?.setId === setId ? before.urls : []);
      photos.forEach((photo, offset) => urls.set(firstIndex + offset, URL.createObjectURL(photo.blob)));
      setHeld({ setId, sentFrom: currentSet, urls });
    },
    [currentSet],
  );

  const urlOf = useCallback((index: number) => (held && held.setId === currentSet ? held.urls.get(index) ?? null : null), [held, currentSet]);
  return { urlOf, onSent };
}
