import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ceilingAreaOutline, ceilingAreaRegion, ceilingFaces, hasCeilingHoles, minFaceHeightAt, openingsBelowRaisedFloor } from '@keyif/scene-engine';
import type { CeilingArea, RoomDocument, RoomOpening, Vec2 } from '@keyif/scene-schema';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { labelPoint, regionLabelPoint } from '../polygonLabel';
import { useAreaHighlight } from '../areaHighlight.store';
import { useAreaEdit } from '../areaEdit.store';
import { convertCommand } from '../areaEdit/areaEditActions';
import { makeWallLabeler } from '../areaEdit/wallLabelText';
import type { ConvertOp } from '../areaEdit/areaEditDraft';
import { CeilingStepPicker } from './CeilingStepPicker';
import { CeilingTransitionField } from './CeilingTransitionField';
import { defaultRunCm, isFrameIssue, TRANSITION_CODE } from './ceilingTransitionDraft';
import { FrameLipFields, FrameProfileFields } from './FrameProfileFields';
import { frameIssueKey, frameTitleCm, switchSection } from './frameProfileDraft';
import { PresetAdder, PresetFields, usePresetRoom } from './AreaPresets';
import { AreaRowView, GroupRowView, type RowIssue } from './AreaRow';
import {
  addFrameRow,
  addPresetRows,
  addRect,
  addSplitRow,
  applyStepResult,
  atCap,
  detachGroup,
  listItems,
  previewStep,
  removeFrameRow,
  removeGroup,
  removeRow,
  replaceGroupRows,
  rowsByParsed,
  setGroupElevation,
  stepNote,
  uid,
  updateRow,
  type AreaKind,
  type AreaRow,
  type ListDraft,
  type ParsedLists,
} from './areaListDraft';
import type { StepDraft } from './CeilingStepPicker';

const P = 'editor.areaList';
type Issue = RowIssue & { areaId?: string; otherAreaId?: string };
const NO_ISSUES: Issue[] = [];

/**
 * LV-8a: the list editor of one kind (raised floor, or ceiling with its frame as the first row). Rows scroll, a tap on a
 * row highlights its area in the plan, "Basamak ekle" runs the engine's `addStep`. The draft lives in DimensionsTab.
 */
export function AreaListSection({
  kind,
  draft,
  update,
  undo,
  canUndo,
  floorPolygon,
  ceilingHeight,
  parsed,
  issues,
  frameIssues,
  room,
  openings,
  liftDoors,
  onLiftDoors,
  areaEdit = false,
  redo,
  canRedo = false,
  liftAreas,
  onToggleLift,
  frameProfile = false,
  presets = false,
  slabs = false,
}: {
  kind: AreaKind;
  draft: ListDraft;
  update: (next: ListDraft | ((d: ListDraft) => ListDraft), coalesce?: string | null) => void;
  undo: () => void;
  canUndo: boolean;
  floorPolygon: Vec2[];
  ceilingHeight: number;
  parsed: ParsedLists;
  issues: Issue[];
  frameIssues: Issue[];
  room: RoomDocument;
  openings: RoomOpening[];
  liftDoors: boolean;
  onLiftDoors: (lift: boolean) => void;
  /** LV-8b (flag `editor.areaEdit`): named wall labels in the pickers, per-area door lift, redo and row conversions. Off = today's list. */
  areaEdit?: boolean;
  redo?: () => void;
  canRedo?: boolean;
  liftAreas?: ReadonlySet<string>;
  onToggleLift?: (areaId: string) => void;
  /** LV-8d (flag `VITE_FRAME_PROFILE` + list mode): the frame row has the "Kesit" select. Off = today's row; a stored profile is then read-only. */
  frameProfile?: boolean;
  /** LV-8d (flag `VITE_AREA_PRESETS` + list mode): "Hazır şekil ekle" and the preset fields of a group row (ceiling list only). Off = today's list. */
  presets?: boolean;
  /** LV-8d-3 (flag `VITE_AREA_SLABS` + list mode): the "Kalınlık" field of a ceiling area row. Off = no field (a stored thickness is re-sent unchanged). */
  slabs?: boolean;
}) {
  const { t } = useTranslation();
  const raised = kind === 'raised';
  const rows = raised ? draft.raised : draft.ceiling;
  const parsedAreas = raised ? parsed.raised : parsed.ceiling;
  const parsedRows = raised ? parsed.raisedRows : parsed.ceilingRows;
  const highlight = useAreaHighlight();
  const pendingConvert = useAreaEdit((s) => (areaEdit ? s.pendingConvert : null));
  const [adding, setAdding] = useState<StepDraft | null>(null);
  const [addingPreset, setAddingPreset] = useState(false);
  const presetRoom = usePresetRoom(parsed, floorPolygon, ceilingHeight, room);
  useEffect(() => () => useAreaHighlight.getState().clear(), []);

  const stepRoom = useMemo(
    () => ({ floorPolygon, ceilingHeight, raisedAreas: parsed.raised, ceilingAreas: parsed.ceiling, ceilingFrame: parsed.frame ?? undefined }),
    [floorPolygon, ceilingHeight, parsed],
  );
  const wallLabels = useMemo(
    () => (areaEdit ? makeWallLabeler(t as never, { ...room, floorPolygon }) : undefined),
    [areaEdit, t, room, floorPolygon],
  );
  const onConvert = useCallback((key: string, op: ConvertOp) => void convertCommand(op, { areaId: key }), []);
  const preview = useMemo(() => (adding ? previewStep(stepRoom, kind, adding) : null), [adding, stepRoom, kind]);
  const items = useMemo(() => listItems(rows), [rows]);
  const parsedOf = (row: AreaRow) => parsedAreas[parsedRows.indexOf(row)];
  const hiddenKeys = useMemo(() => {
    const hidden = new Set<string>();
    if (raised || parsed.ceiling.length < 2) return hidden;
    const faces = ceilingFaces({ floorPolygon, ceilingHeight, ceilingAreas: parsed.ceiling, ceilingFrame: parsed.frame ?? undefined });
    for (const a of parsed.ceiling) {
      if (a.transition) continue;
      // LV-8b: a ring's label point is never inside a hole (the ceiling there is the main one, not the ring's own).
      const [x, z] = hasCeilingHoles(a) ? regionLabelPoint(ceilingAreaRegion(a)) : labelPoint(ceilingAreaOutline(a));
      const lowest = minFaceHeightAt(faces, x, z);
      if (lowest !== undefined && lowest < ceilingHeight - a.elevation - 1e-6) hidden.add(a.id);
    }
    return hidden;
  }, [raised, parsed, floorPolygon, ceilingHeight]);
  // Per-row issue lists, built once per issue set so memoised rows keep their props.
  const issuesByKey = useMemo(() => {
    const map = new Map<string, Issue[]>();
    for (const i of issues) for (const key of new Set([i.areaId, i.otherAreaId])) if (key) map.set(key, [...(map.get(key) ?? []), i]);
    return map;
  }, [issues]);
  const forRow = (key: string) => issuesByKey.get(key) ?? NO_ISSUES;
  // Openings below each raised area's floor, computed once per change (not per row render).
  const doorsByKey = useMemo(() => {
    const map = new Map<string, number>();
    if (!raised) return map;
    for (const a of parsed.raised) {
      const count = openingsBelowRaisedFloor({ ...room, floorPolygon, openings, raisedAreas: [a] }).length;
      if (count > 0) map.set(a.id, count);
    }
    return map;
  }, [raised, parsed.raised, room, floorPolygon, openings]);
  const setHighlight = highlight.set;
  const onHighlight = useCallback((key: string) => {
    const ids = useAreaHighlight.getState().ids;
    setHighlight(ids.includes(key) ? [] : [key]);
  }, [setHighlight]);
  const dropHighlight = (keys: readonly string[]) => {
    const ids = useAreaHighlight.getState().ids;
    if (ids.some((id) => keys.includes(id))) setHighlight(ids.filter((id) => !keys.includes(id)));
  };
  const onDelete = useCallback((key: string) => {
    dropHighlight([key]);
    update((d) => removeRow(d, kind, key));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [update, kind]);
  const onRowChange = useCallback(
    (key: string, patch: Partial<AreaRow>, coalesce: string) => update((d) => updateRow(d, kind, key, patch), coalesce),
    [update, kind],
  );

  const cap = atCap(draft, kind);
  const levelOf = (row: AreaRow) => {
    const a = parsedOf(row) ?? row.base;
    return raised ? Math.round(a.elevation * 100) : Math.round((ceilingHeight - a.elevation) * 100);
  };

  return (
    <section className="min-w-0 space-y-3 border-t border-ink-200 pt-4" aria-label={t(raised ? 'editor.raisedArea.title' : 'editor.ceilingArea.title')} data-testid={`area-list-${kind}`}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink-900">{t(`${P}.${raised ? 'raisedTitle' : 'ceilingTitle'}`)}</h3>
        <div className="flex gap-2">
          {canUndo && (
            <Button type="button" size="sm" variant="secondary" className="min-h-11" data-testid="area-undo" onClick={undo}>
              {t(`${P}.undo`)}
            </Button>
          )}
          {areaEdit && canRedo && redo && (
            <Button type="button" size="sm" variant="secondary" className="min-h-11" data-testid="area-redo" onClick={redo}>
              {t('editor.areaEdit.redo')}
            </Button>
          )}
        </div>
      </div>
      {!raised && draft.frame && (
        <div className="space-y-2 rounded-xl border border-ink-200 bg-white px-3 py-2" data-testid="area-frame-row">
          <p className="text-sm font-medium text-ink-900">{t(`${P}.rowFrame`, { cm: frameTitleCm(draft.frame) })}</p>
          {Array.isArray(draft.frame.stored?.profile) && !frameProfile ? (
            // LV-8d: this build cannot edit a profile; the row says so and sends nothing (the stored profile stays).
            <>
              <p className="text-sm text-ink-700" data-testid="frame-profile-readonly">{t('editor.ceilingFrame.readOnly')}</p>
              {/* A room whose outline shrank so the stored ring no longer fits blocks the save: say why, even though nothing here is editable. */}
              {frameIssues.filter((i) => i.code !== TRANSITION_CODE && isFrameIssue(i)).map((i, k) => (
                <p key={k} role="alert" className="text-xs text-danger-600" data-code={i.code} data-reason={i.reason}>{t(frameIssueKey(i), { defaultValue: i.message ?? '' })}</p>
              ))}
            </>
          ) : (
            <>
              {frameProfile && (
                <FrameProfileFields
                  row={draft.frame}
                  onSection={(section) => update((d) => ({ ...d, frame: d.frame && { ...d.frame, ...switchSection(d.frame, section) } }))}
                  onRow={(patch, coalesce) => update((d) => ({ ...d, frame: d.frame && { ...d.frame, ...patch } }), coalesce)}
                />
              )}
              {(draft.frame.section ?? 'PLAIN') === 'PLAIN' && (
                <>
                  <div className="grid min-w-0 grid-cols-2 gap-3">
                    <Field className="min-w-0" label={t('editor.ceilingFrame.width')} type="number" inputMode="decimal" step="1" min="1" value={draft.frame.width}
                      onChange={(e) => update((d) => ({ ...d, frame: d.frame && { ...d.frame, width: e.target.value } }), 'frame:width')} />
                    <Field className="min-w-0" label={t('editor.ceilingFrame.elevation')} type="number" inputMode="decimal" step="1" min="2" value={draft.frame.elevation}
                      onChange={(e) => update((d) => ({ ...d, frame: d.frame && { ...d.frame, elevation: e.target.value } }), 'frame:elevation')} />
                  </div>
                  <CeilingTransitionField
                    mode="frame"
                    draft={draft.frame.transition}
                    drop={Number(draft.frame.elevation) > 0 ? Number(draft.frame.elevation) / 100 : null}
                    frameWidth={Number(draft.frame.width) > 0 ? Number(draft.frame.width) / 100 : null}
                    fullDepth={null}
                    defaultRun={defaultRunCm(Number(draft.frame.elevation), Number(draft.frame.width))}
                    hasIssue={frameIssues.some((i) => i.code === TRANSITION_CODE)}
                    onChange={(transition) => update((d) => ({ ...d, frame: d.frame && { ...d.frame, transition } }), 'frame:transition')}
                  />
                </>
              )}
              {frameProfile && (
                <FrameLipFields row={draft.frame} onRow={(patch, coalesce) => update((d) => ({ ...d, frame: d.frame && { ...d.frame, ...patch } }), coalesce)} />
              )}
              {parsed.frameError === 'numbers' && (
                <p role="alert" className="text-xs text-danger-600">{t((draft.frame.section ?? 'PLAIN') === 'PLAIN' ? 'editor.ceilingFrame.invalidNumbers' : 'editor.ceilingFrame.profile.invalidNumbers')}</p>
              )}
              {(parsed.frameError === 'lipSlope' || parsed.frameError === 'lipDrop') && (
                <p role="alert" className="text-xs text-danger-600" data-testid="frame-lip-error">{t(`editor.ceilingFrame.profile.lip.errors.${parsed.frameError}`)}</p>
              )}
              {frameIssues.filter((i) => i.code !== TRANSITION_CODE && isFrameIssue(i)).map((i, k) => (
                <p key={k} role="alert" className="text-xs text-danger-600" data-code={i.code} data-reason={i.reason}>{t(frameIssueKey(i), { defaultValue: i.message ?? '' })}</p>
              ))}
              <Button type="button" size="sm" variant="secondary" data-testid="area-frame-remove" onClick={() => update((d) => removeFrameRow(d))}>
                {t(`${P}.remove`)}
              </Button>
            </>
          )}
        </div>
      )}
      {rows.length === 0 && !(draft.frame && !raised) && <p className="text-xs text-ink-500" data-testid="area-list-empty">{t(`${P}.empty`)}</p>}
      {rows.length > 0 && <p className="text-xs text-ink-500">{t(`${P}.removeNote`)}</p>}
      <ul className="max-h-80 min-w-0 space-y-2 overflow-y-auto" style={{ touchAction: 'pan-y' }} data-testid="area-list-rows">
        {items.map((item) => {
          if (item.type === 'group') {
            const first = item.rows[0]!;
            const label = item.preset
              ? t(`editor.areaPreset.${item.preset.kind}`, { defaultValue: t(`${P}.rowGroup`, { count: item.rows.length }), count: item.rows.length })
              : t(`${P}.rowGroup`, { count: item.rows.length });
            const mixed = item.rows.some((r) => r.elevation !== first.elevation);
            return (
              <GroupRowView
                key={`g-${item.groupId}`}
                group={item}
                common={{
                  kind,
                  n: rows.indexOf(first) + 1,
                  levelCm: levelOf(first),
                  highlighted: item.rows.every((r) => highlight.ids.includes(r.key)),
                  onHighlight: () => setHighlight(item.rows.map((r) => r.key)),
                  onDelete: () => {
                    dropHighlight(item.rows.map((r) => r.key));
                    update((d) => removeGroup(d, kind, item.groupId));
                  },
                }}
                mixed={mixed}
                onElevation={(text) => update((d) => setGroupElevation(d, kind, item.groupId, text), `g:${item.groupId}`)}
                label={label}
                {...(presets && !raised && item.preset
                  ? {
                      extra: (
                        <PresetFields
                          key={item.groupId}
                          groupId={item.groupId}
                          preset={item.rows.find((r) => r.base.preset)!.base.preset!}
                          dropMetres={Number(first.elevation) > 0 && Number.isFinite(Number(first.elevation)) ? Math.round(Number(first.elevation) * 10) / 1000 : null}
                          presetRoom={presetRoom}
                          room={room}
                          rowsOk={parsed.ok}
                          onRegenerate={(areas, coalesce) => update((d) => replaceGroupRows(d, kind, item.groupId, areas), coalesce)}
                        />
                      ),
                    }
                  : {})}
                heightText={first.elevation}
                issues={item.rows.flatMap((r) => forRow(r.key))}
                onDetach={() => update((d) => detachGroup(d, kind, item.groupId))}
              />
            );
          }
          const { row } = item;
          const area = parsedOf(row);
          const note = area ? stepNote(stepRoom, kind, area) : null;
          return (
            <AreaRowView
              key={row.key}
              row={row}
              common={{ kind, n: rows.indexOf(row) + 1, levelCm: levelOf(row), highlighted: highlight.ids.includes(row.key) }}
              floorPolygon={floorPolygon}
              ceilingHeight={ceilingHeight}
              parsedArea={(area as CeilingArea | undefined) ?? null}
              error={parsed.errors[row.key]}
              issues={forRow(row.key)}
              rise={note ? note.rise : null}
              hiddenUnder={hiddenKeys.has(row.key)}
              slabs={slabs}
              doorsBelow={doorsByKey.get(row.key) ?? 0}
              liftDoors={areaEdit && liftAreas ? liftAreas.has(row.key) : liftDoors}
              onLiftDoors={onLiftDoors}
              {...(areaEdit ? { onToggleLift, onConvert, wallLabels } : {})}
              onChange={onRowChange}
              onHighlight={onHighlight}
              onDelete={onDelete}
            />
          );
        })}
      </ul>
      {pendingConvert && pendingConvert.kind === kind && (
        <div className="space-y-2" data-testid="area-row-convert-warning">
          {pendingConvert.warnings.map((w) => (
            <Alert key={w} tone="info">{t(`editor.areaEdit.${w === 'group' ? 'detachedFromGroup' : 'droppedFull'}`)}</Alert>
          ))}
          <div className="flex gap-2">
            <Button type="button" size="sm" className="min-h-11" data-testid="area-row-convert-continue" onClick={() => convertCommand(pendingConvert.op as ConvertOp, { areaId: pendingConvert.areaId, ...(pendingConvert.edge !== undefined ? { edge: pendingConvert.edge } : {}), confirmed: true })}>
              {t('editor.areaEdit.convertContinue')}
            </Button>
            <Button type="button" size="sm" variant="secondary" className="min-h-11" onClick={() => useAreaEdit.getState().setPendingConvert(null)}>
              {t(`${P}.cancel`)}
            </Button>
          </div>
        </div>
      )}
      {adding && (
        <div className="space-y-3 rounded-xl border border-ink-200 p-3" data-testid="area-add-step">
          <CeilingStepPicker
            floorPolygon={floorPolygon}
            draft={adding}
            i18nPrefix={`${P}.stepPicker`}
            showSlopeHint={false}
            {...(wallLabels ? { wallLabels } : {})}
            onChange={setAdding}
          />
          {!parsed.ok && <Alert tone="info">{t(`${P}.stepFixRows`)}</Alert>}
          {parsed.ok && preview && !preview.result.ok && (
            <Alert tone="danger">
              <span data-testid="area-add-step-error" data-code={preview.result.code}>
                {t(`editor.${raised ? 'raisedArea' : 'ceilingArea'}.errors.${preview.result.code}`, { defaultValue: preview.result.message })}
              </span>
            </Alert>
          )}
          {parsed.ok && preview?.result.ok && (
            <p className="text-sm text-ink-700" data-testid="area-add-step-levels">
              {t(`${P}.stepHost.${preview.host}`)} · {t(`${P}.stepLevels`, { levels: preview.levels.join(' / ') })}
            </p>
          )}
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              data-testid="area-add-step-apply"
              aria-disabled={!(parsed.ok && preview?.result.ok) ? true : undefined}
              onClick={() => {
                if (!parsed.ok || !preview?.result.ok) return;
                const result = preview.result;
                update((d) => applyStepResult(d, kind, rowsByParsed(parsedRows, parsedAreas), result));
                useAreaHighlight.getState().clear();
                setAdding(null);
              }}
            >
              {t(`${P}.addStepApply`)}
            </Button>
            <Button type="button" size="sm" variant="secondary" onClick={() => setAdding(null)}>
              {t(`${P}.cancel`)}
            </Button>
          </div>
        </div>
      )}
      {presets && !raised && addingPreset && (
        <PresetAdder
          presetRoom={presetRoom}
          room={room}
          rowsOk={parsed.ok}
          onAdd={(areas) => {
            update((d) => addPresetRows(d, areas));
            setAddingPreset(false);
          }}
          onClose={() => setAddingPreset(false)}
        />
      )}
      {cap && <p className="text-xs text-ink-500" data-testid="area-limit">{t(`${P}.limit`, { count: rows.length })}</p>}
      <div className="sticky bottom-0 flex flex-wrap gap-2 bg-white py-2" data-testid="area-add-buttons">
        <Button type="button" size="sm" className="min-h-11" disabled={cap} data-testid="area-add-rect" onClick={() => update((d) => addRect(d, kind, floorPolygon))}>
          {t(`${P}.${raised ? 'addRect' : 'addCustom'}`)}
        </Button>
        <Button type="button" size="sm" className="min-h-11" disabled={cap} data-testid="area-add-side" onClick={() => update((d) => addSplitRow(d, kind))}>
          {t(`${P}.${raised ? 'addSide' : 'addDiagonal'}`)}
        </Button>
        <Button
          type="button"
          size="sm"
          className="min-h-11"
          disabled={cap}
          data-testid="area-add-step-open"
          onClick={() => setAdding({ id: uid(), a: null, b: null, side: null, elevation: '15' })}
        >
          {t(`${P}.addStep`)}
        </Button>
        {presets && !raised && (
          <Button type="button" size="sm" className="min-h-11" disabled={cap} data-testid="area-add-preset-open" onClick={() => setAddingPreset(true)}>
            {t('editor.areaPreset.add')}
          </Button>
        )}
        {!raised && !draft.frame && (
          <Button type="button" size="sm" className="min-h-11" data-testid="area-add-frame" onClick={() => update((d) => addFrameRow(d))}>
            {t(`${P}.addFrame`)}
          </Button>
        )}
      </div>
    </section>
  );
}
