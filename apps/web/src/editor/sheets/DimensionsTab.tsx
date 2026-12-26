import { refreshRoom, takeRoom } from '../refreshRoom';
import type { RoomView } from '../../rooms/rooms.api';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import {
  openingsBelowRaisedFloor,
  polygonArea,
  resizeRectangleKeepingVertices,
  validateCeilingAreas,
  validateRaisedAreas,
  validateStructureOpenings,
  wallsOf,
  type CeilingAreaIssue,
  type RaisedAreaIssue,
  type StructureIssue,
} from '@keyif/scene-engine';
import { type CeilingArea, type CeilingFrame, type RaisedArea, type RoomDocument, type SceneDocument, type Vec2 } from '@keyif/scene-schema';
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
import { toOpeningInput } from '../openingInput';
import { resizeOpenings } from '../resizeOpenings';
import { toErrorText } from '../../lib/errorText';
import { roomChangeImpact, type RoomChangeImpact } from '../roomChangeImpact';
import { capturedLabel } from '../capturedEdits';
import { CeilingStepPicker, StepGoneAlert, type StepDraft } from './CeilingStepPicker';
import { CeilingTransitionSection } from './CeilingTransitionField';
import { RaisedSideSection } from './RaisedSideSection';
import { AreaListSection } from './AreaListSection';
import { ChangedNote, DimensionChangeList } from './DimensionChanges';
import { dimensionChanges, formatMetres } from './pendingDimensions';
import { areaEditEnabled, areaListsEnabled, areaPresetsEnabled, areaSlabsEnabled, ceilingHolesEnabled, frameProfileEnabled, frameProfileLocked, roomHoldsCeilingRing } from './areaListGate';
import { useAreaEdit } from '../areaEdit.store';
import { liftOpeningsForAreas, planRoomFrom } from '../areaEdit/areaEditDraft';
import { useAreaListDraft, useDebounced } from './useAreaListDraft';
import { frameIssueKey } from './frameProfileDraft';
import { LIST_CAPS, areaIssueKey, listDraftFromRoom, parseLists, toWire, wireShapes, type ListDraft } from './areaListDraft';
import { deriveRaisedState, liftOpeningsToRaisedFloor, metresOf, parseRaised, parseRaisedSide, toRaisedDraft, type RaisedDraft } from './raisedSideDraft';
import {
  applyDropTransition,
  draftFromTransition,
  isFrameIssue,
  switchDropMode,
  withoutTransitionIssues,
  withTransitionKey,
  type TransitionDraft,
} from './ceilingTransitionDraft';

/** Task 61-C (N1): the visible impact preview waits this long after the last keystroke. */
const IMPACT_DEBOUNCE_MS = 250;
/**
 * Review A-S2/A-S1: screen readers hear the preview and the interior-wall error about this long after the last
 * keystroke (through a separate visually hidden live node), so typing "200" is not read out three times.
 */
const ANNOUNCE_DEBOUNCE_MS = 800;
/** Task 61-H (architect 9): at most this many offender lines; the rest is "+N daha". */
const MAX_ERROR_LINES = 5;
/** LV-8b: no raised area is lifted (a shared empty set, so a reset never allocates). */
const NO_LIFT: ReadonlySet<string> = new Set();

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
    ...(impact.recessSpots ?? []).map((id) => item(id, impact.recessSlabSpots?.includes(id) ? 'reasonRecessSlab' : 'reasonRecessDrop')),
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
  /** A free outline (no step line) has no rectangle fields: it is kept as saved and only its drop is edited. */
  source?: CeilingArea;
  /** The stored area behind the texts: a field nobody changed keeps its stored number. */
  stored?: CeilingArea;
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
  stored: area as CeilingArea,
  id: area.id,
  x: cm(area.x),
  z: cm(area.z),
  width: cm(area.width),
  depth: cm(area.depth),
  elevation: cm(area.elevation),
});
const areaKeys = ['x', 'z', 'width', 'depth', 'elevation'] as const;

function parseArea(draft: AreaDraft): CeilingArea | null {
  const { stored } = draft;
  if (stored && areaKeys.every((key) => draft[key] === cm(stored[key]))) return stored;
  const values = areaKeys.map((key) => metresOf(draft[key], stored?.[key]));
  if (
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
  const elevation = metresOf(draft.elevation, draft.source.elevation);
  if (!Number.isFinite(elevation) || elevation <= 0) return null;
  return elevation === draft.source.elevation ? draft.source : { ...draft.source, elevation };
}

// Whole-room ceiling frame ("asma tavan", task 15 follow-up): a border of `width` around the
// room's own walls drops by `elevation`, automatically following the room's shape — no position or
// size of its own, unlike a positioned ceiling/floor area.
type FrameDraft = { width: string; elevation: string; transition?: TransitionDraft; stored?: CeilingFrame };
const toFrameDraft = (frame: CeilingFrame): FrameDraft => ({
  width: cm(frame.width),
  elevation: cm(frame.elevation),
  transition: draftFromTransition(frame.transition),
  stored: frame,
});
function parseFrame(draft: FrameDraft): CeilingFrame | null {
  const { stored } = draft;
  const width = metresOf(draft.width, stored?.width);
  const elevation = metresOf(draft.elevation, stored?.elevation);
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(elevation) || elevation <= 0) {
    return null;
  }
  return stored && width === stored.width && elevation === stored.elevation ? stored : { width, elevation };
}

// One "Alçak tavan alanı" section covers both dropped-ceiling styles (task 15 follow-up, second
// redesign): a positioned rectangle, or a whole-room frame — never both at once, so this is a
// single draft with a `mode` tag rather than two independent ones.
// A diagonal step (LV-5c) is a third mode: its draft is the two line points, the dropping side and the drop.
type CeilingDropDraft =
  | { mode: 'area'; area: AreaDraft }
  | { mode: 'frame'; frame: FrameDraft }
  /** `stored`: the saved area this line was loaded from; its height (and all of it, while untouched) is kept exactly. */
  | { mode: 'step'; step: StepDraft; stored?: CeilingArea };
const defaultStepDraft = (): StepDraft => ({ id: crypto.randomUUID(), a: null, b: null, side: null, elevation: '15' });

/** The draft for a saved ceiling area: a step line round-trips as a step, everything else as before. */
function draftFromCeilingArea(area: CeilingArea): CeilingDropDraft {
  if (area.split) {
    return {
      mode: 'step',
      stored: area,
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

const storedRaisedDraft = (document: RoomDocument | null | undefined): RaisedDraft | null =>
  document?.raisedAreas[0] ? toRaisedDraft(document.raisedAreas[0]) : null;

/**
 * PRO-V2-14: the draft of a section, made from the room by `fromRoom` until somebody edits it. An edit is kept when the room changes
 * under it (another device, another save of this page); a draft that is back to what the room gives is no edit.
 */
function useFollowingDraft<T>(room: RoomDocument | null, fromRoom: (room: RoomDocument | null) => T) {
  const stored = useMemo(() => fromRoom(room), [fromRoom, room]);
  const [edit, setEdit] = useState<{ draft: T } | null>(null);
  const set = (next: SetStateAction<T>) =>
    setEdit((current) => {
      const draft = typeof next === 'function' ? (next as (before: T) => T)(current ? current.draft : stored) : next;
      return JSON.stringify(draft) === JSON.stringify(stored) ? null : { draft };
    });
  return [edit ? edit.draft : stored, set, () => setEdit(null)] as const;
}

/**
 * The area a step draft stands for on `floorPolygon`, by the same rule as a raised side: `null` while the draft is incomplete or its
 * drop is not a positive number; `'split'` when the line no longer cuts the room into two pieces; the stored area itself while
 * nothing about it changed.
 */
const parseStep = (draft: { step: StepDraft; stored?: CeilingArea }, floorPolygon: readonly Vec2[]): CeilingArea | null | 'split' =>
  parseRaisedSide(draft.step, floorPolygon, draft.stored);
const defaultAreaDraft = (xs: number[], zs: number[]): AreaDraft => ({
  id: crypto.randomUUID(),
  x: '0',
  z: '0',
  width: cm(Math.min(1, (Math.max(...xs) - Math.min(...xs)) / 2)),
  depth: cm(Math.min(1, (Math.max(...zs) - Math.min(...zs)) / 2)),
  elevation: '15',
});
const defaultFrameDraft = (): FrameDraft => ({ width: '30', elevation: '15' });

/** LV-8d: drops the `ceilingFrame` key of a payload when the stored profile cannot be edited here. */
function withoutLockedFrame<T extends { ceilingFrame?: unknown }>(payload: T, locked: boolean): T {
  if (!locked) return payload;
  const { ceilingFrame: _kept, ...rest } = payload;
  return rest as T;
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
 * The rectangle a width/depth draft describes, or null when out of range. Resized vertex by vertex
 * (`resizeRectangleKeepingVertices`, P3-2f §5.5 point 1 and CV3-01a §3.2): the corner order stays as stored, so every wall
 * index (and so every opening, rail, wall item and wall id) keeps its side.
 */
function rectPolygon(initial: readonly Vec2[], widthCm: string, depthCm: string): Vec2[] | null {
  const size = sizeOf(initial);
  const w = metresOf(widthCm, size.width);
  const d = metresOf(depthCm, size.depth);
  // Neither field was changed: the stored outline itself, millimetres and all.
  if (w === size.width && d === size.depth) return [...initial];
  if (!Number.isFinite(w) || !Number.isFinite(d) || w < 1 || w > 30 || d < 1 || d > 30) return null;
  return resizeRectangleKeepingVertices(initial, w, d);
}

/** The width and depth of an outline (its bounding rectangle), in metres. */
function sizeOf(polygon: readonly Vec2[]): { width: number; depth: number } {
  const xs = polygon.map((p) => p[0]);
  const zs = polygon.map((p) => p[1]);
  return { width: Math.max(...xs) - Math.min(...xs), depth: Math.max(...zs) - Math.min(...zs) };
}

/** The ceiling height a text stands for (the stored one while nobody changed the field), or null when out of range. */
function ceilingOf(room: RoomDocument, ceilingCm: string): number | null {
  const height = metresOf(ceilingCm, room.ceilingHeight);
  if (height === room.ceilingHeight) return height;
  return Number.isFinite(height) && height >= 2 && height <= 6 ? height : null;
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
    widthCm: string;
    depthCm: string;
    ceilingCm: string;
    polygon: Vec2[];
    raisedDraft: RaisedDraft | null;
    ceilingDropDraft: CeilingDropDraft | null;
    /** LV-8a: the list editors' draft; when set they replace the single-area drafts. */
    listDraft?: ListDraft | null;
    /** The unconfirmed draft opening: not part of the saved room, so a rectangle resize leaves it where it is. */
    draftOpeningId: string | null;
  },
): RoomDocument | null {
  if (!room) return null;
  const ceilingHeight = ceilingOf(room, d.ceilingCm);
  if (ceilingHeight === null) return null;
  const outline = d.rect ? rectPolygon(room.floorPolygon, d.widthCm, d.depthCm) : d.polygon;
  if (!outline) return null;
  const sameOutline =
    outline.length === room.floorPolygon.length &&
    outline.every((p) => room.floorPolygon.some((q) => Math.abs(p[0] - q[0]) < 1e-9 && Math.abs(p[1] - q[1]) < 1e-9));
  const listed = d.listDraft ? parseLists(d.listDraft, outline) : null;
  if (listed && !listed.ok) return null;
  const raised = d.raisedDraft ? parseRaised(d.raisedDraft, outline) : null;
  if (d.raisedDraft && !raised) return null;
  const step = d.ceilingDropDraft?.mode === 'step' ? parseStep(d.ceilingDropDraft, outline) : null;
  if (d.ceilingDropDraft?.mode === 'step' && (!step || step === 'split')) return null;
  const dropped0 =
    d.ceilingDropDraft?.mode === 'area' ? parseAreaDraft(d.ceilingDropDraft.area) : step && step !== 'split' ? step : null;
  if (d.ceilingDropDraft?.mode === 'area' && !dropped0) return null;
  // LV-8d: the old frame mode never edits a stored profile (it is read-only there); the preview keeps the frame whole.
  const frame0 = d.ceilingDropDraft?.mode === 'frame' ? (Array.isArray(room.ceilingFrame?.profile) ? room.ceilingFrame! : parseFrame(d.ceilingDropDraft.frame)) : null;
  if (d.ceilingDropDraft?.mode === 'frame' && !frame0) return null;
  // LV-5e: the preview is made from the draft WITH its slope, as the save sends it.
  const sendable = applyDropTransition(d.ceilingDropDraft, dropped0, frame0);
  if (!sendable) return null;
  const { dropped, frame } = sendable;
  // P3-2f §5.5: a rectangle resize carries the saved openings with it (a shorter wall moves them back, or blocks the save).
  let openings = room.openings;
  if (d.rect && !sameOutline) {
    const plan = resizeOpenings(room.openings.filter((o) => o.id !== d.draftOpeningId), room.floorPolygon, outline);
    if (plan.tooWide > 0 || plan.overlapping > 0) return null;
    if (plan.changed) openings = [...plan.openings, ...room.openings.filter((o) => o.id === d.draftOpeningId)];
  }
  const next: RoomDocument = {
    ...room,
    ceilingHeight,
    floorPolygon: sameOutline ? room.floorPolygon : outline,
    openings,
    raisedAreas: listed ? listed.raised : raised ? [raised] : [],
    ceilingAreas: listed ? listed.ceiling : dropped ? [dropped] : [],
    ceilingFrame: (listed ? listed.frame : frame) ?? undefined,
  };
  const shape = (r: RoomDocument) =>
    JSON.stringify([r.ceilingHeight, r.floorPolygon, r.openings, r.raisedAreas, r.ceilingAreas, r.ceilingFrame ?? null]);
  return shape(next) === shape(room) ? null : next;
}

/**
 * The wall-span remap the save applies to the open design's rails (a rectangle resize only, §5.5 point 4), for the preview and
 * `fitsUnder`, so both see the same rails as the save: a rail over no window follows the wall spans there too.
 */
function previewRemap(room: RoomDocument, draft: RoomDocument): { wallSpanRemap: { from: Vec2[]; to: Vec2[] } } | undefined {
  return isAxisAlignedRect(room.floorPolygon) && JSON.stringify(room.floorPolygon) !== JSON.stringify(draft.floorPolygon)
    ? { wallSpanRemap: { from: room.floorPolygon, to: draft.floorPolygon } }
    : undefined;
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
    ...previewRemap(s.room, draft),
  });
}

/** Review 2: whether the open design, adapted to `draft` (`relevelForRoom`), has no BLOCK under it. */
function fitsUnder(draft: RoomDocument | null): boolean {
  const s = useEditorStore.getState();
  if (!draft || !s.room || !s.scene) return false;
  const next = relevelForRoom(
    s.room,
    draft,
    s.scene,
    s.products,
    { templates: s.templates, runPoses: s.customFurnitureBaseline.runPoses },
    undefined,
    previewRemap(s.room, draft)?.wallSpanRemap,
  );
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
  const draftOpeningId = useEditorStore((s) => s.draftOpeningId);
  const roomQuery = useRoom(roomId ?? undefined);
  const update = useUpdateRoom();

  const initial = room?.floorPolygon ?? [];
  const rect = isAxisAlignedRect(initial);
  const xs = initial.map((p) => p[0]);
  const zs = initial.map((p) => p[1]);
  const [name, setName] = useState<string | null>(null);
  // PRO-V2-14: the fields show whole centimetres, the room keeps millimetres. Like the name, a size is a draft only once somebody
  // edits it (null until then): an untouched field follows the room, and its text is never read back as a size.
  const size = sizeOf(initial);
  const [widthDraft, setWidthDraft] = useState<string | null>(null);
  const [depthDraft, setDepthDraft] = useState<string | null>(null);
  const [ceilingDraft, setCeilingDraft] = useState<string | null>(null);
  const [polygonDraft, setPolygonDraft] = useState<Vec2[] | null>(null);
  const [wallDrafts, setWallDrafts] = useState<Record<number, string>>({});
  const widthCm = widthDraft ?? cm(size.width);
  const depthCm = depthDraft ?? cm(size.depth);
  const ceilingCm = ceilingDraft ?? cm(room?.ceilingHeight ?? 2.7);
  const polygon = polygonDraft ?? initial;
  const forgetSizes = () => {
    setWidthDraft(null);
    setDepthDraft(null);
    setCeilingDraft(null);
    setPolygonDraft(null);
    setWallDrafts({});
  };
  const [fieldError, setFieldError] = useState('');
  // Like the sizes, a section is a draft of its own only once somebody edits it: until then it follows the room.
  const [rawRaisedDraft, setRaisedDraft, forgetRaised] = useFollowingDraft(room, storedRaisedDraft);
  // LV-4m-3: "move the openings onto the raised floor" goes into the next save.
  const [liftDoors, setLiftDoors] = useState(false);
  // LV-8b: with the plan editor on, the door lift is per raised area (the ids whose doors go onto THEIR floor); the boolean above stays the fallback.
  const [liftAreas, setLiftAreas] = useState<ReadonlySet<string>>(NO_LIFT);
  const [serverAreaIssues, setServerAreaIssues] = useState<{ code: string; message: string }[]>([]);
  const [rawCeilingDropDraft, setCeilingDropDraft, forgetCeilingDrop] = useFollowingDraft(room, initialDropDraft);
  // LV-8a: the list editors replace the single-area sections only when the API is known to take the marker (`areaListGate`);
  // until then everything below behaves as before. In list mode the single-area drafts are not used at all.
  // The flag ships only AFTER the API step (caps, marker, old-client table) is deployed: an older API answers 400 to `shapes`.
  const listMode = areaListsEnabled(roomQuery.data, room);
  // LV-8d: the frame "Kesit" editor needs the list mode and its own flag; a stored profile this build cannot edit is read-only and never sent.
  const profileEditor = listMode && frameProfileEnabled();
  const profileLocked = frameProfileLocked(room, profileEditor);
  const lists = useAreaListDraft(() => listDraftFromRoom(room));
  // The room version the list draft was seeded from: a marked save sends THIS as `baseUpdatedAt`, never the cache's current
  // value, so a refetch between opening and saving cannot smuggle a fresh base under a stale draft (the API answers 409).
  const latestBase = () => qc.getQueryData<RoomView>(['room', roomId ?? ''])?.updatedAt ?? roomQuery.data?.updatedAt;
  const listsJson = room ? JSON.stringify([room.raisedAreas, room.ceilingAreas, room.ceilingFrame ?? null]) : '';
  const seedBase = useRef<string | undefined>(latestBase());
  const seedJson = useRef(listsJson);
  const listsUpdateRef = lists.update;
  const raisedDraft = listMode ? null : rawRaisedDraft;
  const ceilingDropDraft = listMode ? null : rawCeilingDropDraft;
  const [serverCeilingAreaIssues, setServerCeilingAreaIssues] = useState<
    { code: string; message: string; areaId?: string; reason?: string }[]
  >([]);
  const [serverFrameIssues, setServerFrameIssues] = useState<{ code: string; message: string; areaId?: string; reason?: string }[]>(
    [],
  );
  const [focusStep, setFocusStep] = useState(false);
  const [saved, setSaved] = useState(false);
  const [movedOpenings, setMovedOpenings] = useState(0);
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
    widthCm,
    depthCm,
    ceilingCm,
    polygon,
    raisedDraft,
    ceilingDropDraft,
    listDraft: listMode ? lists.draft : null,
    draftOpeningId,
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

  // A pristine (unedited) draft follows the room (a refetch, another save); a dirty one is kept and the 409 path decides.
  const listsResetRef = lists.reset;
  const listsDirty = lists.canUndo;
  useEffect(() => {
    if (!listMode || !room || listsDirty) return;
    if (seedJson.current !== listsJson) {
      seedJson.current = listsJson;
      listsResetRef(listDraftFromRoom(room));
    }
    seedBase.current = latestBase();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listMode, listsJson, listsDirty, roomQuery.data?.updatedAt, room]);

  const settledList = useDebounced(lists.draft, 150);
  // Row parsing against the current outline, memoised on the draft and the dimensions only.
  const listPolygon = useMemo(
    () => (rect ? rectPolygon(initial, widthCm, depthCm) : polygon) ?? initial,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rect, widthCm, depthCm, polygon, room],
  );
  const parsedLists = useMemo(() => parseLists(lists.draft, listPolygon), [lists.draft, listPolygon]);
  // LV-8b: the plan editor edits (and the plan draws) the room the PARSED rows describe, published whenever the draft changes.
  const editMode = listMode && areaEditEnabled();
  const typedCeiling = metresOf(ceilingCm, room?.ceilingHeight);
  const planCeiling = typedCeiling > 0 ? typedCeiling : (room?.ceilingHeight ?? 2.7);
  useEffect(() => {
    if (!editMode || !room) return;
    // While a row does not parse the plan editor is frozen (no draft room, no handles): it never edits a stale room.
    if (!parsedLists.ok) {
      useAreaEdit.getState().publish(null, null);
      return;
    }
    useAreaEdit.getState().publish(planRoomFrom(room, listPolygon, planCeiling, parsedLists), parsedLists);
  }, [editMode, room, parsedLists, listPolygon, planCeiling]);
  useEffect(() => () => useAreaEdit.getState().publish(null, null), []);
  // LV-8b step 2: "Orta açıklık ekle" on ceiling areas is offered only when the API accepts rings (gate `ceilingHolesEnabled`).
  const ceilingHolesOn = ceilingHolesEnabled(roomQuery.data, room);
  useEffect(() => {
    if (editMode) useAreaEdit.getState().setCeilingHoles(ceilingHolesOn);
  }, [editMode, ceilingHolesOn]);
  // A plan edit changes the draft like a row edit does: the server's answers about the old draft go away.
  useEffect(() => {
    if (!editMode) return;
    return useAreaEdit.subscribe((now, before) => {
      if (now.history?.draft === before.history?.draft) return;
      setServerAreaIssues((cur) => (cur.length ? [] : cur));
      setServerCeilingAreaIssues((cur) => (cur.length ? [] : cur));
      setServerFrameIssues((cur) => (cur.length ? [] : cur));
    });
  }, [editMode]);
  const listUpdate = useCallback(
    (next: ListDraft | ((d: ListDraft) => ListDraft), coalesce?: string | null) => {
      setServerAreaIssues([]);
      setServerCeilingAreaIssues([]);
      setServerFrameIssues([]);
      listsUpdateRef(next, coalesce ?? null);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  // LV-8a: the draft's validation runs 150 ms after the last keystroke (row-local parsing is immediate, in render).
  const listCheck = useMemo(() => {
    if (!listMode || !room) return null;
    const outline = rect ? rectPolygon(initial, widthCm, depthCm) : polygon;
    const height = metresOf(ceilingCm, room.ceilingHeight);
    if (!outline || !Number.isFinite(height)) return null;
    const parsed = parseLists(settledList, outline);
    if (!parsed.ok) return { raised: [], ceiling: [], frame: [] };
    const raised = validateRaisedAreas({ floorPolygon: outline, ceilingHeight: height, raisedAreas: parsed.raised }, LIST_CAPS);
    const ceiling = validateCeilingAreas(
      { floorPolygon: outline, ceilingHeight: height, ceilingAreas: parsed.ceiling, raisedAreas: parsed.raised, ceilingFrame: parsed.frame ?? undefined },
      LIST_CAPS,
    );
    return { raised, ceiling: ceiling.filter((i) => !isFrameIssue(i)), frame: ceiling.filter(isFrameIssue) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listMode, settledList, rect, widthCm, depthCm, polygon, ceilingCm, room]);

  const fieldIds = useId();

  if (!room || !roomId) return null;

  const nextPolygon = (): Vec2[] | null => (rect ? rectPolygon(initial, widthCm, depthCm) : polygon);
  // Openings stay where they are in the room; a shorter wall moves them back or blocks the save (P3-2f §5.5 points 2, 5).
  // The unconfirmed draft opening is not part of the saved room: it is left out here and carried over after the save.
  const savedOpenings = room.openings.filter((o) => o.id !== draftOpeningId);
  const resizedOpenings = (floorPolygon: Vec2[] | null) =>
    rect && floorPolygon ? resizeOpenings(savedOpenings, room.floorPolygon, floorPolygon) : null;

  const wallLengths = wallsOf(polygon).map((w) => cm(w.length));
  const applyWall = (index: number) => {
    const typed = wallDrafts[index];
    // Passing through the field, or putting back what it showed, is no change of the wall.
    if (typed === undefined || typed === wallLengths[index]) return;
    const length = Number(typed) / 100;
    if (!Number.isFinite(length) || length < 0.1 || length > 30) return;
    setPolygonDraft(withWallLength(polygon, index, length));
    setWallDrafts({});
  };

  const save = async () => {
    setSaved(false);
    setMovedOpenings(0);
    setFieldError('');
    setServerAreaIssues([]);
    setServerCeilingAreaIssues([]);
    setServerFrameIssues([]);
    const ceiling = ceilingOf(room, ceilingCm);
    const floorPolygon = nextPolygon();
    if (!floorPolygon || ceiling === null) {
      setFieldError(t('rooms.validation.dimensions'));
      return;
    }
    // LV-8a: with the list editors every row is parsed against the new outline; the lists go out in full with the marker.
    const listed = listMode ? parseLists(lists.draft, floorPolygon) : null;
    if (listed && !listed.ok) {
      setFieldError(t('editor.areaList.invalidRows'));
      return;
    }
    // `shapes` goes out only when the lists differ from the stored ones: a dimensions-only save stays unmarked.
    const listsChanged =
      Boolean(listed) &&
      JSON.stringify([listed!.raised, listed!.ceiling, listed!.frame ?? null]) !==
        JSON.stringify([room.raisedAreas, room.ceilingAreas, room.ceilingFrame ?? null]);
    const marked = listsChanged;
    const listBase = seedBase.current;
    if (marked && !listBase) {
      // The API answers BASE_REQUIRED to `shapes` without `baseUpdatedAt`: never send the marker blind.
      setFieldError(t('editor.areaList.baseMissing'));
      return;
    }
    const raised = raisedDraft ? parseRaised(raisedDraft, floorPolygon) : null;
    if (raisedDraft && !raised) {
      // A line that does not fit is shown by the section itself (gone alert / error text), not twice.
      if (raisedDraft.mode === 'rect' || (raisedDraft.step.a && raisedDraft.step.b && raisedDraft.step.side && !raisedState.gone && !raisedState.noFit)) {
        setFieldError(t('editor.raisedArea.invalidNumbers'));
      }
      return;
    }
    const step = ceilingDropDraft?.mode === 'step' ? parseStep(ceilingDropDraft, floorPolygon) : null;
    const dropped = ceilingDropDraft?.mode === 'area' ? parseAreaDraft(ceilingDropDraft.area) : step && step !== 'split' ? step : null;
    if (ceilingDropDraft?.mode === 'step' && !dropped) {
      setFieldError(t(step === 'split' ? 'editor.ceilingStep.errors.CEILING_SPLIT_INVALID' : 'editor.ceilingStep.invalidNumbers'));
      return;
    }
    if (ceilingDropDraft?.mode === 'area' && !dropped) {
      setFieldError(t('editor.ceilingArea.invalidNumbers'));
      return;
    }
    const frame = ceilingDropDraft?.mode === 'frame' ? (profileLocked ? room.ceilingFrame! : parseFrame(ceilingDropDraft.frame)) : null;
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
    const raisedAreas = listed ? listed.raised : raised ? [raised] : [];
    const ceilingAreas = listed ? listed.ceiling : sendable.dropped ? [sendable.dropped] : [];
    const frameToSend = listed ? listed.frame : sendable.frame;
    const areaIssues = validateRaisedAreas({ floorPolygon, ceilingHeight: ceiling, raisedAreas }, listed ? LIST_CAPS : undefined);
    if (areaIssues.length > 0) return;
    const ceilingAreaIssues = validateCeilingAreas(
      {
        floorPolygon,
        ceilingHeight: ceiling,
        ceilingAreas,
        raisedAreas,
        ceilingFrame: frameToSend ?? undefined,
      },
      listed ? LIST_CAPS : undefined,
    );
    if (ceilingAreaIssues.length > 0) return;
    const resized = resizedOpenings(floorPolygon);
    if (resized && (resized.tooWide > 0 || resized.overlapping > 0)) return;
    // LV-4m-3: the openings of this save (the saved ones, resized if the walls moved), lifted onto the raised floor when asked.
    const liftInput = { floorPolygon, raisedAreas, ceilingHeight: ceiling, openings: resized?.changed ? resized.openings : savedOpenings };
    const lifted = editMode
      ? liftAreas.size > 0
        ? liftOpeningsForAreas(liftInput, liftAreas)
        : null
      : liftDoors
        ? liftOpeningsToRaisedFloor(liftInput)
        : null;
    const sentOpenings = lifted?.changed ? lifted.openings : resized?.changed ? resized.openings : null;
    const fromPolygon = room.floorPolygon;
    // PRO-V2-14: only what was changed goes out. The server takes any outline as an edit of the walls (interior walls are rebuilt on it,
    // scanned wall colours go, a scan is checked again), and a rename is only a rename when nothing else comes with it.
    const newName = name !== null && name.trim() && name.trim() !== roomQuery.data?.name ? name.trim() : undefined;
    const outlineChanged = JSON.stringify(floorPolygon) !== JSON.stringify(room.floorPolygon);
    const ceilingChanged = ceiling !== room.ceilingHeight;
    // The single-area sections show the first raised area and the frame or the first ceiling area: compared with exactly those.
    const areasChanged = listed
      ? listsChanged
      : JSON.stringify([raisedAreas, ceilingAreas, frameToSend ?? null]) !==
        JSON.stringify([room.raisedAreas.slice(0, 1), room.ceilingFrame ? [] : room.ceilingAreas.slice(0, 1), room.ceilingFrame ?? null]);
    if (newName === undefined && !outlineChanged && !ceilingChanged && !areasChanged && !sentOpenings) {
      forgetSizes();
      setName(null);
      setSaved(true);
      setSavedSummary('');
      return;
    }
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
            baseUpdatedAt: marked ? listBase : qc.getQueryData<RoomView>(['room', roomId])?.updatedAt,
            // LV-8b §7: `3` ("knows ceiling holes") whenever the ring gate is on, the stored room holds a ring or the draft does (so removing an opening is never restored by id), else `2` as in 8a.
            ...(marked ? { shapes: wireShapes(ceilingHolesOn || roomHoldsCeilingRing(room) || listed?.ceiling.some((a) => (a.holes?.length ?? 0) > 0) ? 3 : 2, profileEditor, room.ceilingFrame, listed?.frame, listed ? { stored: room.ceilingAreas, saved: listed.ceiling } : undefined) } : {}),
            name: newName,
            ...(ceilingChanged ? { ceilingHeight: ceiling } : {}),
            ...(outlineChanged ? { floorPolygon } : {}),
            // The editor never adds or removes a corner, so the loaded ids still name these walls. Sent
            // only when the room has them: an API without wall ids would reject the field (CV3-01a).
            ...(outlineChanged && room.walls?.length === floorPolygon.length
              ? { wallIds: room.walls.map((wall) => wall.id) }
              : {}),
            // LV-4m: `split: null` turns a former raised side into a plain rectangle; a side carries its line.
            // LV-8d: a stored profile this build cannot edit is never sent back (no `ceilingFrame` key: the stored frame stays).
            ...(listed && marked
              ? withoutLockedFrame(toWire(listed, Boolean(room.ceilingFrame), Boolean(room.ceilingFrame?.profile), {
                  thickAreaIds: new Set(room.ceilingAreas.filter((a) => typeof a.thickness === 'number').map((a) => a.id)),
                  ...(room.ceilingFrame?.profile ? { profile: room.ceilingFrame.profile } : {}),
                }), profileLocked)
              : (!areasChanged && !outlineChanged) || (listed && (room.raisedAreas.length > 1 || room.ceilingAreas.length > 1))
                ? {} // unchanged areas (on a new outline: of a many-area room) are left out, the server keeps and re-anchors them
                : withoutLockedFrame({
                  raisedAreas: raisedAreas.map((r) => ({ ...r, split: r.split ?? null })),
                  // LV-5e: the `transition` key is always sent (the value, or null for "Dik"), so a slope is never kept by accident.
                  ceilingAreas: ceilingAreas.map(withTransitionKey),
                  ceilingFrame: frameToSend && withTransitionKey(frameToSend),
                }, profileLocked)),
            // Without `openings` the API keeps the stored offsets, so a remap is sent in full, with every id (§5.5 point 3).
            ...(sentOpenings ? { openings: sentOpenings.map(toOpeningInput) } : {}),
          },
        });
        // Only the rectangle resize moves the open design's curtain rails with their windows (§5.5 point 4).
        const remap = rect ? { wallSpanRemap: { from: fromPolygon, to: result.document.floorPolygon } } : undefined;
        if (takeRoom(qc, roomId, result, { ...remap, sameCorners: true }) === 'elsewhere') return;
        forgetSizes();
        forgetRaised();
        setLiftDoors(false);
        setLiftAreas(NO_LIFT);
        forgetCeilingDrop();
        lists.reset(listDraftFromRoom(result.document));
        seedJson.current = JSON.stringify([result.document.raisedAreas, result.document.ceilingAreas, result.document.ceilingFrame ?? null]);
        seedBase.current = result.updatedAt;
        setSaved(true);
        setMovedOpenings(resized?.moved ?? 0);
        setSavedSummary(pending ? impactSummary(t, pending, products) : '');
        setName(null);
      } catch (error) {
        if (isApiError(error) && error.code === 'ROOM_DESIGNS_CHANGED') {
          // Review 5: a design of this room was saved while the room was checked; the room itself did not change.
          setFieldError(t('editor.roomHeight.designsChanged'));
          return;
        } else if (isApiError(error) && error.statusCode === 409) {
          try { if ((await refreshRoom(qc, roomId)) === 'elsewhere') return; } catch {
            setFieldError(`${t('apiErrors.CONFLICT')} ${t('editor.conflictReloadHint')}`);
            return;
          }
          const refreshed = useEditorStore.getState().room!;
          setLiftDoors(false);
          setLiftAreas(NO_LIFT);
          // The lists are the full lists: another client's change is adopted, never overwritten by this stale draft.
          lists.reset(listDraftFromRoom(refreshed));
          seedJson.current = JSON.stringify([refreshed.raisedAreas, refreshed.ceilingAreas, refreshed.ceilingFrame ?? null]);
          seedBase.current = qc.getQueryData<RoomView>(['room', roomId])?.updatedAt;
          const reset = rect !== isAxisAlignedRect(refreshed.floorPolygon) || room.floorPolygon.length !== refreshed.floorPolygon.length;
          if (reset) {
            setName(null);
            forgetSizes();
            forgetRaised();
            forgetCeilingDrop();
          }
          setFieldError(reset ? t('editor.roomFieldsReset') : toErrorText(t, error));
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
  const openingPlan = resizedOpenings(nextPolygon());
  const draftCeiling = metresOf(ceilingCm, room.ceilingHeight);
  const raisedState = deriveRaisedState({
    room,
    draft: raisedDraft,
    polygon: nextPolygon() ?? room.floorPolygon,
    ceilingHeight: draftCeiling,
    openings: openingPlan?.changed && openingPlan.tooWide === 0 && openingPlan.overlapping === 0 ? openingPlan.openings : savedOpenings,
    serverIssues: serverAreaIssues,
  });
  const listRaisedIssues = [...(listCheck?.raised ?? []), ...serverAreaIssues];
  const listCeilingIssues = [...(listCheck?.ceiling ?? []), ...serverCeilingAreaIssues];
  const listFrameIssues = [...(listCheck?.frame ?? []), ...serverFrameIssues];
  const listBlocked = listMode && (!parsedLists.ok || listRaisedIssues.length > 0 || listCeilingIssues.length > 0 || listFrameIssues.length > 0);
  const { parsed: parsedArea, precheck: raisedIssues, gone: raisedGone } = raisedState;
  // The pending lift is cleared once no opening is below the raised floor any more.
  const doorsBelowCount = listMode
    ? openingsBelowRaisedFloor({ ...room, floorPolygon: nextPolygon() ?? room.floorPolygon, openings: savedOpenings, raisedAreas: parsedLists.raised }).length
    : raisedState.doorsBelow.length;
  if (liftDoors && doorsBelowCount === 0) setLiftDoors(false);
  if (liftAreas.size > 0 && doorsBelowCount === 0) setLiftAreas(NO_LIFT);
  const stepResult = ceilingDropDraft?.mode === 'step' ? parseStep(ceilingDropDraft, nextPolygon() ?? room.floorPolygon) : null;
  const stepDoesNotFit = stepResult === 'split';
  const parsedCeilingArea =
    ceilingDropDraft?.mode === 'area'
      ? parseAreaDraft(ceilingDropDraft.area)
      : stepResult && stepResult !== 'split'
        ? stepResult
        : null;
  const parsedFrame = ceilingDropDraft?.mode === 'frame' ? (profileLocked ? room.ceilingFrame! : parseFrame(ceilingDropDraft.frame)) : null;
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

  // The pending changes: the draft room as the save would send it (the asked-for door lift included) against the saved one.
  const base = draftRoom ?? room;
  const liftInput = { ...base, openings: base.openings.filter((o) => o.id !== draftOpeningId) };
  const lifted = editMode
    ? liftAreas.size > 0 ? liftOpeningsForAreas(liftInput, liftAreas) : null
    : liftDoors ? liftOpeningsToRaisedFloor(liftInput) : null;
  const savedName = roomQuery.data?.name ?? '';
  const nameChanged = name !== null && Boolean(name.trim()) && name.trim() !== savedName;
  const changes = dimensionChanges(
    t,
    i18n.language,
    // The single-area sections hold the first area only (and the frame or a ceiling area): compared with exactly those.
    {
      ...room,
      openings: savedOpenings,
      ...(listMode ? {} : { raisedAreas: room.raisedAreas.slice(0, 1), ceilingAreas: room.ceilingFrame ? [] : room.ceilingAreas.slice(0, 1) }),
    },
    lifted?.changed ? { ...liftInput, openings: lifted.openings } : liftInput,
    { rect, ...(nameChanged ? { name: { before: savedName, after: name.trim() } } : {}) },
  );

  /**
   * The mark under a field whose text stands for another length than the saved one (nothing while untouched), and the ids that
   * describe the field. `undo` drops the field's own draft and puts the focus back into the field.
   */
  const marked = (field: string, text: string | null | undefined, savedM: number | undefined, undo?: () => void, label?: string) => {
    const changed = text !== null && text !== undefined && savedM !== undefined && (text === '' || Number(text) !== Number(cm(savedM)));
    const noteId = `${fieldIds}-${field}-note`;
    const inputId = `${fieldIds}-${field}`;
    return {
      props: { id: inputId, 'aria-describedby': [changed ? noteId : null, describedBy].filter(Boolean).join(' ') || undefined },
      note: changed ? (
        <ChangedNote
          id={noteId}
          before={`${formatMetres(i18n.language, savedM)} m`}
          undoLabel={label && t('editor.dimensionChanges.undoField', { field: label })}
          onUndo={
            undo &&
            (() => {
              undo();
              document.getElementById(inputId)?.focus();
            })
          }
        />
      ) : null,
    };
  };

  const describedBy =
    [impactText ? impactId : null, errorsShown ? errorsId : null].filter(Boolean).join(' ') || undefined;
  const blocked = Boolean(
    listBlocked ||
    (raisedDraft && (!parsedArea || raisedIssues.length > 0 || raisedGone)) ||
      (ceilingDropDraft?.mode === 'area' && !parsedCeilingArea) ||
      (ceilingDropDraft?.mode === 'step' && (!parsedCeilingArea || stepGone)) ||
      (ceilingDropDraft?.mode === 'frame' && !parsedFrame) ||
      runInvalid ||
      combinedCeilingIssues.length > 0 ||
      (openingPlan && (openingPlan.tooWide > 0 || openingPlan.overlapping > 0)) ||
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
      <div>
        <Field
          id={`${fieldIds}-name`}
          label={t('editor.roomNameLabel')}
          value={name ?? savedName}
          maxLength={80}
          placeholder={savedName}
          onChange={(e) => setName(e.target.value)}
          aria-describedby={nameChanged ? `${fieldIds}-name-note` : undefined}
        />
        {nameChanged && (
          <ChangedNote
            id={`${fieldIds}-name-note`}
            before={savedName}
            undoLabel={t('editor.dimensionChanges.undoField', { field: t('editor.roomNameLabel') })}
            onUndo={() => {
              setName(null);
              document.getElementById(`${fieldIds}-name`)?.focus();
            }}
          />
        )}
      </div>
      {rect ? (
        <div className="grid grid-cols-2 gap-3">
          {(() => {
            const mark = marked('width', widthDraft, size.width, () => setWidthDraft(null), t('rooms.fields.width'));
            return (
              <div className="min-w-0">
                <Field
                  {...mark.props}
                  label={t('rooms.fields.width')}
                  type="number"
                  inputMode="decimal"
                  min="100"
                  max="3000"
                  value={widthCm}
                  onChange={(e) => setWidthDraft(e.target.value)}
                />
                {mark.note}
              </div>
            );
          })()}
          {(() => {
            const mark = marked('depth', depthDraft, size.depth, () => setDepthDraft(null), t('rooms.fields.depth'));
            return (
              <div className="min-w-0">
                <Field
                  {...mark.props}
                  label={t('rooms.fields.depth')}
                  type="number"
                  inputMode="decimal"
                  min="100"
                  max="3000"
                  value={depthCm}
                  onChange={(e) => setDepthDraft(e.target.value)}
                />
                {mark.note}
              </div>
            );
          })()}
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-xs text-ink-500">{t('editor.polygonNote')}</p>
          <div className="grid grid-cols-2 gap-3">
            {wallLengths.map((length, i) => {
              const saved = wallsOf(room.floorPolygon)[i]?.length;
              const mark = marked(`wall-${i}`, wallDrafts[i] ?? length, saved);
              return (
                <div key={i} className="min-w-0">
                  <Field
                    {...mark.props}
                    label={t('editor.wallLengthN', { n: i + 1 })}
                    type="number"
                    inputMode="decimal"
                    min="10"
                    max="3000"
                    value={wallDrafts[i] ?? length}
                    onChange={(e) => setWallDrafts((drafts) => ({ ...drafts, [i]: e.target.value }))}
                    onBlur={() => applyWall(i)}
                    onKeyDown={(e) => {
                      // A wall length is applied on blur; Enter applies it too instead of saving the stale outline.
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        applyWall(i);
                      }
                    }}
                  />
                  {mark.note}
                </div>
              );
            })}
          </div>
        </div>
      )}
      {(() => {
        const mark = marked('ceiling', ceilingDraft, room.ceilingHeight, () => setCeilingDraft(null), t('rooms.fields.ceiling'));
        return (
          <div>
            <Field
              {...mark.props}
              label={t('rooms.fields.ceiling')}
              type="number"
              inputMode="decimal"
              min="200"
              max="600"
              value={ceilingCm}
              onChange={(e) => setCeilingDraft(e.target.value)}
            />
            {mark.note}
          </div>
        );
      })()}
      {listMode ? (
        <>
          {(['raised', 'ceiling'] as const).map((kind) => (
            <AreaListSection
              key={kind}
              kind={kind}
              draft={lists.draft}
              update={listUpdate}
              undo={lists.undo}
              canUndo={lists.canUndo}
              floorPolygon={listPolygon}
              ceilingHeight={draftCeiling}
              parsed={parsedLists}
              issues={kind === 'raised' ? listRaisedIssues : listCeilingIssues}
              frameIssues={listFrameIssues}
              frameProfile={profileEditor}
              slabs={listMode && areaSlabsEnabled()}
              presets={listMode && areaPresetsEnabled()}
              room={room}
              openings={savedOpenings}
              liftDoors={liftDoors}
              onLiftDoors={setLiftDoors}
              {...(editMode
                ? {
                    areaEdit: true,
                    redo: lists.redo,
                    canRedo: lists.canRedo,
                    liftAreas,
                    onToggleLift: (id: string) =>
                      setLiftAreas((cur) => {
                        const next = new Set(cur);
                        if (!next.delete(id)) next.add(id);
                        return next;
                      }),
                  }
                : {})}
            />
          ))}
        </>
      ) : (
      <RaisedSideSection
        draft={raisedDraft}
        onChange={(next) => {
          setServerAreaIssues([]);
          if (!next) setLiftDoors(false);
          setRaisedDraft(next);
        }}
        floorPolygon={nextPolygon() ?? room.floorPolygon}
        replacesRect={Boolean(room.raisedAreas[0] && !room.raisedAreas[0].split)}
        state={raisedState}
        liftDoors={liftDoors}
        onLiftDoors={setLiftDoors}
      />
      )}
      {!listMode && (
      <section
        className="min-w-0 space-y-3 border-t border-ink-200 pt-4"
        aria-label={t('editor.ceilingArea.title')}
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-ink-900">{t('editor.ceilingArea.title')}</h3>
          {!profileLocked && (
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
          )}
        </div>
        {profileLocked && (
          // LV-8d: this build cannot edit a ceiling cross-section; nothing here can change it and the save sends no frame.
          <p className="text-sm text-ink-700" data-testid="frame-profile-readonly">{t('editor.ceilingFrame.readOnly')}</p>
        )}
        {ceilingDropDraft && !profileLocked && (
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
            {areaKeys.filter((key) => !ceilingDropDraft.area.source || key === 'elevation').map((key) => {
              const stored = ceilingDropDraft.area.stored;
              const mark = marked(`dropped-${key}`, ceilingDropDraft.area[key], stored?.[key]);
              return (
                <div key={key} className="min-w-0">
                  <Field
                    {...mark.props}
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
                  {mark.note}
                </div>
              );
            })}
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
              {t(areaIssueKey('editor.ceilingArea', issue), { defaultValue: issue.message })}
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
              setCeilingDropDraft({ ...ceilingDropDraft, step });
            }}
          />
        )}
        {ceilingDropDraft?.mode === 'step' && stepGone && (
          <StepGoneAlert
            onMove={() => {
              // Move: keep the side and the drop, draw the line again (as a new step, so it is not "the saved one").
              setServerCeilingAreaIssues([]);
              setFocusStep(true);
              setCeilingDropDraft({ ...ceilingDropDraft, step: { ...ceilingDropDraft.step, id: crypto.randomUUID(), a: null, b: null } });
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
              {t(areaIssueKey('editor.ceilingArea', issue), { defaultValue: issue.message })}
            </Alert>
          ))}
        {ceilingDropDraft?.mode === 'frame' && !profileLocked && (
          <div className="grid min-w-0 grid-cols-2 gap-3">
            {(() => {
              const mark = marked('frame-width', ceilingDropDraft.frame.width, ceilingDropDraft.frame.stored?.width);
              return (
                <div className="min-w-0">
                  <Field
                    {...mark.props}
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
                  {mark.note}
                </div>
              );
            })()}
            {(() => {
              const mark = marked('frame-elevation', ceilingDropDraft.frame.elevation, ceilingDropDraft.frame.stored?.elevation);
              return (
                <div className="min-w-0">
                  <Field
                    {...mark.props}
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
                  {mark.note}
                </div>
              );
            })()}
          </div>
        )}
        {ceilingDropDraft?.mode === 'frame' && !parsedFrame && (
          <Alert tone="danger">{t('editor.ceilingFrame.invalidNumbers')}</Alert>
        )}
        {ceilingDropDraft?.mode === 'frame' &&
          plainFrameIssues.map((issue, index) => (
            <Alert key={`${issue.code}-${index}`} tone="danger">
              {t(frameIssueKey(issue), { defaultValue: issue.message })}
            </Alert>
          ))}
        {ceilingDropDraft && !outlineGone && !stepGone && !profileLocked && (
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
      )}
      <p className="text-sm text-ink-700">
        {t('editor.roomArea')} <strong>{area.toFixed(2)} m²</strong>
      </p>
      {openingPlan && openingPlan.tooWide > 0 && (
        <Alert tone="danger">{t('editor.resizeOpenings.tooWide', { count: openingPlan.tooWide })}</Alert>
      )}
      {openingPlan && openingPlan.overlapping > 0 && (
        <Alert tone="danger">{t('editor.resizeOpenings.overlap', { count: openingPlan.overlapping })}</Alert>
      )}
      <DimensionChangeList changes={changes} />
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
      {openingPlan && openingPlan.moved > 0 ? (
        <Alert tone="info">{t('editor.resizeOpenings.moved', { count: openingPlan.moved })}</Alert>
      ) : (
        saved &&
        movedOpenings > 0 && <Alert tone="info">{t('editor.resizeOpenings.moved', { count: movedOpenings })}</Alert>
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
