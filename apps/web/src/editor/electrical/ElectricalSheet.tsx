import { ELECTRICAL_KINDS, type ElectricalKind } from '@keyif/scene-engine';
import { ELECTRICAL_LIMITS } from '@keyif/scene-schema';
import { useEffect, useRef, useState } from 'react';
import { LengthUnitSwitch } from '../../components/ui/LengthUnitSwitch';
import { useLengthUnit } from '../../lib/lengthUnit';
import { useEditorStore } from '../editor.store';
import { Sheet } from '../sheets/Sheet';
import { electricalUi, useElectricalEdit } from './electrical.store';
import { addToWall, deletePoint, moveToWall, selectPoint } from './electricalActions';
import { DeletedNotice, ElectricalSaid, focusIsLost, RefusedNotice } from './ElectricalNotices';
import { ElectricalPointCard, WallSelect } from './ElectricalPointCard';
import { useElectricalTexts, useElectricalView } from './electricalView';
import { cardClass, chipClass, dangerClass, noteClass, secondaryClass } from './electricalStyles';

const KINDS = Object.keys(ELECTRICAL_KINDS) as ElectricalKind[];

/** PRO-V2-12 §7: the "Elektrik" panel. It works in the plan, so it goes there and back again when it is closed. */
export function ElectricalSheet({ onClose }: { onClose: () => void }) {
  const { t } = useElectricalTexts();
  const mode = useEditorStore((s) => s.cameraMode);
  useEffect(() => {
    const before = useEditorStore.getState().cameraMode;
    if (before !== 'FLOOR_PLAN') useEditorStore.getState().setCameraMode('FLOOR_PLAN');
    return () => {
      electricalUi.reset();
      const { cameraMode, setCameraMode } = useEditorStore.getState();
      if (cameraMode === 'FLOOR_PLAN' && before !== 'FLOOR_PLAN') setCameraMode(before);
    };
  }, []);
  // Without the plan there is nowhere to place a point.
  useEffect(() => { if (mode !== 'FLOOR_PLAN') electricalUi.cancel(); }, [mode]);
  // A product or a wall that is chosen takes the place of the point.
  const other = useEditorStore((s) => s.selectedId !== null || s.selectedShell !== null || s.selectedCapturedId !== null);
  useEffect(() => { if (other) electricalUi.select(null); }, [other]);
  return (
    <>
      <Sheet title={t('editor.electrical.title')} onClose={onClose}>
        <Panel />
      </Sheet>
      <ElectricalSaid />
    </>
  );
}

function Panel() {
  const view = useElectricalView(), texts = useElectricalTexts(), { t } = texts;
  const lengthUnit = useLengthUnit();
  const inPlan = useEditorStore((s) => s.cameraMode === 'FLOOR_PLAN');
  const selectedId = useElectricalEdit((s) => s.selectedId), placing = useElectricalEdit((s) => s.placing), focus = useElectricalEdit((s) => s.focus);
  const box = useRef<HTMLDivElement>(null);
  // A heading, a chip or a row: none of them opens the keyboard of a phone.
  useEffect(() => {
    if (focus && focusIsLost()) [...(box.current?.querySelectorAll<HTMLElement>('[data-focus]') ?? [])].find((e) => e.dataset.focus === focus.on)?.focus();
  }, [focus]);
  const [wall, setWall] = useState('');
  const selected = view?.placed.find((p) => p.id === selectedId), gone = selectedId !== null && !selected;
  // Undo, or an edit of the room, has taken the chosen point away.
  useEffect(() => { if (gone) useElectricalEdit.setState({ selectedId: null, focus: { on: 'list' } }); }, [gone]);
  if (!view) return null;
  const count = view.placed.length + view.lost.length + view.unknown, full = count >= ELECTRICAL_LIMITS.points;
  const face = view.faces.find((f) => f.key === wall) ?? view.faces[0];
  const goToPlan = () => useEditorStore.getState().setCameraMode('FLOOR_PLAN');
  return (
    <div ref={box} className="space-y-4 text-sm text-ink-950">
      {!inPlan && (
        <div className={cardClass}>
          <p className="mb-2 text-ink-700">{t('editor.electrical.inPlan')}</p>
          <button type="button" className={secondaryClass} onClick={goToPlan}>{t('editor.electrical.goToPlan')}</button>
        </div>
      )}
      <RefusedNotice from="panel" />
      <DeletedNotice from="panel" />
      {lengthUnit.canChoose && <LengthUnitSwitch choice={lengthUnit} />}
      {selected && <ElectricalPointCard key={selected.id} point={selected} view={view} />}

      <section aria-labelledby="electrical-add">
        <h3 id="electrical-add" className="mb-1 font-semibold">{t('editor.electrical.add')}</h3>
        <p className="mb-2 text-ink-700">{full ? t('editor.electrical.full', { limit: ELECTRICAL_LIMITS.points }) : t('editor.electrical.addHint')}</p>
        <div className="flex flex-wrap gap-2">
          {KINDS.map((kind) => (
            <button
              key={kind} type="button" data-focus={`kind:${kind}`} aria-pressed={placing === kind} disabled={full} className={chipClass(placing === kind)}
              onClick={(event) => {
                if (placing === kind) return electricalUi.cancel();
                goToPlan();
                selectPoint(null);
                electricalUi.startPlacing(kind);
                // With the keyboard the next step is in the panel; with a finger it is in the plan.
                if (event.detail > 0) useEditorStore.getState().collapseSheetAfterPick('electrical');
              }}
            >
              {texts.kind(kind)}
            </button>
          ))}
        </div>
        {placing && face && (
          <div className="mt-3 space-y-2" data-testid="electrical-add-to-wall">
            <WallSelect label={t('editor.electrical.wall')} view={view} value={face.key} onChange={(f) => setWall(f.key)} />
            <button type="button" className={secondaryClass} onClick={() => texts.tell('panel', addToWall(placing, face.on))}>{t('editor.electrical.addToWall', { kind: texts.kind(placing) })}</button>
          </div>
        )}
      </section>

      {view.lost.length > 0 && (
        <section aria-labelledby="electrical-lost" data-testid="electrical-lost">
          <h3 id="electrical-lost" className="mb-1 font-semibold">{t('editor.electrical.lost', { count: view.lost.length })}</h3>
          <p className="mb-2 text-ink-700">{t('editor.electrical.lostHint')}</p>
          <ul className="space-y-2">
            {view.lost.map((point) => {
              const name = texts.kind(point.kind);
              return (
                <li key={point.id} className={`${cardClass} space-y-2`}>
                  <p className="font-medium">{name}</p>
                  <WallSelect
                    label={t('editor.electrical.chooseWall')} name={`${name}, ${t('editor.electrical.chooseWall')}`} view={view} value=""
                    onChange={(f) => { if (texts.tell('panel', moveToWall(point.id, f.on), point.id)) selectPoint(point.id); }}
                  />
                  <button type="button" className={dangerClass} aria-label={t('editor.electrical.deleteNamed', { name })} onClick={() => remove(point.id, name)}>{t('editor.electrical.delete')}</button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section aria-labelledby="electrical-points">
        <h3 id="electrical-points" tabIndex={-1} data-focus="list" className="mb-1 font-semibold outline-none">{t('editor.electrical.points', { n: view.placed.length })}</h3>
        {view.placed.length === 0 && <p className="text-ink-700">{t('editor.electrical.empty')}</p>}
        <ul className="space-y-2">
          {view.placed.map((point) => (
            <li key={point.id}>
              <button
                type="button" data-focus={`row:${point.id}`} aria-pressed={point.id === selectedId} className={`${cardClass} min-h-11 w-full text-left ${point.id === selectedId ? 'ring-2 ring-emerald-500' : ''}`}
                onClick={() => { selectPoint(point.id); texts.tell('panel', null, point.id); }}
              >
                {texts.point(point, view)}
                {view.notes.get(point.id)!.map((note) => <span key={note} className={noteClass}>{texts.note(note)}</span>)}
              </button>
            </li>
          ))}
        </ul>
      </section>

      {view.unknown > 0 && <p className="text-ink-700">{t('editor.electrical.unknown', { count: view.unknown })}</p>}
      {count > 0 && <p className="text-ink-700">{t('editor.electrical.wetRooms')}</p>}
    </div>
  );

  function remove(id: string, name: string) {
    const refusal = deletePoint(id, name, 'panel');
    if (refusal) texts.tell('panel', refusal);
    else electricalUi.say(t('editor.electrical.deleted', { name }));
  }
}
