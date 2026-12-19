import { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { TriangleAlert } from 'lucide-react';
import {
  emittingCapturedLightIds,
  lightBudget,
  estimateDaylight,
  estimatedFixtureLux,
  renderLights,
  polygonArea,
  isDefaultSpot,
  LOW_LIGHT_LUX,
} from '@keyif/scene-engine';
import { isDesignZoneOfKind, type SceneDocument } from '@keyif/scene-schema';
import { cn } from '../lib/cn';
import { type EditorState, useEditorStore } from './editor.store';
import { useBakeStore } from './bake/bake.store';
import { lightingAtTime } from './lightingTime';
import { fixtureDimsOf, sessionTier } from './three/fixtureLights';

export interface LowLight {
  lux: number;
  luxNoSun: number;
  daylight: number;
  low: boolean;
}
const NO_LIGHT: LowLight = { lux: 0, luxNoSun: 0, daylight: 0, low: false };
let lowLightKey: readonly unknown[] | null = null;
let lowLightValue: LowLight = NO_LIGHT;

/**
 * CV2-16c2 §2.6 as amended by owner O4: the room's current light = lamps that are on + daylight through the windows in the active
 * preset (none at night), and whether it is below `LOW_LIGHT_LUX`. `luxNoSun` is the lamps alone (what is left after dark).
 *
 * One shared, memoised selector (review 2026-11-03): keyed on the lighting block, the items' id/product signature (positions do not
 * matter), the floor polygon, the openings and the product cache, so a drag neither recomputes nor re-renders the banner and dots.
 */
export function selectLowLight(
  state: Pick<EditorState, 'room' | 'scene' | 'products'>, time: 'day' | 'night' | null = null, solo: string | null = null,
): LowLight {
  const { room, scene, products } = state;
  if (!room || !scene) return NO_LIGHT;
  const signature = scene.items.map((item) => `${item.id}\u0000${item.productId}\u0000${JSON.stringify(item.config ?? null)}`).join('\u0001');
  const key = [
    time, solo, scene.lighting,
    signature,
    room.floorPolygon,
    room.openings,
    products,
    room.capturedObjects,
    room.ceilingHeight,
    scene.capturedEdits,
  ];
  if (lowLightKey && lowLightKey.every((value, index) => value === key[index]))
    return lowLightValue;
  const lights = renderLights({ room, scene, fixtures: fixtureDimsOf(products) });
  const artificial = estimatedFixtureLux(solo ? lights.filter((l) => l.id === solo) : lights, polygonArea(room.floorPolygon));
  const daylight = solo ? 0 : estimateDaylight(room, lightingAtTime(scene.lighting, time));
  const estimate = { artificial, daylight, lux: artificial + daylight };
  lowLightKey = key;
  lowLightValue = {
    lux: estimate.lux,
    luxNoSun: estimate.artificial,
    daylight: estimate.daylight,
    low: estimate.lux < LOW_LIGHT_LUX,
  };
  return lowLightValue;
}

export function useLowLight(): LowLight {
  const time = useBakeStore((s) => s.viewMode);
  const solo = useBakeStore((s) => s.soloId);
  return useEditorStore((s) => selectLowLight(s, time, solo));
}

/**
 * The non-blocking low-light banner of the Lighting sheet: a note, not a live region whose numbers change while lamps are dimmed.
 * Screen readers hear only its appearance (the visually hidden status line below, which changes when the warning appears or clears).
 */
export function LowLightBanner() {
  const { t } = useTranslation();
  const { lux, luxNoSun, daylight, low } = useLowLight();
  const solo = useBakeStore((s) => s.soloId);
  if (solo) return null;
  return (
    <>
      <p role="status" className="sr-only">
        {low ? t('editor.lowLightAnnounce') : ''}
      </p>
      {low && (
        <div
          role="note"
          data-testid="low-light-warning"
          className="mb-3 flex items-start gap-2 rounded-xl border border-warning-600/30 bg-warning-600/10 px-3 py-2 text-sm text-warning-600"
        >
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            {t('editor.lowLight', { lux: Math.round(lux), min: LOW_LIGHT_LUX })}
            {/* In daylight, say what is left after dark (owner O4); values before the advice. */}
            {daylight > 0 && <> {t('editor.lowLightNoSun', { lux: Math.round(luxNoSun) })}</>}{' '}
            {t('editor.lowLightAdvice')}
          </span>
        </div>
      )}
    </>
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
      className={cn('inline-block size-2 rounded-full bg-warning-600 ring-2 ring-white', className)}
    />
  );
}

/** The live number of default spots in the design (0 after "remove" or an undo of the placement). */
export const useDefaultSpotCount = () =>
  useEditorStore((s) =>
    s.scene ? s.scene.items.filter((item) => isDefaultSpot(s.scene!, item)).length : 0,
  );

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

/** The scanned lights that really emit (visible, not replaced, past the beam guard and the cap), the ones `capturedLightsOn` switches. */
export function useCapturedLightCount(): number {
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  // Memoised on the documents: a drag frame that only moves an item still changes `scene`, but nothing here runs for other store keys.
  return useMemo(
    () =>
      room && scene
        ? emittingCapturedLightIds({ room, scene, fixtures: fixtureDimsOf(products), budget: lightBudget(sessionTier()) }).length
        : 0,
    [room, scene, products],
  );
}

/** M9-1c2-c: the switch of lights emitted by scanned lamps; independent of "Varsayılan spotlar". Hidden while the design has none. */
export function CapturedLightsControls() {
  const { t } = useTranslation();
  const scene = useEditorStore((s) => s.scene);
  const setCapturedLightsOn = useEditorStore((s) => s.setCapturedLightsOn);
  const count = useCapturedLightCount();
  if (!scene || count === 0) return null;
  const on = scene.lighting.capturedLightsOn !== false;
  return (
    <div className="rounded-xl border border-ink-200 bg-white p-3" data-testid="captured-lights">
      <div className="flex min-w-0 items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{t('editor.capturedLights')}</p>
          <p className="text-xs text-ink-500">{t('editor.capturedLightsCount', { count })}</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label={t('editor.capturedLightsOnOff')}
          onClick={() => setCapturedLightsOn(!on)}
          className={cn(
            'min-h-11 min-w-11 rounded-full px-3 text-xs font-medium',
            on ? 'bg-amber-400 text-ink-950' : 'bg-ink-200 text-ink-600',
          )}
        >
          {on ? t('editor.on') : t('editor.off')}
        </button>
      </div>
    </div>
  );
}

/**
 * CV3-10-4: the built-in LED strips of the design: one per lit panel edge, one per lit recess, one per storage module with `interior.led` and a lit section.
 * CV3-11: plus one per light line and per stair light and, per recess, two for `ledSides`, one per shelf for `ledShelves` and one for a `backGlow` panel (no `backFinish`).
 * Pure, for the "Gizli LED" switch's count.
 */
export function builtInLedCount(scene: Pick<SceneDocument, 'items' | 'designZones'>): number {
  let n = 0;
  for (const zone of scene.designZones ?? []) {
    if (isDesignZoneOfKind(zone, 'LIGHT_LINE') || isDesignZoneOfKind(zone, 'STAIR_LIGHT')) n++;
    if (!isDesignZoneOfKind(zone, 'WALL_ZONE')) continue;
    if (zone.panel?.led) n += zone.panel.led === 'BOTH' ? 2 : 1;
    for (const r of zone.recesses ?? []) {
      if (r.led) n++;
      if (r.ledSides) n += 2;
      if (r.ledShelves) n += r.shelves ?? 0;
      if (r.backGlow && !r.backFinish) n++;
    }
  }
  for (const item of scene.items) {
    const interior = item.config?.interior;
    // A module whose every section is switched off on its own draws no strip.
    if (interior?.led === true && interior.bays.some((b) => b.zones.some((z) => z.kind !== 'DRAWERS' && z.led !== false))) n++;
  }
  return n;
}

/**
 * CV3-10-4 (spec §4.2): "Gizli LED", next to "Varsayılan spotlar": one switch for every built-in strip of the room (wall panels, recesses,
 * storage interiors). Off darkens the strips and drops the wash everywhere; the strips stay priced. Shown while the design has a strip, or
 * while the switch is off (so it can be switched back on).
 */
export function BuiltInLedControls({ className }: { className?: string }) {
  const { t } = useTranslation();
  const scene = useEditorStore((s) => s.scene);
  const setBuiltInLedOn = useEditorStore((s) => s.setBuiltInLedOn);
  const count = useMemo(() => (scene ? builtInLedCount(scene) : 0), [scene]);
  if (!scene) return null;
  const on = scene.lighting.builtInLedOn !== false;
  if (count === 0 && on) return null;
  return (
    <div className={cn('rounded-xl border border-ink-200 bg-white p-3', className)} data-testid="built-in-led">
      <div className="flex min-w-0 items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{t('editor.builtInLed')}</p>
          <p className="text-xs text-ink-500">
            {t('editor.builtInLedCount', { count })} · {t('editor.builtInLedNote')}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label={t('editor.builtInLedOnOff')}
          onClick={() => setBuiltInLedOn(!on)}
          className={cn('min-h-11 min-w-11 shrink-0 rounded-full px-3 text-xs font-medium', on ? 'bg-amber-400 text-ink-950' : 'bg-ink-200 text-ink-600')}
        >
          {on ? t('editor.on') : t('editor.off')}
        </button>
      </div>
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
        className="inline-flex min-h-11 items-center px-2 font-semibold underline"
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
