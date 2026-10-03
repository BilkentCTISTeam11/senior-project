import { type ReactNode } from 'react';
import { cn } from '../../lib/cn';

export type StatTone = 'copper' | 'danger' | 'success' | 'neutral';

const tones: Record<StatTone, string> = {
  copper: 'text-[#b86e14]',
  danger: 'text-danger-600',
  success: 'text-[#1a8552]',
  neutral: 'text-ink-700',
};

/** Figma admin "Stat": white card, 12 px label, 28 px bold value in the tone of what it counts. */
export function StatTile({ label, value, tone = 'copper', hint }: { label: string; value: ReactNode; tone?: StatTone; hint?: string }) {
  return (
    <div className="flex flex-col items-start gap-2 rounded-xl border border-ink-200 bg-white p-[18px]">
      <span className="text-xs font-semibold text-ink-500">{label}</span>
      <span className={cn('text-[28px] font-bold leading-none', tones[tone])}>{value}</span>
      {hint && <span className="text-xs text-ink-500">{hint}</span>}
    </div>
  );
}

/** A row of filter chips (Figma "Tümü · Yorumlar · …"). */
export function FilterChips<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div className="flex flex-wrap gap-2 rounded-xl bg-white p-2.5" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            'whitespace-nowrap rounded-full px-3 py-[7px] text-xs font-semibold transition-colors',
            o.value === value ? 'bg-copper-100 text-ink-900' : 'bg-white text-ink-700 hover:bg-ink-100',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Five read-only stars for a 1–5 rating. */
export function Stars({ rating }: { rating: number }) {
  return (
    <span className="text-lg tracking-[0.2em] text-copper-500" aria-label={`${rating} / 5`}>
      {'★'.repeat(rating)}
      {'☆'.repeat(Math.max(0, 5 - rating))}
    </span>
  );
}
