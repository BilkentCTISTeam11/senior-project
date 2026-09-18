import { Search } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { cn } from '../../lib/cn';

interface Props {
  initial?: string;
  autoFocus?: boolean;
  className?: string;
  /** `md` (48 px, page body) or `sm` (40 px, desktop header — Figma "Header — Default / Search"). */
  size?: 'md' | 'sm';
}

/** Figma "Field" used as the search entry on Discover (03), Search (04) and the desktop header. Submits to /search?q=. */
export function SearchBar({ initial = '', autoFocus, className, size = 'md' }: Props) {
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
      <Search
        className={cn(
          'pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-500',
          size === 'sm' ? 'size-4' : 'size-4',
        )}
        aria-hidden
      />
      <input
        type="search"
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={t('catalog.searchPlaceholder')}
        aria-label={t('nav.search')}
        className={cn(
          'w-full border border-ink-200 bg-ink-50 pl-10 pr-4 text-ink-950 placeholder:text-ink-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/40',
          size === 'sm' ? 'h-10 rounded-lg text-sm' : 'h-12 rounded-xl bg-white text-[15px]',
        )}
      />
    </form>
  );
}
