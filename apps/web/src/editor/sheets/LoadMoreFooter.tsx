import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { useInfiniteProducts } from '../../catalog/catalog.api';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { useEditorStore } from '../editor.store';

type Paged = Pick<
  ReturnType<typeof useInfiniteProducts>,
  'data' | 'hasNextPage' | 'isFetching' | 'isFetchingNextPage' | 'isFetchNextPageError' | 'fetchNextPage'
>;

/** One screen of the scroll box ahead: the next page starts loading while the user still has a screenful to read. */
export const AUTO_LOAD_ROOT_MARGIN = '0px 0px 100% 0px';

/** A load the user asked for (scrolling to the sentinel or the button), waiting for its cards. */
interface Pending {
  listKey: string;
  /** Cards shown when it was asked for: the first new card is the one at this index. */
  count: number;
  viaButton: boolean;
  /** A render saw the fetch running; only then does "not fetching + error" mean it failed. */
  started: boolean;
}

export interface LoadMoreState {
  query: Paged;
  /** Sets the sentinel element (used as a ref callback). */
  setSentinel: (node: HTMLElement | null) => void;
  /** The button's action ("Daha fazla göster" / "Tekrar dene"). */
  load: () => void;
  enabled: boolean;
  /** Cards the last user-triggered load added, for "N ürün daha yüklendi"; null otherwise. */
  added: number | null;
}

/**
 * Owner decision 2026-11-03: scrolling near the end of a catalogue list loads the next page. A sentinel below the cards
 * is observed inside the sheet's scroll box. Each observer instance fetches at most once and is only alive while a
 * fetch is allowed (a next page exists, nothing is fetching, the last page did not fail, the list is not a placeholder,
 * the phone sheet is not at small with its content hidden), so a fetch can never be doubled; when the fetch settles (or
 * the page count changes) a new observer re-checks, which keeps loading until the sentinel is one screen out of view.
 * After an error it stops until the retry button is used.
 *
 * Only loads the user triggered (sentinel or button) are announced; a scroll-restore refill or a background refetch is
 * not. A button load moves focus to the first new card, so focus never falls to the body.
 */
export function useLoadMore(
  query: Paged,
  root: HTMLElement | null,
  listEnabled: boolean,
  /** Identifies the shown list (query/view); a change drops a pending load and its announcement. */
  listKey: string,
  /** Cards currently shown (0 while loading or a placeholder). */
  shownCount: number,
): LoadMoreState {
  const phone = !useMediaQuery('(min-width: 768px)');
  const atSmall = useEditorStore((s) => phone && s.sheetSnap === 'small');
  const enabled = listEnabled && !atSmall;
  const [sentinel, setSentinel] = useState<HTMLElement | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [announced, setAnnounced] = useState<{ listKey: string; added: number; focusIndex: number | null } | null>(null);
  const { fetchNextPage, hasNextPage, isFetching, isFetchNextPageError } = query;

  // Settle a pending user load during render (adjusting state, no effect round-trip).
  if (pending) {
    if (pending.listKey !== listKey) setPending(null);
    else if (shownCount > pending.count) {
      setPending(null);
      setAnnounced({ listKey, added: shownCount - pending.count, focusIndex: pending.viaButton ? pending.count : null });
    } else if (isFetching && !pending.started) setPending({ ...pending, started: true });
    else if (pending.started && !isFetching && (isFetchNextPageError || !hasNextPage)) setPending(null);
  }

  // Focus the first new card after a button load (its first button; the card itself is not focusable).
  const focusIndex = announced?.listKey === listKey ? announced.focusIndex : null;
  useEffect(() => {
    if (focusIndex === null || !root) return;
    // Clamped: the surface catalogue counts listing cards, and a card it cannot show (sold out) has no element.
    const cards = root.querySelectorAll<HTMLElement>('[data-product-id]');
    const card = cards[Math.min(focusIndex, cards.length - 1)];
    card?.querySelector<HTMLElement>('button')?.focus();
  }, [announced, focusIndex, root]);

  const canLoad = enabled && Boolean(hasNextPage) && !isFetching && !isFetchNextPageError;
  // A fast page can arrive without a render that saw it fetching (batched); the page count still renews the observer.
  const loadedPages = query.data?.pages.length ?? 0;
  useEffect(() => {
    if (!sentinel || !root || !canLoad || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        setPending({ listKey, count: shownCount, viaButton: false, started: false });
        void fetchNextPage({ cancelRefetch: false });
      },
      { root, rootMargin: AUTO_LOAD_ROOT_MARGIN },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [sentinel, root, canLoad, fetchNextPage, loadedPages, listKey, shownCount]);

  const load = () => {
    // A background refetch is in flight too: with cancelRefetch false the click would be swallowed, so it waits.
    if (isFetching) return;
    setPending({ listKey, count: shownCount, viaButton: true, started: false });
    void fetchNextPage({ cancelRefetch: false });
  };
  return {
    query,
    setSentinel,
    load,
    enabled,
    added: announced?.listKey === listKey ? announced.added : null,
  };
}

/**
 * The end of a catalogue list: the auto-load sentinel and ONE stable button (the keyboard / screen-reader / no
 * IntersectionObserver fallback) whose label switches between "Daha fazla göster", "Yükleniyor…" and, after an error,
 * "Tekrar dene"; the error text is a sibling, so a keyboard user's focus stays on the same element.
 */
export function LoadMoreFooter({ query, enabled, setSentinel, load }: LoadMoreState) {
  const { t } = useTranslation();
  if (!enabled) return null;
  const error = query.isFetchNextPageError;
  return (
    <>
      <div ref={setSentinel} data-testid="catalog-load-sentinel" aria-hidden="true" className="h-px" />
      {query.hasNextPage && (
        <div className="mt-3">
          {error && <p className="mb-2 text-xs text-warning-600">{t('catalog.loadMoreError')}</p>}
          <button
            type="button"
            onClick={load}
            // aria-disabled (not disabled) while anything loads, so focus stays on the button.
            aria-disabled={query.isFetching || undefined}
            className="h-11 w-full rounded-lg border border-ink-200 text-sm font-medium text-ink-700 transition-colors hover:bg-ink-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40 aria-disabled:opacity-50"
          >
            {query.isFetchingNextPage ? t('common.loading') : error ? t('common.retry') : t('catalog.showMore')}
          </button>
        </div>
      )}
    </>
  );
}
