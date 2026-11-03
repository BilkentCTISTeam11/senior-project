import { refreshRoom } from '../refreshRoom';
import type { RoomView } from '../../rooms/rooms.api';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ensureCounterClockwise,
  polygonArea,
  validateCeilingAreas,
  validateRaisedAreas,
  validateStructureOpenings,
  wallsOf,
  type CeilingAreaIssue,
  type RaisedAreaIssue,
  type StructureIssue,
} from '@keyif/scene-engine';
import { type CeilingFrame, type RaisedArea, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { type TFunction } from 'i18next';
import { AlertTriangle } from 'lucide-react';
import { isApiError } from '../../api/client';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { cn } from '../../lib/cn';
import { useUpdateRoom } from '../../rooms/rooms.api';
import { useRoom } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { toErrorText } from '../../lib/errorText';
import { roomChangeImpact, type RoomChangeImpact } from '../roomChangeImpact';

/** Task 61-C (N1): the visible impact preview waits this long after the last keystroke. */
const IMPACT_DEBOUNCE_MS = 250;
/**
 * Review A-S2/A-S1: screen readers hear the preview and the interior-wall error about this long after the last
 * keystroke (through a separate visually hidden live node), so typing "200" is not read out three times.
 */
const ANNOUNCE_DEBOUNCE_MS = 800;
/** Review A-B1: a second activation this soon after "Yine de kaydet" appeared is ignored (no double-tap bypass). */
const ARM_GUARD_MS = 400;
/** Event-time clock for the arm guard (only ever called from handlers). */
const clock = () => Date.now();

/** Task 61-C: the counts line of the impact preview ("2 ürün tavana sığmıyor · 1 kapı/pencere tavandan yüksek · …"). */
export function impactSummary(t: TFunction, impact: RoomChangeImpact): string {
  return [
    ['impactTooTall', impact.tooTall.length],
    ['impactOpenings', impact.openings.length],
    // Review C1: new BLOCKs (the room saves, design autosave would not until they move).
    ['impactBlocks', impact.blocked.length || impact.newBlocks],
    ['impactShortened', impact.shortened.length],
    ['impactLowered', impact.loweredWallItems.length],
    ['impactRails', impact.railsLowered.length],
  ]
    .filter(([, count]) => (count as number) > 0)
    .map(([key, count]) => t(`editor.roomHeight.${key as string}`, { count: count as number }))
    .join(' · ');
}

/**
 * 61-C "Yine de kaydet" triggers: new too-tall products, new doors/windows above the ceiling and (review C1) new BLOCKs.
 * Notices alone (a shortened drop, a lowered wall item or rail) save in one click.
 */
export const needsConfirm = (impact: RoomChangeImpact | null): boolean =>
  Boolean(impact && (impact.tooTall.length > 0 || impact.openings.length > 0 || impact.newBlocks > 0));

/** Interior-wall doors/windows that the draft ceiling newly leaves too short (B3: the server rejects the room). */
function structureOpeningsTooTall(room: RoomDocument, ceiling: number): boolean {
  if (!room.structureOpenings?.length) return false;
  const key = (i: { code: string; openingId?: string }) => `${i.code}|${i.openingId ?? ''}`;
  const known = new Set(validateStructureOpenings(room).map(key));
  return validateStructureOpenings({ ...room, ceilingHeight: ceiling }).some(
    (issue) => issue.code === 'STRUCTURE_OPENING_FIT' && !known.has(key(issue)),
  );
}

const cm = (m: number) => String(Math.round(m * 100));
type AreaDraft = {
  id: string;
  x: string;
  z: string;
  width: string;
  depth: string;
  elevation: string;
};
const toDraft = (area: RaisedArea): AreaDraft => ({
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

// Whole-room ceiling frame ("asma tavan", task 15 follow-up): a border of `width` around the
// room's own walls drops by `elevation`, automatically following the room's shape — no position or
// size of its own, unlike a positioned ceiling/floor area.
type FrameDraft = { width: string; elevation: string };
const toFrameDraft = (frame: CeilingFrame): FrameDraft => ({
  width: cm(frame.width),
  elevation: cm(frame.elevation),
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
type CeilingDropDraft = { mode: 'area'; area: AreaDraft } | { mode: 'frame'; frame: FrameDraft };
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

/** The rectangle a width/depth draft describes (same corner as the room), or null when out of range. */
function rectPolygon(xs: number[], zs: number[], widthCm: string, depthCm: string): Vec2[] | null {
  const w = Number(widthCm) / 100;
  const d = Number(depthCm) / 100;
  if (!Number.isFinite(w) || !Number.isFinite(d) || w < 1 || w > 30 || d < 1 || d > 30) return null;
  const x0 = Math.min(...xs);
  const z0 = Math.min(...zs);
  return ensureCounterClockwise([
    [x0, z0],
    [x0 + w, z0],
    [x0 + w, z0 + d],
    [x0, z0 + d],
  ]);
}

/**
 * Task 61-C: the room as the form's draft describes it, for the live impact preview — null when the draft is not
 * parseable / in range (N1) or changes nothing the design depends on. An unchanged outline keeps the room's own vertex
 * order, so wall indices (and so wall items) are compared like for like.
 */
function draftRoomOf(
  room: RoomDocument | null,
  d: {
    rect: boolean;
    xs: number[];
    zs: number[];
    widthCm: string;
    depthCm: string;
    ceilingCm: string;
    polygon: Vec2[];
    areaDraft: AreaDraft | null;
    ceilingDropDraft: CeilingDropDraft | null;
  },
): RoomDocument | null {
  if (!room) return null;
  const ceilingHeight = Number(d.ceilingCm) / 100;
  if (d.ceilingCm.trim() === '' || !Number.isFinite(ceilingHeight) || ceilingHeight < 2 || ceilingHeight > 6) return null;
  const outline = d.rect ? rectPolygon(d.xs, d.zs, d.widthCm, d.depthCm) : d.polygon;
  if (!outline) return null;
  const sameOutline =
    outline.length === room.floorPolygon.length &&
    outline.every((p) => room.floorPolygon.some((q) => Math.abs(p[0] - q[0]) < 1e-9 && Math.abs(p[1] - q[1]) < 1e-9));
  const raised = d.areaDraft ? parseArea(d.areaDraft) : null;
  if (d.areaDraft && !raised) return null;
  const dropped = d.ceilingDropDraft?.mode === 'area' ? parseArea(d.ceilingDropDraft.area) : null;
  if (d.ceilingDropDraft?.mode === 'area' && !dropped) return null;
  const frame = d.ceilingDropDraft?.mode === 'frame' ? parseFrame(d.ceilingDropDraft.frame) : null;
  if (d.ceilingDropDraft?.mode === 'frame' && !frame) return null;
  const next: RoomDocument = {
    ...room,
    ceilingHeight,
    floorPolygon: sameOutline ? room.floorPolygon : outline,
    raisedAreas: raised ? [raised] : [],
    ceilingAreas: dropped ? [dropped] : [],
    ceilingFrame: frame ?? undefined,
  };
  const shape = (r: RoomDocument) =>
    JSON.stringify([r.ceilingHeight, r.floorPolygon, r.raisedAreas, r.ceilingAreas, r.ceilingFrame ?? null]);
  return shape(next) === shape(room) ? null : next;
}

/** Task 61-C: `roomChangeImpact` for the store's current room/design and a draft room (null without a design). */
function computeImpact(draft: RoomDocument): RoomChangeImpact | null {
  const s = useEditorStore.getState();
  if (!s.room || !s.scene) return null;
  return roomChangeImpact(s.room, draft, s.scene, s.products, {
    previousAnchors: s.validationBaseline,
    previousSurfaceBindings: s.surfaceValidationBaseline,
  });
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
  const [ceilingDropDraft, setCeilingDropDraft] = useState<CeilingDropDraft | null>(() => {
    if (room?.ceilingFrame) return { mode: 'frame', frame: toFrameDraft(room.ceilingFrame) };
    if (room?.ceilingAreas[0]) return { mode: 'area', area: toDraft(room.ceilingAreas[0]) };
    return null;
  });
  const [serverCeilingAreaIssues, setServerCeilingAreaIssues] = useState<
    { code: string; message: string }[]
  >([]);
  const [serverFrameIssues, setServerFrameIssues] = useState<{ code: string; message: string }[]>(
    [],
  );
  const [saved, setSaved] = useState(false);
  // Task 61-C: what the draft would do to the design, the "Yine de kaydet" confirm and the counts shown after save.
  // Review N2: the preview re-runs when the design, its products or the validation baselines change.
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const validationBaseline = useEditorStore((s) => s.validationBaseline);
  const surfaceValidationBaseline = useEditorStore((s) => s.surfaceValidationBaseline);
  // Both are keyed by the draft they were made for, so any edit of the draft drops them without an effect reset.
  const [impactFor, setImpactFor] = useState<{ key: string; impact: RoomChangeImpact | null } | null>(null);
  const [confirmedFor, setConfirmedFor] = useState<string | null>(null);
  const [savedSummary, setSavedSummary] = useState('');
  // Review A-S2: the debounced text of the visually hidden live node (the visible preview box is not live).
  const [announcement, setAnnouncement] = useState('');
  // Review A-S1: the interior-wall error is shown (politely) once the draft has settled, not on every keystroke.
  const [structureShownFor, setStructureShownFor] = useState<string | null>(null);
  // Review A-S3: a press of the blocked save button moves focus to the error that blocks it.
  const [focusErrorTick, setFocusErrorTick] = useState(0);
  const armedAt = useRef(0);
  const formRef = useRef<HTMLFormElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const impactId = useId();
  const structureErrorId = useId();
  const armedId = useId();

  const draftRoom = draftRoomOf(room, {
    rect,
    xs,
    zs,
    widthCm,
    depthCm,
    ceilingCm,
    polygon,
    areaDraft,
    ceilingDropDraft,
  });
  const draftKey = draftRoom ? JSON.stringify(draftRoom) : '';
  const structureBlocked = Boolean(room && draftRoom && structureOpeningsTooTall(room, draftRoom.ceilingHeight));

  // Review N1: every draft edit disarms "Yine de kaydet", so 200 -> 201 -> 200 does not come back armed. Done while
  // rendering (React's "adjust state on a prop change" pattern), so it also covers the add/remove/mode buttons.
  const [lastDraftKey, setLastDraftKey] = useState(draftKey);
  if (lastDraftKey !== draftKey) {
    setLastDraftKey(draftKey);
    if (confirmedFor !== null) setConfirmedFor(null);
  }

  const impact = impactFor && draftKey && impactFor.key === draftKey ? impactFor.impact : null;
  // A pending "Yine de kaydet" holds only for the exact draft it was asked for (61-C).
  const confirming = draftKey !== '' && confirmedFor === draftKey;
  const structureShown = structureBlocked && structureShownFor === draftKey;
  useEffect(() => {
    if (!draftRoom) return;
    const timer = setTimeout(
      () => setImpactFor({ key: draftKey, impact: computeImpact(draftRoom) }),
      IMPACT_DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
    // draftKey stands for draftRoom; design, product and baseline changes re-run it too (N2).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey, scene, room, products, validationBaseline, surfaceValidationBaseline]);

  const impactText = impact ? impactSummary(t, impact) : '';
  const impactLine = impactText ? `${t('editor.roomHeight.impactTitle')} ${impactText}` : '';
  // A-S2: the preview box updates after 250 ms; the live node only once it has held still, ~800 ms after the edit.
  useEffect(() => {
    const timer = setTimeout(() => setAnnouncement(impactLine), ANNOUNCE_DEBOUNCE_MS - IMPACT_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [impactLine]);
  // A-S1: the interior-wall error appears in the polite status region once the draft has settled.
  useEffect(() => {
    const timer = setTimeout(() => setStructureShownFor(structureBlocked ? draftKey : null), ANNOUNCE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [draftKey, structureBlocked]);
  useEffect(() => {
    if (focusErrorTick === 0) return;
    const error = formRef.current?.querySelector<HTMLElement>('[data-room-error], [role="alert"]');
    if (!error) return;
    error.tabIndex = -1;
    error.focus();
  }, [focusErrorTick]);

  if (!room || !roomId) return null;

  const nextPolygon = (): Vec2[] | null => (rect ? rectPolygon(xs, zs, widthCm, depthCm) : polygon);

  const applyWall = (index: number) => {
    const length = Number(wallCm[index]) / 100;
    if (!Number.isFinite(length) || length < 0.1 || length > 30) return;
    const next = withWallLength(polygon, index, length);
    setPolygon(next);
    setWallCm(wallsOf(next).map((w) => cm(w.length)));
  };

  const save = async () => {
    // A-B1: a double tap must not arm and confirm in one go.
    if (confirming && clock() - armedAt.current < ARM_GUARD_MS) return;
    setSaved(false);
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
    const dropped = ceilingDropDraft?.mode === 'area' ? parseArea(ceilingDropDraft.area) : null;
    if (ceilingDropDraft?.mode === 'area' && !dropped) {
      setFieldError(t('editor.ceilingArea.invalidNumbers'));
      return;
    }
    const frame = ceilingDropDraft?.mode === 'frame' ? parseFrame(ceilingDropDraft.frame) : null;
    if (ceilingDropDraft?.mode === 'frame' && !frame) {
      setFieldError(t('editor.ceilingFrame.invalidNumbers'));
      return;
    }
    const raisedAreas = raised ? [raised] : [];
    const ceilingAreas = dropped ? [dropped] : [];
    const areaIssues = validateRaisedAreas({ floorPolygon, ceilingHeight: ceiling, raisedAreas });
    if (areaIssues.length > 0) return;
    const ceilingAreaIssues = validateCeilingAreas({
      floorPolygon,
      ceilingHeight: ceiling,
      ceilingAreas,
      raisedAreas,
      ceilingFrame: frame ?? undefined,
    });
    if (ceilingAreaIssues.length > 0) return;
    // 61-C (B3): an interior-wall door/window taller than the new ceiling is rejected by the server; no override.
    if (structureOpeningsTooTall(room, ceiling)) {
      setFieldError(t('editor.roomHeight.structureOpeningTooTall'));
      return;
    }
    // 61-C: new too-tall products, doors/windows above the ceiling or (review C1) new BLOCKs need an explicit second
    // click ("Yine de kaydet"). Recomputed here, so a click inside the preview's debounce window still sees the current
    // draft.
    const pending = draftRoom ? computeImpact(draftRoom) : null;
    if (needsConfirm(pending) && !confirming) {
      setImpactFor({ key: draftKey, impact: pending });
      setConfirmedFor(draftKey);
      armedAt.current = clock();
      return;
    }
    try {
      const result = await update.mutateAsync({
        id: roomId,
        input: {
          baseUpdatedAt: qc.getQueryData<RoomView>(['room', roomId])?.updatedAt,
          name: name !== null && name.trim() && name.trim() !== roomQuery.data?.name ? name.trim() : undefined,
          ceilingHeight: ceiling,
          floorPolygon,
          raisedAreas,
          ceilingAreas,
          ceilingFrame: frame,
        },
      });
      qc.setQueryData(['room', roomId], result);
      setRoom(result.document);
      setPolygon(result.document.floorPolygon);
      setWallCm(wallsOf(result.document.floorPolygon).map((w) => cm(w.length)));
      setAreaDraft(result.document.raisedAreas[0] ? toDraft(result.document.raisedAreas[0]) : null);
      setCeilingDropDraft(
        result.document.ceilingFrame
          ? { mode: 'frame', frame: toFrameDraft(result.document.ceilingFrame) }
          : result.document.ceilingAreas[0]
            ? { mode: 'area', area: toDraft(result.document.ceilingAreas[0]) }
            : null,
      );
      setSaved(true);
      setSavedSummary(pending ? impactSummary(t, pending) : '');
      setConfirmedFor(null);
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
          setCeilingDropDraft(refreshed.ceilingFrame ? { mode: 'frame', frame: toFrameDraft(refreshed.ceilingFrame) }
            : refreshed.ceilingAreas[0] ? { mode: 'area', area: toDraft(refreshed.ceilingAreas[0]) } : null);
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
        setServerCeilingAreaIssues(details.filter((d) => !d.code.startsWith('CEILING_FRAME')));
        setServerFrameIssues(details.filter((d) => d.code.startsWith('CEILING_FRAME')));
      } else if (isApiError(error) && error.code === 'STRUCTURE_OPENING_INVALID') {
        // Review N7: this form only changes the outline, the ceiling and the raised/dropped areas, never an interior-wall
        // opening, so a STRUCTURE_OPENING_INVALID here can only be the new ceiling cutting one (B3). Elsewhere the code
        // has other causes and other copy.
        setFieldError(t('editor.roomHeight.structureOpeningTooTall'));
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
  const parsedCeilingArea =
    ceilingDropDraft?.mode === 'area' ? parseArea(ceilingDropDraft.area) : null;
  const parsedFrame = ceilingDropDraft?.mode === 'frame' ? parseFrame(ceilingDropDraft.frame) : null;
  const combinedCeilingIssues =
    (parsedCeilingArea || parsedFrame) && Number.isFinite(draftCeiling)
      ? validateCeilingAreas({
          floorPolygon: nextPolygon() ?? room.floorPolygon,
          ceilingHeight: draftCeiling,
          ceilingAreas: parsedCeilingArea ? [parsedCeilingArea] : [],
          raisedAreas: parsedArea ? [parsedArea] : [],
          ceilingFrame: parsedFrame ?? undefined,
        })
      : [];
  const displayCeilingAreaIssues = [
    ...combinedCeilingIssues.filter((i) => !i.code.startsWith('CEILING_FRAME')),
    ...serverCeilingAreaIssues,
  ];
  const displayFrameIssues = [
    ...combinedCeilingIssues.filter((i) => i.code.startsWith('CEILING_FRAME')),
    ...serverFrameIssues,
  ];

  const describedBy =
    [impactText ? impactId : null, structureShown ? structureErrorId : null].filter(Boolean).join(' ') || undefined;
  const blocked = Boolean(
    (areaDraft && (!parsedArea || raisedIssues.length > 0)) ||
      (ceilingDropDraft?.mode === 'area' && !parsedCeilingArea) ||
      (ceilingDropDraft?.mode === 'frame' && !parsedFrame) ||
      combinedCeilingIssues.length > 0 ||
      structureBlocked,
  );
  // A-S3: the save button stays focusable while blocked; a press (or Enter in a field) points at the reason instead.
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (update.isPending) return;
    if (blocked) {
      if (structureBlocked) setStructureShownFor(draftKey);
      setFocusErrorTick((n) => n + 1);
      return;
    }
    void save();
  };
  const disarm = () => {
    setConfirmedFor(null);
    saveRef.current?.focus();
  };
  const armedSummary = confirming && impact ? `${t('editor.roomHeight.impactTitle')} ${impactSummary(t, impact)}` : '';

  return (
    // A-N2: a real form, so Enter in a field saves (or arms the confirm). Editor shortcuts ignore keys typed into an
    // input (`editorKeydown`). noValidate: the min/max hints must not raise native bubbles; the form validates itself.
    <form ref={formRef} className="space-y-4" noValidate onSubmit={submit}>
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
            aria-describedby={describedBy}
          />
          <Field
            label={t('rooms.fields.depth')}
            type="number"
            inputMode="decimal"
            min="100"
            max="3000"
            value={depthCm}
            onChange={(e) => setDepthCm(e.target.value)}
            aria-describedby={describedBy}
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
                onKeyDown={(e) => {
                  // A wall length is applied on blur; Enter applies it too instead of saving the stale outline.
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    applyWall(i);
                  }
                }}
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
        aria-describedby={describedBy}
      />
      <section
        className="min-w-0 space-y-3 border-t border-ink-200 pt-4"
        aria-label={t('editor.raisedArea.title')}
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-ink-900">{t('editor.raisedArea.title')}</h3>
          <Button
            type="button"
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
            type="button"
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
            {(['area', 'frame'] as const).map((mode) => (
              <Button
                key={mode}
                type="button"
                size="sm"
                variant={ceilingDropDraft.mode === mode ? 'primary' : 'secondary'}
                aria-pressed={ceilingDropDraft.mode === mode}
                onClick={() => {
                  if (ceilingDropDraft.mode === mode) return;
                  setServerCeilingAreaIssues([]);
                  setServerFrameIssues([]);
                  setCeilingDropDraft(
                    mode === 'area'
                      ? { mode: 'area', area: defaultAreaDraft(xs, zs) }
                      : { mode: 'frame', frame: defaultFrameDraft() },
                  );
                }}
              >
                {t(mode === 'area' ? 'editor.ceilingArea.modeArea' : 'editor.ceilingArea.modeFrame')}
              </Button>
            ))}
          </div>
        )}
        {ceilingDropDraft?.mode === 'area' && (
          <div className="grid min-w-0 grid-cols-2 gap-3">
            {areaKeys.map((key) => (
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
        {ceilingDropDraft?.mode === 'area' &&
          displayCeilingAreaIssues.map((issue, index) => (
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
          displayFrameIssues.map((issue, index) => (
            <Alert key={`${issue.code}-${index}`} tone="danger">
              {t(`editor.ceilingFrame.errors.${issue.code}`, { defaultValue: issue.message })}
            </Alert>
          ))}
      </section>
      <p className="text-sm text-ink-700">
        {t('editor.roomArea')} <strong>{area.toFixed(2)} m²</strong>
      </p>
      {/* 61-C: the visible preview (not live, A-S2: it updates 250 ms after each keystroke). Text title and icon, not colour only. */}
      <div data-testid="room-impact" className="empty:hidden">
        {impactText && (
          <div
            id={impactId}
            className="flex gap-2 rounded-xl border border-warning-600/40 bg-warning-600/10 px-4 py-3 text-sm text-warning-800"
          >
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning-600" aria-hidden />
            <p>
              <strong className="font-semibold">{t('editor.roomHeight.impactTitle')}</strong> {impactText}
            </p>
          </div>
        )}
      </div>
      {/* A-S2: always mounted and visually hidden; it gets the preview only once the draft has held still (~800 ms). */}
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only" data-testid="room-announce">
        {announcement}
      </div>
      {/* A-B1/A-S1: always mounted polite region (a region mounted later is not reliably announced) for the armed
          "Yine de kaydet" message and the settled interior-wall error. Only the save-time error below is an alert. */}
      <div role="status" aria-live="polite" className="space-y-2" data-testid="room-status">
        {structureShown && (
          <p
            id={structureErrorId}
            data-room-error
            className="rounded-xl border border-danger-600/30 bg-danger-600/10 px-4 py-3 text-sm text-danger-600"
          >
            {t('editor.roomHeight.structureOpeningTooTall')}
          </p>
        )}
        {confirming && armedSummary && (
          <p
            id={armedId}
            data-testid="room-armed"
            className="rounded-xl border-2 border-warning-600 bg-warning-600/10 px-4 py-3 text-sm font-medium text-warning-800"
          >
            {t('editor.roomHeight.armedMessage', { summary: armedSummary })}
          </p>
        )}
      </div>
      {fieldError && <Alert tone="danger">{fieldError}</Alert>}
      {saved && (
        <Alert tone="success">
          {t('editor.dimensionsSaved')}
          {savedSummary && ` ${t('editor.roomHeight.impactTitle')} ${savedSummary}`}
        </Alert>
      )}
      <div className="flex gap-2">
        {confirming && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="h-11 shrink-0 rounded-lg"
            data-testid="room-cancel-confirm"
            onClick={disarm}
          >
            {t('editor.roomHeight.cancelConfirm')}
          </Button>
        )}
        <Button
          ref={saveRef}
          type="submit"
          block
          size="sm"
          variant={confirming ? 'secondary' : 'primary'}
          // A-B1: the armed button looks different (amber outline), not only its label.
          className={cn(
            'h-11 rounded-lg aria-disabled:cursor-not-allowed aria-disabled:opacity-50',
            confirming && 'border-2 border-warning-600 bg-warning-600/10 text-warning-800 hover:bg-warning-600/20',
          )}
          loading={update.isPending}
          aria-disabled={blocked ? true : undefined}
          aria-describedby={[describedBy, confirming && armedSummary ? armedId : null].filter(Boolean).join(' ') || undefined}
          data-testid="room-save"
          data-armed={confirming ? 'true' : undefined}
        >
          {t(confirming ? 'editor.roomHeight.saveAnyway' : 'editor.applyDimensions')}
        </Button>
      </div>
    </form>
  );
}
