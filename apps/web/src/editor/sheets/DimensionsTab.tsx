import { refreshRoom } from '../refreshRoom';
import type { RoomView } from '../../rooms/rooms.api';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  deriveSplitRegion,
  openingsOverlap,
  polygonArea,
  remapWallSpans,
  resizeRectangleKeepingVertices,
  validateCeilingAreas,
  validateRaisedAreas,
  wallsOf,
  type CeilingAreaIssue,
  type RaisedAreaIssue,
  type StructureIssue,
} from '@keyif/scene-engine';
import { type CeilingArea, type CeilingFrame, type RaisedArea, type RoomDocument, type RoomOpening, type Vec2 } from '@keyif/scene-schema';
import { isApiError } from '../../api/client';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { useUpdateRoom } from '../../rooms/rooms.api';
import { useRoom } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { toOpeningInput } from '../openingInput';
import { resizeOpenings } from '../resizeOpenings';
import { toErrorText } from '../../lib/errorText';
import { CeilingStepPicker, StepGoneAlert, type StepDraft } from './CeilingStepPicker';
import { CeilingTransitionSection } from './CeilingTransitionField';
import {
  applyDropTransition,
  draftFromTransition,
  isFrameIssue,
  switchDropMode,
  withoutTransitionIssues,
  withTransitionKey,
  type TransitionDraft,
} from './ceilingTransitionDraft';

const cm = (m: number) => String(Math.round(m * 100));
type AreaDraft = {
  /** A free outline (no step line) has no rectangle fields: it is kept as saved and only its drop is edited. */
  source?: CeilingArea;
  id: string;
  x: string;
  z: string;
  width: string;
  depth: string;
  elevation: string;
  /** LV-5e: the "Geçiş" choice; absent means a vertical riser. */
  transition?: TransitionDraft;
};
const toDraft = (area: RaisedArea & Partial<Pick<CeilingArea, 'polygon'>>): AreaDraft => ({
  ...(area.polygon ? { source: area as CeilingArea } : {}),
  id: area.id,
  x: cm(area.x),
  z: cm(area.z),
  width: cm(area.width),
  depth: cm(area.depth),
  elevation: cm(area.elevation),
});
const areaKeys = ['x', 'z', 'width', 'depth', 'elevation'] as const;

function parseArea(draft: AreaDraft): RaisedArea | null {
  const values = areaKeys.map((key) => Number(draft[key]) / 100);
  if (
    areaKeys.some((key) => draft[key].trim() === '') ||
    values.some((value) => !Number.isFinite(value)) ||
    values[2]! <= 0 ||
    values[3]! <= 0 ||
    values[4]! <= 0
  )
    return null;
  return {
    id: draft.id,
    x: values[0]!,
    z: values[1]!,
    width: values[2]!,
    depth: values[3]!,
    elevation: values[4]!,
  };
}

/** A rectangle draft parses from its fields; a free outline keeps its polygon and takes only the edited drop. */
function parseAreaDraft(draft: AreaDraft): CeilingArea | null {
  if (!draft.source) return parseArea(draft);
  const elevation = Number(draft.elevation) / 100;
  if (draft.elevation.trim() === '' || !Number.isFinite(elevation) || elevation <= 0) return null;
  return { ...draft.source, elevation };
}

// Whole-room ceiling frame ("asma tavan", task 15 follow-up): a border of `width` around the
// room's own walls drops by `elevation`, automatically following the room's shape — no position or
// size of its own, unlike a positioned ceiling/floor area.
type FrameDraft = { width: string; elevation: string; transition?: TransitionDraft };
const toFrameDraft = (frame: CeilingFrame): FrameDraft => ({
  width: cm(frame.width),
  elevation: cm(frame.elevation),
  transition: draftFromTransition(frame.transition),
});
function parseFrame(draft: FrameDraft): CeilingFrame | null {
  const width = Number(draft.width) / 100;
  const elevation = Number(draft.elevation) / 100;
  if (draft.width.trim() === '' || draft.elevation.trim() === '') return null;
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(elevation) || elevation <= 0) {
    return null;
  }
  return { width, elevation };
}

// One "Alçak tavan alanı" section covers both dropped-ceiling styles (task 15 follow-up, second
// redesign): a positioned rectangle, or a whole-room frame — never both at once, so this is a
// single draft with a `mode` tag rather than two independent ones.
// A diagonal step (LV-5c) is a third mode: its draft is the two line points, the dropping side and the drop.
type CeilingDropDraft =
  | { mode: 'area'; area: AreaDraft }
  | { mode: 'frame'; frame: FrameDraft }
  | { mode: 'step'; step: StepDraft };
const defaultStepDraft = (): StepDraft => ({ id: crypto.randomUUID(), a: null, b: null, side: null, elevation: '15' });

/** The draft for a saved ceiling area: a step line round-trips as a step, everything else as before. */
function draftFromCeilingArea(area: CeilingArea): CeilingDropDraft {
  if (area.split) {
    return {
      mode: 'step',
      step: {
        id: area.id,
        // The saved line is kept exactly: it is only snapped when the user moves a point.
        a: { p: area.split.a },
        b: { p: area.split.b },
        side: area.split.side,
        elevation: cm(area.elevation),
        transition: draftFromTransition(area.transition),
      },
    };
  }
  return { mode: 'area', area: { ...toDraft(area), transition: draftFromTransition(area.transition) } };
}
function initialDropDraft(document: RoomDocument | null | undefined): CeilingDropDraft | null {
  if (document?.ceilingFrame) return { mode: 'frame', frame: toFrameDraft(document.ceilingFrame) };
  if (document?.ceilingAreas[0]) return draftFromCeilingArea(document.ceilingAreas[0]);
  return null;
}

/**
 * The area a step draft stands for on `floorPolygon`: the region and bounding rectangle the server derives from the
 * same line. `null` while the draft is incomplete or its drop is not a positive number; `'split'` when the line no
 * longer cuts the room into two pieces.
 */
function parseStep(draft: StepDraft, floorPolygon: readonly Vec2[]): CeilingArea | null | 'split' {
  const elevation = Number(draft.elevation) / 100;
  if (!draft.a || !draft.b) return null;
  // The line is checked before the side: a line that does not cut the room is reported whether or not a side is chosen.
  const region = deriveSplitRegion(floorPolygon, { a: draft.a.p, b: draft.b.p, side: draft.side ?? 1 });
  if (!region.ok) return 'split';
  if (!draft.side) return null;
  const split = { a: draft.a.p, b: draft.b.p, side: draft.side };
  if (draft.elevation.trim() === '' || !Number.isFinite(elevation) || elevation <= 0) return null;
  const xs = region.polygon.map((p) => p[0]);
  const zs = region.polygon.map((p) => p[1]);
  return {
    id: draft.id,
    x: Math.min(...xs),
    z: Math.min(...zs),
    width: Math.max(...xs) - Math.min(...xs),
    depth: Math.max(...zs) - Math.min(...zs),
    elevation,
    polygon: region.polygon,
    split,
  };
}
const defaultAreaDraft = (xs: number[], zs: number[]): AreaDraft => ({
  id: crypto.randomUUID(),
  x: '0',
  z: '0',
  width: cm(Math.min(1, (Math.max(...xs) - Math.min(...xs)) / 2)),
  depth: cm(Math.min(1, (Math.max(...zs) - Math.min(...zs)) / 2)),
  elevation: '15',
});
const defaultFrameDraft = (): FrameDraft => ({ width: '30', elevation: '15' });

function isAxisAlignedRect(polygon: Vec2[]): boolean {
  if (polygon.length !== 4) return false;
  return wallsOf(polygon).every((w) => Math.abs(w.dir[0]) < 1e-6 || Math.abs(w.dir[1]) < 1e-6);
}

/** Moves the end point of wall `index` so the wall becomes `length` metres long (same rule as the configurator). */
function withWallLength(polygon: Vec2[], index: number, length: number): Vec2[] {
  const wall = wallsOf(polygon)[index];
  if (!wall) return polygon;
  const next = [...polygon] as Vec2[];
  next[(index + 1) % next.length] = [
    wall.start[0] + wall.dir[0] * length,
    wall.start[1] + wall.dir[1] * length,
  ];
  return next;
}

/**
 * The saved room plus the unconfirmed draft opening, carried over the resize like refreshRoom does: remapped with the
 * same rule as the saved openings (rectangle only) and kept when it still fits its wall without an overlap, else null.
 */
function withDraft(document: RoomDocument, draft: RoomOpening, from: readonly Vec2[] | null): RoomDocument | null {
  const [moved] = from ? remapWallSpans(from, document.floorPolygon, [draft]) : [draft];
  const wall = wallsOf(document.floorPolygon)[moved!.wallIndex];
  const fits =
    wall &&
    moved!.offset >= 0 &&
    moved!.offset + moved!.width <= wall.length + 1e-6 &&
    document.openings.every((o) => o.wallIndex !== moved!.wallIndex || !openingsOverlap(o, moved!));
  return fits ? { ...document, openings: [...document.openings, moved!] } : null;
}

/**
 * "Ölçüler" tab of the room panel: rename the room, change width/depth (rectangles) or single wall
 * lengths (free-form), and the ceiling height. Saves through PATCH /rooms/:id and re-validates the scene.
 */
export function DimensionsTab() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const room = useEditorStore((s) => s.room);
  const roomId = useEditorStore((s) => s.roomId);
  const setRoom = useEditorStore((s) => s.setRoom);
  const draftOpeningId = useEditorStore((s) => s.draftOpeningId);
  const cancelOpeningDraft = useEditorStore((s) => s.cancelOpeningDraft);
  const roomQuery = useRoom(roomId ?? undefined);
  const update = useUpdateRoom();

  const initial = room?.floorPolygon ?? [];
  const rect = isAxisAlignedRect(initial);
  const xs = initial.map((p) => p[0]);
  const zs = initial.map((p) => p[1]);
  const [name, setName] = useState<string | null>(null);
  const [widthCm, setWidthCm] = useState(cm(Math.max(...xs) - Math.min(...xs)));
  const [depthCm, setDepthCm] = useState(cm(Math.max(...zs) - Math.min(...zs)));
  const [ceilingCm, setCeilingCm] = useState(cm(room?.ceilingHeight ?? 2.7));
  const [polygon, setPolygon] = useState<Vec2[]>(initial);
  const [wallCm, setWallCm] = useState<string[]>(() => wallsOf(initial).map((w) => cm(w.length)));
  const [fieldError, setFieldError] = useState('');
  const [areaDraft, setAreaDraft] = useState<AreaDraft | null>(() =>
    room?.raisedAreas[0] ? toDraft(room.raisedAreas[0]) : null,
  );
  const [serverAreaIssues, setServerAreaIssues] = useState<{ code: string; message: string }[]>([]);
  const [ceilingDropDraft, setCeilingDropDraft] = useState<CeilingDropDraft | null>(() => initialDropDraft(room));
  const [serverCeilingAreaIssues, setServerCeilingAreaIssues] = useState<
    { code: string; message: string; areaId?: string }[]
  >([]);
  const [serverFrameIssues, setServerFrameIssues] = useState<{ code: string; message: string; areaId?: string }[]>(
    [],
  );
  const [focusStep, setFocusStep] = useState(false);
  const [saved, setSaved] = useState(false);
  const [movedOpenings, setMovedOpenings] = useState(0);
  const [draftCancelled, setDraftCancelled] = useState(false);

  if (!room || !roomId) return null;

  const nextPolygon = (): Vec2[] | null => {
    if (rect) {
      const w = Number(widthCm) / 100;
      const d = Number(depthCm) / 100;
      if (!Number.isFinite(w) || !Number.isFinite(d) || w < 1 || w > 30 || d < 1 || d > 30)
        return null;
      // Vertex by vertex (P3-2f §5.5 point 1): every wall index, and so every opening, rail and wall item, keeps its side.
      return resizeRectangleKeepingVertices(room.floorPolygon, w, d);
    }
    return polygon;
  };
  // Openings stay where they are in the room; a shorter wall moves them back or blocks the save (§5.5 points 2, 5).
  // The unconfirmed draft opening is not part of the saved room: it is left out here and carried over after the save.
  const savedOpenings = room.openings.filter((o) => o.id !== draftOpeningId);
  const resizedOpenings = (floorPolygon: Vec2[] | null) =>
    rect && floorPolygon ? resizeOpenings(savedOpenings, room.floorPolygon, floorPolygon) : null;

  const applyWall = (index: number) => {
    const length = Number(wallCm[index]) / 100;
    if (!Number.isFinite(length) || length < 0.1 || length > 30) return;
    const next = withWallLength(polygon, index, length);
    setPolygon(next);
    setWallCm(wallsOf(next).map((w) => cm(w.length)));
  };

  const save = async () => {
    setSaved(false);
    setMovedOpenings(0);
    setDraftCancelled(false);
    setFieldError('');
    setServerAreaIssues([]);
    setServerCeilingAreaIssues([]);
    setServerFrameIssues([]);
    const ceiling = Number(ceilingCm) / 100;
    const floorPolygon = nextPolygon();
    if (!floorPolygon || !Number.isFinite(ceiling) || ceiling < 2 || ceiling > 6) {
      setFieldError(t('rooms.validation.dimensions'));
      return;
    }
    const raised = areaDraft ? parseArea(areaDraft) : null;
    if (areaDraft && !raised) {
      setFieldError(t('editor.raisedArea.invalidNumbers'));
      return;
    }
    const step = ceilingDropDraft?.mode === 'step' ? parseStep(ceilingDropDraft.step, floorPolygon) : null;
    const dropped = ceilingDropDraft?.mode === 'area' ? parseAreaDraft(ceilingDropDraft.area) : step && step !== 'split' ? step : null;
    if (ceilingDropDraft?.mode === 'step' && !dropped) {
      setFieldError(t(step === 'split' ? 'editor.ceilingStep.errors.CEILING_SPLIT_INVALID' : 'editor.ceilingStep.invalidNumbers'));
      return;
    }
    if (ceilingDropDraft?.mode === 'area' && !dropped) {
      setFieldError(t('editor.ceilingArea.invalidNumbers'));
      return;
    }
    const frame = ceilingDropDraft?.mode === 'frame' ? parseFrame(ceilingDropDraft.frame) : null;
    if (ceilingDropDraft?.mode === 'frame' && !frame) {
      setFieldError(t('editor.ceilingFrame.invalidNumbers'));
      return;
    }
    // LV-5e: the draft's slope goes onto the parsed area / frame; a run that is not a number stops the save here.
    const sendable = applyDropTransition(ceilingDropDraft, dropped, frame);
    if (!sendable) {
      setFieldError(t('editor.ceilingTransition.errors.run'));
      return;
    }
    const raisedAreas = raised ? [raised] : [];
    const ceilingAreas = sendable.dropped ? [sendable.dropped] : [];
    const areaIssues = validateRaisedAreas({ floorPolygon, ceilingHeight: ceiling, raisedAreas });
    if (areaIssues.length > 0) return;
    const ceilingAreaIssues = validateCeilingAreas({
      floorPolygon,
      ceilingHeight: ceiling,
      ceilingAreas,
      raisedAreas,
      ceilingFrame: sendable.frame ?? undefined,
    });
    if (ceilingAreaIssues.length > 0) return;
    const resized = resizedOpenings(floorPolygon);
    if (resized && (resized.tooWide > 0 || resized.overlapping > 0)) return;
    const fromPolygon = room.floorPolygon;
    const draft = room.openings.find((o) => o.id === draftOpeningId);
    try {
      const result = await update.mutateAsync({
        id: roomId,
        input: {
          baseUpdatedAt: qc.getQueryData<RoomView>(['room', roomId])?.updatedAt,
          name: name !== null && name.trim() && name.trim() !== roomQuery.data?.name ? name.trim() : undefined,
          ceilingHeight: ceiling,
          floorPolygon,
          raisedAreas,
          // LV-5e: the `transition` key is always sent (the value, or null for "Dik"), so a slope is never kept by accident.
          ceilingAreas: ceilingAreas.map(withTransitionKey),
          ceilingFrame: sendable.frame && withTransitionKey(sendable.frame),
          // Without `openings` the API keeps the stored offsets, so a remap is sent in full, with every id (§5.5 point 3).
          ...(resized?.changed ? { openings: resized.openings.map(toOpeningInput) } : {}),
        },
      });
      qc.setQueryData(['room', roomId], result);
      // Only the rectangle resize moves the open design's curtain rails with their windows (§5.5 point 4).
      const remap = rect ? { wallSpanRemap: { from: fromPolygon, to: result.document.floorPolygon } } : undefined;
      const kept = draft ? withDraft(result.document, draft, rect ? fromPolygon : null) : null;
      if (draft && !kept) {
        cancelOpeningDraft();
        setDraftCancelled(true);
      }
      setRoom(kept ?? result.document, remap);
      setPolygon(result.document.floorPolygon);
      setWallCm(wallsOf(result.document.floorPolygon).map((w) => cm(w.length)));
      setAreaDraft(result.document.raisedAreas[0] ? toDraft(result.document.raisedAreas[0]) : null);
      setCeilingDropDraft(initialDropDraft(result.document));
      setSaved(true);
      setMovedOpenings(resized?.moved ?? 0);
      setName(null);
    } catch (error) {
      if (isApiError(error) && error.statusCode === 409) {
        let cancelled: boolean;
        try { cancelled = await refreshRoom(qc, roomId); } catch {
          setFieldError(`${t('apiErrors.CONFLICT')} ${t('editor.conflictReloadHint')}`);
          return;
        }
        const refreshed = useEditorStore.getState().room!;
        const reset = rect !== isAxisAlignedRect(refreshed.floorPolygon) || room.floorPolygon.length !== refreshed.floorPolygon.length;
        if (reset) {
          const next = refreshed.floorPolygon;
          setName(null);
          setWidthCm(cm(Math.max(...next.map(([x]) => x)) - Math.min(...next.map(([x]) => x))));
          setDepthCm(cm(Math.max(...next.map(([, z]) => z)) - Math.min(...next.map(([, z]) => z))));
          setCeilingCm(cm(refreshed.ceilingHeight));
          setPolygon(next);
          setWallCm(wallsOf(next).map((wall) => cm(wall.length)));
          setAreaDraft(refreshed.raisedAreas[0] ? toDraft(refreshed.raisedAreas[0]) : null);
          setCeilingDropDraft(initialDropDraft(refreshed));
        }
        setFieldError(`${reset ? t('editor.roomFieldsReset') : toErrorText(t, error)}${cancelled ? ` ${t('editor.draftOpeningCancelled')}` : ''}`);
        return;
      }
      if (
        isApiError(error) &&
        error.code === 'RAISED_AREA_INVALID' &&
        Array.isArray(error.details)
      ) {
        setServerAreaIssues(error.details as RaisedAreaIssue[]);
      } else if (
        isApiError(error) &&
        error.code === 'CEILING_AREA_INVALID' &&
        Array.isArray(error.details)
      ) {
        const details = error.details as CeilingAreaIssue[];
        // A frame issue has no areaId (LV-5e): routed by that, not only by the CEILING_FRAME code prefix.
        setServerCeilingAreaIssues(details.filter((d) => !isFrameIssue(d)));
        setServerFrameIssues(details.filter(isFrameIssue));
      } else if (
        isApiError(error) &&
        error.code === 'STRUCTURE_INVALID' &&
        Array.isArray(error.details) &&
        error.details.length > 0
      ) {
        // The new size leaves a column / interior wall outside the room or over a door (task 40).
        const issue = error.details[0] as StructureIssue;
        const kind = room.structures?.find((s) => s.id === issue.structureId)?.kind ?? 'COLUMN';
        const reason = t(
          issue.code === 'STRUCTURE_SIZE_RANGE'
            ? `editor.structures.errors.STRUCTURE_SIZE_RANGE_${kind}`
            : `editor.structures.errors.${issue.code}`,
          { defaultValue: error.message },
        );
        setFieldError(t('editor.structures.blocksResize', { reason }));
      } else {
        setFieldError(toErrorText(t, error, 'editor.raisedArea'));
      }
    }
  };

  const area = polygonArea(nextPolygon() ?? room.floorPolygon);
  const openingPlan = resizedOpenings(nextPolygon());
  const parsedArea = areaDraft ? parseArea(areaDraft) : null;
  const draftCeiling = Number(ceilingCm) / 100;
  const raisedIssues =
    parsedArea && Number.isFinite(draftCeiling)
      ? validateRaisedAreas({
          floorPolygon: nextPolygon() ?? room.floorPolygon,
          ceilingHeight: draftCeiling,
          raisedAreas: [parsedArea],
        })
      : [];
  const displayAreaIssues = [...raisedIssues, ...serverAreaIssues];
  const stepResult = ceilingDropDraft?.mode === 'step' ? parseStep(ceilingDropDraft.step, nextPolygon() ?? room.floorPolygon) : null;
  const stepDoesNotFit = stepResult === 'split';
  const parsedCeilingArea =
    ceilingDropDraft?.mode === 'area'
      ? parseAreaDraft(ceilingDropDraft.area)
      : stepResult && stepResult !== 'split'
        ? stepResult
        : null;
  const parsedFrame = ceilingDropDraft?.mode === 'frame' ? parseFrame(ceilingDropDraft.frame) : null;
  // LV-5e: the precheck runs on the draft WITH its slope; a run that is not a number is shown by the Geçiş field.
  const checked = applyDropTransition(ceilingDropDraft, parsedCeilingArea, parsedFrame);
  const runInvalid = !checked;
  const prechecked = checked ?? { dropped: parsedCeilingArea, frame: parsedFrame };
  const combinedCeilingIssues =
    (prechecked.dropped || prechecked.frame) && Number.isFinite(draftCeiling)
      ? validateCeilingAreas({
          floorPolygon: nextPolygon() ?? room.floorPolygon,
          ceilingHeight: draftCeiling,
          ceilingAreas: prechecked.dropped ? [prechecked.dropped] : [],
          raisedAreas: parsedArea ? [parsedArea] : [],
          ceilingFrame: prechecked.frame ?? undefined,
        })
      : [];
  const displayCeilingAreaIssues = [
    ...combinedCeilingIssues.filter((i) => !isFrameIssue(i)),
    ...serverCeilingAreaIssues,
  ];
  // The step's line no longer fits the room (an edit here, or the server's 400): move it or remove it, never drop it silently.
  const savedStepId = room.ceilingAreas[0]?.split ? room.ceilingAreas[0].id : null;
  const isSavedStep = ceilingDropDraft?.mode === 'step' && ceilingDropDraft.step.id === savedStepId;
  const stepGone =
    ceilingDropDraft?.mode === 'step' &&
    ((stepDoesNotFit && isSavedStep) || displayCeilingAreaIssues.some((i) => i.code === 'CEILING_SPLIT_INVALID'));
  // A free outline that the new room no longer holds (the server shifts it rigidly): only removing it is offered.
  const outlineGone =
    ceilingDropDraft?.mode === 'area' &&
    Boolean(ceilingDropDraft.area.source) &&
    displayCeilingAreaIssues.some((i) => i.code === 'CEILING_AREA_OUTSIDE' || i.code === 'CEILING_POLYGON_INVALID');
  // Slope problems are shown by the "Geçiş" control itself, not twice.
  const plainAreaIssues = withoutTransitionIssues(displayCeilingAreaIssues);
  const stepIssues = plainAreaIssues.filter((i) => i.code !== 'CEILING_SPLIT_INVALID');
  const displayFrameIssues = [
    ...combinedCeilingIssues.filter(isFrameIssue),
    ...serverFrameIssues,
  ];
  const plainFrameIssues = withoutTransitionIssues(displayFrameIssues);

  return (
    <div className="space-y-4">
      <p className="text-xs text-ink-500">{t('editor.dimensionsHint')}</p>
      <Field
        label={t('editor.roomNameLabel')}
        value={name ?? roomQuery.data?.name ?? ''}
        maxLength={80}
        placeholder={roomQuery.data?.name ?? ''}
        onChange={(e) => setName(e.target.value)}
      />
      {rect ? (
        <div className="grid grid-cols-2 gap-3">
          <Field
            label={t('rooms.fields.width')}
            type="number"
            inputMode="decimal"
            min="100"
            max="3000"
            value={widthCm}
            onChange={(e) => setWidthCm(e.target.value)}
          />
          <Field
            label={t('rooms.fields.depth')}
            type="number"
            inputMode="decimal"
            min="100"
            max="3000"
            value={depthCm}
            onChange={(e) => setDepthCm(e.target.value)}
          />
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-xs text-ink-500">{t('editor.polygonNote')}</p>
          <div className="grid grid-cols-2 gap-3">
            {wallCm.map((value, i) => (
              <Field
                key={i}
                label={t('editor.wallLengthN', { n: i + 1 })}
                type="number"
                inputMode="decimal"
                min="10"
                max="3000"
                value={value}
                onChange={(e) =>
                  setWallCm((list) => list.map((v, k) => (k === i ? e.target.value : v)))
                }
                onBlur={() => applyWall(i)}
              />
            ))}
          </div>
        </div>
      )}
      <Field
        label={t('rooms.fields.ceiling')}
        type="number"
        inputMode="decimal"
        min="200"
        max="600"
        value={ceilingCm}
        onChange={(e) => setCeilingCm(e.target.value)}
      />
      <section
        className="min-w-0 space-y-3 border-t border-ink-200 pt-4"
        aria-label={t('editor.raisedArea.title')}
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-ink-900">{t('editor.raisedArea.title')}</h3>
          <Button
            size="sm"
            onClick={() => {
              setServerAreaIssues([]);
              setAreaDraft(
                areaDraft
                  ? null
                  : {
                      id: crypto.randomUUID(),
                      x: '0',
                      z: '0',
                      width: cm(Math.min(1, (Math.max(...xs) - Math.min(...xs)) / 2)),
                      depth: cm(Math.min(1, (Math.max(...zs) - Math.min(...zs)) / 2)),
                      elevation: '15',
                    },
              );
            }}
          >
            {t(areaDraft ? 'editor.raisedArea.remove' : 'editor.raisedArea.add')}
          </Button>
        </div>
        {areaDraft && (
          <div className="grid min-w-0 grid-cols-2 gap-3">
            {areaKeys.map((key) => (
              <Field
                key={key}
                className="min-w-0"
                label={t(`editor.raisedArea.${key}`)}
                type="number"
                inputMode="decimal"
                step="1"
                min={key === 'elevation' ? '2' : key === 'width' || key === 'depth' ? '1' : '0'}
                value={areaDraft[key]}
                onChange={(e) => {
                  setServerAreaIssues([]);
                  setAreaDraft((current) =>
                    current ? { ...current, [key]: e.target.value } : current,
                  );
                }}
              />
            ))}
          </div>
        )}
        {areaDraft && !parsedArea && (
          <Alert tone="danger">{t('editor.raisedArea.invalidNumbers')}</Alert>
        )}
        {displayAreaIssues.map((issue, index) => (
          <Alert key={`${issue.code}-${index}`} tone="danger">
            {t(`editor.raisedArea.errors.${issue.code}`, { defaultValue: t('common.error') })}
          </Alert>
        ))}
      </section>
      <section
        className="min-w-0 space-y-3 border-t border-ink-200 pt-4"
        aria-label={t('editor.ceilingArea.title')}
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-ink-900">{t('editor.ceilingArea.title')}</h3>
          <Button
            size="sm"
            onClick={() => {
              setServerCeilingAreaIssues([]);
              setServerFrameIssues([]);
              setCeilingDropDraft(
                ceilingDropDraft ? null : { mode: 'area', area: defaultAreaDraft(xs, zs) },
              );
            }}
          >
            {t(ceilingDropDraft ? 'editor.ceilingArea.remove' : 'editor.ceilingArea.add')}
          </Button>
        </div>
        {ceilingDropDraft && (
          <div
            className="flex min-w-0 gap-2"
            role="radiogroup"
            aria-label={t('editor.ceilingArea.mode')}
          >
            {(['area', 'frame', 'step'] as const).map((mode) => (
              <Button
                key={mode}
                type="button"
                size="sm"
                variant={ceilingDropDraft.mode === mode ? 'primary' : 'secondary'}
                role="radio"
                aria-checked={ceilingDropDraft.mode === mode}
                onClick={() => {
                  if (ceilingDropDraft.mode === mode) return;
                  setFocusStep(mode === 'step');
                  setServerCeilingAreaIssues([]);
                  setServerFrameIssues([]);
                  // The slope follows the user across modes (CHAMFER with its run; FULL only where allowed).
                  setCeilingDropDraft(
                    switchDropMode(ceilingDropDraft, mode, {
                      area: defaultAreaDraft(xs, zs),
                      frame: defaultFrameDraft(),
                      step: defaultStepDraft(),
                    }),
                  );
                }}
              >
                {t(
                  mode === 'area'
                    ? 'editor.ceilingArea.modeArea'
                    : mode === 'frame'
                      ? 'editor.ceilingArea.modeFrame'
                      : 'editor.ceilingArea.modeStep',
                )}
              </Button>
            ))}
          </div>
        )}
        {ceilingDropDraft?.mode === 'area' && (
          <div className="grid min-w-0 grid-cols-2 gap-3">
            {areaKeys.filter((key) => !ceilingDropDraft.area.source || key === 'elevation').map((key) => (
              <Field
                key={key}
                className="min-w-0"
                label={t(`editor.ceilingArea.${key}`)}
                type="number"
                inputMode="decimal"
                step="1"
                min={key === 'elevation' ? '2' : key === 'width' || key === 'depth' ? '1' : '0'}
                value={ceilingDropDraft.area[key]}
                onChange={(e) => {
                  setServerCeilingAreaIssues([]);
                  setCeilingDropDraft((current) =>
                    current?.mode === 'area'
                      ? { mode: 'area', area: { ...current.area, [key]: e.target.value } }
                      : current,
                  );
                }}
              />
            ))}
          </div>
        )}
        {ceilingDropDraft?.mode === 'area' && !parsedCeilingArea && (
          <Alert tone="danger">{t('editor.ceilingArea.invalidNumbers')}</Alert>
        )}
        {outlineGone && (
          <Alert tone="danger">
            <p>{t('editor.ceilingArea.outlineGone')}</p>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="mt-2"
              onClick={() => {
                setServerCeilingAreaIssues([]);
                setCeilingDropDraft(null);
              }}
            >
              {t('editor.ceilingArea.remove')}
            </Button>
          </Alert>
        )}
        {ceilingDropDraft?.mode === 'area' && !outlineGone &&
          plainAreaIssues.map((issue, index) => (
            <Alert key={`${issue.code}-${index}`} tone="danger">
              {t(`editor.ceilingArea.errors.${issue.code}`, { defaultValue: issue.message })}
            </Alert>
          ))}
        {ceilingDropDraft?.mode === 'step' && (
          <CeilingStepPicker
            floorPolygon={nextPolygon() ?? room.floorPolygon}
            draft={ceilingDropDraft.step}
            autoFocus={focusStep}
            showFitError={!isSavedStep}
            onChange={(step) => {
              setServerCeilingAreaIssues([]);
              setCeilingDropDraft({ mode: 'step', step });
            }}
          />
        )}
        {ceilingDropDraft?.mode === 'step' && stepGone && (
          <StepGoneAlert
            onMove={() => {
              // Move: keep the side and the drop, draw the line again (as a new step, so it is not "the saved one").
              setServerCeilingAreaIssues([]);
              setFocusStep(true);
              setCeilingDropDraft({ mode: 'step', step: { ...ceilingDropDraft.step, id: crypto.randomUUID(), a: null, b: null } });
            }}
            onRemove={() => {
              setServerCeilingAreaIssues([]);
              setCeilingDropDraft(null);
            }}
          />
        )}
        {ceilingDropDraft?.mode === 'step' && !stepGone && !stepDoesNotFit && !parsedCeilingArea && ceilingDropDraft.step.a && ceilingDropDraft.step.b && ceilingDropDraft.step.side && (
          <Alert tone="danger">{t('editor.ceilingStep.invalidNumbers')}</Alert>
        )}
        {ceilingDropDraft?.mode === 'step' &&
          stepIssues.map((issue, index) => (
            <Alert key={`${issue.code}-${index}`} tone="danger">
              {t(`editor.ceilingArea.errors.${issue.code}`, { defaultValue: issue.message })}
            </Alert>
          ))}
        {ceilingDropDraft?.mode === 'frame' && (
          <div className="grid min-w-0 grid-cols-2 gap-3">
            <Field
              className="min-w-0"
              label={t('editor.ceilingFrame.width')}
              type="number"
              inputMode="decimal"
              step="1"
              min="1"
              value={ceilingDropDraft.frame.width}
              onChange={(e) => {
                setServerFrameIssues([]);
                setCeilingDropDraft((current) =>
                  current?.mode === 'frame'
                    ? { mode: 'frame', frame: { ...current.frame, width: e.target.value } }
                    : current,
                );
              }}
            />
            <Field
              className="min-w-0"
              label={t('editor.ceilingFrame.elevation')}
              type="number"
              inputMode="decimal"
              step="1"
              min="2"
              value={ceilingDropDraft.frame.elevation}
              onChange={(e) => {
                setServerFrameIssues([]);
                setCeilingDropDraft((current) =>
                  current?.mode === 'frame'
                    ? { mode: 'frame', frame: { ...current.frame, elevation: e.target.value } }
                    : current,
                );
              }}
            />
          </div>
        )}
        {ceilingDropDraft?.mode === 'frame' && !parsedFrame && (
          <Alert tone="danger">{t('editor.ceilingFrame.invalidNumbers')}</Alert>
        )}
        {ceilingDropDraft?.mode === 'frame' &&
          plainFrameIssues.map((issue, index) => (
            <Alert key={`${issue.code}-${index}`} tone="danger">
              {t(`editor.ceilingFrame.errors.${issue.code}`, { defaultValue: issue.message })}
            </Alert>
          ))}
        {ceilingDropDraft && !outlineGone && !stepGone && (
          <CeilingTransitionSection
            draft={ceilingDropDraft}
            setDraft={setCeilingDropDraft}
            floorPolygon={nextPolygon() ?? room.floorPolygon}
            ceilingHeight={draftCeiling}
            baseArea={parsedCeilingArea}
            areaIssues={displayCeilingAreaIssues}
            frameIssues={displayFrameIssues}
            onEdit={() => {
              setServerCeilingAreaIssues([]);
              setServerFrameIssues([]);
            }}
          />
        )}
      </section>
      <p className="text-sm text-ink-700">
        {t('editor.roomArea')} <strong>{area.toFixed(2)} m²</strong>
      </p>
      {openingPlan && openingPlan.tooWide > 0 && (
        <Alert tone="danger">{t('editor.resizeOpenings.tooWide', { count: openingPlan.tooWide })}</Alert>
      )}
      {openingPlan && openingPlan.overlapping > 0 && (
        <Alert tone="danger">{t('editor.resizeOpenings.overlap', { count: openingPlan.overlapping })}</Alert>
      )}
      {fieldError && <Alert tone="danger">{fieldError}</Alert>}
      {saved && <Alert tone="success">{t('editor.dimensionsSaved')}</Alert>}
      {openingPlan && openingPlan.moved > 0 ? (
        <Alert tone="info">{t('editor.resizeOpenings.moved', { count: openingPlan.moved })}</Alert>
      ) : (
        saved &&
        movedOpenings > 0 && <Alert tone="info">{t('editor.resizeOpenings.moved', { count: movedOpenings })}</Alert>
      )}
      {saved && draftCancelled && <Alert tone="warning">{t('editor.draftOpeningCancelled')}</Alert>}
      <Button
        block
        size="sm"
        className="h-10 rounded-lg"
        loading={update.isPending}
        disabled={Boolean(
          (areaDraft && (!parsedArea || raisedIssues.length > 0)) ||
            (ceilingDropDraft?.mode === 'area' && !parsedCeilingArea) ||
            (ceilingDropDraft?.mode === 'step' && (!parsedCeilingArea || stepGone)) ||
            (ceilingDropDraft?.mode === 'frame' && !parsedFrame) ||
            runInvalid ||
            combinedCeilingIssues.length > 0 ||
            (openingPlan && (openingPlan.tooWide > 0 || openingPlan.overlapping > 0)),
        )}
        onClick={() => void save()}
      >
        {t('editor.applyDimensions')}
      </Button>
    </div>
  );
}
