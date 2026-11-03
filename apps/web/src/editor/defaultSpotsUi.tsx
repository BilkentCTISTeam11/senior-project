import { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { TriangleAlert } from 'lucide-react';
import { estimateRoomIlluminance, isDefaultSpot, LOW_LIGHT_LUX } from '@keyif/scene-engine';
import { cn } from '../lib/cn';
import { useEditorStore } from './editor.store';
import { fixtureDimsOf } from './three/fixtureLights';

/**
 * CV2-16c2 §2.6 as amended by owner O4: the room's current light = lamps that are on + daylight through the windows in the active
 * preset (none at night), and whether it is below `LOW_LIGHT_LUX`. `luxNoSun` is the lamps alone (what is left after dark).
 */
export function useLowLight(): { lux: number; luxNoSun: number; daylight: number; low: boolean } {
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  return useMemo(() => {
    if (!room || !scene) return { lux: 0, luxNoSun: 0, daylight: 0, low: false };
    const estimate = estimateRoomIlluminance(room, scene, fixtureDimsOf(products));
    return {
      lux: estimate.lux,
      luxNoSun: estimate.artificial,
      daylight: estimate.daylight,
      low: estimate.lux < LOW_LIGHT_LUX,
    };
  }, [room, scene, products]);
}

/** The non-blocking low-light banner of the Lighting sheet. */
export function LowLightBanner() {
  const { t } = useTranslation();
  const { lux, luxNoSun, daylight, low } = useLowLight();
  if (!low) return null;
  return (
    <div
      role="status"
      data-testid="low-light-warning"
      className="mb-3 flex items-start gap-2 rounded-xl border border-warning-600/30 bg-warning-600/10 px-3 py-2 text-sm text-warning-600"
    >
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>
        {t('editor.lowLight', { lux: Math.round(lux), min: LOW_LIGHT_LUX })}
        {/* In daylight, say what is left after dark (owner O4). */}
        {daylight > 0 && <> {t('editor.lowLightNoSun', { lux: Math.round(luxNoSun) })}</>}
      </span>
    </div>
  );
}

/** The dot on the Lighting tool (and on the tools menu that holds it) while the warning applies. */
export function LowLightDot({ className }: { className?: string }) {
  const { low } = useLowLight();
  if (!low) return null;
  return (
    <span
      aria-hidden
      data-testid="low-light-dot"
      className={cn('inline-block size-2 rounded-full bg-amber-500 ring-2 ring-white', className)}
    />
  );
}

/** The "Varsayılan spotlar" switch and the "remove default spots" shortcut, shown while a default spot exists (§2.4). */
export function DefaultSpotsControls() {
  const { t } = useTranslation();
  const scene = useEditorStore((s) => s.scene);
  const setDefaultSpotsOn = useEditorStore((s) => s.setDefaultSpotsOn);
  const removeDefaultSpots = useEditorStore((s) => s.removeDefaultSpots);
  const count = scene ? scene.items.filter((item) => isDefaultSpot(scene, item)).length : 0;
  if (!scene || count === 0) return null;
  const on = scene.lighting.defaultSpotsOn !== false;
  return (
    <div className="rounded-xl border border-ink-200 bg-white p-3" data-testid="default-spots">
      <div className="flex min-w-0 items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{t('editor.defaultSpots')}</p>
          <p className="text-xs text-ink-500">{t('editor.defaultSpotsCount', { count })}</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label={t('editor.defaultSpotsOnOff')}
          onClick={() => setDefaultSpotsOn(!on)}
          className={cn(
            'min-h-11 min-w-11 rounded-full px-3 text-xs font-medium',
            on ? 'bg-amber-400 text-ink-950' : 'bg-ink-200 text-ink-600',
          )}
        >
          {on ? t('editor.on') : t('editor.off')}
        </button>
      </div>
      <button
        type="button"
        onClick={removeDefaultSpots}
        className="mt-2 min-h-11 text-sm font-medium text-ink-700 underline underline-offset-2 hover:text-ink-950"
      >
        {t('editor.defaultSpotsRemove')}
      </button>
    </div>
  );
}

const SPOTS_NOTICE_MS = 10_000;

/** The one-time notice after the default spots were placed: "{{n}} tavan spotu eklendi · Kaldır" (§2.4). */
export function DefaultSpotsNotice({ count, onDismiss }: { count: number; onDismiss: () => void }) {
  const { t } = useTranslation();
  const removeDefaultSpots = useEditorStore((s) => s.removeDefaultSpots);
  useEffect(() => {
    if (count <= 0) return;
    const timer = window.setTimeout(onDismiss, SPOTS_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [count, onDismiss]);
  if (count <= 0) return null;
  return (
    <span data-testid="default-spots-notice">
      {t('editor.defaultSpotsAdded', { count })} ·{' '}
      <button
        type="button"
        className="font-semibold underline"
        onClick={() => {
          removeDefaultSpots();
          onDismiss();
        }}
      >
        {t('editor.defaultSpotsUndo')}
      </button>
    </span>
  );
}
