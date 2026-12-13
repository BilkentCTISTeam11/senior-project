import { ApiError } from '@keyif/api-client';
import { MAX_STRUCTURES, ceilingAreaOutline, structureWarnings } from '@keyif/scene-engine';
import { effectiveOpeningKind, kindAllowed, RoomDocumentSchema, toCaptureKey, type OpeningKind, type RoomDocument, type RoomStructure, type StructureOpening, type Vec2 } from '@keyif/scene-schema';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useTranslation } from 'react-i18next';
import { FloorPlanCanvas } from '../rooms/FloorPlanCanvas';
import { changeCapturedObjectType } from '../rooms/rooms.api';
import { formatLength, MAX_OPENINGS, validateCapturedOpenings, validateOpeningsAgainstStructures } from '../rooms/configurator';
import { usePlanScrollLock } from '../rooms/planScrollLock';
import { usePinnedPlan } from '../rooms/pinnedPlan';
import { colors, radii, spacing } from '../theme';
import { AppBar, Button, Spinner } from '../ui';
import { announce } from '../ui/announce';
import { announceError } from '../ui/announceError';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { fetchReviewRoom, saveRoomOpenings, type HomeDetail, type RoomDetail, type RoomOpeningsBody } from './homeCapture.api';
import { neighbourDoorHints, widthMismatches, type WidthMismatch } from './homeReview';
import { captureCategoryName, captureLocale } from './captureCategoryName';
import { axisAlignedFootprint } from './footprints';
import { newSessionId } from './homeCapture';
import { InteriorWallList, WallCandidateList, type WallCandidateRow } from './InteriorOpeningList';
import { InteriorWallAdder } from './InteriorWallAdder';
import {
  DEFAULT_DROP_CM, interiorDraftIssues, interiorOpeningsToCheck, interiorWallNumbers, isWallCandidate, removeInteriorWall, wallFromObject, removeStructureOpening, structureOpeningsPatchBody,
  structureOpeningWithKind, structuresPatchBody, type StructureCheckRoom,
} from './interiorWallEdits';
import { addStateOnWall, OpeningEditor, OpeningList, OpeningWallPicker, type AddState, type InteriorCheckRow, type ReviewOpening } from './OpeningList';
import { mergeReviewOpenings, reconcileToSpan, substituteEditedOpening, type CapturedOpening, type ReconcileSides } from './openingEdits';
import { reviewSelectedWall } from './openingReview';
import { defaultFixedFace, dropRangeCm, wallHeightStep, wallThicknessStep, type HeightChange, type WallFace } from './wallThickness';
import { STRUCTURE_DROP_CAPABILITY, useServerCapability } from '../api/serverCapabilities';

/** API opening errors with a `capture.openings.reasons` text (P3-2f §5.4); others fall back to `common.error`. */
const API_REASONS: Record<string, string> = {
  OPENING_WALL: 'WALL', OPENING_TOO_WIDE: 'FIT', OPENING_OVERLAP: 'OVERLAP', STRUCTURE_INVALID: 'STRUCTURE', STRUCTURE_OPENING_INVALID: 'STRUCTURE_OPENING',
};

interface Loaded {
  updatedAt: string;
  polygon: Vec2[];
  ceilingHeight: number;
  openings: ReviewOpening[];
  /** The room's captured objects, drawn on the plan (P3-2f6a) and checked against added openings (2f6g). */
  objects: RoomDocument['capturedObjects'];
  /** P3-2g §6.3: the room's structures (the hosts) and interior-wall openings, drawn and checked on Save. */
  structures: RoomStructure[];
  structureOpenings: StructureOpening[];
  /** P3-2g-f §3: "İn" per interior wall, fixed at load so the numbers stay while the sheet is open. */
  wallNumbers: Map<string, number>;
  /** P3-2g-h A4: the room's dropped ceiling (one at most), drawn on the plan and removable with "Bu bir dolap". */
  ceilingAreas: RoomDocument['ceilingAreas'];
  /** P3-2g-i: the room's raised floor and ceiling frame, for the headroom and hidden-by-ceiling checks of hanging walls. */
  raisedAreas: RoomDocument['raisedAreas'];
  ceilingFrame: RoomDocument['ceilingFrame'];
}

/** P3-2g-f: the sheet's draft of the interior walls and their openings (removed walls take their openings along). */
interface InteriorDraft { structures: RoomStructure[]; structureOpenings: StructureOpening[] }

function loadedOf(room: RoomDetail): Loaded | null {
  const parsed = RoomDocumentSchema.safeParse(room.document);
  if (!parsed.success) return null;
  return {
    updatedAt: room.updatedAt,
    polygon: parsed.data.floorPolygon,
    ceilingHeight: parsed.data.ceilingHeight,
    openings: parsed.data.openings.map((opening) => ({ ...opening })),
    objects: parsed.data.capturedObjects,
    structures: parsed.data.structures ?? [],
    structureOpenings: parsed.data.structureOpenings ?? [],
    wallNumbers: interiorWallNumbers(parsed.data.structures ?? []),
    ceilingAreas: parsed.data.ceilingAreas,
    raisedAreas: parsed.data.raisedAreas,
    ceilingFrame: parsed.data.ceilingFrame,
  };
}
const interiorOf = (loaded: Loaded): InteriorDraft => ({ structures: loaded.structures, structureOpenings: loaded.structureOpenings });

/** P3-2g-h R5: within 3 cm. */
const LINK_TOLERANCE = 0.03 + 1e-9;
/**
 * LV-5c: the corner box of a ceiling area's true outline, only when that outline is an axis-aligned rectangle
 * (4 corners, every edge parallel to an axis). A diagonal `polygon` or a `split` region (whose `x/z/width/depth` is
 * just its bounding box) gives null: its box is not where the ceiling steps.
 */
function rectangleOutlineBox(area: RoomDocument['ceilingAreas'][number]) {
  if (area.split && !area.polygon) return null; // a split region without its derived polygon is only a box
  const outline = ceilingAreaOutline(area);
  if (outline.length !== 4) return null;
  const xs = outline.map((p) => p[0]);
  const zs = outline.map((p) => p[1]);
  const [minX, maxX, minZ, maxZ] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  const onBox = outline.every(([x, z]) => (Math.abs(x - minX) <= 1e-6 || Math.abs(x - maxX) <= 1e-6) && (Math.abs(z - minZ) <= 1e-6 || Math.abs(z - maxZ) <= 1e-6));
  // All four box corners, each once (a bow-tie or a repeated corner is no rectangle).
  const corners = new Set(outline.map(([x, z]) => `${Math.abs(x - minX) <= 1e-6 ? 0 : 1}${Math.abs(z - minZ) <= 1e-6 ? 0 : 1}`));
  // Consecutive corners share an x or a z, so the ring walks the box edges (a bow-tie crosses the diagonal).
  const walksEdges = outline.every((p, i) => { const q = outline[(i + 1) % 4]!; return Math.abs(p[0] - q[0]) <= 1e-6 || Math.abs(p[1] - q[1]) <= 1e-6; });
  return onBox && corners.size === 4 && walksEdges ? { minX, minZ, maxX, maxZ } : null;
}

/**
 * P3-2g-h R5: the hidden bulkhead object a ceiling area was made from (A3): its axis-aligned footprint and its drop
 * below the ceiling match the area within 3 cm. Rooms saved before A3 removed that object, so there is none.
 * LV-5c: compared with the area's true outline, so only a rectangular area links; a diagonal or split region never
 * links through its bounding box.
 */
export function linkedBulkheadObject(objects: RoomDocument['capturedObjects'], area: RoomDocument['ceilingAreas'][number], ceilingHeight: number) {
  const box = rectangleOutlineBox(area);
  if (!box) return undefined;
  return objects.find((object) => {
    if (object.visible || toCaptureKey(object.category, undefined, object.rawCategory) !== 'structure.bulkhead') return false;
    const footprint = axisAlignedFootprint(object);
    return !!footprint && [
      [footprint.x, box.minX], [footprint.z, box.minZ], [footprint.x + footprint.width, box.maxX],
      [footprint.z + footprint.depth, box.maxZ], [ceilingHeight - object.position.y, area.elevation],
    ].every(([a, b]) => Math.abs(a! - b!) <= LINK_TOLERANCE);
  });
}

/**
 * The PATCH body: every opening with its id (new ones without), so kept ids keep their scene finishes and home links
 * (§3.4). A kind that does not fit the type is left out (the API keep rule decides); `captureConfidence` is never sent
 * (the API keeps the stored value by id).
 */
export function openingsPatchBody(openings: readonly ReviewOpening[]): RoomOpeningsBody {
  return openings.map((opening) => ({
    ...(opening.id ? { id: opening.id } : {}),
    type: opening.type, wallIndex: opening.wallIndex, width: opening.width, height: opening.height,
    sillHeight: opening.sillHeight ?? 0, offset: opening.offset, swing: opening.swing ?? 'NONE',
    ...(opening.kind && kindAllowed(opening.kind, opening.type) ? { kind: opening.kind } : {}),
  }));
}

const same = (a: ReviewOpening | undefined, b: ReviewOpening | undefined) => JSON.stringify(a) === JSON.stringify(b);
/** "Düzenlendi" compares by effective kind: confirming the shown kind on an opening without a stored kind is no edit. */
const withEffectiveKind = (opening: ReviewOpening | undefined) => opening && { ...opening, kind: effectiveOpeningKind(opening) };

/**
 * P3-2f §5.4: the "Açıklıklar" sheet of a saved home-review room. It loads `GET /rooms/:id`, edits a local server
 * draft with the shared `OpeningList` / `OpeningEditor`, and saves a full-replace PATCH with ids and `baseUpdatedAt`.
 * A 409 reloads the room. Linked openings (`connectedIds`) keep a door type; review edits change no door links unless
 * a later capture layout PUT ("Tekrar dene") rebuilds them from the saved openings (R4, Q5).
 */
export function HomeRoomOpenings({ homeId, roomId, roomName, home, spaceId, placedSpaceIds, hideNeighbourHints, connectedIds, disabled, lockedNote, onClose }: {
  homeId: string;
  roomId: string;
  roomName: string;
  /** The home and this room's space, for the neighbour-door hints (P3-2f6f). */
  home?: HomeDetail;
  spaceId?: string;
  /** `placedSpaceIds` of the scan: unplaced rooms give and get no hints. */
  placedSpaceIds?: ReadonlySet<string>;
  hideNeighbourHints?: boolean;
  connectedIds: readonly string[];
  /**
   * Edits locked (a layout PUT is running again, or the home and its links are not known): the list and plan stay
   * readable, rows open the editor read-only, and Save is disabled.
   */
  disabled: boolean;
  /** Why the sheet is read-only, shown while `disabled`. */
  lockedNote?: string;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  // P3-2e e2: "Tavandan sarkan yap" is offered only when the server carries `drop` (GET /health `structure-drop@1`).
  const dropSupported = useServerCapability(STRUCTURE_DROP_CAPABILITY);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [draft, setDraft] = useState<ReviewOpening[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [interior, setInterior] = useState<InteriorDraft>({ structures: [], structureOpenings: [] });
  /** P3-2g-f: the selected interior wall row, or the selected interior-wall opening row (its host is highlighted). */
  const [selectedWallId, setSelectedWallId] = useState<string | null>(null);
  const [selectedInteriorId, setSelectedInteriorId] = useState<string | null>(null);
  const [interiorStatus, setInteriorStatus] = useState('');
  /** P3-2g-h B4 (R8): the fixed face per wall, once picked or once a step used the default (so it never flips). */
  const [fixedFaces, setFixedFaces] = useState<ReadonlyMap<string, WallFace>>(() => new Map());
  /** P3-2g-f f3: the "İç duvar ekle" sheet is open. */
  const [addingWall, setAddingWall] = useState(false);
  /** "İn" of each wall added while the sheet is open, given once in `addWall` (§12: numbers stay while open). */
  const [addedNumbers, setAddedNumbers] = useState<ReadonlyMap<string, number>>(() => new Map());
  /** P3-2g-f part C: draft visibility by captured object id (only ids the sheet changed). */
  const [visibility, setVisibility] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [selectedObjectId, setSelectedObjectId] = useState<string | null>(null);
  /** The reasons of the last refused "İç duvar yap", under its row. */
  const [objectReasons, setObjectReasons] = useState<{ id: string; texts: string[] } | null>(null);
  /** Walls made from an object in this sheet (wall id → object id): removing one before Save shows its object again. */
  const [convertedFrom, setConvertedFrom] = useState<ReadonlyMap<string, string>>(() => new Map());
  /** P3-2g-h A4: "Bu bir dolap" removed the dropped ceiling in the draft; its row is selected (outline on the plan). */
  // LV-8a: per area. The set holds the ids "Bu bir dolap" removed in the draft; the selected id is the row shown on the plan.
  const [ceilingRemoved, setCeilingRemoved] = useState<ReadonlySet<string>>(() => new Set());
  const [ceilingSelectedId, setCeilingSelectedId] = useState<string | null>(null);
  const [ceilingStatus, setCeilingStatus] = useState('');
  const [adding, setAdding] = useState<AddState | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  // P3-2g-g C3/R10: the plan zooms; two fingers on it stop the sheet's scroll.
  const planScroll = usePlanScrollLock();
  const { pinned, showPanel, maxWidth: planMaxWidth } = usePinnedPlan();
  const mounted = useRef(true);
  /** The opening the editor was opened on (P3-2f6c: a merge without an id checks it is still there). */
  const openedWith = useRef<ReviewOpening | undefined>(undefined);
  useEffect(() => () => { mounted.current = false; }, []);

  /** A fresh server state replaces the draft; an unreadable document cannot be edited (a full replace would lose it). */
  const applyRoom = useCallback((room: RoomDetail): boolean => {
    const next = loadedOf(room);
    if (!next) { setLoadFailed(true); return false; }
    setLoaded(next);
    setDraft(next.openings);
    setInterior(interiorOf(next));
    setSelected(null);
    setSelectedWallId(null);
    setSelectedInteriorId(null);
    setInteriorStatus('');
    setFixedFaces(new Map());
    setAddingWall(false);
    setAddedNumbers(new Map());
    setVisibility(new Map());
    setSelectedObjectId(null);
    setObjectReasons(null);
    setConvertedFrom(new Map());
    setCeilingRemoved(new Set()); setCeilingSelectedId(null); setCeilingStatus('');
    setAdding(null);
    setLoadFailed(false);
    return true;
  }, []);
  const load = useCallback(async (): Promise<boolean> => {
    try {
      const room = await fetchReviewRoom(roomId);
      return mounted.current && applyRoom(room);
    } catch {
      if (mounted.current) setLoadFailed(true);
      return false;
    }
  }, [roomId, applyRoom]);
  useEffect(() => {
    let disposed = false;
    fetchReviewRoom(roomId).then((room) => { if (!disposed) applyRoom(room); }, () => { if (!disposed) setLoadFailed(true); });
    return () => { disposed = true; };
  }, [roomId, applyRoom]);
  useEffect(() => { if (error) announceError(error); }, [error]);

  const locked = disabled || saving;
  // P3-2f6f: doors of neighbouring rooms that may be missing here, against the live draft (so an added door clears
  // its hint at once). Spoken once per change.
  const hints = !hideNeighbourHints && loaded && !loadFailed ? neighbourDoorHints(home, spaceId, draft, placedSpaceIds) : [];
  const hintTexts = hints.map((hint) => t('capture.home.review.neighbourDoorHint', { room: hint.roomName, wall: hint.wallIndex + 1 }));
  // P3-2h §4: linked doors measured at two widths, against the live draft too (an applied action clears its card).
  const mismatches = loaded && !loadFailed ? widthMismatches(home, spaceId, draft, placedSpaceIds) : [];
  const metres = (value: number) => formatLength(value, i18n.language);
  const mismatchTexts = mismatches.map((mismatch) => t('capture.home.review.widthMismatch', {
    room: mismatch.otherRoomName, other: metres(mismatch.otherWidth), mine: metres(mismatch.mineWidth),
  }));
  const hintSpeech = [...mismatchTexts, ...hintTexts].join(' ');
  useEffect(() => (hintSpeech ? announce(hintSpeech) : undefined), [hintSpeech]);
  // P3-2g-f §12 item 7: structures and their openings are sent together whenever either changed.
  const interiorDirty = !!loaded && (JSON.stringify(interior.structures) !== JSON.stringify(loaded.structures)
    || JSON.stringify(interior.structureOpenings) !== JSON.stringify(loaded.structureOpenings));
  // §12 A2: the visibility entries that differ from the stored objects, sent only when there are any.
  const visibilityChanges = loaded ? loaded.objects.flatMap((object) => visibility.has(object.id) && visibility.get(object.id) !== object.visible
    ? [{ id: object.id, visible: visibility.get(object.id)! }] : []) : [];
  const visibilityDirty = visibilityChanges.length > 0;
  const ceilingDirty = !!loaded && loaded.ceilingAreas.some((area) => ceilingRemoved.has(area.id));
  /** The areas the draft keeps (LV-8a: all of them but the removed ones, unchanged and in stored order). */
  const keptCeilingAreas = loaded ? loaded.ceilingAreas.filter((area) => !ceilingRemoved.has(area.id)) : [];
  const dirty = !!loaded && (interiorDirty || visibilityDirty || ceilingDirty || draft.length !== loaded.openings.length || draft.some((opening, i) => !same(opening, loaded.openings[i])));
  function requestClose() {
    if (saving) return;
    if (!dirty) { onClose(); return; }
    // The app's native confirm (VoiceOver reads it and keeps focus in it).
    Alert.alert(t('capture.home.review.openingsUnsaved'), undefined, [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('capture.home.review.openingsLeave'), style: 'destructive', onPress: onClose },
    ]);
  }
  const header = <AppBar title={t('capture.home.review.openingsTitle', { name: roomName })} back onBack={requestClose} />;
  // A failed reload (also after a 409) shows the load error and its retry, never the stale draft.
  if (!loaded || loadFailed) {
    return <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={requestClose}>
      <View testID="home-openings-sheet" accessibilityViewIsModal style={{ flex: 1, backgroundColor: colors.ink[50] }}>
        {header}
        <View style={{ padding: spacing.gutter, gap: spacing[3] }}>
          {loadFailed ? <>
            <Text testID="home-openings-load-error" accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.home.review.openingsLoadError')}</Text>
            <Button testID="home-openings-reload" variant="secondary" onPress={() => { setLoadFailed(false); setLoaded(null); setError(''); void load(); }}>{t('capture.home.review.retry')}</Button>
          </> : <Spinner />}
        </View>
      </View>
    </Modal>;
  }
  const input = { floorPolygon: loaded.polygon, ceilingHeight: loaded.ceilingHeight };
  // P3-2g-i: the checks run against the loaded room's raised floor and (unless the sheet removes it) its dropped ceiling.
  const checkRoom: StructureCheckRoom = {
    floorPolygon: loaded.polygon, ceilingHeight: loaded.ceilingHeight, raisedAreas: loaded.raisedAreas,
    ceilingAreas: keptCeilingAreas, ceilingFrame: loaded.ceilingFrame,
  };
  const wallWarnings = structureWarnings({ ...checkRoom, ceilingAreas: checkRoom.ceilingAreas ?? [], structures: interior.structures });
  // P3-2g §6.3: an opening moved into a structure blocks Save (the PATCH would answer STRUCTURE_INVALID); against the
  // draft structures, so a removed wall no longer conflicts (P3-2g-f §7).
  const issues = [...validateCapturedOpenings(loaded.polygon, draft, loaded.ceilingHeight),
    ...validateOpeningsAgainstStructures(loaded.polygon, draft, interior.structures, loaded.ceilingHeight)];
  // P3-2g-f §12 item 7: when the interior walls are sent, the API's structure checks run here first.
  const interiorIssues = interiorDirty
    ? interiorDraftIssues(checkRoom, draft, interior.structures, interior.structureOpenings)
    : { structures: [], openings: [] };
  const blocking = issues.some((issue) => issue.blocking) || interiorIssues.structures.length > 0 || interiorIssues.openings.length > 0;
  const edited = draft.map((opening) => !opening.id
    || !same(withEffectiveKind(opening), withEffectiveKind(loaded.openings.find((stored) => stored.id === opening.id))));
  const select = (index: number | null) => {
    setStatus(''); setError(''); setAdding(null); setSelected(index);
    setSelectedWallId(null); setSelectedInteriorId(null); setInteriorStatus(''); setSelectedObjectId(null); setObjectReasons(null); setCeilingSelectedId(null);
    openedWith.current = index !== null ? draft[index] : undefined;
  };
  // P3-2g-f §3/§4: the interior rows; a selection closes the outer editor and the add flow.
  const selectInterior = (wallId: string | null, openingId: string | null) => {
    setStatus(''); setError(''); setInteriorStatus(''); setAdding(null); setSelected(null);
    setSelectedWallId(wallId); setSelectedInteriorId(openingId); setSelectedObjectId(null); setObjectReasons(null); setCeilingSelectedId(null);
  };
  const selectObject = (id: string | null) => {
    selectInterior(null, null);
    setSelectedObjectId(id);
  };
  // "İn" numbers: fixed at load; an added wall keeps the number it got when added (removed walls keep theirs while open).
  const numbers = new Map([...loaded.wallNumbers, ...addedNumbers]);
  const wallNumber = (id: string) => numbers.get(id) ?? 0;
  /**
 * P3-2g-f f3/f4: a new wall joins the draft with its "İn". Save sends it with a client id, but since the 2026-11-10 merge of main
 * the server keeps an id only when it names a structure the room already holds and mints one for a new structure; the sheet
 * therefore replaces its whole state from the Save response (`applyRoom`) and never relies on the client id surviving.
 */
  const appendWall = (structure: RoomStructure, statusOf: (n: number) => string) => {
    if (locked || interior.structures.length >= MAX_STRUCTURES) return false;
    const n = loaded.wallNumbers.size + addedNumbers.size + 1;
    setAddedNumbers(new Map(addedNumbers).set(structure.id, n));
    setInterior({ ...interior, structures: [...interior.structures, structure] });
    setSelectedWallId(structure.id); setSelectedInteriorId(null);
    setInteriorStatus(statusOf(n));
    return true;
  };
  const addWall = (structure: RoomStructure) => appendWall(structure, (n) => t('capture.openings.addWall.added', { n }));
  // P3-2g-f part C: the captured objects with the draft visibility.
  const objects = loaded.objects.map((object) => visibility.has(object.id) ? { ...object, visible: visibility.get(object.id)! } : object);
  const objectName = (object: (typeof objects)[number]) =>
    captureCategoryName(object.category, undefined, captureLocale(), object.rawCategory) ?? t('capture.openings.wallObjects.unnamed');
  const setObjectVisible = (id: string, visible: boolean) => {
    const stored = loaded.objects.find((object) => object.id === id);
    const next = new Map(visibility);
    if (stored?.visible === visible) next.delete(id); else next.set(id, visible);
    setVisibility(next);
  };
  /** §6 / §12 item 1: "İç duvar yap": the wall on the object's footprint joins the draft and the object is hidden. */
  const convertObject = (id: string) => {
    const object = objects.find((candidate) => candidate.id === id);
    if (locked || !object) return;
    const result = wallFromObject(checkRoom, draft, interior.structures,
      interior.structureOpenings, object, newSessionId());
    if (!result.ok) {
      setObjectReasons({ id, texts: result.reasons.map((reason) => t(`capture.openings.addWall.reasons.${reason}`)) });
      return;
    }
    const name = objectName(object);
    const cm = Math.round(result.shifted * 100);
    if (!appendWall(result.structure, (n) => t(cm ? 'capture.openings.wallObjects.convertedShifted' : 'capture.openings.wallObjects.converted', { name, n, cm }))) return;
    setConvertedFrom(new Map(convertedFrom).set(result.structure.id, id));
    setObjectVisible(id, false);
    setObjectReasons(null);
    setSelectedObjectId(null);
  };
  /** "Eşyayı geri getir": only shows the object again; a wall made from it stays. */
  const showObject = (id: string) => {
    const object = objects.find((candidate) => candidate.id === id);
    if (locked || !object) return;
    setObjectVisible(id, true);
    setSelectedObjectId(null);
    setInteriorStatus(t('capture.openings.wallObjects.shown', { name: objectName(object) }));
  };
  const removeWall = (id: string) => {
    if (locked) return;
    const result = removeInteriorWall(interior.structures, interior.structureOpenings, id);
    if (!result) return;
    // 2g-d is not built: no link names an interior-wall opening yet. Should one, it keeps its wall (§4 "Links").
    if (interior.structureOpenings.some((opening) => opening.structureId === id && connectedIds.includes(opening.id))) {
      setInteriorStatus(t('capture.openings.connected'));
      return;
    }
    setInterior({ structures: result.structures, structureOpenings: result.structureOpenings });
    setSelectedWallId(null); setSelectedInteriorId(null);
    const n = wallNumber(id);
    // P3-2g-f part C: a wall made from an object in this sheet gives the object back (an undo of "İç duvar yap").
    const source = convertedFrom.get(id);
    const object = source ? objects.find((candidate) => candidate.id === source) : undefined;
    if (object) {
      setObjectVisible(object.id, true);
      const next = new Map(convertedFrom);
      next.delete(id);
      setConvertedFrom(next);
      setInteriorStatus(t('capture.openings.wallObjects.unconverted', { n, name: objectName(object) }));
      return;
    }
    setInteriorStatus(result.removedOpenings
      ? t('capture.openings.interiorWallRemovedWithOpenings', { n, count: result.removedOpenings })
      : t('capture.openings.interiorWallRemoved', { n }));
  };
  // P3-2g-h A4/R5: the dropped ceiling row. "Bu bir dolap" removes the area and shows its hidden object again (Save
  // then retypes it to a wall cabinet); "Geri al" undoes both before Save.
  // LV-8a: one row per area; "Bu bir dolap" touches only the area it is on (by id).
  const ceilingRows = loaded.ceilingAreas.map((area) => ({ area, object: linkedBulkheadObject(loaded.objects, area, loaded.ceilingHeight) }));
  const setCeilingCabinet = (areaId: string, cabinet: boolean) => {
    const row = ceilingRows.find((candidate) => candidate.area.id === areaId);
    if (locked || !row) return;
    const ceilingObject = row.object;
    const nextRemoved = new Set(ceilingRemoved);
    if (cabinet) nextRemoved.add(areaId); else nextRemoved.delete(areaId);
    setCeilingRemoved(nextRemoved);
    // Two areas of one footprint can link to the same object: it shows while ANY removed area links to it.
    if (ceilingObject) setObjectVisible(ceilingObject.id, ceilingRows.some((other) => other.object?.id === ceilingObject.id && nextRemoved.has(other.area.id)));
    // Several areas: the status names the one it speaks about.
    const which = ceilingRows.length > 1 ? ` (${metres(row.area.width)} × ${metres(row.area.depth)} m)` : '';
    setCeilingStatus(cabinet ? t(ceilingObject ? 'capture.home.review.ceilingArea.removed' : 'capture.home.review.ceilingArea.removedNoObject') + which : '');
  };
  const removeInteriorOpening = (id: string) => {
    if (locked) return;
    const opening = interior.structureOpenings.find((candidate) => candidate.id === id);
    const next = removeStructureOpening(interior.structureOpenings, id);
    if (!opening || !next) return;
    if (connectedIds.includes(id)) { setInteriorStatus(t('capture.openings.connected')); return; }
    setInterior({ ...interior, structureOpenings: next });
    setSelectedInteriorId(null);
    setInteriorStatus(t('capture.openings.interiorOpeningRemoved', { n: wallNumber(opening.structureId) }));
  };
  // P3-2g-h B4 (R8): the default fixed face of a saved room's wall looks toward the room's centroid.
  const fixedFaceOf = (id: string): WallFace => {
    const wall = interior.structures.find((structure) => structure.id === id);
    return fixedFaces.get(id) ?? (wall ? defaultFixedFace(loaded.polygon, wall) : 1);
  };
  /** One thickness step, re-validated; a refusal keeps the previous value and says why. */
  const stepThickness = (id: string, stepCm: number) => {
    const wall = interior.structures.find((structure) => structure.id === id);
    if (locked || !wall) return;
    const face = fixedFaceOf(id);
    // The loaded walls let a step back to the stored thickness restore them exactly (the draft is clean again).
    const result = wallThicknessStep(checkRoom, draft, interior.structures,
      interior.structureOpenings, id, stepCm, face, { structures: loaded.structures, structureOpenings: loaded.structureOpenings });
    if (!result) return;
    if (!result.ok) {
      const text = t('capture.openings.wallThickness.refused', {
        cm: Math.round(wall.depth * 100), reason: t(`capture.openings.${result.reason.group}.${result.reason.code}`),
      });
      // The same refusal again leaves the status unchanged, so its live region stays quiet: say it once more.
      if (text === interiorStatus) announce(text);
      else setInteriorStatus(text);
      return;
    }
    setFixedFaces((current) => current.has(id) ? current : new Map(current).set(id, face));
    setInterior({ structures: result.structures, structureOpenings: result.structureOpenings });
    const n = wallNumber(id), cm = Math.round(result.depth * 100);
    const joined = result.retrimmed.filter((other) => numbers.has(other)).map((other) => t('capture.openings.interiorWallLabel', { n: wallNumber(other) }));
    setInteriorStatus(joined.length
      ? t('capture.openings.wallThickness.changedJoined', { n, cm, walls: joined.join(', ') })
      : t('capture.openings.wallThickness.changed', { n, cm }));
  };
  /** P3-2e e2 (R4): one drop step, "Tam boy yap" or "Tavandan sarkan yap", re-validated; a refusal keeps the wall and says why. */
  const changeHeight = (id: string, change: HeightChange) => {
    const wall = interior.structures.find((structure) => structure.id === id);
    if (locked || !wall) return;
    const result = wallHeightStep(checkRoom, draft, interior.structures, interior.structureOpenings, id, change,
      { structures: loaded.structures, structureOpenings: loaded.structureOpenings });
    if (!result) return;
    if (!result.ok) {
      const text = t('capture.openings.wallHeight.refused', { reason: t(`capture.openings.${result.reason.group}.${result.reason.code}`) });
      if (text === interiorStatus) announce(text);
      else setInteriorStatus(text);
      return;
    }
    setInterior({ structures: result.structures, structureOpenings: result.structureOpenings });
    const n = wallNumber(id);
    setInteriorStatus(result.dropCm === null
      ? t('capture.openings.wallHeight.madeFull', { n })
      : t('capture.openings.wallHeight.changed', { n, cm: result.dropCm }));
  };
  const setFixedFace = (id: string, face: WallFace) => {
    if (locked) return;
    setFixedFaces((current) => new Map(current).set(id, face));
  };
  const setInteriorKind = (id: string, kind: OpeningKind) => {
    if (locked) return;
    setInteriorStatus('');
    setInterior({ ...interior, structureOpenings: interior.structureOpenings.map((opening) => opening.id === id ? structureOpeningWithKind(opening, kind) : opening) });
  };
  // Each binding refuses a result whose own parts are blocking, as the capture store does.
  const partsBlocked = (candidate: ReviewOpening[], from: number, count: number) => validateCapturedOpenings(loaded.polygon, candidate, loaded.ceilingHeight)
    .some((issue) => issue.blocking && issue.index >= from && issue.index < from + count);
  const onApply = (index: number, parts: CapturedOpening[], id?: string) => {
    if (locked) return false;
    const at = id ? draft.findIndex((opening) => opening.id === id) : index;
    if (at < 0 || !draft[at] || parts.length < 1 || parts.length > 2 || (parts.length === 2 && draft.length >= MAX_OPENINGS)) return false;
    const candidate = draft.flatMap((opening, i) => i === at ? parts.map((part) => ({ ...part })) : [opening]);
    if (partsBlocked(candidate, at, parts.length)) return false;
    setDraft(candidate);
    return true;
  };
  /**
   * P3-2h §4 (§10 R5): one click makes this room's side match the other: refused with the reason when its parts are
   * blocking; the status names what changed, the wall pieces, a shifted door and a count fallback.
   */
  const reconcile = (mismatch: WidthMismatch, sides?: ReconcileSides) => {
    if (locked || adding || selected !== null) return;
    const at = draft.findIndex((opening) => opening.id === mismatch.openingId);
    if (at < 0) return;
    setError('');
    const result = reconcileToSpan(input, draft, at, { span: mismatch.otherSpan, ...mismatch.other }, sides);
    if (!result.ok) {
      setStatus(t('capture.home.review.widthMismatchRefused', { reason: t(`capture.openings.reasons.${result.reason}`) }));
      return;
    }
    setDraft(result.openings);
    setStatus([
      [t('capture.home.review.widthMismatchDone', { width: metres(result.opening.width) }),
        ...(result.glazing ? [t('capture.home.review.widthMismatchGlazing', { count: result.glazing })] : [])].join(', '),
      ...result.wallPieces.map((piece) => t('capture.home.review.widthMismatchWallPiece', { cm: Math.round(piece * 100) })),
      ...(result.countFallback ? [t('capture.home.review.widthMismatchCountFallback')] : []),
      ...(result.moved ? [t('capture.home.review.widthMismatchMoved')] : []),
    ].join('. ') + '.');
  };
  const onRemove = (index: number) => {
    if (locked || !draft[index]) return false;
    setDraft(draft.filter((_, i) => i !== index));
    return true;
  };
  const onMerge = (a: number, b: number, edited?: ReviewOpening, original?: ReviewOpening) => {
    if (locked) return false;
    let list = draft, at = a;
    if (edited) {
      // P3-2f6c: the editor's draft replaces its opening first (by id, else by index while that opening is unchanged).
      const opened = original ?? openedWith.current;
      if (!edited.id && !opened) return false;
      const substituted = substituteEditedOpening(input, draft, a, b, edited, edited.id ? undefined : opened);
      if (!substituted) return false;
      ({ openings: list, index: at } = substituted);
    }
    const result = mergeReviewOpenings(input, list, at, b, connectedIds);
    if (!result.ok) return false;
    setDraft(result.openings);
    return true;
  };
  const onAdd = (opening: CapturedOpening) => {
    if (locked || draft.length >= MAX_OPENINGS) return false;
    const { captureConfidence: _confidence, id: _id, ...rest } = opening;
    const candidate = [...draft, { ...rest, kind: effectiveOpeningKind(opening) }];
    if (partsBlocked(candidate, draft.length, 1)) return false;
    setDraft(candidate);
    return true;
  };
  async function save() {
    if (!loaded || locked || !dirty || blocking) return;
    setSaving(true);
    setError('');
    setStatus('');
    // P3-2g-h R5: the object "Bu bir dolap" showed again is retyped after the room PATCH (its own endpoint).
    const retypeIds = [...new Set(ceilingRows.flatMap((row) => ceilingRemoved.has(row.area.id) && row.object ? [row.object.id] : []))];
    try {
      const body = openingsPatchBody(draft);
      const room = interiorDirty || visibilityDirty || ceilingDirty
        ? await saveRoomOpenings(homeId, roomId, body, loaded.updatedAt, {
          ...(interiorDirty
            ? { structures: structuresPatchBody(interior.structures), structureOpenings: structureOpeningsPatchBody(interior.structureOpenings) } : {}),
          ...(visibilityDirty ? { capturedObjectVisibility: visibilityChanges } : {}),
          // LV-8a: the full remaining list, never `[]` while other areas stay. A room that holds several areas marks the
          // payload (`shapes: 2`, with the `baseUpdatedAt` saveRoomOpenings always sends); one area or none sends as before.
          ...(ceilingDirty ? { ceilingAreas: keptCeilingAreas, ...(loaded.ceilingAreas.length > 1 ? { shapes: 2 } : {}) } : {}),
          // Invariant: stored list > 1 means the payload is marked (an unmarked payload of <= 1 item would replace stored[0] only,
          // and an unmarked `[]` deletes only the first area). Removing ALL areas of a multi-area room sends `[]` WITH the marker.
        })
        : await saveRoomOpenings(homeId, roomId, body, loaded.updatedAt);
      // P3-2g-h R5: the retype runs after the room PATCH. Its answer (with the new updatedAt) becomes the sheet's state,
      // so the next Save is not refused with 409. A failed retype keeps the save (no rollback) and says so.
      let lastOk: RoomDetail | null = null;
      let retypeFailed = false;
      for (const retypeId of retypeIds) {
        try { lastOk = await changeCapturedObjectType(roomId, retypeId, 'kitchen.wall_cabinet'); } catch { retypeFailed = true; break; }
      }
      // A failure after an earlier retype succeeded leaves the room's updatedAt ahead of every answer we hold: reload.
      const stale = retypeFailed && !!lastOk;
      const next = stale ? null : loadedOf(lastOk || room);
      if (!mounted.current) return;
      if (next) {
        setLoaded(next); setDraft(next.openings); setInterior(interiorOf(next));
        setSelectedWallId(null); setSelectedInteriorId(null); setInteriorStatus(''); setAddedNumbers(new Map()); setFixedFaces(new Map());
        setVisibility(new Map()); setSelectedObjectId(null); setObjectReasons(null); setConvertedFrom(new Map());
        setCeilingRemoved(new Set()); setCeilingSelectedId(null); setCeilingStatus('');
      } else await load();
      if (!mounted.current) return;
      setStatus(retypeFailed
        ? `${t('capture.home.review.openingsSaved')}. ${t('capture.home.review.ceilingArea.retypeFailed')}`
        : t('capture.home.review.openingsSaved'));
    } catch (reason) {
      if (!mounted.current) return;
      if (reason instanceof ApiError && reason.statusCode === 409) {
        // Someone else saved the room (another device, the editor): start again from the server state. When the
        // reload fails too, the load error (with its retry) replaces the sheet instead of "reloaded".
        if (await load()) setError(t('capture.home.review.openingsConflict'));
      } else {
        const code = reason instanceof ApiError ? API_REASONS[reason.code] : undefined;
        setError(code ? t(`capture.openings.reasons.${code}`) : t('common.error'));
      }
    } finally {
      if (mounted.current) setSaving(false);
    }
  }
  const document: RoomDocument = {
    schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: loaded.polygon, ceilingHeight: loaded.ceilingHeight,
    openings: draft.map((opening, i) => ({ ...opening, id: opening.id ?? `draft-${i}`, sillHeight: opening.sillHeight ?? 0, swing: opening.swing ?? 'NONE' })),
    capturedObjects: [], raisedAreas: loaded.raisedAreas, ceilingAreas: keptCeilingAreas, structures: interior.structures, structureOpenings: interior.structureOpenings,
  } as RoomDocument;
  const highlight = selected !== null && draft[selected] ? document.openings[selected]?.id : undefined;
  const planWall = reviewSelectedWall({ selectedOpening: selected !== null ? draft[selected] : null, adding });
  const planObjects = objects.filter((object) => object.visible);
  // A selected hidden candidate is drawn dashed on the main plan, so the row still finds it.
  const selectedObject = objects.find((object) => object.id === selectedObjectId);
  const mainPlanObjects = selectedObject && !selectedObject.visible ? [...planObjects, selectedObject] : planObjects;
  // P3-2g-g B1–B3 (R14): appliances and objects built into a draft wall (scanned, added or converted) are no candidates.
  const candidates: WallCandidateRow[] = objects.filter((object) => isWallCandidate(object, interior.structures)).map((object) => ({
    id: object.id, name: objectName(object), width: Math.max(object.width, object.depth), depth: Math.min(object.width, object.depth),
    height: object.height, hidden: !object.visible,
  }));
  // P3-2g-f §3: the selected wall row is highlighted on the plan. P3-2g-g C1: a selected opening row gets the copper
  // halo on its span, its host lightly highlighted (by the plan).
  const highlightWall = selectedWallId ?? undefined;
  // P3-2g-h B4 (R8): the selected WALL row shows the thickness control, and the plan its fixed face.
  const selectedWall = interior.structures.find((structure) => structure.id === selectedWallId && structure.kind === 'WALL' && numbers.has(structure.id));
  const structureLabels = Object.fromEntries([...numbers].map(([id, n]) => [id, t('capture.openings.interiorWallLabel', { n })]));
  // §12 item 6: interior-wall openings to check, a separate group keyed by id.
  const interiorToCheck: InteriorCheckRow[] = interiorOpeningsToCheck(interior.structureOpenings).map(({ id, level }) => {
    const opening = interior.structureOpenings.find((candidate) => candidate.id === id)!;
    return {
      id,
      label: t('capture.openings.interiorRow', {
        kind: t(`capture.openings.kinds.${effectiveOpeningKind(opening)}`), width: t('configurator.metres', { value: metres(opening.width) }),
        n: wallNumber(opening.structureId),
      }),
      reason: t(level === 'low' ? 'capture.openings.lowConfidence' : 'capture.openings.mediumConfidence'),
    };
  });
  // The plan is decorative for VoiceOver: every plan action has a list path (P3-2f §6).
  const planView = <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
        <FloorPlanCanvas document={document} highlightOpeningId={highlight} objects={mainPlanObjects} highlightObjectId={selectedObjectId ?? undefined} wallNumbers
          zoomable onMultiTouch={pinned ? undefined : planScroll.onMultiTouch}
          ceilingAreas={document.ceilingAreas} highlightCeilingAreaId={ceilingSelectedId && !ceilingRemoved.has(ceilingSelectedId) ? ceilingSelectedId : undefined}
          structures={interior.structures} structureOpenings={interior.structureOpenings} structureLabels={structureLabels}
          highlightStructureId={highlightWall} highlightStructureOpeningId={selectedInteriorId ?? undefined} selectedWall={planWall} wallStart={planWall}
          fixedFace={selectedWall ? { structureId: selectedWall.id, face: fixedFaceOf(selectedWall.id) } : undefined}
          onWall={adding && !adding.opening && !locked
            ? (wallIndex, along) => setAdding(addStateOnWall(input, draft, adding.mode, wallIndex, along, undefined, 'plan')) : undefined} />
  </View>;
  const helpText = <Text testID="capture-openings-plan-help" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.openings.planHelp')}</Text>;
  return <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={requestClose}>
    <GestureHandlerRootView style={{ flex: 1 }}>
    <View testID="home-openings-sheet" accessibilityViewIsModal style={{ flex: 1, backgroundColor: colors.ink[50] }}>
      {header}
      {showPanel && <View testID="home-openings-plan-panel" style={{ alignItems: 'center', paddingHorizontal: spacing.gutter, paddingTop: spacing[2] }}>
        <View style={{ width: '100%', maxWidth: planMaxWidth }}>{planView}</View>
      </View>}
      <ScrollView testID="home-openings-scroll" scrollEnabled={pinned ? undefined : planScroll.scrollEnabled} keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: spacing.gutter, gap: spacing[4] }}>
        {pinned && helpText}
        {!pinned && planView}
        {!pinned && helpText}
        {adding && !adding.opening && <OpeningWallPicker polygon={loaded.polygon} mode={adding.mode} noRoomWall={adding.noRoomWall} disabled={locked}
          onPick={(wallIndex) => setAdding(addStateOnWall(input, draft, adding.mode, wallIndex, undefined, undefined, 'list'))} onCancel={() => setAdding(null)} />}
        {mismatches.length > 0 && <View testID="home-openings-width-mismatches" style={{ gap: spacing[2] }}>
          {mismatches.map((mismatch, n) => {
            const busy = locked || !!adding || selected !== null;
            return <View key={mismatch.connectionId} testID={`home-openings-width-mismatch-${n}`} style={{ gap: spacing[1] }}>
              <Text testID={`home-openings-width-mismatch-text-${n}`} maxFontSizeMultiplier={MAX_FONT_SCALE}>{mismatchTexts[n]}</Text>
              {mismatch.side === 'wide' ? <>
                <Button testID={`home-openings-width-mismatch-glazing-${n}`} size="sm" variant="secondary" disabled={busy}
                  onPress={() => reconcile(mismatch, 'glazing')}>{t('capture.home.review.widthMismatchNarrowGlazing')}</Button>
                <Button testID={`home-openings-width-mismatch-wall-${n}`} size="sm" variant="secondary" disabled={busy}
                  onPress={() => reconcile(mismatch, 'wall')}>{t('capture.home.review.widthMismatchNarrowWall')}</Button>
              </> : <Button testID={`home-openings-width-mismatch-wide-${n}`} size="sm" variant="secondary" disabled={busy}
                onPress={() => reconcile(mismatch)}>{t('capture.home.review.widthMismatchWide')}</Button>}
              <Text testID={`home-openings-width-mismatch-note-${n}`} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>
                {t(mismatch.side === 'wide' ? 'capture.home.review.widthMismatchWideThere' : 'capture.home.review.widthMismatchNarrowThere', { room: mismatch.otherRoomName })}
              </Text>
            </View>;
          })}
        </View>}
        {hints.length > 0 && <View testID="home-openings-neighbour-doors" style={{ gap: spacing[2] }}>
          {hints.map((hint, n) => <View key={`${hint.wallIndex}-${n}`} style={{ gap: spacing[1] }}>
            <Text testID={`home-openings-neighbour-door-${n}`} maxFontSizeMultiplier={MAX_FONT_SCALE}>{hintTexts[n]}</Text>
            <Button testID={`home-openings-neighbour-door-add-${n}`} size="sm" variant="secondary" disabled={locked || !!adding || selected !== null}
              onPress={() => {
                setStatus(''); setError(''); setSelected(null);
                setAdding(addStateOnWall(input, draft, 'opening', hint.wallIndex, hint.along, hint.width, 'neighbour'));
              }}>{t('capture.home.review.neighbourDoorAdd')}</Button>
          </View>)}
          <Text testID="home-openings-neighbour-doors-note" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>
            {t('capture.home.review.doorLinksNote')}
          </Text>
        </View>}
        {disabled && !!lockedNote && <Text testID="home-openings-locked" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{lockedNote}</Text>}
        <OpeningList openings={draft} edited={edited} disabled={locked} browsable={!saving} issues={issues} status={status} adding={!!adding}
          addNote={hints.length ? undefined : t('capture.home.review.doorLinksNote')} interiorToCheck={interiorToCheck}
          onSelectInterior={(id) => selectInterior(null, id)}
          onSelect={select} onAddStart={(mode) => { selectInterior(null, null); setAdding({ mode }); }} />
        <InteriorWallList structures={interior.structures} structureOpenings={interior.structureOpenings} numbers={numbers}
          selectedWallId={selectedWallId} selectedOpeningId={selectedInteriorId} disabled={locked} browsable={!saving} status={interiorStatus}
          wallIssues={interiorIssues.structures} openingIssues={interiorIssues.openings} warnings={wallWarnings}
          thickness={{ fixedFace: fixedFaceOf, onStep: stepThickness, onFixedFace: setFixedFace }}
          height={{
            canHang: dropSupported,
            range: (id) => dropRangeCm(checkRoom, interior.structures.find((structure) => structure.id === id)!),
            onStep: (id, stepCm) => changeHeight(id, { stepCm }),
            onFull: (id) => changeHeight(id, { dropCm: null }),
            onHang: (id) => changeHeight(id, { dropCm: DEFAULT_DROP_CM }),
          }}
          onSelectWall={(id) => selectInterior(id, null)} onSelectOpening={(id) => selectInterior(null, id)}
          onRemoveWall={removeWall} onRemoveOpening={removeInteriorOpening} onKind={setInteriorKind} />
        <Button testID="home-openings-add-interior-wall" block variant="secondary" disabled={locked || interior.structures.length >= MAX_STRUCTURES}
          onPress={() => { selectInterior(null, null); setAddingWall(true); }}>{t('capture.openings.addWall.title')}</Button>
        {interior.structures.length >= MAX_STRUCTURES && <Text testID="home-openings-add-interior-wall-full" maxFontSizeMultiplier={MAX_FONT_SCALE}
          style={{ color: colors.ink[700] }}>{t('capture.openings.addWall.reasons.COUNT')}</Text>}
        {ceilingRows.length > 1 && <Text testID="home-openings-ceiling-area-count" maxFontSizeMultiplier={MAX_FONT_SCALE}
          style={{ color: colors.ink[700] }}>{t('capture.home.review.ceilingArea.count', { count: ceilingRows.length })}</Text>}
        {ceilingRows.map(({ area: ceilingArea, object: ceilingObject }) => {
          // One area keeps the single-area test ids; several get the area id as a suffix.
          const sfx = ceilingRows.length === 1 ? '' : `-${ceilingArea.id.replace(/[^A-Za-z0-9_-]/g, '_')}`;
          const removed = ceilingRemoved.has(ceilingArea.id);
          const selectedRow = ceilingSelectedId === ceilingArea.id;
          // Several areas: only one linked to a hidden bulkhead can be a cabinet (the others are read-only rows).
          const canCabinet = ceilingRows.length === 1 || !!ceilingObject;
          return <View key={ceilingArea.id} testID={`home-openings-ceiling-area${sfx}`} style={{ gap: spacing[2] }}>
            <Pressable testID={`home-openings-ceiling-area-row${sfx}`} accessibilityRole="button" accessibilityState={{ selected: selectedRow }}
              accessibilityHint={t('capture.home.review.ceilingArea.rowHint')}
              onPress={() => { const next = selectedRow ? null : ceilingArea.id; selectInterior(null, null); setCeilingSelectedId(next); }}
              style={({ pressed }) => [{ minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing[3], borderRadius: radii.md, borderWidth: 1,
                borderColor: colors.ink[200], backgroundColor: colors.white, opacity: pressed ? 0.75 : 1 },
                selectedRow ? { borderColor: colors.copper[600], borderWidth: 2 } : undefined]}>
              <Text testID={`home-openings-ceiling-area-text${sfx}`} maxFontSizeMultiplier={MAX_FONT_SCALE}
                style={removed ? { color: colors.ink[700], textDecorationLine: 'line-through' } : undefined}>
                {t('capture.home.review.ceilingArea.row', {
                  w: metres(ceilingArea.width), d: metres(ceilingArea.depth), drop: Math.round(ceilingArea.elevation * 100),
                })}
              </Text>
            </Pressable>
            {canCabinet && <Text testID={`home-openings-ceiling-area-note${sfx}`} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>
              {t(ceilingObject ? 'capture.home.review.ceilingArea.note' : 'capture.home.review.ceilingArea.noteNoObject')}
            </Text>}
            {canCabinet && (removed
              ? <Button testID={`home-openings-ceiling-area-undo${sfx}`} size="sm" variant="secondary" disabled={locked}
                onPress={() => setCeilingCabinet(ceilingArea.id, false)}>{t('capture.home.review.ceilingArea.undo')}</Button>
              : <Button testID={`home-openings-ceiling-area-cabinet${sfx}`} size="sm" variant="secondary" disabled={locked}
                onPress={() => setCeilingCabinet(ceilingArea.id, true)}>{t('capture.home.review.ceilingArea.cabinet')}</Button>)}
          </View>;
        })}
        {!!ceilingStatus && <Text testID="home-openings-ceiling-area-status" accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE}>{ceilingStatus}</Text>}
        <WallCandidateList candidates={candidates} selectedId={selectedObjectId} disabled={locked} browsable={!saving} reasons={objectReasons}
          onSelect={selectObject} onConvert={convertObject} onShow={showObject} />
        {!!error && <Text testID="home-openings-error" accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.danger }}>{error}</Text>}
        <Button testID="home-openings-save" block loading={saving} disabled={locked || !dirty || blocking || selected !== null || !!adding} onPress={() => { void save(); }}>
          {t('capture.home.review.openingsSave')}
        </Button>
        <Button testID="home-openings-close" block variant="secondary" disabled={saving} onPress={requestClose}>{t('capture.home.review.openingsClose')}</Button>
      </ScrollView>
      {selected !== null && draft[selected] && <OpeningEditor key={draft[selected]!.id ?? `index-${selected}`} polygon={loaded.polygon}
        ceilingHeight={loaded.ceilingHeight} openings={draft} index={selected} connectedIds={connectedIds} disabled={locked} objects={planObjects}
        onApply={onApply} onRemove={onRemove} onMerge={onMerge} onAnnounce={setStatus} onClose={() => setSelected(null)} />}
      {addingWall && <InteriorWallAdder document={document} polygon={loaded.polygon} ceilingHeight={loaded.ceilingHeight} openings={draft}
        raisedAreas={loaded.raisedAreas} ceilingAreas={checkRoom.ceilingAreas} ceilingFrame={loaded.ceilingFrame}
        structures={interior.structures} structureOpenings={interior.structureOpenings} structureLabels={structureLabels} objects={planObjects}
        disabled={locked} onApply={addWall} onClose={() => setAddingWall(false)} />}
      {adding?.opening && <OpeningEditor key="add" polygon={loaded.polygon} ceilingHeight={loaded.ceilingHeight} openings={draft}
        index={draft.length} adding={adding.opening} autoMark={adding.source === 'list'} connectedIds={connectedIds} disabled={locked} objects={planObjects}
        onApply={onApply} onRemove={onRemove} onAdd={onAdd} onAnnounce={setStatus} onClose={() => setAdding(null)} />}
    </View>
    </GestureHandlerRootView>
  </Modal>;
}
