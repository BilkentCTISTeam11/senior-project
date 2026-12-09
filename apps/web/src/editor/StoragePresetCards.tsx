/**
 * CV3-09m (09m1) — picture cards in a radio group: one Tab stop (the checked card), the arrow keys move and choose, a card's name is
 * its title plus its one-line use. `CardRadios` is the shared shell (the wardrobe type cards use it too); `StoragePresetCards` draws the
 * interior presets as real mini elevations of the module the plan built (`StorageElevationThumb`).
 */
import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../lib/cn';
import { PRESS } from './KitchenControls';
import type { CreationPreset, StorageFamily } from './storage';
import { StorageElevationThumb } from './StorageElevationThumb';
import type { InteriorView } from './storageInterior';

const ARROWS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

export interface CardOption<T extends string> {
  value: T;
  title: string;
  hint?: string;
  picture: ReactNode;
  /** A reason the card cannot be chosen (shown instead of the hint). */
  disabled?: string | null;
}

export function CardRadios<T extends string>({
  label,
  value,
  options,
  onChange,
  testId,
  cardTestId,
  compact = false,
}: {
  label: string;
  value: T | null;
  options: CardOption<T>[];
  onChange: (value: T) => void;
  testId: string;
  cardTestId: (value: T) => string;
  /** Phone: a few cards in one row with a shorter picture, so the controls below stay above the sticky footer (step 2's three types). */
  compact?: boolean;
}) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const checked = options.findIndex((o) => o.value === value && !o.disabled);
  const stop = checked >= 0 ? checked : options.findIndex((o) => !o.disabled);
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
    <div role="radiogroup" aria-label={label} data-testid={testId} className={cn('grid grid-cols-2 gap-2 max-[359px]:grid-cols-1', compact && 'max-md:grid-cols-3 max-[359px]:grid-cols-1')}>
      {options.map((o, index) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            ref={(el) => {
              buttons.current[index] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={!!o.disabled}
            tabIndex={index === stop ? 0 : -1}
            data-testid={cardTestId(o.value)}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => onKey(e, index)}
            className={cn(
              'flex min-h-11 flex-col items-center gap-1.5 rounded-2xl border-2 p-2 text-center transition-colors disabled:cursor-not-allowed disabled:opacity-50',
              on ? 'border-emerald-500 bg-emerald-50' : 'border-ink-200 bg-white hover:bg-ink-50',
              PRESS,
            )}
          >
            <span className={cn('flex h-[120px] w-full items-center justify-center', compact && 'max-md:h-[84px] max-md:[&_svg]:h-[84px] max-md:[&_svg]:w-auto')} aria-hidden>
              {o.picture}
            </span>
            <span className="text-[13px] font-semibold text-ink-950">{o.title}</span>
            {(o.disabled || o.hint) && <span className="text-xs text-ink-700">{o.disabled ?? o.hint}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** What a preset card draws: the module the plan built, with the preset in every bay (null: it does not resolve there). */
export interface PresetPicture {
  view: InteriorView | null;
  width: number;
  height: number;
}

export function StoragePresetCards({
  family,
  value,
  presets,
  pictures,
  onChange,
}: {
  family: StorageFamily;
  value: CreationPreset;
  presets: readonly CreationPreset[];
  pictures: Readonly<Record<string, PresetPicture | undefined>>;
  onChange: (preset: CreationPreset) => void;
}) {
  const { t } = useTranslation();
  const keyOf = (p: CreationPreset) => (p === 'standard' ? `standard.${family === 'wardrobe' ? 'wardrobe' : 'other'}` : p);
  return (
    <CardRadios<CreationPreset>
      label={t('editor.storage.flow.presetsLabel')}
      value={presets.includes(value) ? value : 'standard'}
      onChange={onChange}
      testId="storage-presets"
      cardTestId={(p) => `storage-preset-${p}`}
      options={presets.map((p) => {
        const pic = pictures[p];
        return {
          value: p,
          title: t(`editor.storage.flow.preset.${keyOf(p)}.name`),
          hint: t(`editor.storage.flow.preset.${keyOf(p)}.use`),
          picture: pic?.view ? <StorageElevationThumb view={pic.view} width={pic.width} height={pic.height} maxW={96} maxH={116} /> : null,
        };
      })}
    />
  );
}
