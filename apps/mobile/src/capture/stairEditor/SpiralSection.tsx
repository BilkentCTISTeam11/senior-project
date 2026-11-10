import type { StairEditorAction } from '@keyif/scene-engine';
import type { StairParams } from '@keyif/scene-schema';
import { radialDerived } from '@keyif/scene-schema';
import { Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors } from '../../theme';
import { MAX_FONT_SCALE } from '../../ui/fontScale';
import { cardOf, Choice, entryOf, EPS, round3, SectionBox, Stepper } from './controls';

type Props = { d: StairParams; dispatch: (a: StairEditorAction) => void };
const deg = (rad: number) => Math.round(((rad * 180) / Math.PI) * 10) / 10;

/** P3-6f f4 (radial types only): diameters, total turn, start angle, direction; width and going are derived and read-only. Port of the web SpiralSection. */
export function SpiralSection({ d, dispatch }: Props) {
  const { t } = useTranslation();
  const r = d.radial;
  if ((d.type !== 'SPIRAL' && d.type !== 'HELICAL') || !r) return null;
  const L = (k: string, o?: Record<string, unknown>) => t(`homes.stairs.editor.spiral.${k}`, o);
  const spiral = d.type === 'SPIRAL';
  const outerD = round3(r.outerRadius * 2);
  const innerD = round3(r.innerRadius * 2);
  const innerStep = spiral ? 0.01 : 0.05;
  const [innerLo, innerHi] = spiral ? [0.08, 0.3] : [0.3, 2];
  const derived = radialDerived(r, d.riserCount);
  const cm = (m: number) => t('homes.stairs.editor.cm', { value: Math.round(m * 100) });
  const degText = (v: number) => t('homes.stairs.editor.degrees', { value: Math.round(v) });
  const start = deg(d.direction);
  return <SectionBox id="stair-section-spiral" title={L('title')}>
    <Stepper id="outerDiameter" name={L('outerDiameter')} help="outerDiameter" valueText={cm(outerD)} canDec={outerD > 1.2 + EPS} canInc={outerD < 3 - EPS}
      onDec={() => dispatch({ type: 'setRadial', outerRadius: round3(outerD - 0.05) / 2 })} onInc={() => dispatch({ type: 'setRadial', outerRadius: round3(outerD + 0.05) / 2 })}
      entry={entryOf('cm', outerD, 1.2, 3, 0.05, (v) => dispatch({ type: 'setRadial', outerRadius: v / 2 }))} />
    <Stepper id="innerDiameter" name={L(spiral ? 'poleDiameter' : 'wellDiameter')} help={spiral ? 'poleDiameter' : 'wellDiameter'} valueText={cm(innerD)} canDec={innerD > innerLo + EPS} canInc={innerD < innerHi - EPS}
      onDec={() => dispatch({ type: 'setRadial', innerRadius: round3(innerD - innerStep) / 2 })} onInc={() => dispatch({ type: 'setRadial', innerRadius: round3(innerD + innerStep) / 2 })}
      entry={entryOf('cm', innerD, innerLo, innerHi, innerStep, (v) => dispatch({ type: 'setRadial', innerRadius: v / 2 }))} />
    <Stepper id="totalAngle" name={L('totalAngle')} help="totalAngle" valueText={degText(r.totalAngle)} canDec={r.totalAngle > 90 + EPS} canInc={r.totalAngle < 450 - EPS}
      onDec={() => dispatch({ type: 'setRadial', totalAngle: r.totalAngle - 90 })} onInc={() => dispatch({ type: 'setRadial', totalAngle: r.totalAngle + 90 })}
      entry={entryOf('deg', r.totalAngle, 90, 450, 90, (v) => dispatch({ type: 'setRadial', totalAngle: v }))} />
    <Stepper id="totalAngleFine" name={L('totalAngleFine')} valueText={degText(r.totalAngle)} canDec={r.totalAngle > 90 + EPS} canInc={r.totalAngle < 450 - EPS}
      onDec={() => dispatch({ type: 'setRadial', totalAngle: r.totalAngle - 15 })} onInc={() => dispatch({ type: 'setRadial', totalAngle: r.totalAngle + 15 })}
      entry={entryOf('deg', r.totalAngle, 90, 450, 15, (v) => dispatch({ type: 'setRadial', totalAngle: v }))} />
    <Stepper id="startAngle" name={L('startAngle')} help="startAngle" valueText={degText(start)} canDec canInc
      onDec={() => dispatch({ type: 'rotate', quarterTurns: -1 })} onInc={() => dispatch({ type: 'rotate', quarterTurns: 1 })} />
    <Choice id="rotation" label={L('rotation')} value={r.rotation} options={[{ value: 'CW', ...cardOf(t, 'CW') }, { value: 'CCW', ...cardOf(t, 'CCW') }]}
      onPick={(rotation) => dispatch({ type: 'setRadial', rotation })} />
    <Text testID="stair-radial-derived" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{L('derivedWidth')}: {cm(derived.width)} · {L('derivedGoing')}: {cm(derived.going)}</Text>
  </SectionBox>;
}
