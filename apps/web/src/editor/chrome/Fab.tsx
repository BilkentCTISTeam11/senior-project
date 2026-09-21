import { type ButtonHTMLAttributes, forwardRef } from 'react';
import { cn } from '../../lib/cn';

/** Drop shadow shared by every floating editor control (Figma editor screens 10–13). */
export const FLOAT_SHADOW = 'shadow-[0_6px_18px_rgba(26,23,20,0.16)]';

export type FabSize = 'sm' | 'md' | 'compact';

interface FabProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  tone?: 'light' | 'dark';
  /**
   * `sm` = 48 px (top-left), `md` = 56 px (rail). Phones get one step smaller. `compact` is `md` on
   * desktop but 44 px on phones, for the bottom row that has to fit seven buttons in 390 px.
   */
  size?: FabSize;
  active?: boolean;
}

/** Figma editor "IconButton": floating circle, light surface or ink-950; `active` renders the dark state. */
export const Fab = forwardRef<HTMLButtonElement, FabProps>(function Fab(
  { label, tone = 'light', size = 'md', active, className, children, ...rest },
  ref,
) {
  const dark = tone === 'dark' || active;
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active === undefined ? undefined : active}
      className={cn(
        'flex shrink-0 items-center justify-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:opacity-40',
        FLOAT_SHADOW,
        size === 'sm'
          ? 'size-11 md:size-12'
          : size === 'compact'
            ? 'size-11 md:size-14'
            : 'size-12 md:size-14',
        dark ? 'bg-ink-950 text-ink-50 hover:bg-ink-900' : 'bg-ink-50 text-ink-950 hover:bg-white',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
});

interface PillProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: 'light' | 'dark';
}

/** Floating pill with icon + text (Figma "Save", "CustomizeRoom", "Özet"). */
export function FloatPill({ tone = 'light', className, children, ...rest }: PillProps) {
  return (
    <button
      type="button"
      className={cn(
        'flex h-11 shrink-0 items-center gap-2 rounded-full px-4 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 md:h-12 md:pl-[18px] md:pr-5',
        FLOAT_SHADOW,
        tone === 'dark'
          ? 'bg-ink-950 text-ink-50 hover:bg-ink-900'
          : 'bg-ink-50 text-ink-950 hover:bg-white',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}
