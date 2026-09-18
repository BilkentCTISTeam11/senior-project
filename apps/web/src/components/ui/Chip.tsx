import { type ButtonHTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

interface ChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean;
}

/** Figma symbol "Chip": pill toggle used for categories, filters and sort. */
export function Chip({ active, className, children, ...rest }: ChipProps) {
  return (
    <button
      type="button"
      aria-pressed={active}
      className={cn(
        'inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-full border px-3 text-sm transition-colors',
        active ? 'border-ink-950 bg-ink-950 text-ink-50' : 'border-ink-300 bg-white text-ink-700 hover:bg-ink-100',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

export function ChipRow({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn('-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none]', className)}>{children}</div>;
}
