import { ApiError } from '@keyif/api-client';
import { MAX_STRUCTURES } from '@keyif/scene-engine';
import { effectiveOpeningKind, kindAllowed, RoomDocumentSchema, type OpeningKind, type RoomDocument, type RoomStructure, type StructureOpening, type Vec2 } from '@keyif/scene-schema';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Modal, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { FloorPlanCanvas } from '../rooms/FloorPlanCanvas';
import { formatLength, MAX_OPENINGS, validateCapturedOpenings, validateOpeningsAgainstStructures } from '../rooms/configurator';
import { colors, spacing } from '../theme';
import { AppBar, Button, Spinner } from '../ui';
import { announce } from '../ui/announce';
import { announceError } from '../ui/announceError';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { fetchReviewRoom, saveRoomOpenings, type HomeDetail, type RoomDetail, type RoomOpeningsBody } from './homeCapture.api';
import { neighbourDoorHints, widthMismatches, type WidthMismatch } from './homeReview';
import { InteriorWallList } from './InteriorOpeningList';
import { InteriorWallAdder } from './InteriorWallAdder';
import {
  interiorDraftIssues, interiorOpeningsToCheck, interiorWallNumbers, removeInteriorWall, removeStructureOpening, structureOpeningsPatchBody,
  structureOpeningWithKind, structuresPatchBody,
} from './interiorWallEdits';
import { addStateOnWall, OpeningEditor, OpeningList, OpeningWallPicker, type AddState, type InteriorCheckRow, type ReviewOpening } from './OpeningList';
import { mergeReviewOpenings, reconcileToSpan, substituteEditedOpening, type CapturedOpening, type ReconcileSides } from './openingEdits';
import { reviewSelectedWall } from './openingReview';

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
  };
}
const interiorOf = (loaded: Loaded): InteriorDraft => ({ structures: loaded.structures, structureOpenings: loaded.structureOpenings });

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
export function HomeRoomOpenings({ homeId, roomId, roomName, home, spaceId, placedSpaceIds, connectedIds, disabled, lockedNote, onClose }: {
  homeId: string;
  roomId: string;
  roomName: string;
  /** The home and this room's space, for the neighbour-door hints (P3-2f6f). */
  home?: HomeDetail;
  spaceId?: string;
  /** `placedSpaceIds` of the scan: unplaced rooms give and get no hints. */
  placedSpaceIds?: ReadonlySet<string>;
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
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [draft, setDraft] = useState<ReviewOpening[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [interior, setInterior] = useState<InteriorDraft>({ structures: [], structureOpenings: [] });
  /** P3-2g-f: the selected interior wall row, or the selected interior-wall opening row (its host is highlighted). */
  const [selectedWallId, setSelectedWallId] = useState<string | null>(null);
  const [selectedInteriorId, setSelectedInteriorId] = useState<string | null>(null);
  const [interiorStatus, setInteriorStatus] = useState('');
  /** P3-2g-f f3: the "İç duvar ekle" sheet is open. */
  const [addingWall, setAddingWall] = useState(false);
  /** "İn" of each wall added while the sheet is open, given once in `addWall` (§12: numbers stay while open). */
  const [addedNumbers, setAddedNumbers] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [adding, setAdding] = useState<AddState | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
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
    setAddingWall(false);
    setAddedNumbers(new Map());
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
  const hints = loaded && !loadFailed ? neighbourDoorHints(home, spaceId, draft, placedSpaceIds) : [];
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
  const dirty = !!loaded && (interiorDirty || draft.length !== loaded.openings.length || draft.some((opening, i) => !same(opening, loaded.openings[i])));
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
  // P3-2g §6.3: an opening moved into a structure blocks Save (the PATCH would answer STRUCTURE_INVALID); against the
  // draft structures, so a removed wall no longer conflicts (P3-2g-f §7).
  const issues = [...validateCapturedOpenings(loaded.polygon, draft, loaded.ceilingHeight),
    ...validateOpeningsAgainstStructures(loaded.polygon, draft, interior.structures)];
  // P3-2g-f §12 item 7: when the interior walls are sent, the API's structure checks run here first.
  const interiorIssues = interiorDirty
    ? interiorDraftIssues({ floorPolygon: loaded.polygon, ceilingHeight: loaded.ceilingHeight }, draft, interior.structures, interior.structureOpenings)
    : { structures: [], openings: [] };
  const blocking = issues.some((issue) => issue.blocking) || interiorIssues.structures.length > 0 || interiorIssues.openings.length > 0;
  const edited = draft.map((opening) => !opening.id
    || !same(withEffectiveKind(opening), withEffectiveKind(loaded.openings.find((stored) => stored.id === opening.id))));
  const select = (index: number | null) => {
    setStatus(''); setError(''); setAdding(null); setSelected(index);
    setSelectedWallId(null); setSelectedInteriorId(null); setInteriorStatus('');
    openedWith.current = index !== null ? draft[index] : undefined;
  };
  // P3-2g-f §3/§4: the interior rows; a selection closes the outer editor and the add flow.
  const selectInterior = (wallId: string | null, openingId: string | null) => {
    setStatus(''); setError(''); setInteriorStatus(''); setAdding(null); setSelected(null);
    setSelectedWallId(wallId); setSelectedInteriorId(openingId);
  };
  // "İn" numbers: fixed at load; an added wall keeps the number it got when added (removed walls keep theirs while open).
  const numbers = new Map([...loaded.wallNumbers, ...addedNumbers]);
  const wallNumber = (id: string) => numbers.get(id) ?? 0;
  /** P3-2g-f f3: the new wall joins the draft (Save sends it with a client id, stored verbatim). */
  const addWall = (structure: RoomStructure) => {
    if (locked || interior.structures.length >= MAX_STRUCTURES) return false;
    const n = loaded.wallNumbers.size + addedNumbers.size + 1;
    setAddedNumbers(new Map(addedNumbers).set(structure.id, n));
    setInterior({ ...interior, structures: [...interior.structures, structure] });
    setSelectedWallId(structure.id); setSelectedInteriorId(null);
    setInteriorStatus(t('capture.openings.addWall.added', { n }));
    return true;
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
    setInteriorStatus(result.removedOpenings
      ? t('capture.openings.interiorWallRemovedWithOpenings', { n, count: result.removedOpenings })
      : t('capture.openings.interiorWallRemoved', { n }));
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
    try {
      const body = openingsPatchBody(draft);
      const room = interiorDirty
        ? await saveRoomOpenings(homeId, roomId, body, loaded.updatedAt, {
          structures: structuresPatchBody(interior.structures), structureOpenings: structureOpeningsPatchBody(interior.structureOpenings),
        })
        : await saveRoomOpenings(homeId, roomId, body, loaded.updatedAt);
      const next = loadedOf(room);
      if (!mounted.current) return;
      if (next) {
        setLoaded(next); setDraft(next.openings); setInterior(interiorOf(next));
        setSelectedWallId(null); setSelectedInteriorId(null); setInteriorStatus(''); setAddedNumbers(new Map());
      } else await load();
      setStatus(t('capture.home.review.openingsSaved'));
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
    capturedObjects: [], raisedAreas: [], ceilingAreas: [], structures: interior.structures, structureOpenings: interior.structureOpenings,
  } as RoomDocument;
  const highlight = selected !== null && draft[selected] ? document.openings[selected]?.id : undefined;
  const planWall = reviewSelectedWall({ selectedOpening: selected !== null ? draft[selected] : null, adding });
  const planObjects = loaded.objects.filter((object) => object.visible);
  // P3-2g-f §3: the selected wall row, else the host of the selected opening row, is highlighted on the plan.
  const highlightWall = selectedWallId
    ?? interior.structureOpenings.find((opening) => opening.id === selectedInteriorId)?.structureId;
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
  return <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={requestClose}>
    <View testID="home-openings-sheet" accessibilityViewIsModal style={{ flex: 1, backgroundColor: colors.ink[50] }}>
      {header}
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: spacing.gutter, gap: spacing[4] }}>
        {/* The plan is decorative for VoiceOver: every plan action has a list path (P3-2f §6). */}
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
          <FloorPlanCanvas document={document} highlightOpeningId={highlight} objects={planObjects} wallNumbers
            structures={interior.structures} structureOpenings={interior.structureOpenings} structureLabels={structureLabels}
            highlightStructureId={highlightWall} selectedWall={planWall} wallStart={planWall}
            onWall={adding && !adding.opening && !locked
              ? (wallIndex, along) => setAdding(addStateOnWall(input, draft, adding.mode, wallIndex, along, undefined, 'plan')) : undefined} />
        </View>
        <Text testID="capture-openings-plan-help" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.openings.planHelp')}</Text>
        {/* P3-2f6a: the wall picker sits right under the plan, so its numbers and the rows are on one screen. */}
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
          wallIssues={interiorIssues.structures} openingIssues={interiorIssues.openings}
          onSelectWall={(id) => selectInterior(id, null)} onSelectOpening={(id) => selectInterior(null, id)}
          onRemoveWall={removeWall} onRemoveOpening={removeInteriorOpening} onKind={setInteriorKind} />
        <Button testID="home-openings-add-interior-wall" block variant="secondary" disabled={locked || interior.structures.length >= MAX_STRUCTURES}
          onPress={() => { selectInterior(null, null); setAddingWall(true); }}>{t('capture.openings.addWall.title')}</Button>
        {interior.structures.length >= MAX_STRUCTURES && <Text testID="home-openings-add-interior-wall-full" maxFontSizeMultiplier={MAX_FONT_SCALE}
          style={{ color: colors.ink[700] }}>{t('capture.openings.addWall.reasons.COUNT')}</Text>}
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
        structures={interior.structures} structureOpenings={interior.structureOpenings} structureLabels={structureLabels} objects={planObjects}
        disabled={locked} onApply={addWall} onClose={() => setAddingWall(false)} />}
      {adding?.opening && <OpeningEditor key="add" polygon={loaded.polygon} ceilingHeight={loaded.ceilingHeight} openings={draft}
        index={draft.length} adding={adding.opening} autoMark={adding.source === 'list'} connectedIds={connectedIds} disabled={locked} objects={planObjects}
        onApply={onApply} onRemove={onRemove} onAdd={onAdd} onAnnounce={setStatus} onClose={() => setAdding(null)} />}
    </View>
  </Modal>;
}
