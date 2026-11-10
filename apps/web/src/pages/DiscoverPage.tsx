import { MapPin, SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { type TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useIsAuthenticated } from '../auth/auth.store';
import {
  fromSearchParams,
  type ProductQuery,
  toSearchParams,
  useAllMapLocations,
  useInfiniteProducts,
  useProducts,
} from '../catalog/catalog.api';
import { useCategoryTree } from '../catalog/categories.api';
import { useHome } from '../catalog/home.api';
import { CategoryMenu } from '../components/catalog/CategoryMenu';
import { type DiscoverFilters, FilterSidebar } from '../components/catalog/FilterSidebar';
import { HomeModules } from '../components/catalog/HomeModules';
import { ProductGrid } from '../components/catalog/ProductCard';
import { SearchBar } from '../components/catalog/SearchBar';
import { Button } from '../components/ui/Button';
import { Chip, ChipRow } from '../components/ui/Chip';
import { useAvailableCities } from '../geo/location.api';
import { cityWithStores } from '../geo/locationForCity';
import { useLocationStore } from '../geo/location.store';
import { cn } from '../lib/cn';
import { useScrollReveal } from '../lib/useScrollReveal';

/**
 * Screen 03 — Discover. First launch lands here as a guest with no login screen (FR-ACC-07);
 * the emerald sign-in banner disappears once authenticated. Sponsored campaign strip (FR-REC-05)
 * is Second Increment and therefore absent, not disabled (NFR-USE-07). The curated sections from the admin
 * console (A13) show above the catalogue when any are live; with none, the page is unchanged.
 */
export function DiscoverPage() {
  const { t } = useTranslation();
  const authed = useIsAuthenticated();
  const city = useLocationStore((state) => state.city);
  const clearLocation = useLocationStore((state) => state.clear);
  // LOC-05: filter only by a city that has a store. A detected city without one (or a failed cities request) shows
  // the whole catalogue with a note, never an empty Discover. While the city list loads, the chosen city is used.
  const citiesWithStores = useAvailableCities();
  const allMapLocations = useAllMapLocations();
  const filterCity = citiesWithStores.data
    ? cityWithStores(city, citiesWithStores.data)
    : citiesWithStores.isError
      ? undefined
      : (city ?? undefined);
  const cityHasNoStores = Boolean(city) && Boolean(citiesWithStores.data) && !filterCity;
  const mapCity = cityWithStores(
    city,
    Array.from(new Set((allMapLocations.data ?? []).map((location) => location.city))),
  );
  const mapLocationsInCity = mapCity
    ? (allMapLocations.data ?? []).filter(
        (location) =>
          location.city.trim().localeCompare(mapCity.trim(), 'tr', { sensitivity: 'base' }) === 0,
      )
    : [];
  const mapCityCount = new Set(
    (allMapLocations.data ?? []).map((location) => location.city.trim().toLocaleLowerCase('tr')),
  ).size;
  const mapHref = mapCity ? `/map?city=${encodeURIComponent(mapCity)}` : '/map';
  // Category and filters live in the URL (?category=…&colour=…): the logo / Keşfet link to "/" clears them all,
  // and Back from a product returns to the same filtered feed.
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => pickFilters(fromSearchParams(params)), [params]);
  const category = filters.category;
  // A new category has its own colours, materials and styles, so those choices start over; price, 3D and sort stay.
  const setFilters = (next: DiscoverFilters) =>
    setParams(
      toSearchParams(
        next.category === filters.category
          ? next
          : { ...next, colour: undefined, material: undefined, style: undefined },
      ),
      { preventScrollReset: true },
    );
  const setCategory = (slug: string | undefined) => setFilters({ ...filters, category: slug });
  const [filtersOpen, setFiltersOpen] = useState(false);
  const section = useRef<HTMLElement>(null);
  const chipBar = useRef<HTMLDivElement>(null);
  const chipBarReveal = useScrollReveal(chipBar);
  const [menuOpen, setMenuOpen] = useState(false);
  const categories = useCategoryTree();
  const topCategories = useMemo(
    () => (categories.data ?? []).filter((c) => c.productCount > 0),
    [categories.data],
  );
  const products = useInfiniteProducts({
    ...filters,
    city: filterCity,
    pageSize: 24,
  });
  // The filter options come from the same feed without the colour/material/style picks, so choosing one value
  // never hides the others in its list (the API narrows facets to the matching products).
  const facetQuery = useProducts({
    category,
    city: filterCity,
    priceMin: filters.priceMin,
    priceMax: filters.priceMax,
    has3d: filters.has3d,
    pageSize: 1,
  });
  const facets = facetQuery.data?.facets;
  const activeFilters = activeFilterChips(filters, t);
  const total = products.data?.pages[0]?.total;
  const home = useHome();
  const cityLoading = Boolean(filterCity) && products.isPlaceholderData;
  // Offset pages can overlap when rows change between requests; show each product once.
  const items = useMemo(() => {
    const seen = new Set<string>();
    return (products.data?.pages ?? [])
      .flatMap((page) => page.items)
      .filter((item) => !seen.has(item.id) && !!seen.add(item.id));
  }, [products.data]);
  const visibleItems = cityLoading || !products.data ? undefined : items;
  const clearLocationFilter = () => {
    clearLocation();
    section.current?.querySelector<HTMLButtonElement>('[data-all-products]')?.focus();
  };

  // Infinite scroll: fetch the next page when the sentinel below the grid comes into view. The
  // "Daha fazla göster" button is the keyboard / no-IntersectionObserver fallback.
  const sentinel = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, isPlaceholderData, isError, fetchNextPage } = products;
  const canLoadMore = hasNextPage && !isFetchingNextPage && !isPlaceholderData && !isError;
  useEffect(() => {
    const node = sentinel.current;
    if (!node || !canLoadMore || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void fetchNextPage();
      },
      { rootMargin: '600px 0px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [canLoadMore, fetchNextPage, items.length]);

  return (
    <section ref={section} className="space-y-5">
      <h1 className="sr-only">{t('app.name')}</h1>
      {/* Search lives in the desktop header; kept here only for phones. */}
      <SearchBar className="md:hidden" />

      {!authed && (
        <div className="flex flex-col items-center gap-4 rounded-2xl bg-emerald-100 px-6 py-8 text-center md:flex-row md:justify-center md:gap-8 md:py-14">
          <div>
            <p className="text-lg font-semibold text-emerald-600">{t('discover.signInTitle')}</p>
            <p className="mt-1 text-sm text-ink-700">{t('discover.signInBody')}</p>
          </div>
          <Link
            to="/login"
            className="flex h-10 shrink-0 items-center rounded-lg bg-emerald-500 px-4 text-sm font-semibold text-white hover:bg-emerald-600"
          >
            {t('auth.signIn')}
          </Link>
        </div>
      )}

      {!category && activeFilters.length === 0 && home.data && home.data.length > 0 && (
        <HomeModules modules={home.data} />
      )}

      {/* Category bar sticks under the app header: it slides away while scrolling down and comes back on a small
          scroll up, so the categories stay one flick away on a long feed. "Kategoriler" opens the subcategory menu. */}
      <div
        ref={chipBar}
        data-category-bar
        onFocusCapture={chipBarReveal.reveal}
        className={cn(
          'sticky top-14 z-10 -mx-4 flex items-center gap-2 bg-ink-50/95 px-4 py-2 backdrop-blur transition-[transform,opacity] duration-200 motion-reduce:transition-none md:top-[72px] md:-mx-16 md:px-16',
          !chipBarReveal.shown && !menuOpen && 'pointer-events-none -translate-y-full opacity-0',
        )}
      >
        <CategoryMenu
          categories={topCategories}
          selected={category}
          onSelect={setCategory}
          onOpenChange={setMenuOpen}
        />
        <ChipRow className="mx-0 min-w-0 flex-1 px-0">
          <Chip data-all-products active={!category} onClick={() => setCategory(undefined)}>
            {t('catalog.all')}
          </Chip>
          {topCategories.map((c) => {
            const sub = c.children.find((child) => child.slug === category);
            return (
              <Chip
                key={c.id}
                active={category === c.slug || !!sub}
                onClick={() => setCategory(c.slug)}
              >
                {sub ? `${c.name} › ${sub.name}` : c.name}
              </Chip>
            );
          })}
        </ChipRow>
      </div>

      <Link
        to={mapHref}
        className="flex items-center gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-ink-950 transition-colors hover:bg-emerald-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500"
      >
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-white">
          <MapPin className="size-5" aria-hidden />
        </span>
        <span className="min-w-0">
          <span className="block font-semibold">{t('map.viewStores')}</span>
          <span className="block text-sm text-ink-600">
            {allMapLocations.isPending
              ? t('common.loading')
              : mapCity
                ? t('map.cityStoreSummary', { city: mapCity, count: mapLocationsInCity.length })
                : t('map.allStoreSummary', {
                    count: allMapLocations.data?.length ?? 0,
                    cityCount: mapCityCount,
                  })}
          </span>
        </span>
      </Link>

      {cityHasNoStores && (
        <p className="text-sm text-ink-500">
          <MapPin className="mr-1 inline size-3.5 -translate-y-px" aria-hidden />
          {t('discover.noStoresInCity', { city })}
        </p>
      )}
      {filterCity && (
        <div className="flex">
          <button
            type="button"
            onClick={clearLocationFilter}
            aria-label={t('discover.clearCity', { city: filterCity })}
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 text-sm font-medium text-emerald-700 hover:bg-emerald-100"
          >
            <MapPin className="size-3.5" aria-hidden />
            {t('discover.cityFilter', { city: filterCity })}
            <X className="size-3.5" aria-hidden />
          </button>
        </div>
      )}

      {/* Trendyol-style listing: filter column on the left from md up; on phones the same filters open as a sheet. */}
      <div className="md:grid md:grid-cols-[232px_minmax(0,1fr)] md:gap-8">
        <aside aria-label={t('search.filters')} className="hidden md:block">
          <div className="sticky top-[136px] max-h-[calc(100vh-152px)] overflow-y-auto pr-2 [scrollbar-width:thin]">
            <FilterSidebar
              filters={filters}
              facets={facets}
              categories={topCategories}
              onChange={setFilters}
            />
          </div>
        </aside>

        <div className="min-w-0 space-y-4">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setFiltersOpen(true)}
              aria-haspopup="dialog"
              className="inline-flex h-9 items-center gap-1.5 rounded-full border border-ink-200 bg-ink-50 px-4 text-[13px] font-semibold text-ink-950 md:hidden"
            >
              <SlidersHorizontal className="size-4" aria-hidden />
              {t('discover.filters.open')}
              {activeFilters.length > 0 && ` · ${activeFilters.length}`}
            </button>
            {total !== undefined && (
              <span className="hidden text-sm text-ink-500 md:inline" data-testid="discover-total">
                {t('search.results', { count: total })}
              </span>
            )}
            <label className="ml-auto flex items-center gap-2 text-sm text-ink-500">
              <span className="sr-only md:not-sr-only">{t('search.sort')}</span>
              <select
                value={filters.sort ?? 'relevance'}
                onChange={(e) =>
                  setFilters({
                    ...filters,
                    sort:
                      e.target.value === 'relevance'
                        ? undefined
                        : (e.target.value as DiscoverFilters['sort']),
                  })
                }
                className="h-9 rounded-full border border-ink-200 bg-ink-50 px-3 text-[13px] font-medium text-ink-950 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
              >
                {SORTS.map((s) => (
                  <option key={s} value={s}>
                    {t(`search.sorts.${s}`)}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {activeFilters.length > 0 && (
            <div className="flex flex-wrap items-center gap-2" data-active-filters>
              {activeFilters.map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  onClick={() => setFilters(chip.remove(filters))}
                  aria-label={t('discover.filters.remove', { label: chip.label })}
                  className="inline-flex h-8 items-center gap-1 rounded-full bg-emerald-50 px-3 text-xs font-medium text-emerald-700 hover:bg-emerald-100"
                >
                  <span className="first-letter:uppercase">{chip.label}</span>
                  <X className="size-3.5" aria-hidden />
                </button>
              ))}
              <button
                type="button"
                onClick={() => setFilters({ category, sort: filters.sort })}
                className="text-xs font-semibold text-ink-700 hover:underline"
              >
                {t('discover.filters.clearAll')}
              </button>
            </div>
          )}

          {(products.isPending || cityLoading) && (
            <p className="text-ink-500">{t('common.loading')}</p>
          )}
          {products.isError && <p className="text-danger-600">{t('common.error')}</p>}
          {visibleItems &&
            visibleItems.length === 0 &&
            (filterCity ? (
              <div className="space-y-3 rounded-2xl border border-ink-200 bg-ink-50 px-5 py-6 text-center">
                <p className="text-ink-700">{t('discover.emptyCity', { city: filterCity })}</p>
                <Button variant="secondary" size="sm" onClick={clearLocationFilter}>
                  {t('discover.showAll')}
                </Button>
              </div>
            ) : (
              <p className="text-ink-500">{t('catalog.empty')}</p>
            ))}
          {visibleItems && (
            <ProductGrid
              products={visibleItems}
              className="md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-4 min-[1800px]:grid-cols-5"
            />
          )}
          {visibleItems && hasNextPage && (
            <div ref={sentinel} className="flex justify-center pb-2">
              <Button
                variant="secondary"
                size="sm"
                loading={isFetchingNextPage}
                disabled={isFetchingNextPage || isPlaceholderData}
                onClick={() => void fetchNextPage()}
              >
                {t('catalog.showMore')}
              </Button>
            </div>
          )}
        </div>
      </div>

      {filtersOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t('search.filters')}
          className="fixed inset-0 z-40 flex flex-col bg-ink-50 md:hidden"
        >
          <div className="flex h-14 shrink-0 items-center gap-2 border-b border-ink-200 px-4">
            <h2 className="flex-1 text-[17px] font-semibold">{t('search.filters')}</h2>
            <button
              type="button"
              onClick={() => setFiltersOpen(false)}
              aria-label={t('common.close')}
              className="-mr-2 flex size-10 items-center justify-center rounded-full text-ink-500 hover:bg-ink-100"
            >
              <X className="size-5" aria-hidden />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-4">
            <FilterSidebar
              filters={filters}
              facets={facets}
              categories={topCategories}
              onChange={setFilters}
            />
          </div>
          <div className="shrink-0 border-t border-ink-200 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
            <Button block onClick={() => setFiltersOpen(false)}>
              {t('discover.filters.done')}
              {total !== undefined && ` (${total})`}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

const SORTS: NonNullable<ProductQuery['sort']>[] = [
  'relevance',
  'price_asc',
  'price_desc',
  'newest',
];

/** Only the filters Discover offers; anything else in the URL (e.g. an old `?mountable=true`) is ignored. */
function pickFilters(query: ProductQuery): DiscoverFilters {
  const { category, priceMin, priceMax, colour, material, style, has3d, sort } = query;
  const price = (value: number | undefined) =>
    value !== undefined && Number.isFinite(value) && value >= 0 ? value : undefined;
  return {
    category,
    priceMin: price(priceMin),
    priceMax: price(priceMax),
    colour,
    material,
    style,
    has3d,
    sort,
  };
}

interface ActiveFilterChip {
  key: string;
  label: string;
  remove: (filters: DiscoverFilters) => DiscoverFilters;
}

/** One removable chip per active filter above the grid (the category shows on the category bar instead). */
function activeFilterChips(filters: DiscoverFilters, t: TFunction): ActiveFilterChip[] {
  const chips: ActiveFilterChip[] = [];
  const { priceMin: min, priceMax: max } = filters;
  if (min !== undefined || max !== undefined)
    chips.push({
      key: 'price',
      label:
        min !== undefined && max !== undefined
          ? t('discover.filters.price', { min, max })
          : min !== undefined
            ? t('discover.filters.priceFrom', { min })
            : t('discover.filters.priceTo', { max }),
      remove: (f) => ({ ...f, priceMin: undefined, priceMax: undefined }),
    });
  for (const field of ['colour', 'material', 'style'] as const)
    for (const value of filters[field] ?? [])
      chips.push({
        key: `${field}:${value}`,
        label: value,
        remove: (f) => {
          const rest = f[field]?.filter((v) => v !== value);
          return { ...f, [field]: rest?.length ? rest : undefined };
        },
      });
  if (filters.has3d)
    chips.push({
      key: 'has3d',
      label: t('search.f.has3d'),
      remove: (f) => ({ ...f, has3d: undefined }),
    });
  return chips;
}
