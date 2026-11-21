import { MapPin, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useIsAuthenticated } from '../auth/auth.store';
import {
  fromSearchParams,
  toSearchParams,
  useAllMapLocations,
  useInfiniteProducts,
  useProducts,
} from '../catalog/catalog.api';
import { useCategoryTree } from '../catalog/categories.api';
import { useHome } from '../catalog/home.api';
import { CategoryMenu } from '../components/catalog/CategoryMenu';
import {
  activeFilterChips,
  FilteredListing,
  pickFilters,
} from '../components/catalog/FilteredListing';
import type { DiscoverFilters } from '../components/catalog/FilterSidebar';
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
  // Discover has no query text, and its city comes from the chosen location (LOC-05), never the URL.
  const filters = useMemo<DiscoverFilters>(
    () => ({ ...pickFilters(fromSearchParams(params)), q: undefined, city: undefined }),
    [params],
  );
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
  const section = useRef<HTMLElement>(null);
  const chipBar = useRef<HTMLDivElement>(null);
  const chipBarReveal = useScrollReveal(chipBar);
  const [menuOpen, setMenuOpen] = useState(false);
  const categories = useCategoryTree();
  const topCategories = useMemo(
    () => (categories.data ?? []).filter((c) => c.productCount > 0),
    [categories.data],
  );
  // MOD-8: the shop grid lists one card per modular series (the facet query below keeps single modules).
  const products = useInfiniteProducts(
    {
      ...filters,
      city: filterCity,
      pageSize: 24,
    },
    { collapseSeries: true },
  );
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
      <FilteredListing
        filters={filters}
        onChange={setFilters}
        facets={facets}
        categories={topCategories}
        total={total}
        cleared={(f) => ({ category: f.category, sort: f.sort })}
      >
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
      </FilteredListing>
    </section>
  );
}
