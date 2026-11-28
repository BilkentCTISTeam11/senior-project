/** CV3-05a §6.5: the Mutfak tool's chip radio groups and toggles (shared by the kitchen and module sheets). */
import { ChevronDown } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '../lib/cn';

/** Visible press feedback for the Mutfak sheets' buttons (the editor's `active:` tokens: ink-200 fill, a small squeeze). */
export const PRESS = 'transition-[transform,background-color] active:scale-95 active:bg-ink-200 motion-reduce:active:scale-100';
/** A selected chip / filled button pressed: it darkens instead (its fill is not ink). */
export const PRESS_ON = 'transition-[transform,background-color] active:scale-95 active:bg-emerald-600 motion-reduce:active:scale-100';
/** A dark (ink-950) button pressed: it lightens a step. */
export const PRESS_DARK = 'transition-[transform,background-color] active:scale-95 active:bg-ink-700 motion-reduce:active:scale-100';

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
  hideReasons = false,
}: {
  /** The group's own name; omit it when a visible text names it (`labelledBy`) or a fieldset's legend does (review m5). */
  label?: string;
  labelledBy?: string;
  /** 09m2: a disabled chip stays disabled but its reason is not written under it (the caller says it once, for all of them). */
  hideReasons?: boolean;
  value: T | null;
  options: { value: T; label: ReactNode; disabled?: string | null }[];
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
            aria-describedby={o.disabled && !hideReasons ? `${id}-${o.value}` : undefined}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => onKey(e, index)}
            className={cn(
              'inline-flex h-11 shrink-0 items-center whitespace-nowrap rounded-full border px-4 text-[13px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
              value === o.value ? cn('border-emerald-500 bg-emerald-500 text-white', PRESS_ON) : cn('border-ink-200 bg-ink-50 text-ink-700 hover:bg-ink-100', PRESS),
            )}
          >
            {o.label}
          </button>
          {o.disabled && !hideReasons && (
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


/** The element ids a `Tabs` group and its panels share: the tab button of `value` and the panel it controls. */
export const tabIds = (idBase: string, value: string) => ({ tab: `${idBase}-tab-${value}`, panel: `${idBase}-panel-${value}` });

/**
 * 09m2: a segmented control of tabs (WAI-ARIA tabs, automatic activation): one Tab stop (the selected tab), Left / Right / Home / End move
 * and select, every tab is a 44 px target. The caller renders the `role="tabpanel"` with `tabIds(idBase, value).panel` and labels it by the tab.
 */
export function Tabs<T extends string>({
  label,
  idBase,
  value,
  options,
  onChange,
  testId,
}: {
  label: string;
  idBase: string;
  value: T;
  options: { value: T; label: ReactNode; testId?: string }[];
  onChange: (value: T) => void;
  testId?: string;
}) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (event: KeyboardEvent, index: number) => {
    const last = options.length - 1;
    const next = event.key === 'ArrowRight' ? (index === last ? 0 : index + 1) : event.key === 'ArrowLeft' ? (index === 0 ? last : index - 1) : event.key === 'Home' ? 0 : event.key === 'End' ? last : null;
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    buttons.current[next]?.focus();
    onChange(options[next]!.value);
  };
  return (
    <div role="tablist" aria-label={label} data-testid={testId} className="flex rounded-full bg-ink-100 p-1">
      {options.map((o, index) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            ref={(el) => {
              buttons.current[index] = el;
            }}
            type="button"
            role="tab"
            id={tabIds(idBase, o.value).tab}
            aria-selected={on}
            aria-controls={tabIds(idBase, o.value).panel}
            tabIndex={on ? 0 : -1}
            data-testid={o.testId}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => onKey(e, index)}
            className={cn(
              'h-11 min-w-0 flex-1 rounded-full px-2 text-[13px] font-semibold transition-colors',
              on ? cn('bg-white text-ink-950 shadow-sm', PRESS) : cn('text-ink-700 hover:bg-ink-50', PRESS),
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * A disclosure section (WAI-ARIA disclosure pattern): a button with `aria-expanded` / `aria-controls` and a chevron that
 * turns with the state. The body stays mounted (`hidden`) so live regions and ids inside it keep working.
 */
export function Disclosure({ title, defaultOpen = false, testId, reveal = false, children }: { title: string; defaultOpen?: boolean; testId?: string; reveal?: boolean; children: ReactNode }) {
  const id = useId();
  const [open, setOpen] = useState(defaultOpen);
  const body = useRef<HTMLDivElement>(null);
  // `reveal` (the storage sheet, whose sticky footer covers the bottom of the scroller): opening scrolls the new content above the footer,
  // else the expander looks empty (the scroller's scroll padding, set by the editor, keeps it clear of the footer).
  useEffect(() => {
    if (reveal && open) body.current?.scrollIntoView?.({ block: 'nearest' });
  }, [reveal, open]);
  return (
    <section data-testid={testId}>
      <h3 className="text-[13px] font-semibold">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={`${id}-body`}
          onClick={() => setOpen((v) => !v)}
          className={cn('flex min-h-11 w-full items-center justify-between rounded-lg px-1 text-left text-[14px] font-semibold text-ink-950', PRESS)}
        >
          {title}
          <ChevronDown className={cn('size-4 shrink-0 text-ink-700 transition-transform motion-reduce:transition-none', open && 'rotate-180')} aria-hidden />
        </button>
      </h3>
      <div ref={body} id={`${id}-body`} hidden={!open} className="space-y-4 pt-1.5">
        {children}
      </div>
    </section>
  );
}
