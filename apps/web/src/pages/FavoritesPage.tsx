import { Heart, Search, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import type { ProductCard } from '../catalog/catalog.api';
import { useFavorites } from '../catalog/favorites.api';
import { ProductGrid } from '../components/catalog/ProductCard';
import { Chip, ChipRow } from '../components/ui/Chip';
import { fold } from '../lib/searchSuggest';

const SORTS = ['recent', 'price_asc', 'price_desc', 'name'] as const;
type FavoriteSort = (typeof SORTS)[number];

/**
 * Saved products (heart icon in the header / on each card), Trendyol "Favorilerim"-style: a search box over the
 * favourites (name, vendor, category; Turkish-insensitive), category chips with counts and a sort. The list is small
 * and already loaded, so all of it runs in the browser; the choices live in the URL so Back from a product keeps them.
 */
export function FavoritesPage() {
  const { t } = useTranslation();
  const favorites = useFavorites();
  const [params, setParams] = useSearchParams();
  // The box keeps its own text (the URL updates a beat later, and reading it back would drop fast keystrokes);
  // the URL copy is what survives Back from a product.
  const [q, setQ] = useState(() => params.get('q') ?? '');
  const category = params.get('category') ?? undefined;
  const sort: FavoriteSort = SORTS.find((s) => s === params.get('sort')) ?? 'recent';
  const update = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes))
      if (value) next.set(key, value);
      else next.delete(key);
    // Typing replaces the entry instead of filling the history with every keystroke.
    setParams(next, { replace: true, preventScrollReset: true });
  };
  const search = (text: string) => {
    setQ(text);
    update({ q: text || undefined });
  };

  const all = useMemo(() => favorites.data ?? [], [favorites.data]);
  const categories = useMemo(() => {
    const counts = new Map<string, { slug: string; name: string; count: number }>();
    for (const p of all) {
      const entry = counts.get(p.category.slug) ?? { ...p.category, count: 0 };
      entry.count += 1;
      counts.set(p.category.slug, entry);
    }
    return [...counts.values()].sort(
      (a, b) => b.count - a.count || a.name.localeCompare(b.name, 'tr'),
    );
  }, [all]);
  const shown = useMemo(() => {
    const needle = fold(q);
    const matches = (p: ProductCard) =>
      [p.name, p.vendor.companyName, p.category.name].some((text) => fold(text).includes(needle));
    const list = all.filter(
      (p) => (!category || p.category.slug === category) && (!needle || matches(p)),
    );
    if (sort === 'price_asc') return [...list].sort((a, b) => a.price - b.price);
    if (sort === 'price_desc') return [...list].sort((a, b) => b.price - a.price);
    if (sort === 'name') return [...list].sort((a, b) => a.name.localeCompare(b.name, 'tr'));
    return list; // the API answers newest first
  }, [all, q, category, sort]);

  const hasFavorites = all.length > 0;

  return (
    <div className="space-y-4">
      <div className="flex items-baseline gap-2">
        <h1 className="text-xl font-semibold tracking-tight">{t('favorites.title')}</h1>
        {hasFavorites && (
          <span className="text-sm text-ink-500" data-testid="favorites-count">
            {t('favorites.count', { count: all.length })}
          </span>
        )}
      </div>

      {favorites.isPending && <p className="text-ink-500">{t('common.loading')}</p>}
      {favorites.data && !hasFavorites && (
        <div className="flex flex-col items-center gap-3 py-16 text-center">
          <Heart className="size-8 text-ink-300" aria-hidden />
          <p className="text-ink-500">{t('favorites.empty')}</p>
          <Link
            to="/"
            className="text-sm font-semibold text-emerald-600 underline-offset-2 hover:underline"
          >
            {t('favorites.browse')}
          </Link>
        </div>
      )}

      {hasFavorites && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <div role="search" className="relative w-full sm:w-80">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-500"
                aria-hidden
              />
              <input
                type="search"
                value={q}
                onChange={(e) => search(e.target.value)}
                placeholder={t('favorites.searchPlaceholder')}
                aria-label={t('favorites.searchPlaceholder')}
                className="h-10 w-full rounded-lg border border-ink-200 bg-white pl-10 pr-9 text-sm text-ink-950 placeholder:text-ink-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 [&::-webkit-search-cancel-button]:hidden"
              />
              {q && (
                <button
                  type="button"
                  onClick={() => search('')}
                  aria-label={t('favorites.clearSearch')}
                  className="absolute right-2 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-full text-ink-500 hover:bg-ink-100"
                >
                  <X className="size-4" aria-hidden />
                </button>
              )}
            </div>
            <label className="ml-auto flex items-center gap-2 text-sm text-ink-500">
              <span className="sr-only sm:not-sr-only">{t('search.sort')}</span>
              <select
                value={sort}
                onChange={(e) =>
                  update({ sort: e.target.value === 'recent' ? undefined : e.target.value })
                }
                className="h-10 rounded-full border border-ink-200 bg-ink-50 px-3 text-[13px] font-medium text-ink-950 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
              >
                {SORTS.map((s) => (
                  <option key={s} value={s}>
                    {t(`favorites.sorts.${s}`)}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {categories.length > 1 && (
            <ChipRow>
              <Chip active={!category} onClick={() => update({ category: undefined })}>
                {t('catalog.all')} ({all.length})
              </Chip>
              {categories.map((c) => (
                <Chip
                  key={c.slug}
                  active={category === c.slug}
                  onClick={() => update({ category: category === c.slug ? undefined : c.slug })}
                >
                  {c.name} ({c.count})
                </Chip>
              ))}
            </ChipRow>
          )}

          {shown.length === 0 ? (
            <div className="flex flex-col items-center gap-3 py-12 text-center">
              <p className="text-ink-500">
                {q ? t('favorites.noMatch', { q }) : t('favorites.noMatchCategory')}
              </p>
              <button
                type="button"
                onClick={() => {
                  setQ('');
                  update({ q: undefined, category: undefined });
                }}
                className="text-sm font-semibold text-emerald-600 underline-offset-2 hover:underline"
              >
                {t('favorites.showAll')}
              </button>
            </div>
          ) : (
            <ProductGrid products={shown} />
          )}
        </>
      )}
    </div>
  );
}
