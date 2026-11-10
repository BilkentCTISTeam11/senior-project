import { refreshRoom } from '../refreshRoom';
import type { RoomView } from '../../rooms/rooms.api';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  polygonArea,
  validateCeilingAreas,
  validateRaisedAreas,
  validateStructureOpenings,
  wallsOf,
  type CeilingAreaIssue,
  type RaisedAreaIssue,
  type StructureIssue,
} from '@keyif/scene-engine';
import { type CeilingFrame, type RaisedArea, type RoomDocument, type SceneDocument, type Vec2 } from '@keyif/scene-schema';
import { type TFunction } from 'i18next';
import { AlertTriangle } from 'lucide-react';
import { isApiError } from '../../api/client';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { useUpdateRoom } from '../../rooms/rooms.api';
import { useRoom } from '../editor.api';
import { relevelForRoom, useEditorStore, validateEditorScene } from '../editor.store';
import { openingAboveCeilingText } from '../issues';
import { toErrorText } from '../../lib/errorText';
import { roomChangeImpact, type RoomChangeImpact } from '../roomChangeImpact';
import { capturedLabel } from '../capturedEdits';

/** Task 61-C (N1): the visible impact preview waits this long after the last keystroke. */
const IMPACT_DEBOUNCE_MS = 250;
/**
 * Review A-S2/A-S1: screen readers hear the preview and the interior-wall error about this long after the last
 * keystroke (through a separate visually hidden live node), so typing "200" is not read out three times.
 */
const ANNOUNCE_DEBOUNCE_MS = 800;
/** Task 61-H (architect 9): at most this many offender lines; the rest is "+N daha". */
const MAX_ERROR_LINES = 5;

type ProductNames = Record<string, { name?: string } | undefined>;
/** A placed item's product name, or its id (task 59 reuses it for the issues panel labels). */
export const nameOf = (scene: SceneDocument, products: ProductNames, id: string) => {
  const item = scene.items.find((i) => i.id === id);
  return (item && products[item.productId]?.name) || id;
};
const namesOf = (scene: SceneDocument, products: ProductNames, ids: string[]) =>
  ids.map((id) => nameOf(scene, products, id)).join(', ');

/**
 * Task 61-C/H: the adaptations line of the impact preview (they are not errors: the item fits after it moved), naming
 * each moved product: "2 duvar ürünü aşağı alınacak: Tablo, Klima · 1 avizenin sarkması kısaltılacak: Avize".
 */
export function impactSummary(t: TFunction, impact: RoomChangeImpact, products: ProductNames = {}): string {
  const lines: string[] = [];
  if (impact.shortened.length)
    lines.push(t('editor.roomHeight.impactShortened', { count: impact.shortened.length, names: namesOf(impact.scene, products, impact.shortened) }));
  if (impact.loweredWallItems.length)
    lines.push(t('editor.roomHeight.impactLowered', { count: impact.loweredWallItems.length, names: namesOf(impact.scene, products, impact.loweredWallItems) }));
  if (impact.railsLowered.length) lines.push(t('editor.roomHeight.impactRails', { count: impact.railsLowered.length }));
  return lines.join(' · ');
}

const BLOCK_REASON: Partial<Record<string, string>> = {
  ROOM_BOUNDARY: 'reasonOutside',
  OPENING_FRAME_COLLISION: 'reasonDoorFrame',
  VERTICAL_BOUNDARY: 'reasonFloor',
  STEP_STRADDLE: 'reasonStep',
};

/**
 * Task 61-H (owner Q3): every error the draft would cause, one short line each (product name + reason, doors/windows by
 * type, wall and head height, scanned objects by category). Each one blocks the room save; there is no "Yine de kaydet".
 */
export function impactErrors(
  t: TFunction,
  impact: RoomChangeImpact | null,
  room: RoomDocument,
  draft: RoomDocument | null,
  products: ProductNames,
  locale: string,
): string[] {
  if (!impact || !draft) return [];
  const item = (id: string, reason: string) =>
    t('editor.roomHeight.errorItem', { name: nameOf(impact.scene, products, id), reason: t(`editor.roomHeight.${reason}`) });
  const openings = impact.openings.map((id) => {
    const o = draft.openings.find((x) => x.id === id);
    return o
      ? t('editor.roomHeight.errorOpening', {
          type: t(`editor.openingTypes.${o.type}`),
          wall: o.wallIndex + 1,
          headCm: Math.round((o.sillHeight + o.height) * 100),
        })
      : '';
  });
  const captured = impact.capturedAbove.map((id) => {
    const object = room.capturedObjects.find((c) => c.id === id);
    return t('editor.roomHeight.errorCaptured', { name: object ? capturedLabel(object, locale) : id });
  });
  return [
    ...impact.aboveCeiling.map((id) => item(id, 'reasonAboveCeiling')),
    ...(impact.recessSpots ?? []).map((id) => item(id, 'reasonRecessDrop')),
    ...openings,
    ...captured,
    ...impact.blocked.map(({ id, code }) => item(id, BLOCK_REASON[code] ?? 'reasonOther')),
  ].filter(Boolean);
}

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

/**
 * Resizes an axis-aligned rectangle in place: each corner moves to the same side of the new
 * `width` × `depth` box from the min corner, and the corner order (so every wall's index and id)
 * stays as stored. A captured room may start at any corner; rebuilding from (minX, minZ) would move
 * its openings, attached interior walls and wall ids to the neighbouring wall (CV3-01a §3.2).
 * Scaling keeps the winding, so no re-normalising: every stored room went through the API's
 * `buildDocument` and is counter-clockwise (a clockwise update would be POLYGON_WINDING).
 */
function resizeRectangle(polygon: readonly Vec2[], width: number, depth: number): Vec2[] {
  const xs = polygon.map(([x]) => x);
  const zs = polygon.map(([, z]) => z);
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  return polygon.map(([x, z]) => [
    x - x0 < (x1 - x0) / 2 ? x0 : x0 + width,
    z - z0 < (z1 - z0) / 2 ? z0 : z0 + depth,
  ]);
}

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
 * The rectangle a width/depth draft describes, or null when out of range. Merge with CV3: resized in place
 * (`resizeRectangle`, CV3-01a §3.2), so corner order, wall indices and wall ids stay as stored.
 */
function rectPolygon(initial: readonly Vec2[], widthCm: string, depthCm: string): Vec2[] | null {
  const w = Number(widthCm) / 100;
  const d = Number(depthCm) / 100;
  if (!Number.isFinite(w) || !Number.isFinite(d) || w < 1 || w > 30 || d < 1 || d > 30) return null;
  return resizeRectangle(initial, w, d);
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
  const outline = d.rect ? rectPolygon(room.floorPolygon, d.widthCm, d.depthCm) : d.polygon;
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
    customFurnitureBaseline: s.customFurnitureBaseline,
    templates: s.templates,
  });
}

/** Review 2: whether the open design, adapted to `draft` (`relevelForRoom`), has no BLOCK under it. */
function fitsUnder(draft: RoomDocument | null): boolean {
  const s = useEditorStore.getState();
  if (!draft || !s.room || !s.scene) return false;
  const next = relevelForRoom(s.room, draft, s.scene, s.products, { templates: s.templates, runPoses: s.customFurnitureBaseline.runPoses });
  return validateEditorScene(draft, next, s.products, s.validationBaseline, s.surfaceValidationBaseline, s.customFurnitureBaseline, { skipWalkway: true }).ok;
}

/**
 * "Ölçüler" tab of the room panel: rename the room, change width/depth (rectangles) or single wall
 * lengths (free-form), and the ceiling height. Saves through PATCH /rooms/:id and re-validates the scene.
 */
export function DimensionsTab() {
  const { t, i18n } = useTranslation();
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
  // Task 61-C/H: what the draft would do to the design, and the notices shown after save.
  // Review N2: the preview re-runs when the design, its products or the validation baselines change.
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const validationBaseline = useEditorStore((s) => s.validationBaseline);
  const surfaceValidationBaseline = useEditorStore((s) => s.surfaceValidationBaseline);
  // Keyed by the draft it was made for, so any edit of the draft drops it without an effect reset.
  const [impactFor, setImpactFor] = useState<{ key: string; impact: RoomChangeImpact | null } | null>(null);
  const [savedSummary, setSavedSummary] = useState('');
  // Review A-S2: the debounced text of the visually hidden live node (the visible preview box is not live).
  const [announcement, setAnnouncement] = useState('');
  // Review A-S1 / 61-H: the error block is shown (politely) once the draft has settled, not on every keystroke, and at
  // once on a press of the blocked save button.
  const [errorsShownFor, setErrorsShownFor] = useState<string | null>(null);
  // Review A-S3: a press of the blocked save button moves focus to the error that blocks it.
  const [focusErrorTick, setFocusErrorTick] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);
  const savingRef = useRef(false);
  const saveRef = useRef<HTMLButtonElement>(null);
  const impactId = useId();
  const errorsId = useId();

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

  const impact = impactFor && draftKey && impactFor.key === draftKey ? impactFor.impact : null;
  // 61-H: every error the draft causes (the interior-wall one included) blocks the save.
  const errorLines = room
    ? [
        ...impactErrors(t, impact, room, draftRoom, products, i18n.language),
        ...(structureBlocked ? [t('editor.roomHeight.structureOpeningTooTall')] : []),
      ]
    : [];
  const errorsShown = errorLines.length > 0 && errorsShownFor === draftKey;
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

  const impactText = impact ? impactSummary(t, impact, products) : '';
  const impactLine = impactText ? `${t('editor.roomHeight.impactTitle')} ${impactText}` : '';
  // A-S2: the preview box updates after 250 ms; the live node only once it has held still, ~800 ms after the edit.
  useEffect(() => {
    const timer = setTimeout(() => setAnnouncement(impactLine), ANNOUNCE_DEBOUNCE_MS - IMPACT_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [impactLine]);
  // A-S1 / 61-H: the error block appears in the polite status region once the draft has settled.
  // The draft counts as settled ~800 ms after its last edit; its errors (if any) show from then on.
  useEffect(() => {
    const timer = setTimeout(() => setErrorsShownFor(draftKey), ANNOUNCE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [draftKey]);
  useEffect(() => {
    if (focusErrorTick === 0) return;
    const error = formRef.current?.querySelector<HTMLElement>('[data-room-error], [role="alert"]');
    if (!error) return;
    error.tabIndex = -1;
    error.focus();
  }, [focusErrorTick]);

  if (!room || !roomId) return null;

  const nextPolygon = (): Vec2[] | null => (rect ? rectPolygon(initial, widthCm, depthCm) : polygon);

  const applyWall = (index: number) => {
    const length = Number(wallCm[index]) / 100;
    if (!Number.isFinite(length) || length < 0.1 || length > 30) return;
    const next = withWallLength(polygon, index, length);
    setPolygon(next);
    setWallCm(wallsOf(next).map((w) => cm(w.length)));
  };

  const save = async () => {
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
    // 61-H (owner Q3): any error the draft causes refuses the save. Recomputed here, so a press inside the preview's
    // debounce window still sees the current draft.
    const pending = draftRoom ? computeImpact(draftRoom) : null;
    if (impactErrors(t, pending, room, draftRoom, products, i18n.language).length > 0) {
      setImpactFor({ key: draftKey, impact: pending });
      setErrorsShownFor(draftKey);
      setFocusErrorTick((n) => n + 1);
      return;
    }
    // Review 4/5: one room save at a time (a second press waits), and no design autosave while it runs.
    savingRef.current = true;
    useEditorStore.setState({ roomSavePending: true });
    try {
      // 61-H (architect 4): the open design is saved first, so the server checks every design of the room from its
      // stored copy. If it cannot be saved (another error, a conflict) the room is not saved either.
      const editor = useEditorStore.getState();
      if (editor.dirty && editor.flushDesignSave) {
        const designError = await editor.flushDesignSave();
        // Review 2: a design that cannot be saved now (e.g. a legacy too-tall wardrobe) may be exactly what this edit
        // fixes (raising the ceiling). If the design has no BLOCK under the draft room, the room is saved and the
        // design's autosave persists it afterwards; otherwise the room save is refused.
        if (designError && !fitsUnder(draftRoom)) {
          setFieldError(t('editor.roomHeight.designSaveFirst', { reason: designError }));
          return;
        }
      }
      try {
        const result = await update.mutateAsync({
          id: roomId,
          input: {
            baseUpdatedAt: qc.getQueryData<RoomView>(['room', roomId])?.updatedAt,
            name: name !== null && name.trim() && name.trim() !== roomQuery.data?.name ? name.trim() : undefined,
            ceilingHeight: ceiling,
            floorPolygon,
            // The editor never adds or removes a corner, so the loaded ids still name these walls. Sent
            // only when the room has them: an API without wall ids would reject the field (CV3-01a).
            ...(room.walls?.length === floorPolygon.length
              ? { wallIds: room.walls.map((wall) => wall.id) }
              : {}),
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
        setSavedSummary(pending ? impactSummary(t, pending, products) : '');
        setName(null);
      } catch (error) {
        if (isApiError(error) && error.code === 'ROOM_DESIGNS_CHANGED') {
          // Review 5: a design of this room was saved while the room was checked; the room itself did not change.
          setFieldError(t('editor.roomHeight.designsChanged'));
          return;
        } else if (isApiError(error) && error.statusCode === 409) {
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
        } else if (isApiError(error) && error.code === 'ROOM_ITEMS_ABOVE_CEILING') {
          // 61-H (owner Q1): another design of this room has a product the new ceiling would cut.
          const designs = ((error.details as { designs?: { name?: string }[] } | undefined)?.designs ?? [])
            .map((d) => `“${d.name ?? ''}”`)
            .join(', ');
          setFieldError(t('editor.roomHeight.otherDesignsAboveCeiling', { names: designs }));
        } else if (isApiError(error) && error.code === 'OPENING_ABOVE_CEILING') {
          setFieldError(openingAboveCeilingText(t, error.details));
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
    } finally {
      savingRef.current = false;
      useEditorStore.setState({ roomSavePending: false });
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
    [impactText ? impactId : null, errorsShown ? errorsId : null].filter(Boolean).join(' ') || undefined;
  const blocked = Boolean(
    (areaDraft && (!parsedArea || raisedIssues.length > 0)) ||
      (ceilingDropDraft?.mode === 'area' && !parsedCeilingArea) ||
      (ceilingDropDraft?.mode === 'frame' && !parsedFrame) ||
      combinedCeilingIssues.length > 0 ||
      errorLines.length > 0,
  );
  // A-S3: the save button stays focusable while blocked; a press (or Enter in a field) points at the reason instead.
  const submit = (event: FormEvent) => {
    event.preventDefault();
    // Review 4: a press during the design flush or the PATCH does nothing (no second PATCH, no stale "busy" error).
    if (update.isPending || savingRef.current) return;
    if (blocked) {
      setErrorsShownFor(draftKey);
      setFocusErrorTick((n) => n + 1);
      return;
    }
    void save();
  };
  const shownLines = errorLines.slice(0, MAX_ERROR_LINES);
  const moreLines = errorLines.length - shownLines.length;

  return (
    // A-N2: a real form, so Enter in a field saves (or points at the error that blocks it). Editor shortcuts ignore keys typed into an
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
      {/* A-S1 / 61-H: always mounted polite region (a region mounted later is not reliably announced) for the settled
          error block. Only the save-time error below is an alert. */}
      <div role="status" aria-live="polite" className="space-y-2" data-testid="room-status">
        {errorsShown && (
          <div
            id={errorsId}
            data-room-error
            data-testid="room-errors"
            className="flex gap-2 rounded-xl border border-danger-600/30 bg-danger-600/10 px-4 py-3 text-sm text-danger-600"
          >
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <div className="min-w-0 space-y-1">
              <p className="font-semibold">{t('editor.roomHeight.errorsTitle')}</p>
              <p>{t('editor.roomHeight.errorsFix')}</p>
              <ul className="list-disc space-y-0.5 pl-4">
                {shownLines.map((line, index) => (
                  <li key={index}>{line}</li>
                ))}
                {moreLines > 0 && <li>{t('editor.roomHeight.errorsMore', { count: moreLines })}</li>}
              </ul>
            </div>
          </div>
        )}
      </div>
      {fieldError && <Alert tone="danger">{fieldError}</Alert>}
      {saved && (
        <Alert tone="success">
          {t('editor.dimensionsSaved')}
          {savedSummary && ` ${t('editor.roomHeight.impactTitle')} ${savedSummary}`}
        </Alert>
      )}
      <Button
        ref={saveRef}
        type="submit"
        block
        size="sm"
        className="h-11 rounded-lg aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        loading={update.isPending}
        aria-disabled={blocked ? true : undefined}
        aria-describedby={describedBy}
        data-testid="room-save"
      >
        {t('editor.applyDimensions')}
      </Button>
    </form>
  );
}
