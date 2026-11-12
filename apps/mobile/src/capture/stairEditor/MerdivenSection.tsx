import type { StairEditorAction } from '@keyif/scene-engine';
import type { NormalizedStairParams } from '@keyif/scene-schema';
import { useTranslation } from 'react-i18next';
import { cardOf, Choice, entryOf, EPS, round3, SectionBox, Stepper, type StepperUnit } from './controls';

type Props = { view: NormalizedStairParams; dispatch: (a: StairEditorAction) => void };

/** Merdiven (L and U only): landing or winders, winder count, inner radius (L), flight gap (U). */
export function MerdivenSection({ view, dispatch }: Props) {
  const { t } = useTranslation();
  const L = (k: string) => t(`homes.stairs.editor.v2.${k}`);
  if (view.type === 'STRAIGHT' || view.type === 'SPIRAL' || view.type === 'HELICAL') return null;
  const winders = view.landing.kind === 'WINDERS';
  const n = (id: string, name: string, text: string, min: number, max: number, value: number, step: number, set: (v: number) => StairEditorAction, help?: string, unit: StepperUnit = 'cm') =>
    <Stepper id={id} name={name} help={help} valueText={text} canDec={value > min + EPS} canInc={value < max - EPS}
      onDec={() => dispatch(set(round3(value - step)))} onInc={() => dispatch(set(round3(value + step)))} entry={entryOf(unit, value, min, max, step, (v) => dispatch(set(v)))} />;
  const cm = (m: number) => t('homes.stairs.editor.cm', { value: Math.round(m * 100) });
  const gap = view.flightGap ?? 0;
  return <SectionBox id="stair-section-merdiven" title={L('merdiven.title')}>
    <Choice id="landing" label={L('merdiven.landing')} value={view.landing.kind}
      options={[{ value: 'LANDING', ...cardOf(t, 'LANDING') }, { value: 'WINDERS', ...cardOf(t, 'WINDERS') }]}
      onPick={(kind) => dispatch({ type: 'setLanding', kind })} />
    {winders && n('winderCount', L('merdiven.winderCount'), String(view.landing.winderCount), 2, 4, view.landing.winderCount, 1, (v) => ({ type: 'setWinderCount', value: v }), undefined, 'count')}
    {winders && view.type === 'L' && n('innerRadius', L('merdiven.innerRadius'), cm(view.landing.innerRadius), 0.1, 0.4, view.landing.innerRadius, 0.01, (v) => ({ type: 'setInnerRadius', value: v }), 'innerRadius')}
    {view.type === 'U' && n('flightGap', L('merdiven.flightGap'), cm(gap), winders ? 0.2 : 0, 0.5, gap, 0.05, (v) => ({ type: 'setFlightGap', value: v }), 'flightGap')}
  </SectionBox>;
}
