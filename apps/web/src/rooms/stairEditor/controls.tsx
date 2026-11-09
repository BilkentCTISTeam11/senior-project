import { CircleHelp, Minus, Plus } from 'lucide-react';
import { useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { StairEditorAction } from '@keyif/scene-engine';
import type { NormalizedStairParams, StairParams } from '@keyif/scene-schema';
import { cn } from '../../lib/cn';
import { Drawing, type DrawingId } from './drawings';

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

/** A labelled ± stepper (P3-6c): no keyboard entry, so a value never passes through an invalid state. `help` is a key under `homes.stairs.editor.help`. */
export function Stepper({ id, label, value, display, onDec, onInc, invalid, disabled, min, max, help }: {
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
}) {
  const { t } = useTranslation();
  const h = useHelp();
  const btn = 'inline-flex size-11 items-center justify-center rounded-lg border border-ink-200 bg-white hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-emerald-600 disabled:text-ink-300';
  return (
    <div onKeyDown={h.onKeyDown}>
      <div className="flex items-center gap-1">
        <div role="group" aria-label={label} data-testid={`stair-stepper-${id}`} data-value={value} className="flex flex-1 items-center justify-between gap-2">
          <span className="text-sm text-ink-700">{label}</span>
          <span className="flex items-center gap-2">
            <button type="button" className={btn} disabled={disabled || (min !== undefined && value <= min + 1e-9)} aria-label={t('homes.stairs.editor.decrease', { label })} onClick={onDec}><Minus className="size-4" aria-hidden /></button>
            <output role="spinbutton" aria-valuenow={value} aria-valuetext={display} aria-valuemin={min} aria-valuemax={max} aria-readonly="true" aria-live="off" className={cn('min-w-16 text-center text-sm font-medium tabular-nums', invalid && 'text-danger-700')} aria-invalid={invalid || undefined}>{display}</output>
            <button type="button" className={btn} disabled={disabled || (max !== undefined && value >= max - 1e-9)} aria-label={t('homes.stairs.editor.increase', { label })} onClick={onInc}><Plus className="size-4" aria-hidden /></button>
          </span>
        </div>
        {help && (
          <button type="button" data-testid={`stair-help-${id}`} aria-label={t('homes.stairs.editor.helpLabel', { label })} aria-expanded={h.open} aria-controls={h.open ? h.popId : undefined}
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-ink-500 hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-emerald-600" onClick={() => h.setOpen((v) => !v)}>
            <CircleHelp className="size-4" aria-hidden />
          </button>
        )}
      </div>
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
