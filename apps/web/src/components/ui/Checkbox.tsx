import { type InputHTMLAttributes, type ReactNode } from 'react';
import { cn } from '../../lib/cn';

interface Props extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  children: ReactNode;
  /** Secondary copy (e.g. optional marketing consent). */
  muted?: boolean;
}

/** Figma "Checkbox" row: 16 px emerald-accented box with label text on the right. */
export function Checkbox({ children, muted, className, ...rest }: Props) {
  return (
    <label
      className={cn(
        'flex items-start gap-3 text-sm',
        muted ? 'text-ink-700' : 'text-ink-950',
        className,
      )}
    >
      <input
        type="checkbox"
        className="mt-0.5 size-4 shrink-0 rounded border-ink-300 accent-emerald-500"
        {...rest}
      />
      <span>{children}</span>
    </label>
  );
}
