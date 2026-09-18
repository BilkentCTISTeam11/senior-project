import { SlidersHorizontal, X } from 'lucide-react';
import { useMemo, useState } from 'react';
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
import { Chip, ChipRow } from '../components/ui/Chip';
import { PageHeader } from '../components/ui/PageHeader';

const SORTS: NonNullable<ProductQuery['sort']>[] = [
  'relevance',
  'price_asc',
  'price_desc',
  'newest',
];

/** Screens 04 / 21 / 22 — Search results, filters and sort (FR-CAT-04/05/06). State lives in the URL (FR-CAT-14). */
export function SearchPage() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const query = useMemo(() => fromSearchParams(params), [params]);
  const products = useProducts(query);
  const categories = useCategoryTree();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [draft, setDraft] = useState<ProductQuery>(query);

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

  const facets = products.data?.facets;

  return (
    <section className="space-y-4">
      <PageHeader title={t('nav.search')} back="/" />
      <SearchBar initial={query.q ?? ''} autoFocus={!query.q} className="max-w-2xl" />

      <div className="flex items-center gap-2">
        <Chip
          active={activeFilterCount > 0}
          onClick={() => {
            setDraft(query);
            setFiltersOpen(true);
          }}
        >
          <SlidersHorizontal className="mr-1 size-3.5" aria-hidden />
          {t('search.filter')}
          {activeFilterCount > 0 && ` · ${activeFilterCount}`}
        </Chip>
        <select
          aria-label={t('search.sort')}
          value={query.sort ?? 'relevance'}
          onChange={(e) => apply({ ...query, sort: e.target.value as ProductQuery['sort'] })}
          className="h-8 rounded-full border border-ink-300 bg-white px-3 text-sm text-ink-700"
        >
          {SORTS.map((s) => (
            <option key={s} value={s}>
              {t(`search.sorts.${s}`)}
            </option>
          ))}
        </select>
        <span className="ml-auto text-sm text-ink-500">
          {products.data ? t('search.results', { count: products.data.total }) : ''}
        </span>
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

      {filtersOpen && (
        <div
          className="fixed inset-0 z-30 flex flex-col bg-ink-50 md:items-center md:justify-center md:bg-ink-950/40"
          role="dialog"
          aria-modal="true"
          aria-label={t('search.filters')}
        >
          <div className="flex h-full w-full flex-col bg-ink-50 md:h-auto md:max-h-[85vh] md:max-w-lg md:rounded-2xl md:border md:border-ink-200">
            <div className="flex h-14 items-center gap-2 border-b border-ink-200 px-4">
              <button
                type="button"
                onClick={() => setFiltersOpen(false)}
                aria-label={t('common.cancel')}
                className="-ml-2 flex size-10 items-center justify-center"
              >
                <X className="size-5" />
              </button>
              <h2 className="text-lg font-semibold">{t('search.filters')}</h2>
            </div>
            <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4">
              <FilterGroup label={t('search.f.category')}>
                {categories.data?.map((c) => (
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
                <div className="flex w-full items-center gap-2">
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    placeholder="0"
                    value={draft.priceMin ?? ''}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        priceMin: e.target.value ? Number(e.target.value) : undefined,
                      })
                    }
                    className="h-10 w-full rounded-lg border border-ink-300 px-3"
                    aria-label={t('search.f.priceMin')}
                  />
                  <span className="text-ink-500">–</span>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    placeholder="50000"
                    value={draft.priceMax ?? ''}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        priceMax: e.target.value ? Number(e.target.value) : undefined,
                      })
                    }
                    className="h-10 w-full rounded-lg border border-ink-300 px-3"
                    aria-label={t('search.f.priceMax')}
                  />
                  <span className="text-sm text-ink-500">TL</span>
                </div>
              </FilterGroup>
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
              <FilterGroup label={t('search.f.availability')}>
                <Chip
                  active={draft.has3d}
                  onClick={() => setDraft({ ...draft, has3d: draft.has3d ? undefined : true })}
                >
                  {t('search.f.has3d')}
                </Chip>
              </FilterGroup>
            </div>
            <div className="flex gap-3 border-t border-ink-200 p-4">
              <Button
                variant="secondary"
                block
                onClick={() => setDraft({ q: draft.q, sort: draft.sort })}
              >
                {t('search.clear')}
              </Button>
              <Button
                block
                onClick={() => {
                  apply(draft);
                  setFiltersOpen(false);
                }}
              >
                {t('search.show')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function FilterGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="mb-2 text-sm font-semibold">{label}</p>
      <ChipRow className="mx-0 flex-wrap px-0">{children}</ChipRow>
    </div>
  );
}
