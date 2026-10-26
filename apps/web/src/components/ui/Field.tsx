import {
  forwardRef,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { cn } from '../../lib/cn';

interface BaseProps {
  label: string;
  hint?: string;
  error?: string;
}

export interface FieldProps extends BaseProps, InputHTMLAttributes<HTMLInputElement> {}

const control =
  'w-full rounded-xl border bg-white px-4 text-[15px] text-ink-950 placeholder:text-ink-300 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 disabled:bg-ink-100';

/** Figma symbol "Field": 48px outlined input with a visible label above (labels are never placeholder-only). */
export const Field = forwardRef<HTMLInputElement, FieldProps>(function Field(
  { label, hint, error, className, id, ...rest },
  ref,
) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const describedBy = error ? `${inputId}-error` : hint ? `${inputId}-hint` : undefined;
  return (
    <div className={cn('space-y-1.5', className)}>
      <label htmlFor={inputId} className="block text-sm font-medium text-ink-700">
        {label}
      </label>
      <input
        ref={ref}
        id={inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={cn('h-12', control, error ? 'border-danger-600' : 'border-ink-200')}
        {...rest}
      />
      {error ? (
        <p id={`${inputId}-error`} className="text-sm text-danger-600">
          {error}
        </p>
      ) : hint ? (
        <p id={`${inputId}-hint`} className="text-sm text-ink-500">
          {hint}
        </p>
      ) : null}
    </div>
  );
});

export interface SteppedNumberFieldProps extends BaseProps {
  value: string;
  onValueChange: (value: string) => void;
  min?: number;
  max?: number;
  /** Step applied per click / key press. */
  baseStep?: number;
  /** Step applied once the button/key has been held past `holdDelayMs`. */
  fastStep?: number;
  /** How long (ms) the control must be held before it accelerates to `fastStep`. */
  holdDelayMs?: number;
  /** How often (ms) the value repeats while the pointer is held down. */
  repeatIntervalMs?: number;
  className?: string;
  id?: string;
  placeholder?: string;
}

/**
 * Number input with custom +/- controls: a short press moves by `baseStep`,
 * holding the button or arrow key past `holdDelayMs` accelerates to `fastStep`.
 * Native spinner/step is disabled so we fully control the increment behavior.
 */
export function SteppedNumberField({
  label,
  hint,
  error,
  value,
  onValueChange,
  min,
  max,
  baseStep = 100,
  fastStep = 1000,
  holdDelayMs = 600,
  repeatIntervalMs = 120,
  className,
  id,
  placeholder,
}: SteppedNumberFieldProps) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const describedBy = error ? `${inputId}-error` : hint ? `${inputId}-hint` : undefined;

  const holdTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdInterval = useRef<ReturnType<typeof setInterval> | null>(null);
  const keyHoldStart = useRef<number | null>(null);
  // The press-and-hold timers read the newest value; it is copied after each render, not during it.
  const latestValue = useRef(value);
  useLayoutEffect(() => {
    latestValue.current = value;
  }, [value]);

  const clamp = (next: number) => {
    let result = next;
    if (min !== undefined) result = Math.max(min, result);
    if (max !== undefined) result = Math.min(max, result);
    return result;
  };

  const applyStep = (step: number) => {
    const current = Number(latestValue.current) || 0;
    const next = clamp(Math.round((current + step) * 100) / 100);
    onValueChange(String(next));
  };

  const clearHoldTimers = () => {
    if (holdTimeout.current) clearTimeout(holdTimeout.current);
    if (holdInterval.current) clearInterval(holdInterval.current);
    holdTimeout.current = null;
    holdInterval.current = null;
  };

  useEffect(() => clearHoldTimers, []);

  const startHold = (direction: 1 | -1) => {
    applyStep(direction * baseStep);
    holdTimeout.current = setTimeout(() => {
      holdInterval.current = setInterval(() => {
        applyStep(direction * fastStep);
      }, repeatIntervalMs);
    }, holdDelayMs);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const direction = event.key === 'ArrowUp' ? 1 : -1;
    if (!event.repeat) {
      keyHoldStart.current = Date.now();
      applyStep(direction * baseStep);
      return;
    }
    const elapsed = keyHoldStart.current ? Date.now() - keyHoldStart.current : 0;
    applyStep(direction * (elapsed > holdDelayMs ? fastStep : baseStep));
  };

  const handleKeyUp = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') keyHoldStart.current = null;
  };

  return (
    <div className={cn('space-y-1.5', className)}>
      <label htmlFor={inputId} className="block text-sm font-medium text-ink-700">
        {label}
      </label>
      <div className="relative">
        <input
          id={inputId}
          type="number"
          inputMode="decimal"
          placeholder={placeholder}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={cn(
            'h-12 pr-9 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none',
            control,
            error ? 'border-danger-600' : 'border-ink-200',
          )}
          value={value}
          min={min}
          max={max}
          onChange={(event) => onValueChange(event.target.value)}
          onKeyDown={handleKeyDown}
          onKeyUp={handleKeyUp}
        />
        <div className="absolute inset-y-0 right-1 flex flex-col justify-center gap-0.5 py-1">
          <button
            type="button"
            tabIndex={-1}
            aria-label="Increase"
            className="flex h-4 w-6 items-center justify-center rounded text-ink-400 hover:bg-ink-100 hover:text-ink-700"
            onPointerDown={() => startHold(1)}
            onPointerUp={clearHoldTimers}
            onPointerLeave={clearHoldTimers}
          >
            <svg viewBox="0 0 10 6" className="h-2 w-2.5" fill="none">
              <path d="M1 5L5 1L9 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button
            type="button"
            tabIndex={-1}
            aria-label="Decrease"
            className="flex h-4 w-6 items-center justify-center rounded text-ink-400 hover:bg-ink-100 hover:text-ink-700"
            onPointerDown={() => startHold(-1)}
            onPointerUp={clearHoldTimers}
            onPointerLeave={clearHoldTimers}
          >
            <svg viewBox="0 0 10 6" className="h-2 w-2.5" fill="none">
              <path d="M1 1L5 5L9 1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>
      </div>
      {error ? (
        <p id={`${inputId}-error`} className="text-sm text-danger-600">
          {error}
        </p>
      ) : hint ? (
        <p id={`${inputId}-hint`} className="text-sm text-ink-500">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export interface TextAreaProps extends BaseProps, TextareaHTMLAttributes<HTMLTextAreaElement> {}

export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea(
  { label, hint, error, className, id, ...rest },
  ref,
) {
  const autoId = useId();
  const inputId = id ?? autoId;
  return (
    <div className={cn('space-y-1.5', className)}>
      <label htmlFor={inputId} className="block text-sm font-medium text-ink-700">
        {label}
      </label>
      <textarea
        ref={ref}
        id={inputId}
        aria-invalid={error ? true : undefined}
        className={cn('min-h-24 py-3', control, error ? 'border-danger-600' : 'border-ink-200')}
        {...rest}
      />
      {error ? (
        <p className="text-sm text-danger-600">{error}</p>
      ) : hint ? (
        <p className="text-sm text-ink-500">{hint}</p>
      ) : null}
    </div>
  );
});

export interface SelectProps extends BaseProps, SelectHTMLAttributes<HTMLSelectElement> {}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { label, hint, error, className, id, children, ...rest },
  ref,
) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const describedBy = error ? `${inputId}-error` : hint ? `${inputId}-hint` : undefined;
  return (
    <div className={cn('space-y-1.5', className)}>
      <label htmlFor={inputId} className="block text-sm font-medium text-ink-700">
        {label}
      </label>
      <select
        ref={ref}
        id={inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={cn('h-12', control, error ? 'border-danger-600' : 'border-ink-200')}
        {...rest}
      >
        {children}
      </select>
      {error ? (
        <p id={`${inputId}-error`} className="text-sm text-danger-600">
          {error}
        </p>
      ) : hint ? (
        <p id={`${inputId}-hint`} className="text-sm text-ink-500">
          {hint}
        </p>
      ) : null}
    </div>
  );
});
