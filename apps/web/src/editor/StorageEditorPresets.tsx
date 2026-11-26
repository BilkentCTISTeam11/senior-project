/**
 * CV3-09m (09m2) — "Hazır düzenler" in the wardrobe editor's İç düzen tab: the ready layouts as small pictures in a row that scrolls
 * sideways, drawn from the bölüm itself (`StorageElevationThumb` of the module with the preset in every sütun), plus "Varsayılana dön".
 * A card is shown only when the bölüm takes that layout. With "Tümü" a card goes to every sütun of every bölüm (a bölüm that refuses is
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
}: {
  view: InteriorView;
  config: PlacedItemConfig;
  entry: TemplateCatalogEntry;
  all: boolean;
  onApply: (preset: BayPreset) => void;
  onReset: () => void;
  /** Whether the module takes this interior as a whole (the engine's own check: a door set too tall for the clear height refuses it). */
  accepts: (interior: StorageInterior) => boolean;
}) {
  const { t } = useTranslation();
  const cards = useMemo(
    () =>
      BAY_PRESETS.flatMap((p) => {
        const edit = applyPresetToAll(view.interior, p, view.ctx);
        const next = edit.ok && accepts(edit.interior) ? interiorViewOf(config, entry, edit.interior) : null;
        return next?.resolved ? [{ preset: p, view: next }] : [];
      }),
    [view, config, entry, accepts],
  );
  return (
    <section data-testid="storage-editor-presets" aria-labelledby="storage-editor-presets-title">
      <h4 id="storage-editor-presets-title" className="mb-1 text-[13px] font-semibold text-ink-950">
        {t('editor.storage.interior.presets.title')}
      </h4>
      <p className="mb-1.5 text-xs text-ink-700">{t(all ? 'editor.storage.interior.presets.hintAll' : 'editor.storage.interior.presets.hintOne')}</p>
      <ul className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1" role="list">
        {cards.map(({ preset, view: pic }) => (
          <li key={preset} className="shrink-0">
            <button
              type="button"
              data-testid={`storage-editor-preset-${preset}`}
              aria-label={`${t(`editor.storage.flow.preset.${preset}.name`)}: ${t(`editor.storage.flow.preset.${preset}.use`)}`}
              onClick={() => onApply(preset)}
              className={cn('flex min-h-11 w-[104px] flex-col items-center gap-1 rounded-2xl border-2 border-ink-200 bg-white p-2 text-center hover:bg-ink-50', PRESS)}
            >
              <span className="flex h-[76px] w-full items-center justify-center" aria-hidden>
                <StorageElevationThumb view={pic} width={config.width} height={config.height} maxW={80} maxH={72} />
              </span>
              <span className="text-xs font-semibold text-ink-950">{t(`editor.storage.flow.preset.${preset}.name`)}</span>
            </button>
          </li>
        ))}
      </ul>
      <button type="button" className={cn('mt-1 h-11 rounded-full border border-ink-200 px-3 text-[13px] font-medium', PRESS)} onClick={onReset} data-testid="storage-reset">
        {t('editor.storage.interior.reset')}
      </button>
    </section>
  );
}
