import { ArrowUpLeft, Clock, LayoutGrid, Search, Sparkles } from 'lucide-react';
import { type FormEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { formatPrice, useProductSuggestions } from '../../catalog/catalog.api';
import { useCategoryTree } from '../../catalog/categories.api';
import { cn } from '../../lib/cn';
import { didYouMean, matchCategories } from '../../lib/searchSuggest';
import { useDebouncedValue } from '../../lib/useDebouncedValue';

const HISTORY_KEY = 'keyif.searchHistory';
const HISTORY_MAX = 8;

function readHistory(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function writeHistory(list: string[]) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
  } catch {
    /* private mode / quota — history is a convenience only */
  }
}

interface Props {
  initial?: string;
  autoFocus?: boolean;
  className?: string;
  /** `md` (48 px, page body) or `sm` (40 px, desktop header — Figma "Header — Default / Search"). */
  size?: 'md' | 'sm';
}

/** One selectable row of the typing dropdown (arrow keys move over them in order). */
interface Option {
  id: string;
  run: () => void;
}

/**
 * Figma "Field" used as the search entry on Discover (03), Search (04) and the desktop header.
 * Submits to /search?q=. Focused and empty, the screen-23 dropdown shows recent searches (local, FR-REC-06) and popular
 * searches (top-level categories). While typing it suggests instead: "Bunu mu demek istediniz?" for a misspelt
 * category, matching categories, the first matching products, and "search for …". Arrow keys and Enter pick a row.
 */
export function SearchBar({ initial = '', autoFocus, className, size = 'md' }: Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const listId = useId();
  const [value, setValue] = useState(initial);
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [activeIndex, setActiveIndex] = useState(-1);
  const categories = useCategoryTree();
  const root = useRef<HTMLFormElement>(null);
  const typed = value.trim();
  const debounced = useDebouncedValue(typed, 200);
  const productSuggestions = useProductSuggestions(debounced);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  const go = (q: string) => {
    const trimmed = q.trim();
    if (trimmed)
      writeHistory([trimmed, ...readHistory().filter((h) => h !== trimmed)].slice(0, HISTORY_MAX));
    setOpen(false);
    navigate(trimmed ? `/search?q=${encodeURIComponent(trimmed)}` : '/search');
  };
  const goCategory = (slug: string) => {
    setOpen(false);
    navigate(`/search?category=${encodeURIComponent(slug)}`);
  };
  const goProduct = (slug: string) => {
    setOpen(false);
    navigate(`/p/${encodeURIComponent(slug)}`);
  };
  const clearHistory = () => {
    writeHistory([]);
    setHistory([]);
  };

  const tree = categories.data ?? [];
  const typing = typed.length >= 2;
  const correction = typing ? didYouMean(typed, tree) : null;
  const categoryMatches = typing ? matchCategories(typed, tree) : [];
  // Products only for what is still typed (the debounced query may lag a keystroke behind).
  const products = typing && debounced === typed ? (productSuggestions.data?.items ?? []) : [];
  const popular = tree.filter((c) => c.productCount > 0).slice(0, 6);

  const options: Option[] = typing
    ? [
        ...(correction ? [{ id: 'fix', run: () => goCategory(correction.slug) }] : []),
        ...categoryMatches.map((c) => ({ id: `c:${c.slug}`, run: () => goCategory(c.slug) })),
        ...products.map((p) => ({ id: `p:${p.slug}`, run: () => goProduct(p.slug) })),
        { id: 'all', run: () => go(typed) },
      ]
    : history.map((h) => ({ id: `h:${h}`, run: () => go(h) }));
  const optionId = (id: string) => `${listId}-${id.replace(/[^\w-]/g, '_')}`;
  const activeId = options[activeIndex]?.id;
  const isActive = (id: string) => id === activeId;
  const showDropdown = open && (typing || history.length > 0 || popular.length > 0);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const picked = options[activeIndex];
    if (open && picked) picked.run();
    else go(value);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setOpen(false);
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    setOpen(true);
    if (options.length === 0) return;
    setActiveIndex((i) =>
      e.key === 'ArrowDown' ? (i + 1) % options.length : i <= 0 ? options.length - 1 : i - 1,
    );
  };
  const row = (active: boolean) =>
    cn(
      'flex min-h-9 w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm',
      active ? 'bg-ink-100' : 'hover:bg-ink-100',
    );

  return (
    <form ref={root} onSubmit={submit} role="search" className={cn('relative', className)}>
      <Search
        className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-500"
        aria-hidden
      />
      <input
        type="search"
        role="combobox"
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          setActiveIndex(-1);
          setOpen(true);
        }}
        onFocus={() => {
          setHistory(readHistory());
          setOpen(true);
        }}
        onKeyDown={onKeyDown}
        placeholder={t('catalog.searchPlaceholder')}
        aria-label={t('nav.search')}
        aria-expanded={showDropdown}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={showDropdown && activeId ? optionId(activeId) : undefined}
        className={cn(
          'w-full border border-ink-200 bg-ink-50 pl-10 pr-4 text-ink-950 placeholder:text-ink-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/40',
          size === 'sm' ? 'h-10 rounded-lg text-sm' : 'h-12 rounded-xl bg-white text-[15px]',
        )}
      />
      {showDropdown && (
        <div
          id={listId}
          data-search-suggestions
          className="absolute left-0 top-full z-30 mt-2 max-h-[70vh] w-full min-w-[280px] max-w-[600px] overflow-y-auto rounded-2xl bg-ink-50 p-3 shadow-[0_6px_18px_rgba(26,23,20,0.16)]"
        >
          {typing ? (
            <>
              {correction && (
                <button
                  type="button"
                  id={optionId('fix')}
                  data-suggestion="did-you-mean"
                  onClick={() => goCategory(correction.slug)}
                  className={cn(row(isActive('fix')), 'text-ink-700')}
                >
                  <Sparkles className="size-4 shrink-0 text-copper-600" aria-hidden />
                  <span>
                    {t('search.didYouMeanShort')}{' '}
                    <b className="font-semibold text-emerald-700">
                      {correction.parent ? `${correction.parent} › ` : ''}
                      {correction.name}
                    </b>
                  </span>
                </button>
              )}
              {categoryMatches.length > 0 && (
                <section className="mt-1">
                  <p className="px-2 pb-1 text-xs text-ink-500">{t('search.f.category')}</p>
                  <ul>
                    {categoryMatches.map((c) => (
                      <li key={c.slug}>
                        <button
                          type="button"
                          id={optionId(`c:${c.slug}`)}
                          data-suggestion="category"
                          onClick={() => goCategory(c.slug)}
                          className={row(isActive(`c:${c.slug}`))}
                        >
                          <LayoutGrid className="size-4 shrink-0 text-ink-500" aria-hidden />
                          <span className="min-w-0 flex-1 truncate">
                            {c.parent && <span className="text-ink-500">{c.parent} › </span>}
                            {c.name}
                          </span>
                          <span className="text-xs text-ink-400">{c.productCount}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {products.length > 0 && (
                <section className="mt-2">
                  <p className="px-2 pb-1 text-xs text-ink-500">{t('search.productsTitle')}</p>
                  <ul>
                    {products.map((p) => (
                      <li key={p.id}>
                        <button
                          type="button"
                          id={optionId(`p:${p.slug}`)}
                          data-suggestion="product"
                          onClick={() => goProduct(p.slug)}
                          className={row(isActive(`p:${p.slug}`))}
                        >
                          <span className="size-9 shrink-0 overflow-hidden rounded-md bg-ink-100">
                            {p.thumbnailUrl && (
                              <img src={p.thumbnailUrl} alt="" className="size-full object-cover" />
                            )}
                          </span>
                          <span className="min-w-0 flex-1 truncate">{p.name}</span>
                          <span className="shrink-0 text-xs font-semibold text-ink-700">
                            {formatPrice(p.price, p.currency)}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              <button
                type="button"
                id={optionId('all')}
                data-suggestion="search-all"
                onClick={() => go(typed)}
                className={cn(row(isActive('all')), 'mt-1 font-medium text-emerald-700')}
              >
                <Search className="size-4 shrink-0" aria-hidden />
                <span className="min-w-0 flex-1 truncate">
                  {t('search.searchFor', { q: typed })}
                </span>
              </button>
            </>
          ) : (
            <>
              {history.length > 0 && (
                <section>
                  <div className="flex items-center justify-between px-1">
                    <p className="text-xs text-ink-500">{t('search.history')}</p>
                    <button
                      type="button"
                      onClick={clearHistory}
                      className="text-xs font-medium text-ink-700 hover:underline"
                    >
                      {t('search.clear')}
                    </button>
                  </div>
                  <ul className="mt-1">
                    {history.map((h) => (
                      <li key={h}>
                        <button
                          type="button"
                          id={optionId(`h:${h}`)}
                          onClick={() => go(h)}
                          className={row(isActive(`h:${h}`))}
                        >
                          <Clock className="size-4 text-ink-500" aria-hidden />
                          <span className="flex-1 truncate">{h}</span>
                          <ArrowUpLeft className="size-3.5 text-ink-300" aria-hidden />
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {popular.length > 0 && (
                <section className={cn('px-1', history.length > 0 && 'mt-3')}>
                  <p className="text-xs text-ink-500">{t('search.popular')}</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {popular.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => goCategory(c.slug)}
                        className="h-8 rounded-full border border-ink-200 bg-ink-50 px-3 text-[13px] font-medium text-ink-700 hover:bg-ink-100"
                      >
                        {c.name}
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      )}
    </form>
  );
}
