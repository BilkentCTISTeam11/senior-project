import { useTranslation } from 'react-i18next';
import { adj, cardOf, Check, cm, entryOf, Radios, Section, Stepper, type SectionProps } from './controls';
import { RailingAnatomy, RailingOptionPicture, type RailingOptionKind } from './StairDiagrams';

const pic = (kind: RailingOptionKind) => <RailingOptionPicture kind={kind} className="h-12 w-auto" />;

const SIDES = ['inner', 'outer'] as const;
const KINDS = ['NONE', 'BALUSTER', 'GLASS', 'BAR'] as const;
const WALL = ['NONE', 'LEFT', 'RIGHT', 'BOTH'] as const;
const NEWEL = ['NONE', 'START', 'TURNS', 'START_TURNS'] as const;

/** Per side railing (type, height, spacing), the landing / edge height, wall handrail, newels with finials and the upper guard. */
export function KorkulukSection({ d, v, request, disabled }: SectionProps) {
  const { t } = useTranslation();
  const curved = d.type === 'SPIRAL' || d.type === 'HELICAL'; // no wall handrail and no turn newels
  const e = (k: string) => t(`homes.stairs.editor.${k}`);
  const cmv = (m: number) => t('homes.stairs.editor.cm', { value: cm(m) });
  const r = v.railings;
  const anatomyType = d.type === 'STRAIGHT' || d.type === 'L' || d.type === 'U' ? d.type : null; // no diagram for the curved stairs
  // STRAIGHT has no well: the two sides are the left and the right one (inner = left, as the railings code reads it).
  const sideLabel = (side: (typeof SIDES)[number]) => (curved ? e(side) : d.type === 'STRAIGHT' ? e(side === 'inner' ? 'leftSide' : 'rightSide') : e(side === 'inner' ? 'innerSide' : 'outerSide'));
  return (
    <Section id="korkuluk" legend={e('korkuluk')}>
      {anatomyType && <RailingAnatomy type={anatomyType} className="mb-1" />}
      {SIDES.filter((side) => !(d.type === 'SPIRAL' && side === 'inner')).map((side) => {
        const s = r[side];
        return (
          <fieldset key={side} data-testid={`stair-rail-${side}`} className="min-w-0 space-y-2 rounded-lg border border-ink-100 p-2">
            <legend className="px-1 text-sm font-medium">{sideLabel(side)}</legend>
            <Radios name={`rail-${side}`} label={e('railKind')} value={s.kind} disabled={disabled}
              options={KINDS.map((k) => ({ value: k, ...cardOf(t, k === 'NONE' ? 'RAIL_NONE' : k), art: undefined, picture: pic(k) }))}
              onChange={(kind) => request({ type: 'setRailingSide', side, kind })} />
            {s.kind === 'BALUSTER' && (
              <Radios name={`rail-${side}-style`} label={e('balusterStyle')} value={s.style} disabled={disabled}
                options={[{ value: 'SQUARE', label: e('styleSQUARE'), picture: pic('BALUSTER') }, { value: 'TURNED', label: e('styleTURNED'), picture: pic('TURNED') }]}
                onChange={(style) => request({ type: 'setBalusterStyle', side, style })} />
            )}
            {s.kind !== 'NONE' && (
              <>
                <Stepper id={`rail-${side}-height`} label={e('railHeight')} value={s.height} display={cmv(s.height)} disabled={disabled} min={0.9} max={1.3}
                  onDec={() => request({ type: 'setRailingSide', side, height: adj(s.height, 0.05, -1) })} onInc={() => request({ type: 'setRailingSide', side, height: adj(s.height, 0.05, 1) })}
                  entry={entryOf('cm', 0.9, 1.3, 0.05, (height) => request({ type: 'setRailingSide', side, height }))} />
                <Stepper id={`rail-${side}-spacing`} label={e('railSpacing')} value={s.spacing} display={cmv(s.spacing)} disabled={disabled} min={0.08} max={0.15} help="railSpacing"
                  onDec={() => request({ type: 'setRailingSide', side, spacing: adj(s.spacing, 0.01, -1) })} onInc={() => request({ type: 'setRailingSide', side, spacing: adj(s.spacing, 0.01, 1) })}
                  entry={entryOf('cm', 0.08, 0.15, 0.01, (spacing) => request({ type: 'setRailingSide', side, spacing }))} />
              </>
            )}
          </fieldset>
        );
      })}
      <Stepper id="edgeHeight" label={e('edgeHeight')} value={r.edgeHeight} display={cmv(r.edgeHeight)} disabled={disabled} min={1.1} max={1.3} help="edgeHeight"
        onDec={() => request({ type: 'setEdgeHeight', value: adj(r.edgeHeight, 0.05, -1) })} onInc={() => request({ type: 'setEdgeHeight', value: adj(r.edgeHeight, 0.05, 1) })}
        entry={entryOf('cm', 1.1, 1.3, 0.05, (value) => request({ type: 'setEdgeHeight', value }))} />
      {!curved && (
        <>
          <div className="flex items-center gap-3 text-xs text-ink-500">{pic('WALL')}<span>{e('wallHandrailNote')}</span></div>
          <Radios name="wall-handrail" label={e('wallHandrail')} value={r.wallHandrail} disabled={disabled}
            options={WALL.map((k) => ({ value: k, label: e(`wall${k}`) }))}
            onChange={(value) => request({ type: 'setWallHandrail', value })} />
        </>
      )}
      {/* The rail on top of a low well wall is its own choice (kept when the wall handrail is None): next to the wall handrail, with a hint. */}
      {d.type === 'U' && v.well.mode === 'INFILL' && v.well.infill?.kind === 'LOW_WALL' && (
        <div className="space-y-0.5">
          <Check id="infill-handrail" label={e('handrailOnTop')} checked={v.well.infill.handrailOnTop ?? false} disabled={disabled}
            onChange={(handrailOnTop) => request({ type: 'setInfill', handrailOnTop })} />
          <p data-testid="stair-infill-handrail-hint" className="text-xs text-ink-500">{e('handrailOnTopHint')}</p>
        </div>
      )}
      <Radios name="newel-at" label={e('newelAt')} value={r.newel.at} disabled={disabled}
        options={NEWEL.filter((k) => !curved || k === 'NONE' || k === 'START').map((k) => ({ value: k, ...cardOf(t, `NEWEL_${k}` as 'NEWEL_NONE') }))}
        onChange={(at) => request({ type: 'setNewel', at })} />
      {r.newel.at !== 'NONE' && (
        <Radios name="newel-finial" label={e('finial')} value={r.newel.finial} disabled={disabled}
          options={[{ value: 'FLAT', ...cardOf(t, 'FINIAL_FLAT') }, { value: 'BALL', ...cardOf(t, 'FINIAL_BALL') }]}
          onChange={(finial) => request({ type: 'setNewel', finial })} />
      )}
      <Check id="stairwell-guard" label={e('stairwellGuard')} checked={r.stairwellGuard} disabled={disabled}
        onChange={(value) => request({ type: 'setStairwellGuard', value })} />
      {r.stairwellGuard && (
        <Radios name="guard-style" label={e('guardStyle')} value={r.guard.style} disabled={disabled}
          options={[{ value: 'SQUARE', label: e('styleSQUARE'), picture: pic('BALUSTER') }, { value: 'TURNED', label: e('styleTURNED'), picture: pic('TURNED') }]}
          onChange={(style) => request({ type: 'setGuardStyle', style })} />
      )}
    </Section>
  );
}
