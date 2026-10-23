import { ArrowUpLeft, Clock, Search } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useCategoryTree } from '../../catalog/categories.api';
import { cn } from '../../lib/cn';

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

/**
 * Figma "Field" used as the search entry on Discover (03), Search (04) and the desktop header.
 * Submits to /search?q=. Focusing opens the screen-23 dropdown: recent searches (local, FR-REC-06)
 * and popular searches (top-level categories).
 */
export function SearchBar({ initial = '', autoFocus, className, size = 'md' }: Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [value, setValue] = useState(initial);
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const categories = useCategoryTree();
  const root = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const go = (q: string) => {
    const trimmed = q.trim();
    if (trimmed)
      writeHistory([trimmed, ...readHistory().filter((h) => h !== trimmed)].slice(0, HISTORY_MAX));
    setOpen(false);
    navigate(trimmed ? `/search?q=${encodeURIComponent(trimmed)}` : '/search');
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    go(value);
  };
  const clearHistory = () => {
    writeHistory([]);
    setHistory([]);
  };

  const popular = categories.data?.filter((c) => c.productCount > 0).slice(0, 6) ?? [];
  const showDropdown = open && (history.length > 0 || popular.length > 0);

  return (
    <form ref={root} onSubmit={submit} role="search" className={cn('relative', className)}>
      <Search
        className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-500"
        aria-hidden
      />
      <input
        type="search"
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onFocus={() => {
          setHistory(readHistory());
          setOpen(true);
        }}
        placeholder={t('catalog.searchPlaceholder')}
        aria-label={t('nav.search')}
        aria-expanded={showDropdown}
        className={cn(
          'w-full border border-ink-200 bg-ink-50 pl-10 pr-4 text-ink-950 placeholder:text-ink-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/40',
          size === 'sm' ? 'h-10 rounded-lg text-sm' : 'h-12 rounded-xl bg-white text-[15px]',
        )}
      />
      {showDropdown && (
        <div className="absolute left-0 top-full z-30 mt-2 w-full min-w-[280px] max-w-[600px] rounded-2xl bg-ink-50 p-4 shadow-[0_6px_18px_rgba(26,23,20,0.16)]">
          {history.length > 0 && (
            <section>
              <div className="flex items-center justify-between">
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
                      onClick={() => go(h)}
                      className="flex h-9 w-full items-center gap-2.5 rounded-lg px-1 text-left text-sm hover:bg-ink-100"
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
            <section className={cn(history.length > 0 && 'mt-3')}>
              <p className="text-xs text-ink-500">{t('search.popular')}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {popular.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      navigate(`/search?category=${encodeURIComponent(c.slug)}`);
                    }}
                    className="h-8 rounded-full border border-ink-200 bg-ink-50 px-3 text-[13px] font-medium text-ink-700 hover:bg-ink-100"
                  >
                    {c.name}
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </form>
  );
}
