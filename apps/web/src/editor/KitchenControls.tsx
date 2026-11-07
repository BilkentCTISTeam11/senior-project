/** CV3-05a §6.5: the Mutfak tool's chip radio groups and toggles (shared by the kitchen and module sheets). */
import { useId, useRef, type KeyboardEvent } from 'react';
import { cn } from '../lib/cn';

const ARROWS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

/**
 * A radio group of chips (§6.5): one Tab stop (the checked chip, else the first enabled one), the arrow keys move and
 * choose (review m9), and a disabled chip names its reason.
 */
export function ChipRadios<T extends string>({
  label,
  labelledBy,
  value,
  options,
  onChange,
}: {
  /** The group's own name; omit it when a visible text names it (`labelledBy`) or a fieldset's legend does (review m5). */
  label?: string;
  labelledBy?: string;
  value: T | null;
  options: { value: T; label: string; disabled?: string | null }[];
  onChange: (value: T) => void;
}) {
  const id = useId();
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const stop = options.findIndex((o) => o.value === value) >= 0 ? options.findIndex((o) => o.value === value) : options.findIndex((o) => !o.disabled);
  const onKey = (event: KeyboardEvent, index: number) => {
    if (!ARROWS.has(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
    for (let k = 1; k <= options.length; k++) {
      const next = (index + step * k + options.length * k) % options.length;
      if (options[next]!.disabled) continue;
      buttons.current[next]?.focus();
      onChange(options[next]!.value);
      return;
    }
  };
  return (
    <div role="radiogroup" aria-label={labelledBy ? undefined : label} aria-labelledby={labelledBy} className="flex flex-wrap gap-1.5">
      {options.map((o, index) => (
        <span key={o.value} className="contents">
          <button
            ref={(el) => {
              buttons.current[index] = el;
            }}
            type="button"
            role="radio"
            aria-checked={value === o.value}
            disabled={!!o.disabled}
            tabIndex={index === stop ? 0 : -1}
            aria-describedby={o.disabled ? `${id}-${o.value}` : undefined}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => onKey(e, index)}
            className={cn(
              'inline-flex h-11 shrink-0 items-center whitespace-nowrap rounded-full border px-4 text-[13px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
              value === o.value ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-ink-200 bg-ink-50 text-ink-700 hover:bg-ink-100',
            )}
          >
            {o.label}
          </button>
          {o.disabled && (
            <span id={`${id}-${o.value}`} className="w-full text-xs text-ink-700">
              {o.disabled}
            </span>
          )}
        </span>
      ))}
    </div>
  );
}

export function Toggle({ label, checked, onChange, testId }: { label: string; checked: boolean; onChange: (v: boolean) => void; testId?: string }) {
  return (
    <label className="flex min-h-11 items-center gap-2.5 text-[13px] text-ink-950">
      <input type="checkbox" className="size-5 accent-emerald-600" checked={checked} onChange={(e) => onChange(e.target.checked)} data-testid={testId} />
      {label}
    </label>
  );
}

