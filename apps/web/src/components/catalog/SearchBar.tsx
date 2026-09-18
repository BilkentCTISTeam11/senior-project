import { Search } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { cn } from '../../lib/cn';

/** Figma "Field" used as the search entry on Discover (03) and Search (04). Submits to /search?q=. */
export function SearchBar({ initial = '', autoFocus, className }: { initial?: string; autoFocus?: boolean; className?: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [value, setValue] = useState(initial);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const q = value.trim();
    navigate(q ? `/search?q=${encodeURIComponent(q)}` : '/search');
  };
  return (
    <form onSubmit={submit} role="search" className={cn('relative', className)}>
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-500" aria-hidden />
      <input
        type="search"
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={t('catalog.searchPlaceholder')}
        aria-label={t('nav.search')}
        className="h-12 w-full rounded-xl border border-ink-300 bg-white pl-10 pr-4 text-[15px] placeholder:text-ink-300 focus:outline-none focus:ring-2 focus:ring-accent-500/40"
      />
    </form>
  );
}
