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
  /** The well mode card: open, column or filled; the infill kind (low wall / full) is its own "Dolgu" row below. */
  const wellChoice: 'OPEN' | 'COLUMN' | 'INFILL' = well.mode;
  const infillKind: 'LOW_WALL' | 'FULL' = inf?.kind ?? 'LOW_WALL';
  return (
    <Section id="goz" legend={e('goz')}>
      <Radios name="well" label={e('wellMode')} value={wellChoice} disabled={disabled}
        options={[
          { value: 'OPEN', ...cardOf(t, 'OPEN'), art: undefined, picture: pic('OPEN') },
          { value: 'COLUMN', ...cardOf(t, 'COLUMN'), art: undefined, picture: pic('COLUMN'), disabled: !columnFits && wellChoice !== 'COLUMN', describedBy: !columnFits && wellChoice !== 'COLUMN' && !noGap ? 'stair-column-hint' : undefined },
          { value: 'INFILL', label: e('INFILL'), picture: pic('FULL') },
        ]}
        onChange={(mode) => {
          if (mode !== 'INFILL') { request({ type: 'setWellMode', mode }); return; }
          if (well.mode !== 'INFILL') request({ type: 'setWellMode', mode: 'INFILL' });
          request({ type: 'setInfill', kind: infillKind });
        }} />
      <div data-testid="stair-infill-row" data-active={well.mode === 'INFILL' || undefined}>
        {well.mode === 'INFILL' ? (
          <Radios name="infill" label={e('infillKind')} value={infillKind} disabled={disabled}
            options={[
              { value: 'LOW_WALL', ...cardOf(t, 'LOW_WALL'), art: undefined, picture: pic('LOW_WALL') },
              { value: 'FULL', ...cardOf(t, 'FULL'), art: undefined, picture: pic('FULL') },
            ]}
            onChange={(kind) => request({ type: 'setInfill', kind })} />
        ) : (
          <div className="space-y-1">
            <span id="stair-infill-label" className="text-sm text-ink-700">{e('infillKind')}</span>
            <p data-testid="stair-infill-hint" className="text-xs text-ink-500">{e('infillHint')}</p>
          </div>
        )}
      </div>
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
