import { type ButtonHTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

interface ChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean;
}

/** Figma symbol "Chip": pill toggle used for categories, filters and sort. Active = emerald (Web Screens palette). */
export function Chip({ active, className, children, ...rest }: ChipProps) {
  return (
    <button
      type="button"
      aria-pressed={active}
      className={cn(
        'inline-flex h-9 shrink-0 items-center whitespace-nowrap rounded-full border px-4 text-[13px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        active
          ? 'border-emerald-500 bg-emerald-500 text-white'
          : 'border-ink-200 bg-ink-50 text-ink-700 hover:bg-ink-100',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

export function ChipRow({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn('-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none]', className)}
    >
      {children}
    </div>
  );
}
