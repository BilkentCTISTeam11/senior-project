import type { StairEditorAction } from '@keyif/scene-engine';
import type { NormalizedStairParams } from '@keyif/scene-schema';
import { Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors } from '../../theme';
import { MAX_FONT_SCALE } from '../../ui/fontScale';
import { cardOf, Choice, entryOf, EPS, round3, SectionBox, Stepper, SwitchRow } from './controls';
import { WellOptionPicture, type WellOptionMode } from './StairDiagrams';

const pic = (mode: WellOptionMode) => (color: string) => <WellOptionPicture mode={mode} color={color} />;

type Props = { view: NormalizedStairParams; dispatch: (a: StairEditorAction) => void };

/** Göz (U only): the well between the flights is open, a column or filled in. */
export function GozSection({ view, dispatch }: Props) {
  const { t } = useTranslation();
  const L = (k: string) => t(`homes.stairs.editor.v2.${k}`);
  if (view.type !== 'U') return null;
  const gap = view.flightGap ?? 0;
  const w = view.well;
  const cm = (m: number) => t('homes.stairs.editor.cm', { value: Math.round(m * 100) });
  const n = (id: string, name: string, text: string, min: number, max: number, value: number, step: number, set: (v: number) => StairEditorAction) =>
    <Stepper id={id} name={name} valueText={text} canDec={value > min + EPS} canInc={value < max - EPS}
      onDec={() => dispatch(set(round3(value - step)))} onInc={() => dispatch(set(round3(value + step)))} entry={entryOf('cm', value, min, max, step, (v) => dispatch(set(v)))} />;
  const colHi = Math.min(0.4, round3(gap - 0.001));
  const infill = w.infill;
  /** One card choice: the well mode with the infill kind folded in (as on the web). */
  const wellChoice: 'OPEN' | 'COLUMN' | 'LOW_WALL' | 'FULL' = w.mode === 'INFILL' ? (infill?.kind ?? 'LOW_WALL') : w.mode;
  const columnTooTight = gap - 0.001 < 0.1 - 1e-9 && w.mode !== 'COLUMN';
  return <SectionBox id="stair-section-goz" title={L('goz.title')}>
    {gap <= 0 && <Text testID="stair-well-needs-gap" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{L('goz.needsGap')}</Text>}
    <Choice id="well-mode" label={L('goz.mode')} value={wellChoice} disabled={gap <= 0}
      options={[
        { value: 'OPEN', ...cardOf(t, 'OPEN'), art: undefined, picture: pic('OPEN') },
        { value: 'COLUMN', ...cardOf(t, 'COLUMN'), art: undefined, picture: pic('COLUMN'), disabled: columnTooTight, hint: columnTooTight ? L('goz.columnNeedsGap') : cardOf(t, 'COLUMN').hint },
        { value: 'LOW_WALL', ...cardOf(t, 'LOW_WALL'), art: undefined, picture: pic('LOW_WALL') },
        { value: 'FULL', ...cardOf(t, 'FULL'), art: undefined, picture: pic('FULL') },
      ]}
      onPick={(choice) => {
        if (choice === 'OPEN' || choice === 'COLUMN') { dispatch({ type: 'setWellMode', mode: choice }); return; }
        if (w.mode !== 'INFILL') dispatch({ type: 'setWellMode', mode: 'INFILL' });
        dispatch({ type: 'setInfill', kind: choice });
      }} />
    {w.mode === 'COLUMN' && w.column && <>
      <Choice id="column-shape" label={L('goz.shape')} value={w.column.shape}
        options={[{ value: 'SQUARE', label: L('goz.square') }, { value: 'ROUND', label: L('goz.round') }]}
        onPick={(shape) => dispatch({ type: 'setColumn', shape })} />
      {n('column-size', L('goz.size'), cm(w.column.size), 0.1, colHi, w.column.size, 0.01, (v) => ({ type: 'setColumn', size: v }))}
    </>}
    {w.mode === 'INFILL' && infill && <>
      {infill.kind === 'LOW_WALL' && n('infill-height', L('goz.height'), cm(infill.height ?? 0.9), 0.3, 1.2, infill.height ?? 0.9, 0.05, (v) => ({ type: 'setInfill', height: v }))}
      {infill.kind === 'LOW_WALL' && <SwitchRow id="infill-handrail" label={L('goz.handrailOnTop')} value={infill.handrailOnTop ?? false} onChange={(value) => dispatch({ type: 'setInfill', handrailOnTop: value })} />}
    </>}
  </SectionBox>;
}
