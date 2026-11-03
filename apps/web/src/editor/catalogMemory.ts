/**
 * Task 60-D: the editor catalogue remembers, for this browser tab until reload, where the user was. Plain module-level
 * maps (no store, no sessionStorage): a reload starts fresh, which is the "session" the owner chose (§7 Q3).
 *
 * - `nav`: per entry point (a rail branch in add mode, the "Tüm katalog" list per anchor in replace mode) the last
 *   sub-category, search and "Montelenebilir" chip. The equivalents view is not remembered (reference-specific).
 * - `scroll`: per exact listing query (category + filters + search) the first visible card, its offset in the scroll
 *   box, the raw `scrollTop` (fallback) and how many pages were loaded.
 */

export interface CatalogNav {
  /** The navigated category; `undefined` is "Tümü". */
  slug?: string;
  q: string;
  mountableOnly: boolean;
}

export interface CatalogScroll {
  anchorId: string | null;
  /** The anchor card's top minus the scroll box's top, in px, when it was recorded. */
  offset: number;
  scrollTop: number;
  pages: number;
}

/** Restoring never loads more than this many pages (10 × 40 = 400 cards). Raised from 5 when pages started to load on
 * scroll (owner decision 2026-11-03); beyond it the raw `scrollTop` is the fallback and scrolling loads the rest. */
export const MAX_RESTORE_PAGES = 10;

const nav = new Map<string, CatalogNav>();
const scroll = new Map<string, CatalogScroll>();

export function catalogEntryKey(
  mode: 'add' | 'replace',
  branch: string | undefined,
  allowsAnchor: string | undefined,
): string {
  // Replace includes the starting branch too: a captured object's list starts at its own category (deviation from the
  // spec's 'replace-all:<anchor>', so an item replace never moves a captured replace's starting branch).
  return mode === 'add' ? `add:${branch ?? '*'}` : `replace-all:${allowsAnchor ?? '*'}:${branch ?? '*'}`;
}

export const catalogQueryKey = (query: object): string => JSON.stringify(query);

export const readCatalogNav = (key: string): CatalogNav | undefined => nav.get(key);
export const writeCatalogNav = (key: string, value: CatalogNav): void => {
  nav.set(key, value);
};

export const readCatalogScroll = (key: string): CatalogScroll | undefined => scroll.get(key);
export const writeCatalogScroll = (key: string, value: CatalogScroll): void => {
  scroll.set(key, value);
};

/** Tests only. */
export function resetCatalogMemory(): void {
  nav.clear();
  scroll.clear();
}
