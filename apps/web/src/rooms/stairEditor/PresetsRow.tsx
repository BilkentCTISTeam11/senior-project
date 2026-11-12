import { Undo2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { STAIR_PRESETS, type StairPresetId } from '@keyif/scene-engine';
import { cn } from '../../lib/cn';
import { Drawing, type DrawingId } from './drawings';

const ART: Record<StairPresetId, DrawingId> = {
  'straight-simple': 'STRAIGHT',
  'l-landing-glass': 'L',
  'u-landing-balusters': 'U',
  'u-winders-lowwall': 'WINDERS',
  'ours-1-2': 'U',
  'ours-2-3': 'U',
  'spiral-pole': 'SPIRAL',
};

/** P3-6g G3: "Hazır örnekler" — one card per ready example (a disabled one says "soon"), and Undo for the last preset. */
export function PresetsRow({ canUndo, disabled, onApply, onUndo }: {
  canUndo: boolean;
  disabled: boolean;
  onApply: (id: StairPresetId) => void;
  onUndo: () => void;
}) {
  const { t } = useTranslation();
  return (
    <section data-testid="stair-presets" aria-labelledby="stair-presets-title" className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 id="stair-presets-title" className="text-sm font-semibold">{t('homes.stairs.editor.presets')}</h3>
        <button type="button" data-testid="stair-undo" disabled={disabled || !canUndo} onClick={onUndo}
          className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-ink-200 bg-white px-3 text-sm font-medium hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-emerald-600 disabled:text-ink-300">
          <Undo2 className="size-4" aria-hidden />{t('homes.stairs.editor.undo')}
        </button>
      </div>
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
        {STAIR_PRESETS.map((p) => (
          <li key={p.id}>
            <button type="button" data-testid={`stair-preset-${p.id}`} disabled={disabled || !p.enabled} onClick={() => onApply(p.id)}
              className={cn('flex h-full min-h-11 w-full flex-col items-center gap-1 rounded-xl border border-ink-200 bg-white p-2 text-center text-sm font-medium hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-emerald-600', (disabled || !p.enabled) && 'cursor-not-allowed opacity-60 hover:bg-white')}>
              <Drawing id={ART[p.id]} className="h-12 w-16 text-ink-600" />
              <span>{t(`homes.stairs.editor.preset.${p.id}.name`)}</span>
              <span className="text-xs font-normal text-ink-500">{p.enabled ? t(`homes.stairs.editor.preset.${p.id}.hint`) : t('homes.stairs.editor.soon')}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
