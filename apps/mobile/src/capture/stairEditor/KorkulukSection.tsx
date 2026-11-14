import type { StairEditorAction } from '@keyif/scene-engine';
import type { NormalizedStairParams } from '@keyif/scene-schema';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { spacing } from '../../theme';
import { cardOf, Choice, entryOf, EPS, round3, SectionBox, Stepper, SwitchRow, type StepperUnit } from './controls';
import { Text } from 'react-native';
import { colors, typography } from '../../theme';
import { MAX_FONT_SCALE } from '../../ui/fontScale';
import { RailingAnatomy, RailingOptionPicture, type RailingOptionKind } from './StairDiagrams';

type Props = { view: NormalizedStairParams; dispatch: (a: StairEditorAction) => void };
const KINDS = ['NONE', 'BALUSTER', 'GLASS', 'BAR'] as const;
const pic = (kind: RailingOptionKind) => (color: string) => <RailingOptionPicture kind={kind} color={color} />;
const STYLES = ['SQUARE', 'TURNED'] as const;
const styleOptions = (L: (k: string) => string) => STYLES.map((style) => ({ value: style, label: L(`korkuluk.style${style}`), picture: pic(style === 'TURNED' ? 'TURNED' : 'BALUSTER') }));

/** Korkuluk: per-side railing, edge height, wall handrail, newels and the upper stairwell guard. */
export function KorkulukSection({ view, dispatch }: Props) {
  const { t } = useTranslation();
  const L = (k: string) => t(`homes.stairs.editor.v2.${k}`);
  const r = view.railings;
  const curved = view.type === 'SPIRAL' || view.type === 'HELICAL'; // no wall handrail and no turn newels
  const cm = (m: number) => t('homes.stairs.editor.cm', { value: Math.round(m * 100) });
  const anatomyType = view.type === 'STRAIGHT' || view.type === 'L' || view.type === 'U' ? view.type : null; // no diagram for the curved stairs
  // STRAIGHT has no well: the two sides are the left and the right one (inner = left, as the railings code reads it).
  const sideLabel = (s: 'inner' | 'outer') => (curved ? L(`korkuluk.${s}`) : view.type === 'STRAIGHT' ? L(`korkuluk.${s === 'inner' ? 'leftSide' : 'rightSide'}`) : L(`korkuluk.${s === 'inner' ? 'innerSide' : 'outerSide'}`));
  const n = (id: string, name: string, text: string, min: number, max: number, value: number, step: number, set: (v: number) => StairEditorAction, help?: string, unit: StepperUnit = 'cm') =>
    <Stepper id={id} name={name} help={help} valueText={text} canDec={value > min + EPS} canInc={value < max - EPS}
      onDec={() => dispatch(set(round3(value - step)))} onInc={() => dispatch(set(round3(value + step)))} entry={entryOf(unit, value, min, max, step, (v) => dispatch(set(v)))} />;
  const side = (s: 'inner' | 'outer') => {
    const v = r[s];
    return <View key={s} testID={`stair-rail-${s}`} style={{ gap: spacing[2] }}>
      <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{sideLabel(s)}</Text>
      <Choice id={`rail-${s}-kind`} label={L('korkuluk.type')} value={v.kind} options={KINDS.map((k) => ({ value: k, ...cardOf(t, k === 'NONE' ? 'RAIL_NONE' : k), art: undefined, picture: pic(k) }))}
        onPick={(kind) => dispatch({ type: 'setRailingSide', side: s, kind })} />
      {v.kind === 'BALUSTER' && <Choice id={`rail-${s}-style`} label={L('korkuluk.balusterStyle')} value={v.style} options={styleOptions(L)}
        onPick={(style) => dispatch({ type: 'setBalusterStyle', side: s, style })} />}
      {v.kind !== 'NONE' && n(`rail-${s}-height`, L('korkuluk.height'), cm(v.height), 0.9, 1.3, v.height, 0.05, (value) => ({ type: 'setRailingSide', side: s, height: value }))}
      {v.kind !== 'NONE' && n(`rail-${s}-spacing`, L('korkuluk.spacing'), cm(v.spacing), 0.08, 0.15, v.spacing, 0.01, (value) => ({ type: 'setRailingSide', side: s, spacing: value }), 'railSpacing')}
    </View>;
  };
  return <SectionBox id="stair-section-korkuluk" title={L('korkuluk.title')}>
    {anatomyType && <RailingAnatomy type={anatomyType} />}
    {view.type !== 'SPIRAL' && side('inner')}
    {side('outer')}
    {n('edge-height', L('korkuluk.edgeHeight'), cm(r.edgeHeight), 1.1, 1.3, r.edgeHeight, 0.05, (value) => ({ type: 'setEdgeHeight', value }), 'edgeHeight')}
    {!curved && <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[3] }}>
      <RailingOptionPicture kind="WALL" width={54} height={42} />
      <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ flex: 1, color: colors.ink[700], fontSize: typography.sizes[14] }}>{L('korkuluk.wallHandrailNote')}</Text>
    </View>}
    {!curved && <Choice id="wall-handrail" label={L('korkuluk.wallHandrail')} value={r.wallHandrail}
      options={(['NONE', 'LEFT', 'RIGHT', 'BOTH'] as const).map((k) => ({ value: k, label: L(`korkuluk.wall.${k}`) }))}
      onPick={(value) => dispatch({ type: 'setWallHandrail', value })} />}
    {view.type === 'U' && view.well.mode === 'INFILL' && view.well.infill?.kind === 'LOW_WALL' && <SwitchRow id="infill-handrail" label={L('goz.handrailOnTop')} hint={t('homes.stairs.editor.handrailOnTopHint')} value={view.well.infill.handrailOnTop ?? false} onChange={(handrailOnTop) => dispatch({ type: 'setInfill', handrailOnTop })} />}
    <Choice id="newel-at" label={L('korkuluk.newels')} value={r.newel.at}
      options={(['NONE', 'START', 'TURNS', 'START_TURNS'] as const).filter((k) => !curved || k === 'NONE' || k === 'START').map((k) => ({ value: k, ...cardOf(t, `NEWEL_${k}` as 'NEWEL_NONE') }))}
      onPick={(at) => dispatch({ type: 'setNewel', at })} />
    {r.newel.at !== 'NONE' && <Choice id="newel-finial" label={L('korkuluk.finial')} value={r.newel.finial}
      options={[{ value: 'FLAT', ...cardOf(t, 'FINIAL_FLAT') }, { value: 'BALL', ...cardOf(t, 'FINIAL_BALL') }]}
      onPick={(finial) => dispatch({ type: 'setNewel', finial })} />}
    <SwitchRow id="stairwell-guard" label={L('korkuluk.guard')} value={r.stairwellGuard} onChange={(value) => dispatch({ type: 'setStairwellGuard', value })} />
    {r.stairwellGuard && <Choice id="guard-style" label={L('korkuluk.guardStyle')} value={r.guard.style} options={styleOptions(L)}
      onPick={(style) => dispatch({ type: 'setGuardStyle', style })} />}
  </SectionBox>;
}
