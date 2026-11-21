import { useTranslation } from 'react-i18next';
import { radialDerived } from '@keyif/scene-schema';
import { adj, cardOf, cm, entryOf, Radios, Section, Stepper, type SectionProps } from './controls';

const deg = (rad: number) => Math.round(((rad * 180) / Math.PI) * 10) / 10;

/** P3-6f f4: radial types (Spiral, Helezon) only: diameters, total turn, start angle, direction; width and going are derived, read-only. */
export function SpiralSection({ d, request, disabled }: SectionProps) {
  const { t } = useTranslation();
  const r = d.radial;
  if ((d.type !== 'SPIRAL' && d.type !== 'HELICAL') || !r) return null;
  const e = (k: string) => t(`homes.stairs.editor.${k}`);
  const spiral = d.type === 'SPIRAL';
  const outerD = r.outerRadius * 2;
  const innerD = r.innerRadius * 2;
  const innerStep = spiral ? 0.01 : 0.05;
  const [innerLo, innerHi] = spiral ? [0.08, 0.3] : [0.3, 2];
  const derived = radialDerived(r, d.riserCount);
  const cmv = (m: number) => t('homes.stairs.editor.cm', { value: cm(m) });
  const degv = (v: number) => t('homes.stairs.editor.degrees', { value: Math.round(v) });
  return (
    <Section id="spiral" legend={e('spiral')}>
      <Stepper id="outerDiameter" label={e('outerDiameter')} value={outerD} display={cmv(outerD)} disabled={disabled} min={1.2} max={3} help="outerDiameter"
        onDec={() => request({ type: 'setRadial', outerRadius: adj(outerD, 0.05, -1) / 2 })} onInc={() => request({ type: 'setRadial', outerRadius: adj(outerD, 0.05, 1) / 2 })}
        entry={entryOf('cm', 1.2, 3, 0.05, (value) => request({ type: 'setRadial', outerRadius: value / 2 }))} />
      <Stepper id="innerDiameter" label={e(spiral ? 'poleDiameter' : 'wellDiameter')} value={innerD} display={cmv(innerD)} disabled={disabled} min={innerLo} max={innerHi} help={spiral ? 'poleDiameter' : 'wellDiameter'}
        onDec={() => request({ type: 'setRadial', innerRadius: adj(innerD, innerStep, -1) / 2 })} onInc={() => request({ type: 'setRadial', innerRadius: adj(innerD, innerStep, 1) / 2 })}
        entry={entryOf('cm', innerLo, innerHi, innerStep, (value) => request({ type: 'setRadial', innerRadius: value / 2 }))} />
      <Stepper id="totalAngle" label={e('totalAngle')} value={r.totalAngle} display={degv(r.totalAngle)} disabled={disabled} min={90} max={450} help="totalAngle"
        onDec={() => request({ type: 'setRadial', totalAngle: r.totalAngle - 90 })} onInc={() => request({ type: 'setRadial', totalAngle: r.totalAngle + 90 })}
        entry={entryOf('deg', 90, 450, 90, (value) => request({ type: 'setRadial', totalAngle: value }))} />
      <Stepper id="totalAngleFine" label={e('totalAngleFine')} value={r.totalAngle} display={degv(r.totalAngle)} disabled={disabled} min={90} max={450}
        onDec={() => request({ type: 'setRadial', totalAngle: r.totalAngle - 15 })} onInc={() => request({ type: 'setRadial', totalAngle: r.totalAngle + 15 })}
        entry={entryOf('deg', 90, 450, 15, (value) => request({ type: 'setRadial', totalAngle: value }))} />
      <Stepper id="startAngle" label={e('startAngle')} value={deg(d.direction)} display={degv(deg(d.direction))} disabled={disabled} help="startAngle"
        onDec={() => request({ type: 'rotate', quarterTurns: -1 })} onInc={() => request({ type: 'rotate', quarterTurns: 1 })} />
      <Radios name="rotation" label={e('rotation')} value={r.rotation} disabled={disabled}
        options={[{ value: 'CW', ...cardOf(t, 'CW') }, { value: 'CCW', ...cardOf(t, 'CCW') }]}
        onChange={(rotation) => request({ type: 'setRadial', rotation })} />
      <p data-testid="stair-radial-derived" className="text-sm text-ink-700">
        {e('derivedWidth')}: {cmv(derived.width)} · {e('derivedGoing')}: {cmv(derived.going)}
      </p>
    </Section>
  );
}
