import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef } from 'react';
import type { useInfiniteProducts } from '../../catalog/catalog.api';
import {
  MAX_RESTORE_PAGES,
  readCatalogScroll,
  readSurfaceLibraryScroll,
  writeCatalogScroll,
  writeSurfaceLibraryScroll,
} from '../catalogMemory';

type InfiniteProducts = ReturnType<typeof useInfiniteProducts>;

/**
 * 60-F (review B3): the scroll box of the room sheet, which a picker deep inside it cannot get as a ref. `RoomSheet`
 * owns it (`scrollRef` of its `Sheet`) and provides it here; null outside a room sheet or before it is attached.
 */
export const SheetScrollBoxContext = createContext<HTMLElement | null>(null);
export const useSheetScrollBox = (): HTMLElement | null => useContext(SheetScrollBoxContext);

/**
 * A scroll position is put back at most once per scroll box, i.e. once per opening of the sheet. In the room sheet the
 * box is shared by the library and catalogue lists of every surface: switching a tab or a chip inside an open sheet
 * keeps the place the user is at (the chips they just tapped stay in view); only a reopen restores.
 */
const restoredBoxes = new WeakSet<HTMLElement>();
function claimRestore(box: HTMLElement): boolean {
  if (restoredBoxes.has(box)) return false;
  restoredBoxes.add(box);
  return true;
}

/** Calls `onScroll` at most once per frame for scroll events of `box`; `onIntent` for user input (wheel, touch, keys). */
function useBoxScroll(box: HTMLElement | null, onScroll: () => void, onIntent: () => void) {
  useEffect(() => {
    if (!box) return;
    let frame = 0;
    const scroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        onScroll();
      });
    };
    const intents = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    box.addEventListener('scroll', scroll, { passive: true });
    for (const type of intents) box.addEventListener(type, onIntent, { passive: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      box.removeEventListener('scroll', scroll);
      for (const type of intents) box.removeEventListener(type, onIntent);
    };
  }, [box, onScroll, onIntent]);
}

/**
 * 60-D: remembers a catalogue list's scroll position per exact query (first visible card + its offset, `scrollTop` as a
 * fallback, loaded pages) and restores it once per opened scroll box: missing pages are loaded first (at most
 * MAX_RESTORE_PAGES), then the anchor card is put back at its offset. A user scroll before that cancels the restore.
 * Placeholder pages (keepPreviousData during a key change) are never recorded under the new key (S9); a query change
 * inside one mount scrolls to the top. Pages loaded by scrolling are recorded like any other (owner decision
 * 2026-11-03). Cards carry `data-product-id`.
 *
 * 60-F (review B3): moved out of `CatalogSheet` and given the scroll box as a parameter instead of owning its ref, so the
 * surface catalogue inside the room sheet can use it too. Logic otherwise unchanged.
 */
export function useCatalogScrollMemory(
  box: HTMLElement | null,
  key: string,
  products: InfiniteProducts,
  active: boolean,
  /** Changes whenever the shown list changes (view or query): the box then scrolls to the top. */
  listKey: string,
  /** False while the loaded pages' cards are not rendered yet (the surface catalogue waits for its product batch):
   * nothing is recorded and the restore waits. */
  ready = true,
): void {
  const shownPages =
    active && ready && products.data && !products.isPlaceholderData ? products.data.pages.length : 0;
  // The restore still to do; null once done, cancelled by the user, or superseded by another query. It is armed the
  // first time the list is active with its box (replace mode may open on the equivalents and switch to "Tüm katalog").
  const pending = useRef<{ key: string; anchorId: string | null; offset: number; scrollTop: number; pages: number } | null>(null);
  const armed = useRef(false);
  const boxRef = useRef<HTMLElement | null>(box);
  const latest = useRef({ key, shownPages });
  useLayoutEffect(() => {
    boxRef.current = box;
    latest.current = { key, shownPages };
  });

  const record = useCallback(() => {
    const { key: shownKey, shownPages: pagesNow } = latest.current;
    const el = boxRef.current;
    if (!el || pagesNow === 0 || pending.current) return;
    const top = el.getBoundingClientRect().top;
    let anchorId: string | null = null;
    let offset = 0;
    for (const card of el.querySelectorAll<HTMLElement>('[data-product-id]')) {
      const rect = card.getBoundingClientRect();
      if (rect.bottom > top) {
        anchorId = card.dataset.productId ?? null;
        offset = rect.top - top;
        break;
      }
    }
    writeCatalogScroll(shownKey, { anchorId, offset, scrollTop: el.scrollTop, pages: pagesNow });
  }, []);
  const cancelRestore = useCallback(() => {
    pending.current = null;
  }, []);

  // Recording: rAF-throttled passive scroll listener; user intent (wheel, touch, pointer, keys) cancels a pending restore.
  useBoxScroll(box, record, cancelRestore);

  // The unmount write uses the key of the data actually shown (refs), while the DOM is still attached.
  useLayoutEffect(() => () => record(), [record]);

  // A page added by scrolling (or "Daha fazla göster") updates the remembered page count.
  useEffect(() => {
    if (shownPages > 0) record();
  }, [shownPages, record]);

  // Another list inside one mount: back to the top, and an unfinished restore no longer applies.
  const shownList = useRef(listKey);
  useLayoutEffect(() => {
    if (shownList.current === listKey) return;
    shownList.current = listKey;
    pending.current = null;
    if (boxRef.current) boxRef.current.scrollTop = 0;
  }, [listKey]);

  // Arm once, when the list first becomes active in its box (after the list-change effect above, so that switch's
  // scroll to the top does not clear it, and before the scroll events it causes are recorded).
  useLayoutEffect(() => {
    if (armed.current || !active || !box) return;
    armed.current = true;
    const saved = claimRestore(box) ? readCatalogScroll(key) : undefined;
    pending.current = saved ? { key, ...saved, pages: Math.min(saved.pages, MAX_RESTORE_PAGES) } : null;
  }, [active, key, box]);

  // Restore step 1: load the pages that were loaded before (react-query may have dropped them after gcTime). A failed
  // page is not retried in a loop: step 2 then restores with what is there.
  const { hasNextPage, isFetching, fetchNextPage, isFetchNextPageError, isError } = products;
  useEffect(() => {
    const restore = pending.current;
    if (!restore || restore.key !== key || shownPages === 0 || shownPages >= restore.pages) return;
    if (hasNextPage && !isFetching && !isFetchNextPageError) void fetchNextPage({ cancelRefetch: false });
  }, [key, shownPages, hasNextPage, isFetching, isFetchNextPageError, fetchNextPage]);

  // Restore step 2: once the pages are there (or no more exist), put the anchor card back at its offset.
  useLayoutEffect(() => {
    const restore = pending.current;
    const el = boxRef.current;
    if (!restore || !el || restore.key !== key) return;
    if (shownPages === 0) {
      // The first page failed: nothing to restore into.
      if (isError) pending.current = null;
      return;
    }
    if (shownPages < restore.pages && hasNextPage && !isFetchNextPageError) return;
    pending.current = null;
    const anchor = restore.anchorId
      ? [...el.querySelectorAll<HTMLElement>('[data-product-id]')].find((card) => card.dataset.productId === restore.anchorId)
      : undefined;
    if (anchor) {
      el.scrollTop += anchor.getBoundingClientRect().top - el.getBoundingClientRect().top - restore.offset;
    } else {
      el.scrollTop = restore.scrollTop;
    }
  }, [key, shownPages, hasNextPage, isFetchNextPageError, isError, box]);
}

/**
 * 60-F: the surface library tab's raw `scrollTop`, per `key` (`surface-lib:<target>:<group>`). Only a component mounted
 * with the library tab records it, so it never shares a key with the catalogue recorder. Restored once per box, like
 * the catalogue.
 */
export function useLibraryScrollMemory(box: HTMLElement | null, key: string | null): void {
  const latest = useRef({ box, key });
  useLayoutEffect(() => {
    latest.current = { box, key };
  });
  const record = useCallback(() => {
    const { box: el, key: shownKey } = latest.current;
    if (el && shownKey) writeSurfaceLibraryScroll(shownKey, el.scrollTop);
  }, []);
  const noop = useCallback(() => {}, []);
  useBoxScroll(key ? box : null, record, noop);
  useLayoutEffect(() => () => record(), [record]);
  const armed = useRef(false);
  useLayoutEffect(() => {
    const el = latest.current.box;
    if (armed.current || !el || !key) return;
    armed.current = true;
    if (!claimRestore(el)) return;
    const saved = readSurfaceLibraryScroll(key);
    if (saved !== undefined) el.scrollTop = saved;
  }, [box, key]);
}
