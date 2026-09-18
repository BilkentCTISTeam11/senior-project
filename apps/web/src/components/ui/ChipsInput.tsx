import { X } from 'lucide-react';
import { type KeyboardEvent, useId, useState } from 'react';
import { cn } from '../../lib/cn';

interface ChipsInputProps {
  label: string;
  hint: string;
  placeholder: string;
  removeLabel: (value: string) => string;
  values: string[];
  onChange: (values: string[]) => void;
  max?: number;
  error?: string;
}

export function ChipsInput({
  label,
  hint,
  placeholder,
  removeLabel,
  values,
  onChange,
  max = 12,
  error,
}: ChipsInputProps) {
  const id = useId();
  const [draft, setDraft] = useState('');

  const add = () => {
    const value = draft.trim();
    if (!value || values.includes(value) || values.length >= max) return;
    onChange([...values, value]);
    setDraft('');
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      add();
    }
    if (event.key === 'Backspace' && !draft && values.length) onChange(values.slice(0, -1));
  };

  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium text-ink-700">
        {label}
      </label>
      <div
        className={cn(
          'flex min-h-12 flex-wrap items-center gap-2 rounded-xl border bg-white px-3 py-2 focus-within:ring-2 focus-within:ring-accent-500/40',
          error ? 'border-danger-600' : 'border-ink-300',
        )}
      >
        {values.map((value) => (
          <span
            key={value}
            className="inline-flex items-center gap-1 rounded-full bg-ink-100 py-1 pl-2.5 pr-1 text-sm text-ink-700"
          >
            {value}
            <button
              type="button"
              aria-label={removeLabel(value)}
              onClick={() => onChange(values.filter((item) => item !== value))}
              className="flex size-6 items-center justify-center rounded-full hover:bg-ink-200"
            >
              <X className="size-3.5" aria-hidden />
            </button>
          </span>
        ))}
        <input
          id={id}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          onBlur={add}
          disabled={values.length >= max}
          placeholder={placeholder}
          className="h-7 min-w-32 flex-1 bg-transparent text-[15px] outline-none placeholder:text-ink-300 disabled:cursor-not-allowed"
        />
      </div>
      <p className={cn('text-sm', error ? 'text-danger-600' : 'text-ink-500')}>{error ?? hint}</p>
    </div>
  );
}
