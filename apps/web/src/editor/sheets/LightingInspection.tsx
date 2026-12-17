import { useEffect, useState } from 'react';
import { WorkplaneMap, type WorkplaneInput } from './WorkplaneMap';
import { useTranslation } from 'react-i18next';
import { useEditorStore } from '../editor.store';
import { useBakeStore } from '../bake/bake.store';
import { lightingModeFor } from '../three/lampGlowGate';
import { useLowLight } from '../defaultSpotsUi';

const option = 'min-h-11 rounded-lg px-2 text-xs font-medium text-ink-700 hover:bg-white focus-visible:outline-emerald-600 aria-pressed:bg-white aria-pressed:text-emerald-800 aria-pressed:shadow-sm';

/** Session-only inspection. No design commands, undo entries or autosaves. */
export function LightingInspection({ polygon, inventory }: WorkplaneInput) {
  const [showPlane, setShowPlane] = useState(false);
  const solo = useBakeStore((s) => s.soloId);
  const { t } = useTranslation();
  const camera = useEditorStore((s) => s.cameraMode);
  const mode = useBakeStore((s) => lightingModeFor(s, camera));
  const view = useBakeStore((s) => s.lightingView);
  const time = useBakeStore((s) => s.viewMode);
  const setView = useBakeStore((s) => s.setLightingView);
  const setTime = useBakeStore((s) => s.setViewMode);
  const { lux, luxNoSun, daylight } = useLowLight();
  useEffect(() => () => useBakeStore.getState().setSolo(null), []);
  const status = {
    live: 'editor.lightLiveHint', placement: 'editor.lightPlacementHint',
    baked: 'editor.lightBakedHint', detaching: 'editor.lightWaitingHint',
  } as const;
  return (
    <section className="mb-3 rounded-xl border border-ink-200 bg-ink-50 p-3" data-testid="lighting-inspection">
      <h3 className="text-sm font-semibold">{t('editor.lightingView')}</h3>
      <div className="mt-2 grid grid-cols-3 gap-1 rounded-xl bg-ink-100 p-1" role="group" aria-label={t('editor.lightingView')}>
        {([['automatic', 'editor.lightAutomatic'], ['live', 'editor.lightLive'], ['placement', 'editor.lightPlacement']] as const).map(([key, label]) => (
          <button type="button" className={option} key={key} aria-pressed={view === key} onClick={() => setView(key)}>{t(label)}</button>
        ))}
      </div>
      <p className="mt-2 text-xs text-ink-600" role="status" data-light-mode={mode}>{t(status[mode])}</p>
      <p className="mt-3 text-xs font-semibold text-ink-800">{t('editor.lightViewTime')}</p>
      <div className="mt-1 grid grid-cols-3 gap-1 rounded-xl bg-ink-100 p-1" role="group" aria-label={t('editor.lightViewTime')}>
        {([[null, 'editor.lightFollowScene'], ['day', 'editor.exteriorModeSun'], ['night', 'editor.exteriorModeMoon']] as const).map(([key, label]) => (
          <button type="button" className={option} key={label} aria-pressed={time === key} onClick={() => setTime(key)}>{t(label)}</button>
        ))}
      </div>
      <p className="mt-2 text-xs text-ink-600">{t('editor.lightLocalOnly')}</p>
      <div className="mt-3 border-t border-ink-200 pt-3 text-xs text-ink-600">
        <p className="text-sm font-semibold tabular-nums text-ink-900">{t('editor.lightSummary', { lux: Math.round(lux) })}</p>
        <p className="mt-1 tabular-nums">{t('editor.lightBreakdown', { lamp: Math.round(luxNoSun), day: Math.round(daylight) })}</p>
        <p className="mt-1">{t('editor.lightEstimateScope')}</p>
      </div>
      <button type="button" aria-expanded={showPlane} data-testid="workplane-toggle"
        className="mt-2 flex min-h-11 w-full items-center justify-between gap-2 text-left text-xs font-semibold text-emerald-800"
        onClick={() => setShowPlane((open) => !open)}>
        {t('editor.lightPlane')} <span aria-hidden="true">{showPlane ? '−' : '+'}</span>
      </button>
      {showPlane && <WorkplaneMap polygon={polygon} inventory={inventory} solo={solo} />}
    </section>
  );
}
