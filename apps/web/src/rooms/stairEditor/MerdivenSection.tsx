import { useTranslation } from 'react-i18next';
import { adj, cardOf, cm, entryOf, Radios, Section, Stepper, type SectionProps } from './controls';

/** L / U only: landing or winders at the turn, winder count, core radius (L), gap between flights (U). */
export function MerdivenSection({ d, v, request, disabled }: SectionProps) {
  const { t } = useTranslation();
  if (d.type === 'STRAIGHT' || d.type === 'SPIRAL' || d.type === 'HELICAL') return null;
  const e = (k: string) => t(`homes.stairs.editor.${k}`);
  const winders = v.landing.kind === 'WINDERS';
  const gap = d.flightGap ?? 0;
  return (
    <Section id="merdiven" legend={e('merdiven')}>
      <Radios name="landing" label={e('landingKind')} value={v.landing.kind} disabled={disabled}
        options={[{ value: 'LANDING', ...cardOf(t, 'LANDING') }, { value: 'WINDERS', ...cardOf(t, 'WINDERS') }]}
        onChange={(kind) => request({ type: 'setLanding', kind })} />
      {winders && (
        <>
          <Stepper id="winderCount" label={e('winderCount')} value={v.landing.winderCount} display={String(v.landing.winderCount)} disabled={disabled} min={2} max={4}
            onDec={() => request({ type: 'setWinderCount', value: v.landing.winderCount - 1 })} onInc={() => request({ type: 'setWinderCount', value: v.landing.winderCount + 1 })}
            entry={entryOf('count', 2, 4, 1, (value) => request({ type: 'setWinderCount', value }))} />
          {d.type === 'L' && (
            <Stepper id="innerRadius" label={e('innerRadius')} value={v.landing.innerRadius} display={t('homes.stairs.editor.cm', { value: cm(v.landing.innerRadius) })} disabled={disabled} min={0.1} max={0.4} help="innerRadius"
              onDec={() => request({ type: 'setInnerRadius', value: adj(v.landing.innerRadius, 0.01, -1) })} onInc={() => request({ type: 'setInnerRadius', value: adj(v.landing.innerRadius, 0.01, 1) })}
              entry={entryOf('cm', 0.1, 0.4, 0.01, (value) => request({ type: 'setInnerRadius', value }))} />
          )}
        </>
      )}
      {d.type === 'U' && (
        <Stepper id="flightGap" label={e('flightGap')} value={gap} display={t('homes.stairs.editor.cm', { value: cm(gap) })} disabled={disabled} min={winders ? 0.2 : 0} max={0.5} help="flightGap"
          onDec={() => request({ type: 'setFlightGap', value: adj(gap, 0.05, -1) })} onInc={() => request({ type: 'setFlightGap', value: adj(gap, 0.05, 1) })}
          entry={entryOf('cm', winders ? 0.2 : 0, 0.5, 0.05, (value) => request({ type: 'setFlightGap', value }))} />
      )}
    </Section>
  );
}
