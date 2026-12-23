import { type RefObject, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BrickWall, ChevronDown, SlidersHorizontal, X } from 'lucide-react';
import type { ProductCard, ProductQuery } from '../../catalog/catalog.api';
import { ActiveFilterChips } from '../../components/catalog/FilteredListing';
import { CheckList, CheckRow, listOptions, toggleIn } from '../../components/catalog/FilterSidebar';
import { Button } from '../../components/ui/Button';
import { Chip } from '../../components/ui/Chip';
import { cn } from '../../lib/cn';
import {
  type CatalogFilters,
  type CatalogSpace,
  filterChips,
  filterQuery,
  fitsLabel,
  loosenedFilters,
  NUMBER_FIELDS,
  type NumberField,
  numbersFromDraft,
  SIZE_FIELDS,
  useProductTotals,
} from '../catalogFilters';

const FIELD =
  'h-11 w-full min-w-0 rounded-lg border border-ink-200 bg-white px-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40 md:h-10';
/** 44 px rows under a finger, the listing's own density under a mouse. */
const ROW = 'pointer-coarse:min-h-11';

/** The choices that narrow the list, `mountable` ("Montelenebilir") included. */
export interface CatalogFilterState {
  filters: CatalogFilters;
  mountableOnly: boolean;
}

interface BarProps extends CatalogFilterState {
  onChange: (next: CatalogFilterState) => void;
  onClear: () => void;
  /** Changes when everything was cleared: the open form then drops what was typed but not sent, too. */
  clears: number;
  /** Adding only: a replacement or an "on top" pick is already filtered by its anchor. */
  showMountable: boolean;
  space: CatalogSpace | undefined;
  /** Colours of the list without the colour choice; asked for while the form is open. */
  colours: string[] | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** "Filtrele": takes focus when the control that was used (a chip, an offer of the empty result) is gone. */
  toggle: RefObject<HTMLButtonElement | null>;
}

/**
 * GENEL-05: the filter line of the editor catalogue ("Filtrele", "Montelenebilir"), its form and the active filters as
 * removable chips. Typed values are drafts inside the form until it is submitted (Enter, "Sonuçları gör", "Filtrele" again), so
 * typing never causes a request. Leaving the list with the form open (X, Escape, "Benzer ürünler") drops the drafts.
 */
export function CatalogFilterBar({
  filters,
  mountableOnly,
  onChange,
  onClear,
  clears,
  showMountable,
  space,
  colours,
  open,
  onOpenChange,
  toggle,
}: BarProps) {
  const { t } = useTranslation();
  const formId = useId();
  const form = useRef<HTMLFormElement>(null);
  const chips = filterChips(filters, space, t);
  const setFilters = (next: CatalogFilters) => onChange({ filters: next, mountableOnly });
  return (
    <div className="mb-3 border-t border-ink-200 pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          ref={toggle}
          // Never a submit button itself: opening re-renders it within the click, and the browser would then submit the new form.
          type="button"
          data-testid="catalog-filter-toggle"
          aria-expanded={open}
          aria-controls={open ? formId : undefined}
          onClick={() => (open ? form.current?.requestSubmit() : onOpenChange(true))}
          className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-ink-300 bg-white px-3 text-[13px] font-semibold text-ink-950 hover:bg-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40 pointer-coarse:h-11"
        >
          <SlidersHorizontal className="size-4" aria-hidden />
          {t('discover.filters.open')}
          {chips.length > 0 && ` · ${chips.length}`}
          <ChevronDown className={cn('size-4 text-ink-500', open && 'rotate-180')} aria-hidden />
        </button>
        {showMountable && (
          <Chip
            active={mountableOnly}
            onClick={() => onChange({ filters, mountableOnly: !mountableOnly })}
            className="rounded-lg px-3 pointer-coarse:h-11"
          >
            <BrickWall className="mr-1.5 size-4" aria-hidden />
            {t('catalog.mountable')}
            {mountableOnly && <X className="-mr-1 ml-1 size-3.5" aria-hidden />}
          </Chip>
        )}
      </div>
      {open && (
        <FilterForm
          key={clears}
          id={formId}
          formRef={form}
          filters={filters}
          onChange={setFilters}
          space={space}
          colours={colours}
          onDone={(next) => {
            setFilters(next);
            onOpenChange(false);
            toggle.current?.focus();
          }}
        />
      )}
      {(chips.length > 0 || mountableOnly) && (
        <ActiveFilterChips
          chips={chips}
          onRemove={(chip) => {
            setFilters(chip.remove(filters));
            toggle.current?.focus();
          }}
          onClear={onClear}
          className="mt-3 pointer-coarse:[&_button]:min-h-11"
        />
      )}
    </div>
  );
}

/** The applied numbers as the fields show them. */
const fieldTexts = (filters: CatalogFilters) =>
  Object.fromEntries(NUMBER_FIELDS.map((field) => [field, filters[field]?.toString() ?? ''])) as Record<NumberField, string>;

const SIZE_LABEL = {
  maxWidthCm: 'catalog.filters.width',
  maxDepthCm: 'catalog.filters.depth',
  maxHeightCm: 'catalog.filters.height',
} as const;

function FilterForm({
  id,
  formRef,
  filters,
  onChange,
  space,
  colours,
  onDone,
}: {
  id: string;
  formRef: RefObject<HTMLFormElement | null>;
  filters: CatalogFilters;
  onChange: (next: CatalogFilters) => void;
  space: CatalogSpace | undefined;
  colours: string[] | undefined;
  onDone: (next: CatalogFilters) => void;
}) {
  const { t } = useTranslation();
  const applied = fieldTexts(filters);
  const [shown, setShown] = useState(applied);
  const [draft, setDraft] = useState(applied);
  // A number removed as a chip while the form is open empties its own field; what is typed in the others stays.
  const changed = NUMBER_FIELDS.filter((field) => applied[field] !== shown[field]);
  if (changed.length > 0) {
    setShown(applied);
    setDraft({ ...draft, ...Object.fromEntries(changed.map((field) => [field, applied[field]])) });
  }
  const input = (field: NumberField, label: string) => (
    <label key={field} className="block min-w-0">
      <span className="mb-1 block text-xs text-ink-700">{label}</span>
      <input
        // Text, not number: a browser reads "15.000" as 15 and drops "62,5" (see `numbersFromDraft`).
        type="text"
        inputMode="decimal"
        autoComplete="off"
        value={draft[field]}
        onChange={(event) => setDraft({ ...draft, [field]: event.target.value.replace(/[^\d.,\s]/g, '') })}
        aria-label={label}
        className={FIELD}
      />
    </label>
  );
  const title = 'mb-2 text-sm font-semibold text-ink-950';
  return (
    <form
      ref={formRef}
      id={id}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onDone({ ...filters, ...numbersFromDraft(draft) });
      }}
      className="mt-3 space-y-3 rounded-xl bg-white p-3 ring-1 ring-ink-200"
    >
      {space && (
        <CheckRow
          checked={!!filters.fits}
          label={fitsLabel(space, t)}
          onChange={() => onChange({ ...filters, fits: filters.fits ? undefined : true })}
          className={ROW}
        />
      )}
      <fieldset>
        <legend className={title}>{t('catalog.filters.maxSize')}</legend>
        <div className="grid grid-cols-3 gap-2">
          {SIZE_FIELDS.map((field) => input(field, t(SIZE_LABEL[field])))}
        </div>
      </fieldset>
      <fieldset>
        <legend className={title}>{t('search.f.price')}</legend>
        <div className="grid grid-cols-2 gap-2">
          {input('priceMin', t('search.f.priceMin'))}
          {input('priceMax', t('search.f.priceMax'))}
        </div>
      </fieldset>
      <CheckList
        title={t('search.f.colour')}
        name="colour"
        options={listOptions(colours, filters.colour)}
        picked={filters.colour}
        onToggle={(value) => onChange({ ...filters, colour: toggleIn(filters.colour, value) })}
        listClassName="grid grid-cols-2 gap-x-3"
        rowClassName={ROW}
      />
      <Button type="submit" size="sm" block className="pointer-coarse:h-11">
        {t('discover.filters.done')}
      </Button>
    </form>
  );
}

/**
 * Nothing matches the active filters: says which one to loosen. Each filter is counted without it (only now, one small
 * request each), so an offer never leads to another empty list.
 */
export function CatalogFilterEmpty({
  filters,
  mountableOnly,
  onChange,
  onClear,
  space,
  query,
  settled,
  listable,
  collapseSeries,
  children,
}: CatalogFilterState & {
  onChange: (next: CatalogFilterState) => void;
  onClear: () => void;
  space: CatalogSpace | undefined;
  /** The list's query, filters included. */
  query: ProductQuery;
  /** The search term rests; while it is being typed nothing is counted. */
  settled: boolean;
  /** What the list shows of an answer (it hides the replaced product), so an offer counts only that. */
  listable: (card: ProductCard) => boolean;
  collapseSeries: boolean;
  /** What else is true about this result (the search term and its own way back). */
  children?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const options: { key: string; label: string; next: CatalogFilterState; query: ProductQuery }[] = loosenedFilters(
    filters,
    space,
    t,
  ).map((option) => ({
    key: option.key,
    label: option.label,
    next: { filters: option.filters, mountableOnly },
    query: { ...query, ...filterQuery(option.filters, space) },
  }));
  if (mountableOnly)
    options.push({
      key: 'mountable',
      label: t('catalog.mountable'),
      next: { filters, mountableOnly: false },
      query: { ...query, mountable: undefined },
    });
  const { totals, pending } = useProductTotals(
    settled ? options.map((option) => ({ ...option.query, pageSize: 24 })) : [],
    { collapseSeries, listable },
  );
  const helpful = options.flatMap((option, index) => (totals[index] ? [{ ...option, count: totals[index] }] : []));
  const action =
    'flex min-h-11 w-full items-center rounded-lg border border-ink-200 bg-white px-3 py-2 text-left text-sm font-medium text-ink-950 hover:bg-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40';
  return (
    <div data-testid="catalog-filter-empty" className="space-y-2 text-sm text-ink-700">
      {children ?? <p className="font-medium text-ink-950">{t('catalog.filters.empty')}</p>}
      {!settled || pending.some(Boolean) ? (
        <p className="text-ink-500">{t('common.loading')}</p>
      ) : (
        <>
          {helpful.length > 0 ? (
            <p>{t('catalog.filters.loosenHint')}</p>
          ) : (
            // Said only when every count is known: after a failed one it could be wrong.
            totals.every((total) => total === 0) && <p>{t('catalog.filters.loosenNone')}</p>
          )}
          {helpful.map((option) => (
            <button key={option.key} type="button" onClick={() => onChange(option.next)} className={action}>
              {t('catalog.filters.loosen', { label: option.label, count: option.count })}
            </button>
          ))}
          <button
            type="button"
            onClick={onClear}
            className="min-h-11 rounded-lg px-2 text-sm font-medium text-emerald-700 underline underline-offset-2 hover:text-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40"
          >
            {t('discover.filters.clearAll')}
          </button>
        </>
      )}
    </div>
  );
}
