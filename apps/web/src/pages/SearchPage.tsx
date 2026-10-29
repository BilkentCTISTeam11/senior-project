import { Check, ChevronDown, SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import {
  fromSearchParams,
  type ProductQuery,
  toSearchParams,
  useProducts,
} from '../catalog/catalog.api';
import { useCategoryTree } from '../catalog/categories.api';
import { ProductGrid } from '../components/catalog/ProductCard';
import { SearchBar } from '../components/catalog/SearchBar';
import { Button } from '../components/ui/Button';
import { Chip } from '../components/ui/Chip';
import { cn } from '../lib/cn';

const SORTS: NonNullable<ProductQuery['sort']>[] = [
  'relevance',
  'price_asc',
  'price_desc',
  'newest',
];
const FLOAT = 'shadow-[0_6px_18px_rgba(26,23,20,0.16)]';

/**
 * Screens 04 / 21 / 22 — Search results, filter panel and sort popover (FR-CAT-04/05/06).
 * State lives in the URL (FR-CAT-14). From md up the filter panel floats under the "Filtre" chip;
 * on phones it is a full-screen sheet.
 */
export function SearchPage() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const query = useMemo(() => fromSearchParams(params), [params]);
  const products = useProducts(query);
  const categories = useCategoryTree();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const [draft, setDraft] = useState<ProductQuery>(query);
  const sortRef = useRef<HTMLDivElement>(null);

  const apply = (next: ProductQuery) => setParams(toSearchParams({ ...next, page: undefined }));
  const activeFilterCount = [
    query.category,
    query.priceMin,
    query.priceMax,
    query.city,
    query.has3d,
    ...(query.colour ?? []),
    ...(query.material ?? []),
    ...(query.style ?? []),
  ].filter((v) => v !== undefined && v !== '').length;

  const toggleIn = (list: string[] | undefined, value: string) =>
    list?.includes(value) ? list.filter((v) => v !== value) : [...(list ?? []), value];

  useEffect(() => {
    if (!sortOpen && !filtersOpen) return;
    const onDown = (e: PointerEvent) => {
      if (sortRef.current && !sortRef.current.contains(e.target as Node)) setSortOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSortOpen(false);
        setFiltersOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [sortOpen, filtersOpen]);

  const facets = products.data?.facets;
  const sort = query.sort ?? 'relevance';

  return (
    <section className="space-y-4">
      <h1 className="sr-only">{t('nav.search')}</h1>
      <SearchBar initial={query.q ?? ''} autoFocus={!query.q} className="md:hidden" />

      <div className="relative flex items-center gap-2">
        <Chip
          active={filtersOpen || activeFilterCount > 0}
          aria-expanded={filtersOpen}
          onClick={() => {
            setDraft(query);
            setFiltersOpen((o) => !o);
          }}
        >
          <SlidersHorizontal className="mr-1 size-3.5" aria-hidden />
          {t('search.filter')}
          {activeFilterCount > 0 && ` · ${activeFilterCount}`}
        </Chip>

        <div ref={sortRef} className="relative">
          <Chip
            active={sortOpen}
            aria-haspopup="listbox"
            aria-expanded={sortOpen}
            onClick={() => setSortOpen((o) => !o)}
          >
            {t('search.sortBy', { sort: t(`search.sorts.${sort}`) })}
            <ChevronDown className="ml-1 size-3.5" aria-hidden />
          </Chip>
          {sortOpen && (
            <ul
              role="listbox"
              aria-label={t('search.sort')}
              className={cn(
                'absolute left-0 top-full z-30 mt-2 w-56 rounded-2xl bg-ink-50 p-2',
                FLOAT,
              )}
            >
              {SORTS.map((s) => {
                const active = s === sort;
                return (
                  <li key={s}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={active}
                      onClick={() => {
                        apply({ ...query, sort: s });
                        setSortOpen(false);
                      }}
                      className={cn(
                        'flex h-9 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm',
                        active
                          ? 'bg-emerald-100 text-emerald-600'
                          : 'text-ink-700 hover:bg-ink-100',
                      )}
                    >
                      <span
                        className={cn(
                          'flex size-3.5 items-center justify-center rounded-full border',
                          active ? 'border-emerald-500 bg-emerald-500' : 'border-ink-300',
                        )}
                        aria-hidden
                      >
                        {active && <Check className="size-2.5 text-white" />}
                      </span>
                      {t(`search.sorts.${s}`)}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <span className="ml-auto text-sm text-ink-500">
          {products.data ? t('search.results', { count: products.data.total }) : ''}
        </span>

        {filtersOpen && (
          <div
            role="dialog"
            aria-label={t('search.filters')}
            className={cn(
              'fixed inset-0 z-30 flex flex-col bg-ink-50 md:absolute md:inset-auto md:left-0 md:top-full md:mt-2 md:w-[380px] md:max-h-[70vh] md:rounded-2xl',
              FLOAT,
            )}
          >
            <div className="flex h-14 items-center gap-2 px-5 md:h-auto md:pb-2 md:pt-5">
              <h2 className="flex-1 text-[17px] font-semibold">{t('search.filters')}</h2>
              <button
                type="button"
                onClick={() => setDraft({ q: draft.q, sort: draft.sort })}
                className="text-xs font-medium text-ink-700 hover:underline"
              >
                {t('search.clear')}
              </button>
              <button
                type="button"
                onClick={() => setFiltersOpen(false)}
                aria-label={t('common.cancel')}
                className="-mr-2 flex size-9 items-center justify-center rounded-full text-ink-500 hover:bg-ink-100 hover:text-ink-950"
              >
                <X className="size-[18px]" />
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-3">
              <FilterGroup label={t('search.f.category')}>
                {categories.data?.filter((c) => c.productCount > 0).map((c) => (
                  <Chip
                    key={c.id}
                    active={draft.category === c.slug}
                    onClick={() =>
                      setDraft({
                        ...draft,
                        category: draft.category === c.slug ? undefined : c.slug,
                      })
                    }
                  >
                    {c.name}
                  </Chip>
                ))}
              </FilterGroup>
              <FilterGroup label={t('search.f.price')}>
                <div className="grid w-full grid-cols-2 gap-2">
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    placeholder={t('search.f.priceMin')}
                    value={draft.priceMin ?? ''}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        priceMin: e.target.value ? Number(e.target.value) : undefined,
                      })
                    }
                    className="h-10 w-full rounded-lg border border-ink-200 bg-white px-3 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                    aria-label={t('search.f.priceMin')}
                  />
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    placeholder={t('search.f.priceMax')}
                    value={draft.priceMax ?? ''}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        priceMax: e.target.value ? Number(e.target.value) : undefined,
                      })
                    }
                    className="h-10 w-full rounded-lg border border-ink-200 bg-white px-3 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                    aria-label={t('search.f.priceMax')}
                  />
                </div>
              </FilterGroup>
              {facets && facets.cities.length > 0 && (
                <FilterGroup label={t('search.f.city')}>
                  {facets.cities.map((c) => (
                    <Chip
                      key={c}
                      active={draft.city === c}
                      onClick={() => setDraft({ ...draft, city: draft.city === c ? undefined : c })}
                    >
                      {c}
                    </Chip>
                  ))}
                </FilterGroup>
              )}
              {facets && facets.colours.length > 0 && (
                <FilterGroup label={t('search.f.colour')}>
                  {facets.colours.map((c) => (
                    <Chip
                      key={c}
                      active={draft.colour?.includes(c)}
                      onClick={() => setDraft({ ...draft, colour: toggleIn(draft.colour, c) })}
                    >
                      {c}
                    </Chip>
                  ))}
                </FilterGroup>
              )}
              {facets && facets.materials.length > 0 && (
                <FilterGroup label={t('search.f.material')}>
                  {facets.materials.map((m) => (
                    <Chip
                      key={m}
                      active={draft.material?.includes(m)}
                      onClick={() => setDraft({ ...draft, material: toggleIn(draft.material, m) })}
                    >
                      {m}
                    </Chip>
                  ))}
                </FilterGroup>
              )}
              {facets && facets.styles.length > 0 && (
                <FilterGroup label={t('search.f.style')}>
                  {facets.styles.map((s) => (
                    <Chip
                      key={s}
                      active={draft.style?.includes(s)}
                      onClick={() => setDraft({ ...draft, style: toggleIn(draft.style, s) })}
                    >
                      {s}
                    </Chip>
                  ))}
                </FilterGroup>
              )}
              <FilterGroup label={t('search.f.availability')}>
                <Chip
                  active={draft.has3d}
                  onClick={() => setDraft({ ...draft, has3d: draft.has3d ? undefined : true })}
                >
                  {t('search.f.has3d')}
                </Chip>
              </FilterGroup>
            </div>
            <div className="px-5 pb-5 pt-2">
              <Button
                block
                size="sm"
                className="h-10 rounded-lg"
                onClick={() => {
                  apply(draft);
                  setFiltersOpen(false);
                }}
              >
                {t('search.apply')}
              </Button>
            </div>
          </div>
        )}
      </div>

      {products.isPending && <p className="text-ink-500">{t('common.loading')}</p>}
      {products.data && products.data.items.length === 0 && (
        <p className="text-ink-500">{t('catalog.empty')}</p>
      )}
      {products.data && <ProductGrid products={products.data.items} />}
      {products.data && products.data.total > products.data.pageSize && (
        <div className="flex items-center justify-center gap-3 pt-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={(query.page ?? 1) <= 1}
            onClick={() => setParams(toSearchParams({ ...query, page: (query.page ?? 1) - 1 }))}
          >
            {t('common.back')}
          </Button>
          <span className="text-sm text-ink-500">
            {query.page ?? 1} / {Math.ceil(products.data.total / products.data.pageSize)}
          </span>
          <Button
            variant="secondary"
            size="sm"
            disabled={(query.page ?? 1) >= Math.ceil(products.data.total / products.data.pageSize)}
            onClick={() => setParams(toSearchParams({ ...query, page: (query.page ?? 1) + 1 }))}
          >
            {t('search.next')}
          </Button>
        </div>
      )}
    </section>
  );
}

function FilterGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="mb-2 text-xs text-ink-500">{label}</p>
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  );
}
