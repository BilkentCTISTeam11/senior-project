import { useEffect, useRef, useState } from 'react';

/** At most one progress announcement per this many ms. */
export const ANNOUNCE_MS = 5000;

/** A value that changes at most once per `ms` (the screen-reader announcement of the progress). */
export function useThrottled<T>(value: T, ms: number): T {
  const [shown, setShown] = useState(value);
  const last = useRef(0);
  useEffect(() => {
    const wait = Math.max(0, last.current + ms - Date.now());
    const id = window.setTimeout(() => {
      last.current = Date.now();
      setShown(value);
    }, wait);
    return () => window.clearTimeout(id);
  }, [value, ms]);
  return shown;
}
