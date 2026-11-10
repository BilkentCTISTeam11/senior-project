import { useTranslation } from 'react-i18next';
import { adj, cardOf, Check, cm, entryOf, Radios, Section, Stepper, type SectionProps } from './controls';
import { WellOptionPicture, type WellOptionMode } from './StairDiagrams';

const pic = (mode: WellOptionMode) => <WellOptionPicture mode={mode} className="h-12 w-auto" />;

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
  /** One card choice: the well mode, with the infill kind folded in (low wall / full). */
  const wellChoice: 'OPEN' | 'COLUMN' | 'LOW_WALL' | 'FULL' = well.mode === 'INFILL' ? (inf?.kind ?? 'LOW_WALL') : well.mode;
  return (
    <Section id="goz" legend={e('goz')}>
      <Radios name="well" label={e('wellMode')} value={wellChoice} disabled={disabled}
        options={[
          { value: 'OPEN', ...cardOf(t, 'OPEN'), art: undefined, picture: pic('OPEN') },
          { value: 'COLUMN', ...cardOf(t, 'COLUMN'), art: undefined, picture: pic('COLUMN'), disabled: !columnFits && wellChoice !== 'COLUMN', describedBy: !columnFits && wellChoice !== 'COLUMN' && !noGap ? 'stair-column-hint' : undefined },
          { value: 'LOW_WALL', ...cardOf(t, 'LOW_WALL'), art: undefined, picture: pic('LOW_WALL') },
          { value: 'FULL', ...cardOf(t, 'FULL'), art: undefined, picture: pic('FULL') },
        ]}
        onChange={(choice) => {
          if (choice === 'OPEN' || choice === 'COLUMN') { request({ type: 'setWellMode', mode: choice }); return; }
          if (well.mode !== 'INFILL') request({ type: 'setWellMode', mode: 'INFILL' });
          request({ type: 'setInfill', kind: choice });
        }} />
      {noGap && <p data-testid="stair-no-gap" className="text-xs text-ink-500">{e('noGap')}</p>}
      {!noGap && !columnFits && wellChoice !== 'COLUMN' && <p id="stair-column-hint" data-testid="stair-column-hint" className="text-xs text-ink-500">{e('columnNeedsGap')}</p>}
      {well.mode === 'COLUMN' && col && (
        <>
          <Radios name="column-shape" label={e('columnShape')} value={col.shape} disabled={disabled}
            options={[{ value: 'SQUARE', label: e('SQUARE') }, { value: 'ROUND', label: e('ROUND') }]}
            onChange={(shape) => request({ type: 'setColumn', shape })} />
          <Stepper id="columnSize" label={e('columnSize')} value={col.size} display={cmv(col.size)} disabled={disabled} min={0.1} max={Math.min(0.4, Math.round(((d.flightGap ?? 0) - 0.001) * 1000) / 1000)}
            onDec={() => request({ type: 'setColumn', size: adj(col.size, 0.01, -1) })} onInc={() => request({ type: 'setColumn', size: adj(col.size, 0.01, 1) })}
            entry={entryOf('cm', 0.1, Math.min(0.4, Math.round(((d.flightGap ?? 0) - 0.001) * 1000) / 1000), 0.01, (size) => request({ type: 'setColumn', size }))} />
        </>
      )}
      {well.mode === 'INFILL' && inf && (
        <>
          {inf.kind === 'LOW_WALL' && (
            <>
              <Stepper id="infillHeight" label={e('infillHeight')} value={inf.height ?? 0.9} display={cmv(inf.height ?? 0.9)} disabled={disabled} min={0.3} max={1.2}
                onDec={() => request({ type: 'setInfill', height: adj(inf.height ?? 0.9, 0.05, -1) })} onInc={() => request({ type: 'setInfill', height: adj(inf.height ?? 0.9, 0.05, 1) })}
                entry={entryOf('cm', 0.3, 1.2, 0.05, (height) => request({ type: 'setInfill', height }))} />
              <Check id="infill-handrail" label={e('handrailOnTop')} checked={inf.handrailOnTop ?? false} disabled={disabled}
                onChange={(handrailOnTop) => request({ type: 'setInfill', handrailOnTop })} />
            </>
          )}
        </>
      )}
    </Section>
  );
}
