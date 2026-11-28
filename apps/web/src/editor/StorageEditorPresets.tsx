/**
 * CV3-09m (09m2) — "Hazır düzenler" in the wardrobe editor's İç düzen tab: the ready layouts as small pictures in a row that scrolls
 * sideways, drawn from the bölüm itself (`StorageElevationThumb` of the module with the preset in every sütun), plus "Varsayılana dön".
 * A card is shown when the bölüm takes that layout; one that needs a top cupboard (a long hang at "Tavana kadar") is shown disabled with "Üst dolap gerekir"
 * and a button that adds the smallest top cupboard that makes it fit and applies the layout, in one undo step. A layout no top cupboard helps is not shown. With "Tümü" a card goes to every sütun of every bölüm (a bölüm that refuses is
 * skipped and counted); with one bölüm, to every sütun of it (a single sütun has "Bu sütuna hazır düzen" under the toolbar's "Daha fazla").
 */
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { TemplateCatalogEntry } from '@keyif/scene-engine';
import type { PlacedItemConfig, StorageInterior } from '@keyif/scene-schema';
import { cn } from '../lib/cn';
import { PRESS } from './KitchenControls';
import { StorageElevationThumb } from './StorageElevationThumb';
import { applyPresetToAll, BAY_PRESETS, interiorViewOf, type BayPreset, type InteriorView } from './storageInterior';

export function StorageEditorPresets({
  view,
  config,
  entry,
  all,
  onApply,
  onReset,
  accepts,
  withTopBox,
  onApplyWithBox,
  part = 'all',
}: {
  view: InteriorView;
  config: PlacedItemConfig;
  entry: TemplateCatalogEntry;
  all: boolean;
  onApply: (preset: BayPreset) => void;
  onReset: () => void;
  /** Whether the module takes this interior as a whole (the engine's own check: a door set too tall for the clear height refuses it). */
  accepts: (interior: StorageInterior) => boolean;
  /** The bölüm's config with the preset and the smallest top cupboard that makes it fit, or null (no top cupboard helps). */
  withTopBox: (preset: BayPreset) => PlacedItemConfig | null;
  onApplyWithBox: (preset: BayPreset) => void;
  /**
   * `all`: the cards and "Varsayılana dön" (desktop, a phone with a zone selected). Phone, Tümü: the cards go into the editor's pinned block right under the
   * picture as a compact sideways row (`cards`), "Varsayılana dön" stays in the scrolling part (`reset`).
   */
  part?: 'all' | 'cards' | 'reset';
}) {
  const { t } = useTranslation();
  const cards = useMemo(
    () =>
      BAY_PRESETS.flatMap((p) => {
        const edit = applyPresetToAll(view.interior, p, view.ctx);
        const next = edit.ok && accepts(edit.interior) ? interiorViewOf(config, entry, edit.interior) : null;
        if (next?.resolved) return [{ preset: p, view: next, config, needsBox: false }];
        const boxed = withTopBox(p);
        const boxedView = boxed && boxed.options.topBox !== config.options.topBox ? interiorViewOf(boxed, entry) : null;
        return boxedView?.resolved && boxed ? [{ preset: p, view: boxedView, config: boxed, needsBox: true }] : [];
      }),
    [view, config, entry, accepts, withTopBox],
  );
  const compact = part === 'cards';
  const resetButton = (
    <button type="button" className={cn('mt-1 h-11 rounded-full border border-ink-200 px-3 text-[13px] font-medium', PRESS)} onClick={onReset} data-testid="storage-reset">
      {t('editor.storage.interior.reset')}
    </button>
  );
  if (part === 'reset') return resetButton;
  return (
    <section id="storage-editor-presets" data-testid="storage-editor-presets" aria-labelledby="storage-editor-presets-title">
      <h4 id="storage-editor-presets-title" className={cn('text-[13px] font-semibold text-ink-950', compact ? 'mb-0.5' : 'mb-1')}>
        {t('editor.storage.interior.presets.title')}
      </h4>
      <p className="mb-1.5 text-xs text-ink-700 max-md:sr-only">{t(all ? 'editor.storage.interior.presets.hintAll' : 'editor.storage.interior.presets.hintOne')}</p>
      <ul className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1" role="list" data-testid="storage-editor-presets-row">
        {cards.map(({ preset, view: pic, config: shownConfig, needsBox }) => {
          const name = t(`editor.storage.flow.preset.${preset}.name`);
          // Compact (the pinned phone row): there is no room for a button under a card, so a card that needs a top cupboard is itself the
          // "Üst dolap ekle" button (its caption says so; one undo step, as the button of the roomy layout).
          const cardIsAdd = compact && needsBox;
          const label = cardIsAdd
            ? `${name}: ${t('editor.storage.interior.presets.addBoxLong')}`
            : `${name}: ${t(`editor.storage.flow.preset.${preset}.use`)}${needsBox ? `. ${t('editor.storage.interior.presets.needsBox')}` : ''}`;
          return (
            <li key={preset} className="shrink-0">
              <button
                type="button"
                data-testid={`storage-editor-preset-${preset}`}
                aria-label={label}
                aria-disabled={(needsBox && !cardIsAdd) || undefined}
                onClick={needsBox ? (cardIsAdd ? () => onApplyWithBox(preset) : undefined) : () => onApply(preset)}
                className={cn(
                  'flex min-h-11 flex-col items-center rounded-2xl border-2 bg-white text-center',
                  cardIsAdd ? 'border-emerald-500' : 'border-ink-200',
                  compact ? 'w-[84px] gap-0.5 p-1.5' : 'w-[104px] gap-1 p-2',
                  needsBox && !cardIsAdd ? 'cursor-not-allowed opacity-60' : cn('hover:bg-ink-50', PRESS),
                )}
              >
                <span className={cn('flex w-full items-center justify-center', compact ? 'h-[48px]' : 'h-[76px]')} aria-hidden>
                  <StorageElevationThumb view={pic} width={shownConfig.width} height={shownConfig.height} maxW={compact ? 56 : 80} maxH={compact ? 46 : 72} />
                </span>
                <span className="text-xs font-semibold text-ink-950">{name}</span>
                {needsBox && (
                  <span className={cn('text-[11px] leading-tight', cardIsAdd ? 'font-semibold text-emerald-700' : 'text-ink-700')} data-testid={`storage-editor-preset-needs-${preset}`}>
                    {t(cardIsAdd ? 'editor.storage.interior.presets.addBox' : 'editor.storage.interior.presets.needsBox')}
                  </span>
                )}
              </button>
              {needsBox && !cardIsAdd && (
                <button
                  type="button"
                  data-testid={`storage-editor-preset-addbox-${preset}`}
                  aria-label={`${name}: ${t('editor.storage.interior.presets.addBoxLong')}`}
                  onClick={() => onApplyWithBox(preset)}
                  className={cn('mt-1 h-11 w-[104px] rounded-full border border-emerald-500 bg-emerald-50 px-2 text-xs font-semibold text-emerald-700', PRESS)}
                >
                  {t('editor.storage.interior.presets.addBox')}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {!compact && resetButton}
    </section>
  );
}
