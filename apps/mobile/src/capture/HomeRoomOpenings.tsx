import { ApiError } from '@keyif/api-client';
import { effectiveOpeningKind, kindAllowed, RoomDocumentSchema, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Modal, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { FloorPlanCanvas } from '../rooms/FloorPlanCanvas';
import { MAX_OPENINGS, validateCapturedOpenings } from '../rooms/configurator';
import { colors, spacing } from '../theme';
import { AppBar, Button, Spinner } from '../ui';
import { announceError } from '../ui/announceError';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { fetchReviewRoom, saveRoomOpenings, type RoomDetail, type RoomOpeningsBody } from './homeCapture.api';
import { addStateOnWall, OpeningEditor, OpeningList, OpeningWallPicker, type AddState, type ReviewOpening } from './OpeningList';
import { mergeReviewOpenings, type CapturedOpening } from './openingEdits';

/** API opening errors with a `capture.openings.reasons` text (P3-2f §5.4); others fall back to `common.error`. */
const API_REASONS: Record<string, string> = { OPENING_WALL: 'WALL', OPENING_TOO_WIDE: 'FIT', OPENING_OVERLAP: 'OVERLAP' };

interface Loaded {
  updatedAt: string;
  polygon: Vec2[];
  ceilingHeight: number;
  openings: ReviewOpening[];
}

function loadedOf(room: RoomDetail): Loaded | null {
  const parsed = RoomDocumentSchema.safeParse(room.document);
  if (!parsed.success) return null;
  return {
    updatedAt: room.updatedAt,
    polygon: parsed.data.floorPolygon,
    ceilingHeight: parsed.data.ceilingHeight,
    openings: parsed.data.openings.map((opening) => ({ ...opening })),
  };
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
export function HomeRoomOpenings({ homeId, roomId, roomName, connectedIds, disabled, lockedNote, onClose }: {
  homeId: string;
  roomId: string;
  roomName: string;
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
  const { t } = useTranslation();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [draft, setDraft] = useState<ReviewOpening[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [adding, setAdding] = useState<AddState | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  /** A fresh server state replaces the draft; an unreadable document cannot be edited (a full replace would lose it). */
  const applyRoom = useCallback((room: RoomDetail): boolean => {
    const next = loadedOf(room);
    if (!next) { setLoadFailed(true); return false; }
    setLoaded(next);
    setDraft(next.openings);
    setSelected(null);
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
  const dirty = !!loaded && (draft.length !== loaded.openings.length || draft.some((opening, i) => !same(opening, loaded.openings[i])));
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
  const issues = validateCapturedOpenings(loaded.polygon, draft, loaded.ceilingHeight);
  const blocking = issues.some((issue) => issue.blocking);
  const edited = draft.map((opening) => !opening.id
    || !same(withEffectiveKind(opening), withEffectiveKind(loaded.openings.find((stored) => stored.id === opening.id))));
  const select = (index: number | null) => { setStatus(''); setError(''); setAdding(null); setSelected(index); };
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
  const onRemove = (index: number) => {
    if (locked || !draft[index]) return false;
    setDraft(draft.filter((_, i) => i !== index));
    return true;
  };
  const onMerge = (a: number, b: number) => {
    if (locked) return false;
    const result = mergeReviewOpenings(input, draft, a, b, connectedIds);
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
      const next = loadedOf(await saveRoomOpenings(homeId, roomId, openingsPatchBody(draft), loaded.updatedAt));
      if (!mounted.current) return;
      if (next) { setLoaded(next); setDraft(next.openings); } else await load();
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
    capturedObjects: [], raisedAreas: [], ceilingAreas: [], structures: [],
  } as RoomDocument;
  const highlight = selected !== null && draft[selected] ? document.openings[selected]?.id : undefined;
  return <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={requestClose}>
    <View testID="home-openings-sheet" accessibilityViewIsModal style={{ flex: 1, backgroundColor: colors.ink[50] }}>
      {header}
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: spacing.gutter, gap: spacing[4] }}>
        {/* The plan is decorative for VoiceOver: every plan action has a list path (P3-2f §6). */}
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
          <FloorPlanCanvas document={document} highlightOpeningId={highlight}
            onWall={adding && !adding.opening && !locked
              ? (wallIndex, along) => setAdding(addStateOnWall(input, draft, adding.mode, wallIndex, along)) : undefined} />
        </View>
        {disabled && !!lockedNote && <Text testID="home-openings-locked" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{lockedNote}</Text>}
        <OpeningList openings={draft} edited={edited} disabled={locked} browsable={!saving} issues={issues} status={status} adding={!!adding}
          onSelect={select} onAddStart={(mode) => { setStatus(''); setError(''); setSelected(null); setAdding({ mode }); }} />
        {adding && !adding.opening && <OpeningWallPicker polygon={loaded.polygon} mode={adding.mode} noRoomWall={adding.noRoomWall} disabled={locked}
          onPick={(wallIndex) => setAdding(addStateOnWall(input, draft, adding.mode, wallIndex))} onCancel={() => setAdding(null)} />}
        {!!error && <Text testID="home-openings-error" accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.danger }}>{error}</Text>}
        <Button testID="home-openings-save" block loading={saving} disabled={locked || !dirty || blocking || selected !== null || !!adding} onPress={() => { void save(); }}>
          {t('capture.home.review.openingsSave')}
        </Button>
        <Button testID="home-openings-close" block variant="secondary" disabled={saving} onPress={requestClose}>{t('capture.home.review.openingsClose')}</Button>
      </ScrollView>
      {selected !== null && draft[selected] && <OpeningEditor key={draft[selected]!.id ?? `index-${selected}`} polygon={loaded.polygon}
        ceilingHeight={loaded.ceilingHeight} openings={draft} index={selected} connectedIds={connectedIds} disabled={locked}
        onApply={onApply} onRemove={onRemove} onMerge={onMerge} onAnnounce={setStatus} onClose={() => setSelected(null)} />}
      {adding?.opening && <OpeningEditor key="add" polygon={loaded.polygon} ceilingHeight={loaded.ceilingHeight} openings={draft}
        index={draft.length} adding={adding.opening} connectedIds={connectedIds} disabled={locked}
        onApply={onApply} onRemove={onRemove} onAdd={onAdd} onAnnounce={setStatus} onClose={() => setAdding(null)} />}
    </View>
  </Modal>;
}
