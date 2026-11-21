import { CircleHelp, Minus, Plus } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { StairEditorAction } from '@keyif/scene-engine';
import type { NormalizedStairParams, StairParams } from '@keyif/scene-schema';
import { cn } from '../../lib/cn';
import { Drawing, type DrawingId } from './drawings';
import { formatTyped, resolveTyped } from './typedValue';

/** The picture card of a drawing id: `homes.stairs.editor.card.<id>.name` / `.hint`. */
export function cardOf(t: (key: string) => string, id: DrawingId): { art: DrawingId; label: string; hint: string } {
  return { art: id, label: t(`homes.stairs.editor.card.${id}.name`), hint: t(`homes.stairs.editor.card.${id}.hint`) };
}

export const cm = (m: number) => Math.round(m * 100);
export const round2 = (v: number) => Math.round(v * 100) / 100;
export const adj = (v: number, step: number, dir: 1 | -1) => round2(v + dir * step);

export type Request = (action: StairEditorAction) => void;

/** P3-6g G2: a "?" button with a one-sentence explanation below it; Escape closes it (and only it, not the dialog). */
function useHelp() {
  const [open, setOpen] = useState(false);
  const popId = useId();
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || !open) return;
    event.stopPropagation();
    event.preventDefault();
    setOpen(false);
  };
  return { open, setOpen, popId, onKeyDown };
}

/** What a stepper needs to take a typed value (P3-6j): limits and step in the model unit, and the unit shown. */
export type StepperUnit = 'cm' | 'deg' | 'count';
export interface StepperEntry {
  min: number; max: number; step: number;
  /** `cm`: the model is in metres; `deg` and `count`: shown as they are. */
  unit: StepperUnit;
  /** The same handler the − / + buttons end up in, given the new value in the model unit. */
  onSet: (value: number) => void;
}
export const entryOf = (unit: StepperUnit, min: number, max: number, step: number, onSet: (value: number) => void): StepperEntry => ({ unit, min, max, step, onSet });
const scaleOf = (unit: StepperUnit) => (unit === 'cm' ? 100 : 1);
const shownOf = (value: number, unit: StepperUnit) => Number((value * scaleOf(unit)).toFixed(3));

/**
 * A labelled ± stepper (P3-6c). `help` is a key under `homes.stairs.editor.help`. `entry` (P3-6j): a click on the value (or Enter on it)
 * turns it into a decimal field; Turkish comma and dot both work, Enter or leaving the field applies (rounded to the step, clamped to the
 * limits with a line saying which one applied), Escape cancels; the value goes through the same handler as the buttons.
 */
export function Stepper({ id, label, value, display, onDec, onInc, invalid, disabled, min, max, help, entry }: {
  id: string;
  label: string;
  value: number;
  display: string;
  onDec: () => void;
  onInc: () => void;
  invalid?: boolean;
  disabled?: boolean;
  /** The value range: the matching button disables at the bound (within 1e-9). */
  min?: number;
  max?: number;
  help?: string;
  entry?: StepperEntry;
}) {
  const { t, i18n } = useTranslation();
  const h = useHelp();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [limit, setLimit] = useState<string | null>(null);
  const settled = useRef(true);
  const refocus = useRef(false);
  const outputRef = useRef<HTMLOutputElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const comma = i18n.resolvedLanguage === 'tr';
  const typable = !!entry && !disabled;
  useEffect(() => {
    if (editing) { inputRef.current?.focus(); inputRef.current?.select(); return; }
    if (refocus.current) { refocus.current = false; outputRef.current?.focus(); }
  }, [editing]);
  const unitText = (n: number, unit: StepperUnit) => {
    const v = formatTyped(n, comma);
    return unit === 'cm' ? t('homes.stairs.editor.cm', { value: v }) : unit === 'deg' ? t('homes.stairs.editor.degrees', { value: v }) : v;
  };
  const open = () => {
    if (!entry || !typable) return;
    settled.current = false;
    setLimit(null);
    setText(formatTyped(shownOf(value, entry.unit), comma));
    setEditing(true);
  };
  /** Applies the entry once (Enter or blur); an empty or unparsable one restores the previous value. */
  const finish = (applyEntry: boolean) => {
    if (settled.current || !entry) return;
    settled.current = true;
    setEditing(false);
    if (!applyEntry) return;
    const lo = shownOf(entry.min, entry.unit);
    const hi = shownOf(entry.max, entry.unit);
    const result = resolveTyped(text, { min: lo, max: hi, step: shownOf(entry.step, entry.unit) });
    if (!result.ok) { setLimit(null); return; }
    setLimit(result.limit
      ? t(result.limit === 'min' ? 'homes.stairs.editor.limitMin' : 'homes.stairs.editor.limitMax', { value: unitText(result.limit === 'min' ? lo : hi, entry.unit), defaultValue: result.limit === 'min' ? 'En az {{value}}' : 'En çok {{value}}' })
      : null);
    const next = Math.round((result.value / scaleOf(entry.unit)) * 1000) / 1000;
    if (Math.abs(next - value) > 1e-9) entry.onSet(next);
  };
  /** A button press cancels an open field (the buttons step from the stored value) and clears the limit line. */
  const stepWith = (change: () => void) => () => { settled.current = true; setEditing(false); setLimit(null); change(); };
  const btn = 'inline-flex size-11 items-center justify-center rounded-lg border border-ink-200 bg-white hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-emerald-600 disabled:text-ink-300';
  return (
    <div onKeyDown={h.onKeyDown}>
      <div className="flex items-center gap-1">
        <div role="group" aria-label={label} data-testid={`stair-stepper-${id}`} data-value={value} className="flex flex-1 items-center justify-between gap-2">
          <span className="text-sm text-ink-700">{label}</span>
          <span className="flex items-center gap-2">
            <button type="button" className={btn} disabled={disabled || (min !== undefined && value <= min + 1e-9)} aria-label={t('homes.stairs.editor.decrease', { label })} onClick={stepWith(onDec)}><Minus className="size-4" aria-hidden /></button>
            {editing && entry ? (
              <input ref={inputRef} type="text" inputMode="decimal" data-testid={`stair-${id}-input`} aria-label={label} value={text} maxLength={8}
                className="h-11 w-20 rounded-lg border-2 border-emerald-600 bg-white px-2 text-center text-sm font-medium tabular-nums text-ink-950 focus:outline-none"
                onChange={(e) => setText(e.target.value)} onBlur={() => finish(true)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); refocus.current = true; finish(true); }
                  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); refocus.current = true; finish(false); }
                }} />
            ) : (
              <output ref={outputRef} role="spinbutton" aria-valuenow={value} aria-valuetext={display} aria-valuemin={min} aria-valuemax={max} aria-readonly={typable ? undefined : 'true'} aria-live="off"
                tabIndex={typable ? 0 : undefined} data-testid={typable ? `stair-${id}-value` : undefined} title={typable ? t('homes.stairs.editor.typeHint', { defaultValue: 'Değeri yazmak için tıklayın' }) : undefined}
                className={cn('min-w-16 text-center text-sm font-medium tabular-nums', typable && 'cursor-text rounded-lg px-2 py-3 hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-emerald-600', invalid && 'text-danger-700')} aria-invalid={invalid || undefined}
                onClick={open} onKeyDown={(e) => {
                  if (!typable) return;
                  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
                  else if (e.key === 'ArrowUp' && !(max !== undefined && value >= max - 1e-9)) { e.preventDefault(); e.stopPropagation(); stepWith(onInc)(); }
                  else if (e.key === 'ArrowDown' && !(min !== undefined && value <= min + 1e-9)) { e.preventDefault(); e.stopPropagation(); stepWith(onDec)(); }
                }}>{display}</output>
            )}
            <button type="button" className={btn} disabled={disabled || (max !== undefined && value >= max - 1e-9)} aria-label={t('homes.stairs.editor.increase', { label })} onClick={stepWith(onInc)}><Plus className="size-4" aria-hidden /></button>
          </span>
        </div>
        {help && (
          <button type="button" data-testid={`stair-help-${id}`} aria-label={t('homes.stairs.editor.helpLabel', { label })} aria-expanded={h.open} aria-controls={h.open ? h.popId : undefined}
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-ink-500 hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-emerald-600" onClick={() => h.setOpen((v) => !v)}>
            <CircleHelp className="size-4" aria-hidden />
          </button>
        )}
      </div>
      {/* Always in the DOM (empty until a limit applies): a live region that appears together with its text is not announced. */}
      <p role="status" aria-live="polite" data-testid={limit ? `stair-${id}-limit` : undefined} className={cn('text-right text-xs text-ink-500', limit && 'mt-1')}>{limit}</p>
      {help && h.open && <p id={h.popId} role="note" data-testid={`stair-help-text-${id}`} className="mt-1 rounded-lg bg-white px-3 py-2 text-xs text-ink-700 shadow-sm ring-1 ring-ink-200">{t(`homes.stairs.editor.help.${help}`)}</p>}
    </div>
  );
}

export interface RadioOption<T extends string> {
  value: T;
  label: string;
  disabled?: boolean;
  describedBy?: string;
  /** Picture-card mode: the drawing and the one line under the name. */
  art?: DrawingId;
  /** P3-6h: a ready picture (RailingOptionPicture / WellOptionPicture) instead of a drawing id. */
  picture?: ReactNode;
  hint?: string;
}

/**
 * A radio group; each input has data-testid `stair-<name>-<value>`. With `art` on the options it is a row of picture cards
 * (P3-6g G2: drawing, plain name, one line); the inputs stay real radios (arrow keys, focus ring on the card, 44 px targets).
 */
export function Radios<T extends string>({ name, label, value, options, disabled, onChange }: {
  name: string;
  label: string;
  value: T;
  options: readonly RadioOption<T>[];
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  const cards = options.some((o) => o.art || o.picture);
  return (
    <div role="radiogroup" aria-label={label} className="space-y-1">
      <span className="text-sm text-ink-700">{label}</span>
      <div className={cards ? 'grid grid-cols-2 gap-2 sm:grid-cols-3' : 'flex flex-wrap gap-2'}>
        {options.map((o) => (
          <label key={o.value} data-selected={value === o.value || undefined} className={cn(
            'cursor-pointer rounded-xl border text-sm font-medium has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-emerald-600',
            cards ? 'flex min-h-11 flex-col items-center gap-1 p-2 text-center' : 'flex min-h-11 flex-1 items-center justify-center px-3',
            value === o.value ? 'border-emerald-600 bg-emerald-50' : 'border-ink-200 bg-white',
            (disabled || o.disabled) && 'cursor-not-allowed opacity-60',
          )}>
            <input type="radio" name={`stair-${name}`} data-testid={`stair-${name}-${o.value}`} value={o.value} aria-describedby={o.describedBy} checked={value === o.value} disabled={disabled || o.disabled} className="sr-only" onChange={() => onChange(o.value)} />
            {o.picture}
            {o.art && <Drawing id={o.art} className={cn('h-12 w-16', value === o.value ? 'text-emerald-700' : 'text-ink-600')} />}
            <span>{o.label}</span>
            {o.hint && <span className="text-xs font-normal text-ink-500">{o.hint}</span>}
          </label>
        ))}
      </div>
    </div>
  );
}

export function Check({ id, label, checked, disabled, onChange }: { id: string; label: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex min-h-11 items-center gap-2 text-sm font-medium text-ink-700">
      <input type="checkbox" data-testid={`stair-${id}`} checked={checked} disabled={disabled} className="size-4" onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

export function Section({ id, legend, children }: { id: string; legend: string; children: React.ReactNode }) {
  return (
    <fieldset data-testid={`stair-section-${id}`} className="min-w-0 space-y-2 rounded-xl border border-ink-200 p-3">
      <legend className="px-1 text-sm font-semibold">{legend}</legend>
      {children}
    </fieldset>
  );
}

export interface SectionProps {
  /** Draft params (raw) and their v2 view with defaults. */
  d: StairParams;
  v: NormalizedStairParams;
  request: Request;
  disabled: boolean;
  invalidField?: (key: string) => boolean;
}
