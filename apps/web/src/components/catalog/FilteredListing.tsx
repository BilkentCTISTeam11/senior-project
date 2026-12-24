import type { TFunction } from 'i18next';
import { SlidersHorizontal, X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ProductQuery } from '../../catalog/catalog.api';
import type { CategoryNode } from '../../catalog/categories.api';
import { cn } from '../../lib/cn';
import { Button } from '../ui/Button';
import { type DiscoverFilters, type Facets, FilterSidebar } from './FilterSidebar';

const SORTS: NonNullable<ProductQuery['sort']>[] = [
  'relevance',
  'price_asc',
  'price_desc',
  'newest',
];

interface FilteredListingProps {
  filters: DiscoverFilters;
  onChange: (next: DiscoverFilters) => void;
  facets: Facets | undefined;
  categories: CategoryNode[];
  /** Result count shown next to the sort, once known. */
  total: number | undefined;
  /** "Filtreleri temizle": what stays (Discover keeps the category, Search keeps the query text). */
  cleared: (filters: DiscoverFilters) => DiscoverFilters;
  /** Search lists the store cities as a filter; Discover filters by the chosen location instead. */
  showCity?: boolean;
  /** Discover: a manually chosen location is filtering the grid, so it counts as a filter and opens the panel. */
  locationFiltering?: boolean;
  /** The grid, empty states and paging. */
  children: React.ReactNode;
}

/**
 * Trendyol-style product listing shared by Discover and Search: a toolbar (filter toggle, result count, sort),
 * removable chips for the active filters, and the filters themselves: from md up a left column that is closed until
 * something is filtered (or the toggle opens it), on phones a full-screen sheet.
 */
export function FilteredListing({
  filters,
  onChange,
  facets,
  categories,
  total,
  cleared,
  showCity,
  locationFiltering,
  children,
}: FilteredListingProps) {
  const { t } = useTranslation();
  const [sheetOpen, setSheetOpen] = useState(false);
  const active = activeFilterChips(filters, t);
  const filtering = Boolean(
    filters.q || filters.category || active.length > 0 || locationFiltering,
  );
  // The panel follows `filtering` unless the user used the toggle; that choice is forgotten once all filtering is
  // cleared. Adjusted during render (not in an effect), so a stale open panel is never painted.
  const [panel, setPanel] = useState<{ filtering: boolean; choice: boolean | null }>({
    filtering,
    choice: null,
  });
  if (panel.filtering !== filtering)
    setPanel({ filtering, choice: filtering ? panel.choice : null });
  const panelOpen = panel.choice ?? filtering;
  const panelId = useId();
  const aside = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  // Clearing the last filter inside the panel closes it under the focus: hand the focus to the toggle.
  useLayoutEffect(() => {
    if (!panelOpen && aside.current?.contains(document.activeElement)) toggle.current?.focus();
  }, [panelOpen]);
  const toggleLabel = (
    <>
      <SlidersHorizontal className="size-4" aria-hidden />
      {t('discover.filters.open')}
      {active.length > 0 && ` · ${active.length}`}
    </>
  );
  const toggleClass =
    'h-9 items-center gap-1.5 rounded-full border border-ink-200 bg-ink-50 px-4 text-[13px] font-semibold text-ink-950';
  const sidebar = (
    <FilterSidebar
      filters={filters}
      facets={facets}
      categories={categories}
      onChange={onChange}
      showCity={showCity}
    />
  );

  return (
    <>
      <div className={cn(panelOpen && 'md:grid md:grid-cols-[232px_minmax(0,1fr)] md:gap-8')}>
        <aside
          ref={aside}
          id={panelId}
          aria-label={t('search.filters')}
          hidden={!panelOpen}
          className="hidden md:block"
        >
          <div className="sticky top-[136px] max-h-[calc(100vh-152px)] overflow-y-auto pr-2 [scrollbar-width:thin]">
            {sidebar}
          </div>
        </aside>

        <div className="min-w-0 space-y-4">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSheetOpen(true)}
              aria-haspopup="dialog"
              className={cn('inline-flex md:hidden', toggleClass)}
            >
              {toggleLabel}
            </button>
            <button
              ref={toggle}
              type="button"
              data-filter-toggle
              // A choice that matches the default is no choice: closing it again before filtering must not keep it shut later.
              onClick={() => setPanel({ filtering, choice: panelOpen === filtering ? !filtering : null })}
              aria-expanded={panelOpen}
              aria-controls={panelId}
              className={cn(
                'hidden cursor-pointer hover:bg-ink-100 md:inline-flex',
                toggleClass,
                panelOpen && 'bg-ink-100',
              )}
            >
              {toggleLabel}
            </button>
            {total !== undefined && (
              <span className="text-sm text-ink-500" data-testid="listing-total">
                {t('search.results', { count: total })}
              </span>
            )}
            <label className="ml-auto flex items-center gap-2 text-sm text-ink-500">
              <span className="sr-only md:not-sr-only">{t('search.sort')}</span>
              <select
                value={filters.sort ?? 'relevance'}
                onChange={(e) =>
                  onChange({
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

          {active.length > 0 && (
            <ActiveFilterChips
              chips={active}
              onRemove={(chip) => onChange(chip.remove(filters))}
              onClear={() => onChange(cleared(filters))}
            />
          )}

          {children}
        </div>
      </div>

      {sheetOpen && (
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
              onClick={() => setSheetOpen(false)}
              aria-label={t('common.close')}
              className="-mr-2 flex size-10 items-center justify-center rounded-full text-ink-500 hover:bg-ink-100"
            >
              <X className="size-5" aria-hidden />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-4">{sidebar}</div>
          <div className="shrink-0 border-t border-ink-200 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
            <Button block onClick={() => setSheetOpen(false)}>
              {t('discover.filters.done')}
              {total !== undefined && ` (${total})`}
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

/** The removable chips of the active filters and "Filtreleri temizle". */
export function ActiveFilterChips<T extends { key: string; label: string }>({
  chips,
  onRemove,
  onClear,
  className,
}: {
  chips: T[];
  onRemove: (chip: T) => void;
  onClear: () => void;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <div className={cn('flex flex-wrap items-center gap-2', className)} data-active-filters>
      {chips.map((chip) => (
        <button
          key={chip.key}
          type="button"
          onClick={() => onRemove(chip)}
          aria-label={t('discover.filters.remove', { label: chip.label })}
          className="inline-flex h-8 items-center gap-1 rounded-full bg-emerald-50 px-3 text-xs font-medium text-emerald-700 hover:bg-emerald-100"
        >
          <span className="first-letter:uppercase">{chip.label}</span>
          <X className="size-3.5" aria-hidden />
        </button>
      ))}
      <button
        type="button"
        onClick={onClear}
        className="text-xs font-semibold text-ink-700 hover:underline"
      >
        {t('discover.filters.clearAll')}
      </button>
    </div>
  );
}

/** The listing filters a URL may carry; anything else (e.g. an old `?mountable=true`) is ignored. */
export function pickFilters(query: ProductQuery): DiscoverFilters {
  const { q, category, priceMin, priceMax, colour, material, style, city, has3d, sort } = query;
  const price = (value: number | undefined) =>
    value !== undefined && Number.isFinite(value) && value >= 0 ? value : undefined;
  return {
    q,
    category,
    priceMin: price(priceMin),
    priceMax: price(priceMax),
    colour,
    material,
    style,
    city,
    has3d,
    sort,
  };
}

interface ActiveFilterChip {
  key: string;
  label: string;
  remove: (filters: DiscoverFilters) => DiscoverFilters;
}

/** One removable chip per active filter above the grid (the category and query text show elsewhere). */
export function activeFilterChips(filters: DiscoverFilters, t: TFunction): ActiveFilterChip[] {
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
  if (filters.city)
    chips.push({ key: 'city', label: filters.city, remove: (f) => ({ ...f, city: undefined }) });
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
