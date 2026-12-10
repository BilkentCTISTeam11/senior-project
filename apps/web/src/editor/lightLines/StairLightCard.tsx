import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { stairLightRuns, type LightStair } from '@keyif/scene-engine';
import { STAIR_LIGHT_MODES, type StairLight } from '@keyif/scene-schema';
import { cn } from '../../lib/cn';
import { useEditorStore } from '../editor.store';
import { PRESS } from '../KitchenControls';
import { removeLine, type LineNotice } from './lightLineActions';
import { cardClass, chipClass, dangerClass, Refusal } from './lineParts';
import { createStairLight, patchStairLight, stairLightsOf } from './stairLightActions';

/** CV3-11 §4.7: "Basamak ışığı", one row per stair the room shows; a stored light without its stair only warns and can be removed. */
export function StairLightCard() {
  const { t } = useTranslation();
  const stairs = useEditorStore((s) => s.lightStairs);
  const zones = useEditorStore((s) => s.scene?.designZones);
  const lights = stairLightsOf(zones ?? []);
  const ownOf = (stair: LightStair) => lights.find((l) => l.connectionId === stair.connectionId);
  const orphans = lights.filter((l) => !stairs.some((s) => ownOf(s) === l));
  if (!stairs.length && !orphans.length) return null;
  return (
    <div className={cardClass} data-testid="light-lines-stair">
      {/* One stair: its switch sits on the title's row, like the cove card. */}
      {stairs.length !== 1 && <p className="text-sm font-medium">{t('editor.stairLight.title')}</p>}
      {stairs.map((stair, i) => (
        <StairRow key={stair.connectionId} stair={stair} light={ownOf(stair)} name={stairs.length > 1 ? t('editor.stairLight.stair', { n: i + 1 }) : null} />
      ))}
      {orphans.map((light) => {
        const result = stairLightRuns(light, stairs);
        // A second light on a stair that is there is a duplicate, not a missing stair.
        const duplicate = stairs.some((s) => s.connectionId === light.connectionId);
        return (
          <div key={light.id} className="mt-2" data-testid="light-lines-stair-orphan">
            {!duplicate && <p className="text-xs text-ink-700">{t('editor.stairLight.missing')}</p>}
            <Refusal notice={{ code: duplicate || result.ok ? 'STAIR_LIGHT_DUPLICATE' : result.code }} />
            <button type="button" onClick={() => removeLine(light.id)} className={cn(dangerClass, 'mt-1.5', PRESS)}>
              {t('editor.lightLines.remove')}
            </button>
          </div>
        );
      })}
    </div>
  );
}

function StairRow({ stair, light, name }: { stair: LightStair; light: StairLight | undefined; name: string | null }) {
  const { t } = useTranslation();
  const [notice, setNotice] = useState<LineNotice | null>(null);
  const stored = light ? stairLightRuns(light, [stair]) : null;
  const patch = (p: Partial<Pick<StairLight, 'mode' | 'every' | 'side'>>) => setNotice(patchStairLight(light!, stair, p));
  return (
    <div className={name ? 'mt-1.5' : undefined} data-testid="light-lines-stair-row">
      <div className="flex min-w-0 items-center justify-between gap-3">
        <p className={cn('min-w-0', name ? 'text-xs text-ink-500' : 'text-sm font-medium')}>{name ?? t('editor.stairLight.title')}</p>
        <button
          type="button"
          role="switch"
          aria-checked={light !== undefined}
          aria-label={name ?? t('editor.stairLight.title')}
          onClick={() => {
            if (light) {
              removeLine(light.id);
              setNotice(null);
            } else setNotice(createStairLight(stair.connectionId));
          }}
          className={cn('min-h-11 min-w-11 shrink-0 rounded-full px-3 text-xs font-medium', light ? 'bg-amber-400 text-ink-950' : 'bg-ink-200 text-ink-600')}
        >
          {light ? t('editor.on') : t('editor.off')}
        </button>
      </div>
      {light && (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap gap-2">
            {STAIR_LIGHT_MODES.map((mode) => (
              <button key={mode} type="button" aria-pressed={light.mode === mode} onClick={() => patch({ mode })} className={chipClass(light.mode === mode)}>
                {t(`editor.stairLight.mode.${mode}`)}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            {([1, 2, 3] as const).map((every) => (
              <button key={every} type="button" aria-pressed={light.every === every} onClick={() => patch({ every })} className={chipClass(light.every === every)}>
                {every === 1 ? t('editor.stairLight.everyOne') : t('editor.stairLight.every', { n: every })}
              </button>
            ))}
          </div>
          {light.mode === 'WALL_SPOT' && (
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('editor.stairLight.side.label')}>
              <span className="text-xs text-ink-500">{t('editor.stairLight.side.label')}</span>
              {(['LEFT', 'RIGHT'] as const).map((side) => (
                <button key={side} type="button" aria-pressed={light.side === side} onClick={() => patch({ side })} className={chipClass(light.side === side)}>
                  {t(`editor.stairLight.side.${side}`)}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <Refusal notice={notice ?? (stored && !stored.ok ? { code: stored.code } : null)} />
    </div>
  );
}
