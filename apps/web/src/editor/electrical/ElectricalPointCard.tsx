import { ELECTRICAL_KINDS, electricalFloorInFront, type ElectricalKind } from '@keyif/scene-engine';
import type { ElectricalPoint } from '@keyif/scene-schema';
import { useId } from 'react';
import { LengthField } from '../../components/ui/LengthField';
import { useEditorStore } from '../editor.store';
import { electricalUi, useElectricalEdit, type ElectricalRefusal } from './electrical.store';
import { changePoint, deletePoint, moveToWall, nudgePoint, selectPoint, setExisting } from './electricalActions';
import { cardClass, dangerClass, noteClass, secondaryClass, selectClass } from './electricalStyles';
import { facedWallOf, useElectricalTexts, wallKey, type ElectricalView, type NumberedFace } from './electricalView';

interface WallSelectProps { label: string; name?: string; view: ElectricalView; value: string; onChange: (face: NumberedFace) => void }
/** The room walls and both sides of each interior wall; without a value it asks for one. */
export function WallSelect({ label, name, view, value, onChange }: WallSelectProps) {
  const { t, wall } = useElectricalTexts();
  return (
    <label className="block space-y-1.5">
      <span className="block text-sm font-medium text-ink-700">{label}</span>
      <select aria-label={name} className={selectClass} value={value} onChange={(event) => { const face = view.faces.find((f) => f.key === event.target.value); if (face) onChange(face); }}>
        {value === '' && <option value="">{t('editor.electrical.chooseWall')}</option>}
        {view.faces.map((face) => <option key={face.key} value={face.key}>{wall(face)}</option>)}
      </select>
    </label>
  );
}

/** The chosen point in numbers. Left and right are those of somebody in front of the wall. */
export function ElectricalPointCard({ point, view }: { point: ElectricalPoint; view: ElectricalView }) {
  const texts = useElectricalTexts(), { t, unit } = texts, title = useId();
  const { room, scene } = useEditorStore.getState();
  const face = view.faces.find((f) => f.key === wallKey(point.on)), faced = facedWallOf(point.on);
  if (!room || !scene || !face || !faced) return null;
  const done = (refusal: ElectricalRefusal | null) => texts.tell('panel', refusal, point.id);
  /** A typed length keeps its place in the field when it is refused, with the reason below it. */
  const typed = (change: Parameters<typeof changePoint>[1]) => {
    const refusal = changePoint(point.id, change);
    if (refusal) return texts.refusal(refusal);
    done(null);
    return undefined;
  };
  const left = faced.alongOf(point.along), name = texts.kind(point.kind);
  /** To the right as seen from the front, which is forward or back along the stored direction. */
  const forward = faced.alongOf(0) === 0 ? 1 : -1, nudge = (by: number) => done(nudgePoint(point.id, forward * by));
  const floor = electricalFloorInFront(room, scene, point), notes = view.notes.get(point.id)!;
  const field = (key: 'left' | 'right' | 'height', value: number, max: number, change: (metres: number) => Parameters<typeof changePoint>[1]) => (
    <LengthField
      name={`electrical-${key}`} label={(shown) => t(`editor.electrical.${key}`, { unit: shown })} className="min-w-0" unit={unit} value={value} min={0} max={max}
      onCommit={(metres) => typed(change(metres))} onSay={electricalUi.say}
    />
  );
  return (
    <section aria-labelledby={title} className={`${cardClass} space-y-3`} data-testid="electrical-card">
      <div className="flex items-center gap-2">
        <h3 id={title} tabIndex={-1} data-focus="card" className="flex-1 font-semibold outline-none">{name}</h3>
        <button type="button" className="min-h-11 rounded-full px-3 text-[13px] font-medium text-ink-700 hover:bg-ink-100" onClick={() => { selectPoint(null); useElectricalEdit.setState({ focus: { on: `row:${point.id}` } }); }}>{t('editor.electrical.done')}</button>
      </div>
      {notes.map((note) => <p key={note} className={noteClass} data-note={note}>{texts.note(note)}</p>)}
      <div className="grid grid-cols-2 gap-2">
        <label className="block min-w-0 space-y-1.5">
          <span className="block text-sm font-medium text-ink-700">{t('editor.electrical.type')}</span>
          <select className={selectClass} value={point.kind} onChange={(event) => done(changePoint(point.id, { kind: event.target.value }))}>
            {(Object.keys(ELECTRICAL_KINDS) as ElectricalKind[]).map((kind) => <option key={kind} value={kind}>{texts.kind(kind)}</option>)}
          </select>
        </label>
        <WallSelect label={t('editor.electrical.wall')} view={view} value={face.key} onChange={(f) => done(moveToWall(point.id, f.on))} />
      </div>
      <div className="grid grid-cols-2 items-start gap-2">
        {field('left', left, faced.length, (metres) => ({ along: faced.alongOf(metres) }))}
        {field('right', faced.length - left, faced.length, (metres) => ({ along: faced.alongOf(faced.length - metres) }))}
        <button type="button" className={secondaryClass} onClick={() => nudge(-0.01)}>{t('editor.electrical.nudgeLeft', { length: texts.length(0.01) })}</button>
        <button type="button" className={secondaryClass} onClick={() => nudge(0.01)}>{t('editor.electrical.nudgeRight', { length: texts.length(0.01) })}</button>
        {field('height', point.height, face.top, (height) => ({ height }))}
      </div>
      {floor > 0 && point.height > floor && <p className="text-ink-700" data-testid="electrical-floor">{t('editor.electrical.aboveFloor', { length: texts.length(point.height - floor) })}</p>}
      <label className="flex min-h-11 items-center gap-3">
        <input type="checkbox" className="size-5 accent-emerald-600" checked={point.existing === true} onChange={(event) => done(setExisting(point.id, event.target.checked))} />
        <span>{t('editor.electrical.existing')}</span>
      </label>
      <button
        type="button" className={dangerClass}
        onClick={() => {
          const refusal = deletePoint(point.id, name, 'panel');
          if (refusal) done(refusal);
          else electricalUi.say(t('editor.electrical.deleted', { name }));
        }}
      >
        {t('editor.electrical.delete')}
      </button>
    </section>
  );
}
