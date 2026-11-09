import type { StairEditorAction } from '@keyif/scene-engine';
import type { NormalizedStairParams } from '@keyif/scene-schema';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { spacing } from '../../theme';
import { cardOf, Choice, EPS, round3, SectionBox, Stepper, SwitchRow } from './controls';
import { Text } from 'react-native';
import { colors, typography } from '../../theme';
import { MAX_FONT_SCALE } from '../../ui/fontScale';

type Props = { view: NormalizedStairParams; dispatch: (a: StairEditorAction) => void };
const KINDS = ['NONE', 'BALUSTER', 'GLASS', 'BAR'] as const;

/** Korkuluk: per-side railing, edge height, wall handrail, newels and the upper stairwell guard. */
export function KorkulukSection({ view, dispatch }: Props) {
  const { t } = useTranslation();
  const L = (k: string) => t(`homes.stairs.editor.v2.${k}`);
  const r = view.railings;
  const curved = view.type === 'SPIRAL' || view.type === 'HELICAL'; // no wall handrail and no turn newels
  const cm = (m: number) => t('homes.stairs.editor.cm', { value: Math.round(m * 100) });
  const n = (id: string, name: string, text: string, min: number, max: number, value: number, step: number, set: (v: number) => StairEditorAction, help?: string) =>
    <Stepper id={id} name={name} help={help} valueText={text} canDec={value > min + EPS} canInc={value < max - EPS}
      onDec={() => dispatch(set(round3(value - step)))} onInc={() => dispatch(set(round3(value + step)))} />;
  const side = (s: 'inner' | 'outer') => {
    const v = r[s];
    return <View key={s} testID={`stair-rail-${s}`} style={{ gap: spacing[2] }}>
      <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{L(`korkuluk.${s}`)}</Text>
      <Choice id={`rail-${s}-kind`} label={L('korkuluk.type')} value={v.kind} options={KINDS.map((k) => ({ value: k, ...cardOf(t, k === 'NONE' ? 'RAIL_NONE' : k) }))}
        onPick={(kind) => dispatch({ type: 'setRailingSide', side: s, kind })} />
      {v.kind !== 'NONE' && n(`rail-${s}-height`, L('korkuluk.height'), cm(v.height), 0.9, 1.3, v.height, 0.05, (value) => ({ type: 'setRailingSide', side: s, height: value }))}
      {v.kind !== 'NONE' && n(`rail-${s}-spacing`, L('korkuluk.spacing'), cm(v.spacing), 0.08, 0.15, v.spacing, 0.01, (value) => ({ type: 'setRailingSide', side: s, spacing: value }), 'railSpacing')}
    </View>;
  };
  return <SectionBox id="stair-section-korkuluk" title={L('korkuluk.title')}>
    {view.type !== 'SPIRAL' && side('inner')}
    {side('outer')}
    {n('edge-height', L('korkuluk.edgeHeight'), cm(r.edgeHeight), 1.1, 1.3, r.edgeHeight, 0.05, (value) => ({ type: 'setEdgeHeight', value }), 'edgeHeight')}
    {!curved && <Choice id="wall-handrail" label={L('korkuluk.wallHandrail')} value={r.wallHandrail}
      options={(['NONE', 'LEFT', 'RIGHT', 'BOTH'] as const).map((k) => ({ value: k, label: L(`korkuluk.wall.${k}`) }))}
      onPick={(value) => dispatch({ type: 'setWallHandrail', value })} />}
    <Choice id="newel-at" label={L('korkuluk.newels')} value={r.newel.at}
      options={(['NONE', 'START', 'TURNS', 'START_TURNS'] as const).filter((k) => !curved || k === 'NONE' || k === 'START').map((k) => ({ value: k, ...cardOf(t, `NEWEL_${k}` as 'NEWEL_NONE') }))}
      onPick={(at) => dispatch({ type: 'setNewel', at })} />
    {r.newel.at !== 'NONE' && <Choice id="newel-finial" label={L('korkuluk.finial')} value={r.newel.finial}
      options={[{ value: 'FLAT', ...cardOf(t, 'FINIAL_FLAT') }, { value: 'BALL', ...cardOf(t, 'FINIAL_BALL') }]}
      onPick={(finial) => dispatch({ type: 'setNewel', finial })} />}
    <SwitchRow id="stairwell-guard" label={L('korkuluk.guard')} value={r.stairwellGuard} onChange={(value) => dispatch({ type: 'setStairwellGuard', value })} />
  </SectionBox>;
}
