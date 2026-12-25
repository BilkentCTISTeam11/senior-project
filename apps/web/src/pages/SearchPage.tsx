import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { fromSearchParams, toSearchParams, useProducts } from '../catalog/catalog.api';
import { useCategoryTree } from '../catalog/categories.api';
import { FilteredListing, pickFilters } from '../components/catalog/FilteredListing';
import type { DiscoverFilters } from '../components/catalog/FilterSidebar';
import { ProductGrid } from '../components/catalog/ProductCard';
import { SearchBar } from '../components/catalog/SearchBar';
import { Button } from '../components/ui/Button';
import { didYouMean } from '../lib/searchSuggest';

/**
 * Screens 04 / 21 / 22 — Search results with the same Trendyol-style filter column as Discover (FR-CAT-04/05/06).
 * State lives in the URL (FR-CAT-14). With no result, a close category name is offered ("Bunu mu demek istediniz?").
 */
export function SearchPage() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const urlQuery = useMemo(() => fromSearchParams(params), [params]);
  const filters = useMemo(() => pickFilters(urlQuery), [urlQuery]);
  const page = urlQuery.page;
  // Parameters the sidebar does not show (an older link's vendor, kind or anchor) keep working and survive changes.
  const { vendor, kind, anchorType, allowsAnchor, mountable } = urlQuery;
  const extras = { vendor, kind, anchorType, allowsAnchor, mountable };
  // MOD-8: one card per modular series; a hook option, never written into the page URL (the facet query keeps modules).
  const products = useProducts({ ...extras, ...filters, page }, { collapseSeries: true });
  const categories = useCategoryTree();
  const topCategories = useMemo(
    () => (categories.data ?? []).filter((c) => c.productCount > 0),
    [categories.data],
  );
  // Filter options without the colour/material/style/city picks, so choosing one value never hides the rest.
  const facetQuery = useProducts({
    ...extras,
    q: filters.q,
    category: filters.category,
    priceMin: filters.priceMin,
    priceMax: filters.priceMax,
    has3d: filters.has3d,
    pageSize: 1,
  });

  const go = (next: DiscoverFilters, nextPage?: number) =>
    setParams(toSearchParams({ ...extras, ...next, page: nextPage }));
  // A new category has its own colours, materials and styles, so those choices start over.
  const setFilters = (next: DiscoverFilters) =>
    go(
      next.category === filters.category
        ? next
        : { ...next, colour: undefined, material: undefined, style: undefined },
    );

  const data = products.data;
  const pageCount = data ? Math.ceil(data.total / data.pageSize) : 0;
  // Kept-previous data still carries the last query's correction.
  const corrected = products.isPlaceholderData ? undefined : data?.correctedQuery;
  const suggestion =
    data && data.total === 0 && filters.q ? didYouMean(filters.q, categories.data ?? []) : null;

  return (
    <section className="space-y-4">
      <h1 className="sr-only">{t('nav.search')}</h1>
      <SearchBar initial={filters.q ?? ''} autoFocus={!filters.q} className="md:hidden" />
      <div role="status">
        {corrected && (
          <p className="text-lg text-ink-700">
            {t('search.noResultsFor', { q: filters.q })} {t('search.didYouMeanShort')}{' '}
            <Link
              to={`/search?${toSearchParams({ ...extras, ...filters, q: corrected })}`}
              className="font-semibold text-emerald-700 underline"
              data-testid="corrected-query"
            >
              {corrected}
            </Link>
          </p>
        )}
      </div>
      {filters.q && !corrected && (
        <p className="text-lg font-semibold text-ink-950" data-testid="search-heading">
          {t('search.resultsFor', { q: filters.q })}
        </p>
      )}

      <FilteredListing
        filters={filters}
        onChange={setFilters}
        facets={facetQuery.data?.facets}
        categories={topCategories}
        total={data?.total}
        cleared={(f) => ({ q: f.q, category: f.category, sort: f.sort })}
        showCity
      >
        {products.isPending && <p className="text-ink-500">{t('common.loading')}</p>}
        {suggestion && (
          <p className="rounded-2xl border border-ink-200 bg-ink-50 px-4 py-3 text-sm text-ink-700">
            {t('search.noResults')} {t('search.didYouMeanShort')}{' '}
            <Link
              to={`/search?category=${encodeURIComponent(suggestion.slug)}`}
              className="font-semibold text-emerald-700 underline"
              data-testid="did-you-mean"
            >
              {suggestion.parent ? `${suggestion.parent} › ` : ''}
              {suggestion.name}
            </Link>
            ?
          </p>
        )}
        {data && data.items.length === 0 && !suggestion && (
          <p className="text-ink-500">{t('catalog.empty')}</p>
        )}
        {data && (
          <ProductGrid
            products={data.items}
            className="md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-4 min-[1800px]:grid-cols-5"
          />
        )}
        {data && pageCount > 1 && (
          <div className="flex items-center justify-center gap-3 pt-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={(page ?? 1) <= 1}
              onClick={() => go(filters, (page ?? 1) - 1)}
            >
              {t('common.back')}
            </Button>
            <span className="text-sm text-ink-500">
              {page ?? 1} / {pageCount}
            </span>
            <Button
              variant="secondary"
              size="sm"
              disabled={(page ?? 1) >= pageCount}
              onClick={() => go(filters, (page ?? 1) + 1)}
            >
              {t('search.next')}
            </Button>
          </div>
        )}
      </FilteredListing>
    </section>
  );
}
