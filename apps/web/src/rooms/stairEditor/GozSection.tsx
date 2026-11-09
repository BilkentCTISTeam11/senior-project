import { useTranslation } from 'react-i18next';
import { adj, Check, cm, Radios, Section, Stepper, type SectionProps } from './controls';

/** U with a gap only: the well is open, holds a column, or is filled (low wall with an optional handrail, or full). */
export function GozSection({ d, v, request, disabled: readOnly }: SectionProps) {
  const { t } = useTranslation();
  if (d.type !== 'U') return null;
  const noGap = (d.flightGap ?? 0) <= 0;
  const disabled = readOnly || noGap;
  const e = (k: string) => t(`homes.stairs.editor.${k}`);
  const cmv = (m: number) => t('homes.stairs.editor.cm', { value: cm(m) });
  const well = v.well;
  const col = well.column;
  const columnFits = (d.flightGap ?? 0) - 0.001 >= 0.1 - 1e-9; // the thinnest column is 10 cm and must stay smaller than the gap
  const inf = well.infill;
  return (
    <Section id="goz" legend={e('goz')}>
      <Radios name="well" label={e('wellMode')} value={well.mode} disabled={disabled}
        options={[{ value: 'OPEN', label: e('OPEN') }, { value: 'COLUMN', label: e('COLUMN'), disabled: !columnFits && well.mode !== 'COLUMN', describedBy: !columnFits && well.mode !== 'COLUMN' && !noGap ? 'stair-column-hint' : undefined }, { value: 'INFILL', label: e('INFILL') }]}
        onChange={(mode) => request({ type: 'setWellMode', mode })} />
      {noGap && <p data-testid="stair-no-gap" className="text-xs text-ink-500">{e('noGap')}</p>}
      {!noGap && !columnFits && well.mode !== 'COLUMN' && <p id="stair-column-hint" data-testid="stair-column-hint" className="text-xs text-ink-500">{e('columnNeedsGap')}</p>}
      {well.mode === 'COLUMN' && col && (
        <>
          <Radios name="column-shape" label={e('columnShape')} value={col.shape} disabled={disabled}
            options={[{ value: 'SQUARE', label: e('SQUARE') }, { value: 'ROUND', label: e('ROUND') }]}
            onChange={(shape) => request({ type: 'setColumn', shape })} />
          <Stepper id="columnSize" label={e('columnSize')} value={col.size} display={cmv(col.size)} disabled={disabled} min={0.1} max={Math.min(0.4, Math.round(((d.flightGap ?? 0) - 0.001) * 1000) / 1000)}
            onDec={() => request({ type: 'setColumn', size: adj(col.size, 0.01, -1) })} onInc={() => request({ type: 'setColumn', size: adj(col.size, 0.01, 1) })} />
        </>
      )}
      {well.mode === 'INFILL' && inf && (
        <>
          <Radios name="infill-kind" label={e('infillKind')} value={inf.kind} disabled={disabled}
            options={[{ value: 'LOW_WALL', label: e('LOW_WALL') }, { value: 'FULL', label: e('FULL') }]}
            onChange={(kind) => request({ type: 'setInfill', kind })} />
          {inf.kind === 'LOW_WALL' && (
            <>
              <Stepper id="infillHeight" label={e('infillHeight')} value={inf.height ?? 0.9} display={cmv(inf.height ?? 0.9)} disabled={disabled} min={0.3} max={1.2}
                onDec={() => request({ type: 'setInfill', height: adj(inf.height ?? 0.9, 0.05, -1) })} onInc={() => request({ type: 'setInfill', height: adj(inf.height ?? 0.9, 0.05, 1) })} />
              <Check id="infill-handrail" label={e('handrailOnTop')} checked={inf.handrailOnTop ?? false} disabled={disabled}
                onChange={(handrailOnTop) => request({ type: 'setInfill', handrailOnTop })} />
            </>
          )}
        </>
      )}
    </Section>
  );
}
