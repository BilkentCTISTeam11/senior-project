import { useState } from 'react';

interface Slot { mount: number; place: string | undefined; everReady: boolean; consumed: readonly string[] }

/**
 * M9-1f part 2: a `?place=` product is placed once. The WebView source keeps its query, so a WebView that is mounted again after the page
 * had come up with it (content process killed, retry) would replay the intent and add the product a second time to a design that already
 * holds it. Returns the product for the mount that is current: nothing for a mount after the page was ready with that same product.
 * Stable between mounts (a re-render never changes the source of a live WebView, which would reload it), except that before the page was
 * ever ready a changed `place` replaces the slot. A new product (the hand-off fallback) is consumed in its own right.
 */
export function useOneShotPlace(place: string | undefined, mount: number, ready: boolean): string | undefined {
  const [slot, setSlot] = useState<Slot>({ mount, place, everReady: false, consumed: [] });
  let next = slot;
  // Derived while rendering: the page was ready with this slot's product, so a later mount must not replay it.
  if (ready && (!next.everReady || (next.place && !next.consumed.includes(next.place)))) {
    next = { ...next, everReady: true, consumed: next.place && !next.consumed.includes(next.place) ? [...next.consumed, next.place] : next.consumed };
  }
  if (next.mount !== mount) next = { ...next, mount, place: place && next.consumed.includes(place) ? undefined : place };
  else if (!next.everReady && next.place !== place) next = { ...next, place };
  if (next !== slot) setSlot(next);
  return next.place;
}
