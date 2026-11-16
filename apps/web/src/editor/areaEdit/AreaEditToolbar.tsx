import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { areaShape } from '@keyif/scene-engine';
import { Button } from '../../components/ui/Button';
import { selectCanRedo, selectCanUndo, useAreaEdit } from '../areaEdit.store';
import { AreaEditLive } from './AreaDragPreview';
import { areaOf, convertArea, convertOps, type ConvertOp } from './areaEditDraft';
import {
  addHoleCommand,
  addVertexCommand,
  convertCommand,
  deleteAreaCommand,
  deleteSelectedVertex,
} from './areaEditActions';
import { issueText } from './areaEditErrors';
import { AreaEditPerfPanel, perfEnabled } from './useAreaEditPerf';

const P = 'editor.areaEdit';
const btn = 'min-h-11 min-w-11';

/**
 * LV-8b §1: the plan editor's toolbar (an HTML overlay of `FloorPlanView`): Düzenle / Bitti, Yapış, Geri al / İleri al, Basamak
 * ekle, add / delete vertex, Orta açıklık ekle (ceilings too since LV-8b step 2, when the API gate allows), conversions, delete. Every button is
 * at least 44 px; a refused action says why. It never subscribes to `drag`, so it does not re-render per pointer move.
 */
export function AreaEditToolbar() {
  const { t } = useTranslation();
  const room = useAreaEdit((s) => s.draftRoom);
  const editing = useAreaEdit((s) => s.editing);
  const ceilingHoles = useAreaEdit((s) => s.ceilingHoles);
  const selected = useAreaEdit((s) => s.selected);
  const vertex = useAreaEdit((s) => s.vertex);
  const snapOn = useAreaEdit((s) => s.snapOn);
  const notice = useAreaEdit((s) => s.notice);
  const issues = useAreaEdit((s) => s.issues);
  const addStep = useAreaEdit((s) => s.addStep);
  const pending = useAreaEdit((s) => s.pendingConvert);
  const canUndo = useAreaEdit(selectCanUndo);
  const canRedo = useAreaEdit(selectCanRedo);
  const store = useAreaEdit.getState;
  const area = room && selected ? areaOf(room, selected.kind, selected.id) : undefined;
  const shape = area ? areaShape(area) : null;

  // Which conversions are possible NOW (the engine decides; a refused one stays visible, disabled, with its reason).
  const conversions = useMemo(() => {
    if (!room || !area) return [];
    return convertOps(area).map((op) => {
      const r = convertArea(op, room, area);
      const edges = !r.ok && r.edges ? r.edges : null;
      const reason = r.ok || edges ? null : op === 'toSplit' ? t(`${P}.notWallToWall`) : issueText(t, r.code, selected?.kind ?? null, r.message);
      return { op, edges, reason };
    });
  }, [room, area, selected?.kind, t]);

  if (!room) return null;
  const ring = area?.polygon ? (vertex?.hole !== undefined ? area.holes?.[vertex.hole] : area.polygon) : null;
  const vertexAtMin = ring ? ring.length <= 3 : false;
  const canVertex = Boolean(area?.polygon) && !area?.split && !area?.bandSplit;
  const kindFor = selected?.kind ?? addStep?.kind ?? 'raised';
  const label = (op: ConvertOp) => t(`${P}.convert.${op === 'toRect' ? (area?.polygon && !area.split && !area.bandSplit ? 'freeToRect' : 'splitToRect') : op}`);

  return (
    <div className="pointer-events-none absolute inset-x-2 top-2 z-10 flex flex-col gap-2" data-testid="area-edit-toolbar">
      <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-2xl bg-ink-50/95 p-2 shadow-[0_6px_18px_rgba(26,23,20,0.16)] backdrop-blur">
        <Button type="button" size="sm" className={btn} variant={editing ? 'primary' : 'secondary'} aria-pressed={editing} data-testid="area-edit-toggle" onClick={() => store().setEditing(!editing)}>
          {t(editing ? `${P}.done` : `${P}.edit`)}
        </Button>
        {editing && (
          <>
            <Button type="button" size="sm" className={btn} variant={snapOn ? 'primary' : 'secondary'} aria-pressed={snapOn} data-testid="area-edit-snap" onClick={() => store().toggleSnap()}>
              {t(`${P}.snap`)}
            </Button>
            <Button type="button" size="sm" className={btn} variant="secondary" disabled={!canUndo} data-testid="area-edit-undo" onClick={() => store().undo()}>
              {t(`${P}.undo`)}
            </Button>
            <Button type="button" size="sm" className={btn} variant="secondary" disabled={!canRedo} data-testid="area-edit-redo" onClick={() => store().redo()}>
              {t(`${P}.redo`)}
            </Button>
            <Button
              type="button"
              size="sm"
              className={btn}
              variant={addStep ? 'primary' : 'secondary'}
              aria-pressed={Boolean(addStep)}
              data-testid="area-edit-add-step"
              onClick={() => store().setAddStep(addStep ? null : { kind: kindFor, a: null, b: null, error: null })}
            >
              {t(`${P}.addStep`)}
            </Button>
            {canVertex && (
              <>
                <Button type="button" size="sm" className={btn} variant="secondary" data-testid="area-edit-add-vertex" onClick={() => addVertexCommand()}>
                  {t(`${P}.addVertex`)}
                </Button>
                <Button type="button" size="sm" className={btn} variant="secondary" disabled={!vertex || vertexAtMin} title={!vertex ? t(`${P}.selectVertexHint`) : vertexAtMin ? issueText(t, 'VERTEX_MIN', null) : undefined} data-testid="area-edit-delete-vertex" onClick={() => deleteSelectedVertex()}>
                  {t(`${P}.deleteVertex`)}
                </Button>
              </>
            )}
            {area && (selected?.kind === 'raised' || (ceilingHoles && !(area as { transition?: unknown }).transition)) && shape !== 'split' && shape !== 'band' && (
              <Button type="button" size="sm" className={btn} variant="secondary" data-testid="area-edit-add-hole" onClick={() => addHoleCommand()}>
                {t(`${P}.addHole`)}
              </Button>
            )}
            {conversions.map(({ op, edges, reason }) =>
              edges && edges.length > 1 ? (
                edges.map((edge) => (
                  <Button key={`${op}-${edge}`} type="button" size="sm" className={btn} variant="secondary" data-testid={`area-edit-convert-${op}`} data-edge={edge} onClick={() => convertCommand(op, { edge })}>
                    {t(`${P}.convert.toSplitEdge`, { n: edge + 1 })}
                  </Button>
                ))
              ) : (
                <Button key={op} type="button" size="sm" className={btn} variant="secondary" disabled={Boolean(reason)} title={reason ?? undefined} data-testid={`area-edit-convert-${op}`} onClick={() => convertCommand(op)}>
                  {label(op)}
                </Button>
              ),
            )}
            {area && (
              <Button type="button" size="sm" className={btn} variant="danger" data-testid="area-edit-delete-area" onClick={() => deleteAreaCommand()}>
                {t(`${P}.deleteArea`)}
              </Button>
            )}
          </>
        )}
      </div>
      {editing && !area && !addStep && (
        <p className="pointer-events-none self-start rounded-xl bg-ink-50/90 px-3 py-1.5 text-xs text-ink-700" data-testid="area-edit-hint">
          {t(`${P}.selectHint`)}
        </p>
      )}
      {addStep && (
        <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-2xl bg-ink-50/95 p-2 text-sm shadow" data-testid="area-edit-step-bar">
          {(['raised', 'ceiling'] as const).map((k) => (
            <Button key={k} type="button" size="sm" className={btn} variant={addStep.kind === k ? 'primary' : 'secondary'} aria-pressed={addStep.kind === k} data-testid={`area-edit-step-kind-${k}`} onClick={() => store().setAddStep({ ...addStep, kind: k, error: null })}>
              {t(`${P}.kind.${k}`)}
            </Button>
          ))}
          <span data-testid="area-edit-step-hint">{t(addStep.b ? `${P}.${addStep.kind === 'raised' ? 'pickSide' : 'pickSideCeiling'}` : addStep.a ? `${P}.drawStepSecond` : `${P}.drawStepHint`)}</span>
          {addStep.a && (
            <Button type="button" size="sm" className={btn} variant="secondary" data-testid="area-edit-step-redo" onClick={() => store().setAddStep({ ...addStep, a: null, b: null, error: null })}>
              {t(`${P}.redrawStep`)}
            </Button>
          )}
          <Button type="button" size="sm" className={btn} variant="secondary" data-testid="area-edit-step-cancel" onClick={() => store().setAddStep(null)}>
            {t(`${P}.cancel`)}
          </Button>
          {addStep.error && (
            <p role="alert" className="w-full text-xs text-danger-600" data-testid="area-edit-step-error" data-code={addStep.error.code}>
              {issueText(t, addStep.error.code, addStep.kind, addStep.error.message)}
            </p>
          )}
        </div>
      )}
      {pending && (
        <div role="alert" className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-2xl bg-amber-50 p-2 text-sm shadow" data-testid="area-edit-convert-warning">
          {pending.warnings.map((w) => (
            <span key={w}>{t(`${P}.${w === 'group' ? 'detachedFromGroup' : 'droppedFull'}`)}</span>
          ))}
          <Button type="button" size="sm" className={btn} data-testid="area-edit-convert-continue" onClick={() => convertCommand(pending.op as ConvertOp, { areaId: pending.areaId, ...(pending.edge !== undefined ? { edge: pending.edge } : {}), confirmed: true })}>
            {t(`${P}.convertContinue`)}
          </Button>
          <Button type="button" size="sm" className={btn} variant="secondary" onClick={() => store().setPendingConvert(null)}>
            {t(`${P}.cancel`)}
          </Button>
        </div>
      )}
      {notice && (
        <p role="alert" className="pointer-events-auto self-start rounded-xl bg-danger-50 px-3 py-1.5 text-xs text-danger-600 shadow" data-testid="area-edit-notice" data-code={notice.code}>
          {t(`${P}.reverted`, { reason: issueText(t, notice.code, selected?.kind ?? null, notice.message) })}
        </p>
      )}
      {issues.length > 0 && (
        <ul className="pointer-events-none space-y-1" data-testid="area-edit-issues">
          {issues.slice(0, 3).map((i, k) => (
            <li key={`${i.code}-${k}`} className="self-start rounded-xl bg-danger-50 px-3 py-1.5 text-xs text-danger-600" data-code={i.code}>
              {issueText(t, i.code, selected?.kind ?? null, i.message)}
            </li>
          ))}
        </ul>
      )}
      <AreaEditLive />
      {perfEnabled() && <AreaEditPerfPanel />}
    </div>
  );
}
