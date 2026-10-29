import { BrickWall, MapPin } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useIsAuthenticated } from '../auth/auth.store';
import { useInfiniteProducts } from '../catalog/catalog.api';
import { useCategoryTree } from '../catalog/categories.api';
import { useHome } from '../catalog/home.api';
import { HomeModules } from '../components/catalog/HomeModules';
import { ProductGrid } from '../components/catalog/ProductCard';
import { SearchBar } from '../components/catalog/SearchBar';
import { Button } from '../components/ui/Button';
import { Chip, ChipRow } from '../components/ui/Chip';

/**
 * Screen 03 — Discover. First launch lands here as a guest with no login screen (FR-ACC-07);
 * the emerald sign-in banner disappears once authenticated. Sponsored campaign strip (FR-REC-05)
 * is Second Increment and therefore absent, not disabled (NFR-USE-07). The curated sections from the admin
 * console (A13) show above the catalogue when any are live; with none, the page is unchanged.
 */
export function DiscoverPage() {
  const { t } = useTranslation();
  const authed = useIsAuthenticated();
  const [category, setCategory] = useState<string | undefined>();
  // "Montelenebilir" (CV2-07b D11): local like the category, combined with it in one query.
  const [mountable, setMountable] = useState(false);
  const categories = useCategoryTree();
  const products = useInfiniteProducts({
    category,
    mountable: mountable || undefined,
    pageSize: 24,
  });
  const home = useHome();
  const mountableLoading = mountable && products.isPlaceholderData;
  // Offset pages can overlap when rows change between requests; show each product once.
  const items = useMemo(() => {
    const seen = new Set<string>();
    return (products.data?.pages ?? [])
      .flatMap((page) => page.items)
      .filter((item) => !seen.has(item.id) && !!seen.add(item.id));
  }, [products.data]);
  const visibleItems = mountableLoading || !products.data ? undefined : items;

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
    <section className="space-y-5">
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

      {!category && !mountable && home.data && home.data.length > 0 && (
        <HomeModules modules={home.data} />
      )}

      <ChipRow>
        <Chip active={!category} onClick={() => setCategory(undefined)}>
          {t('catalog.all')}
        </Chip>
        <Chip active={mountable} onClick={() => setMountable((on) => !on)}>
          <BrickWall className="-ml-1 mr-1.5 size-4" aria-hidden />
          {t('catalog.mountable')}
        </Chip>
        {/* The filter above, the category branches below. */}
        <span aria-hidden className="my-1.5 w-px shrink-0 bg-ink-200" />
        {categories.data
          ?.filter((c) => c.productCount > 0)
          .map((c) => (
            <Chip key={c.id} active={category === c.slug} onClick={() => setCategory(c.slug)}>
              {c.name}
            </Chip>
          ))}
        <Link
          to="/map"
          className="inline-flex h-9 shrink-0 items-center gap-1 rounded-full border border-ink-200 bg-ink-50 px-4 text-[13px] font-medium text-ink-700 hover:bg-ink-100"
        >
          <MapPin className="size-3.5" aria-hidden /> {t('map.title')}
        </Link>
      </ChipRow>

      {(products.isPending || mountableLoading) && (
        <p className="text-ink-500">{t('common.loading')}</p>
      )}
      {products.isError && <p className="text-danger-600">{t('common.error')}</p>}
      {visibleItems && visibleItems.length === 0 && (
        <p className="text-ink-500">
          {mountable ? t('catalog.emptyMountable') : t('catalog.empty')}
        </p>
      )}
      {visibleItems && <ProductGrid products={visibleItems} />}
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
    </section>
  );
}
