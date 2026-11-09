import { Minus, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { StairEditorAction } from '@keyif/scene-engine';
import type { NormalizedStairParams, StairParams } from '@keyif/scene-schema';
import { cn } from '../../lib/cn';

export const cm = (m: number) => Math.round(m * 100);
export const round2 = (v: number) => Math.round(v * 100) / 100;
export const adj = (v: number, step: number, dir: 1 | -1) => round2(v + dir * step);

export type Request = (action: StairEditorAction) => void;

/** A labelled ± stepper (P3-6c): no keyboard entry, so a value never passes through an invalid state. */
export function Stepper({ id, label, value, display, onDec, onInc, invalid, disabled, min, max }: {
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
}) {
  const { t } = useTranslation();
  const btn = 'inline-flex size-11 items-center justify-center rounded-lg border border-ink-200 bg-white hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-emerald-600 disabled:text-ink-300';
  return (
    <div role="group" aria-label={label} data-testid={`stair-stepper-${id}`} data-value={value} className="flex items-center justify-between gap-2">
      <span className="text-sm text-ink-700">{label}</span>
      <span className="flex items-center gap-2">
        <button type="button" className={btn} disabled={disabled || (min !== undefined && value <= min + 1e-9)} aria-label={t('homes.stairs.editor.decrease', { label })} onClick={onDec}><Minus className="size-4" aria-hidden /></button>
        <output role="spinbutton" aria-valuenow={value} aria-valuetext={display} aria-valuemin={min} aria-valuemax={max} aria-readonly="true" aria-live="off" className={cn('min-w-16 text-center text-sm font-medium tabular-nums', invalid && 'text-danger-700')} aria-invalid={invalid || undefined}>{display}</output>
        <button type="button" className={btn} disabled={disabled || (max !== undefined && value >= max - 1e-9)} aria-label={t('homes.stairs.editor.increase', { label })} onClick={onInc}><Plus className="size-4" aria-hidden /></button>
      </span>
    </div>
  );
}

/** A segmented radio group; each input has data-testid `stair-<name>-<value>`. */
export function Radios<T extends string>({ name, label, value, options, disabled, onChange }: {
  name: string;
  label: string;
  value: T;
  options: readonly { value: T; label: string; disabled?: boolean; describedBy?: string }[];
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="space-y-1">
      <span className="text-sm text-ink-700">{label}</span>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <label key={o.value} className={cn('flex min-h-11 flex-1 cursor-pointer items-center justify-center rounded-xl border px-3 text-sm font-medium has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-emerald-600', value === o.value ? 'border-emerald-600 bg-emerald-50' : 'border-ink-200 bg-white', (disabled || o.disabled) && 'cursor-not-allowed opacity-60')}>
            <input type="radio" name={`stair-${name}`} data-testid={`stair-${name}-${o.value}`} value={o.value} aria-describedby={o.describedBy} checked={value === o.value} disabled={disabled || o.disabled} className="sr-only" onChange={() => onChange(o.value)} />
            {o.label}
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
