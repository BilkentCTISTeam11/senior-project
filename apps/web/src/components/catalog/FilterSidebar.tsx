import { Check, ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ProductQuery, ProductPage } from '../../catalog/catalog.api';
import type { CategoryNode } from '../../catalog/categories.api';
import { cn } from '../../lib/cn';

/** The listing filters that live in the URL (Discover and Search; only Search sets `q` and `city`). */
export type DiscoverFilters = Pick<
  ProductQuery,
  | 'q'
  | 'category'
  | 'priceMin'
  | 'priceMax'
  | 'colour'
  | 'material'
  | 'style'
  | 'city'
  | 'has3d'
  | 'sort'
>;
export type Facets = ProductPage['facets'];

/** Options shown before "Daha fazla göster" in a long list. */
const VISIBLE_OPTIONS = 6;

interface FilterSidebarProps {
  filters: DiscoverFilters;
  /** Options per list, from a query WITHOUT the colour/material/style choices so picking one never hides the rest. */
  facets: Facets | undefined;
  categories: CategoryNode[];
  onChange: (next: DiscoverFilters) => void;
  /** Lists the store cities (Search); Discover filters by the chosen location instead. */
  showCity?: boolean;
  className?: string;
}

export const toggleIn = (list: string[] | undefined, value: string) => {
  const next = list?.includes(value) ? list.filter((v) => v !== value) : [...(list ?? []), value];
  return next.length ? next : undefined;
};

/** Picked values stay listed even when the option list no longer carries them. */
export const listOptions = (available: string[] | undefined, picked: string[] | undefined) =>
  [...new Set([...(picked ?? []), ...(available ?? [])])].sort((a, b) => a.localeCompare(b, 'tr'));

/**
 * Trendyol-style left filter column for Discover: collapsible groups for category, price range, colour, material,
 * style and "3D modeli olanlar". Every change applies at once (price on "Uygula"); the state lives in the URL.
 */
export function FilterSidebar({
  filters,
  facets,
  categories,
  onChange,
  showCity,
  className,
}: FilterSidebarProps) {
  const { t } = useTranslation();
  const top = categories.find(
    (c) =>
      c.slug === filters.category || c.children.some((child) => child.slug === filters.category),
  );
  const categoryOptions = top
    ? top.children.filter((c) => c.productCount > 0)
    : categories.filter((c) => c.productCount > 0);
  // Category counts are for the whole catalogue, so a text search (fewer results) shows none rather than wrong ones.
  const catalogCount = (count: number) => (filters.q ? undefined : count);

  return (
    <div className={cn('divide-y divide-ink-200', className)} data-filter-sidebar>
      <FilterSection title={t('search.f.category')}>
        <ul className="space-y-0.5">
          {top && (
            <li>
              <OptionButton
                active={filters.category === top.slug}
                onClick={() => onChange({ ...filters, category: top.slug })}
                label={t('catalog.categoryMenu.seeAll', { name: top.name })}
                count={catalogCount(top.productCount)}
              />
            </li>
          )}
          {categoryOptions.map((c) => (
            <li key={c.id}>
              <OptionButton
                active={filters.category === c.slug}
                onClick={() =>
                  onChange({
                    ...filters,
                    category: filters.category === c.slug && !top ? undefined : c.slug,
                  })
                }
                label={c.name}
                count={catalogCount(c.productCount)}
              />
            </li>
          ))}
        </ul>
      </FilterSection>

      <FilterSection title={t('search.f.price')}>
        <PriceRange
          key={`${filters.priceMin ?? ''}-${filters.priceMax ?? ''}`}
          min={filters.priceMin}
          max={filters.priceMax}
          onApply={(priceMin, priceMax) => onChange({ ...filters, priceMin, priceMax })}
        />
      </FilterSection>

      {showCity && facets && facets.cities.length > 0 && (
        <FilterSection title={t('search.f.city')}>
          <ul data-filter-list="city">
            {facets.cities.map((c) => (
              <li key={c}>
                <CheckRow
                  checked={filters.city === c}
                  label={c}
                  onChange={() =>
                    onChange({ ...filters, city: filters.city === c ? undefined : c })
                  }
                />
              </li>
            ))}
          </ul>
        </FilterSection>
      )}

      <CheckList
        title={t('search.f.colour')}
        name="colour"
        options={listOptions(facets?.colours, filters.colour)}
        picked={filters.colour}
        onToggle={(value) => onChange({ ...filters, colour: toggleIn(filters.colour, value) })}
      />
      <CheckList
        title={t('search.f.material')}
        name="material"
        options={listOptions(facets?.materials, filters.material)}
        picked={filters.material}
        onToggle={(value) => onChange({ ...filters, material: toggleIn(filters.material, value) })}
      />
      <CheckList
        title={t('search.f.style')}
        name="style"
        options={listOptions(facets?.styles, filters.style)}
        picked={filters.style}
        onToggle={(value) => onChange({ ...filters, style: toggleIn(filters.style, value) })}
      />

      <FilterSection title={t('search.f.availability')}>
        <CheckRow
          checked={!!filters.has3d}
          label={t('search.f.has3d')}
          onChange={() => onChange({ ...filters, has3d: filters.has3d ? undefined : true })}
        />
      </FilterSection>
    </div>
  );
}

function FilterSection({ title, children }: { title: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <section className="py-3">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center justify-between py-1 text-left text-sm font-semibold text-ink-950"
      >
        {title}
        <ChevronDown
          className={cn('size-4 text-ink-500 transition-transform', open && 'rotate-180')}
          aria-hidden
        />
      </button>
      {open && <div className="pt-2">{children}</div>}
    </section>
  );
}

function OptionButton({
  active,
  label,
  count,
  onClick,
}: {
  active: boolean;
  label: string;
  count: number | undefined;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'flex w-full items-center justify-between gap-2 rounded-md px-1 py-1.5 text-left text-sm text-ink-700 hover:text-emerald-700',
        active && 'font-semibold text-emerald-700',
      )}
    >
      <span className="min-w-0 truncate">{label}</span>
      {count !== undefined && (
        <span className="shrink-0 text-xs text-ink-400" aria-hidden>
          {count}
        </span>
      )}
    </button>
  );
}

export function CheckRow({
  checked,
  label,
  onChange,
  className,
}: {
  checked: boolean;
  label: string;
  onChange: () => void;
  className?: string;
}) {
  return (
    <label
      className={cn(
        'flex cursor-pointer items-center gap-2.5 py-1 text-sm text-ink-700 hover:text-ink-950',
        className,
      )}
    >
      <input type="checkbox" checked={checked} onChange={onChange} className="peer sr-only" />
      <span
        className={cn(
          'flex size-4 shrink-0 items-center justify-center rounded border peer-focus-visible:ring-2 peer-focus-visible:ring-emerald-500/50',
          checked ? 'border-emerald-500 bg-emerald-500' : 'border-ink-300 bg-white',
        )}
        aria-hidden
      >
        {checked && <Check className="size-3 text-white" />}
      </span>
      <span className="first-letter:uppercase">{label}</span>
    </label>
  );
}

export function CheckList({
  title,
  name,
  options,
  picked,
  onToggle,
  listClassName,
  rowClassName,
}: {
  title: string;
  name: string;
  options: string[];
  picked: string[] | undefined;
  onToggle: (value: string) => void;
  listClassName?: string;
  rowClassName?: string;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  if (options.length === 0) return null;
  const shown = expanded ? options : options.slice(0, VISIBLE_OPTIONS);
  return (
    <FilterSection title={title}>
      <ul data-filter-list={name} className={listClassName}>
        {shown.map((value) => (
          <li key={value}>
            <CheckRow
              checked={!!picked?.includes(value)}
              label={value}
              onChange={() => onToggle(value)}
              className={rowClassName}
            />
          </li>
        ))}
      </ul>
      {options.length > VISIBLE_OPTIONS && (
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className="mt-1 text-xs font-semibold text-emerald-700 hover:underline"
        >
          {expanded
            ? t('discover.filters.showLess')
            : t('discover.filters.showMore', { count: options.length - VISIBLE_OPTIONS })}
        </button>
      )}
    </FilterSection>
  );
}

function PriceRange({
  min,
  max,
  onApply,
}: {
  min: number | undefined;
  max: number | undefined;
  onApply: (min: number | undefined, max: number | undefined) => void;
}) {
  const { t } = useTranslation();
  const [low, setLow] = useState(min?.toString() ?? '');
  const [high, setHigh] = useState(max?.toString() ?? '');
  const field =
    'h-9 w-full min-w-0 rounded-lg border border-ink-200 bg-white px-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40';
  return (
    <form
      className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-x-2 gap-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        const parse = (value: string) =>
          value.trim() === '' ? undefined : Math.max(0, Number(value));
        let lo = parse(low);
        let hi = parse(high);
        if (lo !== undefined && hi !== undefined && lo > hi) [lo, hi] = [hi, lo];
        onApply(lo, hi);
      }}
    >
      <input
        type="number"
        inputMode="numeric"
        min={0}
        value={low}
        onChange={(e) => setLow(e.target.value)}
        placeholder={t('search.f.priceMin')}
        aria-label={t('search.f.priceMin')}
        className={field}
      />
      <span className="text-ink-400" aria-hidden>
        –
      </span>
      <input
        type="number"
        inputMode="numeric"
        min={0}
        value={high}
        onChange={(e) => setHigh(e.target.value)}
        placeholder={t('search.f.priceMax')}
        aria-label={t('search.f.priceMax')}
        className={field}
      />
      <button
        type="submit"
        className="col-span-3 h-9 rounded-lg bg-emerald-500 px-3 text-sm font-semibold text-white hover:bg-emerald-600"
      >
        {t('search.apply')}
      </button>
    </form>
  );
}
