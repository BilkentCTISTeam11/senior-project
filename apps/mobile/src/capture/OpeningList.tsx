import { effectiveOpeningKind, entranceOpeningIndex, isEntranceOpening, type OpeningCaptureConfidence, type OpeningKind, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { useEffect, useRef, useState } from 'react';
import { Alert, Keyboard, KeyboardAvoidingView, Modal, Platform, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withSpring } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { FloorPlanCanvas, type SpanHandleTarget } from '../rooms/FloorPlanCanvas';
import { Choice, LengthField } from '../rooms/OpeningEditors';
import { capturedWalls, formatLength, MAX_OPENINGS, SWINGS, validateCapturedOpenings, type CapturedOpeningIssue } from '../rooms/configurator';
import { colors, spacing } from '../theme';
import { Button, Card, Checkbox, Chip, ChipRow } from '../ui';
import { announce, useAnnouncement } from '../ui/announce';
import { announceError } from '../ui/announceError';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { useScreenReaderEnabled } from '../ui/useScreenReaderEnabled';
import {
  blockedExceptOverlapWith, breaksConnection, defaultOpeningSize, dragSpan, editedOpening, MIN_WIDTH, kindType, markedSpan, markSnap, markSnapDistance, mergeReviewOpenings, newReviewOpening,
  objectsAgainstOpening, OPENING_KINDS, openingWithKind, placeOnWall, RESIZE_ANCHORS, resizeAnchored, showsSwing, splitCapturedOpening,
  type AddMode, type CapturedOpening, type FoldingPosition, type OpeningPatch, type OpeningSplit, type ResizeAnchor,
} from './openingEdits';
import { captureCategoryName } from './captureCategoryName';
import { adjacentOpenings, isChecked, openingEditorDirty, openingReviewReasons, openingsToCheck, sheetDragOutcome, type OpeningReviewReason } from './openingReview';
import type { CaptureRoomInput } from './types';
import { numbered, PlanRow, spokenNumbered, type PlanRows } from './PlanRow';

/** A review opening; the home review (P3-2f4) passes the saved opening's `id`. */
export type ReviewOpening = CapturedOpening & { id?: string };

/**
 * P3-2f §5.1: the shared, store-independent props of `OpeningList` / `OpeningEditor`. The single-room review binds
 * the callbacks to the capture store; the home review (2f4) to a local draft.
 */
export interface OpeningReviewProps {
  polygon: Vec2[];
  ceilingHeight: number;
  openings: readonly ReviewOpening[];
  /** RoomPlan confidence per opening, before save (`meta.openings`); else each opening's `captureConfidence`. */
  confidences?: readonly (OpeningCaptureConfidence | undefined)[];
  /**
   * Ids of openings linked to other rooms (home review, P3-2f §5.4): they cannot become a window kind or a passage,
   * hiding one asks first, and a merge of two linked ones is blocked.
   */
  connectedIds?: readonly string[];
  disabled: boolean;
  /**
   * Replace opening `index` by one part (edit) or two (split); false keeps the editor open. `id` is the edited
   * opening's id when it has one (home review), so a draft can find it by id rather than by position.
   */
  onApply: (index: number, parts: CapturedOpening[], id?: string) => boolean;
  onRemove: (index: number) => boolean;
  /**
   * Merge neighbours `a` and `b` into one at the lower index (P3-2f §5.3); false keeps the editor open. `edited` (the
   * editor's draft) replaces opening `a` first, in the same update (P3-2f6c).
   */
  onMerge?: (a: number, b: number, edited?: ReviewOpening, original?: ReviewOpening) => boolean;
  /** Append an opening drawn in review (P3-2f §5.3); false keeps the editor open. */
  onAdd?: (opening: CapturedOpening) => boolean;
}

/** The add flow (P3-2f §5.3): choosing the wall (no `opening` yet), then the editor on the new opening. */
export interface AddState {
  mode: AddMode;
  opening?: CapturedOpening;
  /** The index of the chosen wall that has no room for a new opening. */
  noRoomWall?: number;
  /**
   * P3-2f7f: how the wall was picked. Only a pick from the list starts mark mode by itself; a plan tap already gave the
   * spot, and the neighbour-door add already has the neighbour's width and position.
   */
  source?: 'list' | 'plan' | 'neighbour';
}

/**
 * The add-flow step after a wall is picked on the plan (with `along`) or from the list (without); `width` (P3-2f6f,
 * a neighbour's door) is used when it fits there.
 */
export function addStateOnWall(
  input: Pick<CaptureRoomInput, 'floorPolygon' | 'ceilingHeight'>, openings: readonly CapturedOpening[], mode: AddMode,
  wallIndex: number, along?: number, width?: number, source?: AddState['source'],
): AddState {
  const opening = newReviewOpening(input, openings, wallIndex, mode, along, width);
  return { ...(opening ? { mode, opening } : { mode, noRoomWall: wallIndex }), ...(source ? { source } : {}) };
}

export function reviewReasonText(t: TFunction, reason: OpeningReviewReason, opening: ReviewOpening, language: string): string {
  if (reason.code === 'WIDE') return t('capture.openings.wide', { width: formatLength(opening.width, language) });
  if (reason.code === 'CONFIDENCE') return t(reason.level === 'low' ? 'capture.openings.lowConfidence' : 'capture.openings.mediumConfidence');
  return t('capture.openings.adjacent');
}

function useRowLabel() {
  const { t, i18n } = useTranslation();
  return (opening: ReviewOpening) => t('capture.openings.row', {
    kind: t(`capture.openings.kinds.${effectiveOpeningKind(opening)}`), wall: opening.wallIndex + 1,
    width: formatLength(opening.width, i18n.language),
  });
}

/** P3-2g-f §12 item 6: an interior-wall opening in "to check", keyed by its id (home review). */
export interface InteriorCheckRow { id: string; label: string; reason: string }

export function OpeningList({ openings, confidences, disabled, browsable = false, edited = [], issues, onSelect, onAddStart, adding = false, status = '', addNote, interiorToCheck = [], onSelectInterior, planRows }:
  Pick<OpeningReviewProps, 'openings' | 'confidences' | 'disabled'> & {
  edited?: readonly boolean[];
  /** While `disabled`, rows still open the (then read-only) editor (home review, P3-2f §5.4). */
  browsable?: boolean;
  /** `validateCapturedOpenings` issues of the whole list, shown under their rows. */
  issues: readonly CapturedOpeningIssue[];
  onSelect: (index: number) => void;
  /** Shows "Açıklık ekle" and the passage button (P3-2f §5.3). */
  onAddStart?: (mode: AddMode) => void;
  /** An add flow is running: the add buttons are disabled. */
  adding?: boolean;
  /** The last merge or add result, a polite live region (P3-2f §6). */
  status?: string;
  /** A note under the add buttons (home review: added doors make no links yet, P3-2f6e). */
  addNote?: string;
  /** P3-2g-f: interior-wall openings to check, a separate group after the outer ones (tagged "iç duvar"). */
  interiorToCheck?: readonly InteriorCheckRow[];
  onSelectInterior?: (id: string) => void;
  /** The single-room review's plan numbers and highlight. */
  planRows?: PlanRows;
}) {
  const { t, i18n } = useTranslation();
  useAnnouncement(status || null);
  const full = openings.length >= MAX_OPENINGS;
  const rowLabel = useRowLabel();
  const reasons = openingReviewReasons(openings, confidences);
  const toCheck = openingsToCheck(openings, reasons);
  const reasonTexts = (index: number) => reasons[index]!.map((reason) => reviewReasonText(t, reason, openings[index]!, i18n.language));
  return <Card testID="capture-openings" style={{ gap: spacing[3] }}>
    <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.title')}</Text>
    {toCheck.length + interiorToCheck.length > 0 && <View testID="capture-openings-check" style={{ gap: spacing[2] }}>
      <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: '600' }}>
        {t('capture.openings.checkTitle', { count: toCheck.length + interiorToCheck.length })}
      </Text>
      <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.checkHelp')}</Text>
      {toCheck.map((index) => {
        const label = rowLabel(openings[index]!), texts = reasonTexts(index);
        return <View key={index} style={{ gap: spacing[1] }}>
          <Button testID={`capture-opening-check-${index}`} block variant="secondary" disabled={disabled && !browsable}
            accessibilityLabel={spokenNumbered(planRows?.openings[index], [label, ...texts].join(' · '))} onPress={() => onSelect(index)}>{numbered(planRows?.openings[index], label)}</Button>
          {/* The row label already speaks the reasons. */}
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden style={{ gap: spacing[1] }}>
            {texts.map((text) => <Text key={text} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{text}</Text>)}
          </View>
        </View>;
      })}
      {/* The label ends in "iç duvar n": that is the group's tag. */}
      {interiorToCheck.map((row) => <View key={`interior-${row.id}`} testID={`capture-opening-check-interior-${row.id}`} style={{ gap: spacing[1] }}>
        <Button testID={`capture-opening-check-interior-button-${row.id}`} block variant="secondary" disabled={(disabled && !browsable) || !onSelectInterior}
          accessibilityLabel={[row.label, row.reason].join(' · ')} onPress={() => onSelectInterior?.(row.id)}>{row.label}</Button>
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden style={{ gap: spacing[1] }}>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{row.reason}</Text>
        </View>
      </View>)}
    </View>}
    {!openings.length && <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.empty')}</Text>}
    {openings.map((opening, index) => {
      const label = rowLabel(opening);
      const checked = isChecked(opening) ? t('capture.openings.checked') : '';
      const editedText = edited[index] ? t('capture.openings.edited') : '';
      const badges = [checked, editedText].filter(Boolean);
      // Reasons are shown in the section above; VoiceOver hears them on every row (P3-2f §6).
      const spoken = [label, ...reasonTexts(index), checked, editedText].filter(Boolean);
      const n = planRows?.openings[index];
      return <PlanRow key={opening.id ?? index} n={n} rows={planRows}><View style={{ gap: spacing[1] }}>
        <Button testID={`capture-opening-${index}`} block variant="secondary" disabled={disabled && !browsable}
          accessibilityLabel={spokenNumbered(n, spoken.join(' · '))} onPress={() => onSelect(index)}>{numbered(n, label)}</Button>
        {badges.map((badge) => <Text key={badge} maxFontSizeMultiplier={MAX_FONT_SCALE}>{badge}</Text>)}
        {issues.filter((issue) => issue.index === index).map((issue) =>
          <Text key={issue.reason} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: issue.blocking ? colors.danger : colors.ink[700] }}>
            {t(`capture.openings.reasons.${issue.reason}`)}
          </Text>)}
      </View></PlanRow>;
    })}
    {onAddStart && <>
      <Button testID="capture-opening-add" block variant="secondary" disabled={disabled || adding || full}
        onPress={() => onAddStart('opening')}>{t('capture.openings.add')}</Button>
      <Button testID="capture-opening-add-passage" block variant="secondary" disabled={disabled || adding || full}
        onPress={() => onAddStart('passage')}>{t('capture.openings.addPassage')}</Button>
      {!!addNote && <Text testID="capture-opening-add-note" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{addNote}</Text>}
      {full && <Text testID="capture-opening-add-full" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>
        {t('capture.openings.reasons.COUNT')}
      </Text>}
    </>}
    {!!status && <Text testID="capture-openings-status" accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE}>{status}</Text>}
  </Card>;
}

/** Step 1 of the add flow: "Duvarı seç". The plan tap is the other path; the list is the VoiceOver path (P3-2f §6). */
export function OpeningWallPicker({ polygon, mode, noRoomWall, disabled, onPick, onCancel }: {
  polygon: Vec2[]; mode: AddMode;
  /** The picked wall without room: the message is announced again for each such wall. */
  noRoomWall?: number;
  disabled: boolean;
  onPick: (wallIndex: number) => void; onCancel: () => void;
}) {
  const { t, i18n } = useTranslation();
  const error = noRoomWall !== undefined ? t('capture.openings.noRoom') : '';
  useEffect(() => { if (error) announceError(error); }, [error, noRoomWall]);
  return <Card testID="capture-opening-add-step" style={{ gap: spacing[3] }}>
    <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: '600' }}>
      {t(mode === 'passage' ? 'capture.openings.addPassage' : 'capture.openings.add')}
    </Text>
    <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.chooseWall')}</Text>
    <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.chooseWallHelp')}</Text>
    {capturedWalls(polygon).map((wall) => <Button key={wall.index} testID={`capture-opening-add-wall-${wall.index}`} block variant="secondary"
      disabled={disabled} onPress={() => onPick(wall.index)}>
      {t('capture.openings.wallRow', { number: wall.index + 1, length: formatLength(wall.length, i18n.language) })}
    </Button>)}
    {!!error && <Text testID="capture-opening-add-error" accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE}
      style={{ color: colors.danger }}>{error}</Text>}
    <Button testID="capture-opening-add-cancel" block variant="ghost" onPress={onCancel}>{t('common.cancel')}</Button>
  </Card>;
}

/** A linked opening's centre may move this far before the editor warns that the link can break (§5.4, R4). */
const LINK_MOVE_TOLERANCE = 0.3;
const centreOf = (opening: Pick<CapturedOpening, 'offset' | 'width'>) => opening.offset + opening.width / 2;
/** Another wall, or a centre more than 0.30 m away; a half-typed (non-finite) measure is no move yet. */
function linkMoved(from: Pick<CapturedOpening, 'wallIndex' | 'offset' | 'width'>, to: Pick<CapturedOpening, 'wallIndex' | 'offset' | 'width'>): boolean {
  if (to.wallIndex !== from.wallIndex) return true;
  const shift = Math.abs(centreOf(to) - centreOf(from));
  return Number.isFinite(shift) && shift > LINK_MOVE_TOLERANCE + 1e-9;
}

/** The editor preview's height: about 210 pt, about 130 pt while the keyboard is shown (P3-2f6b). */
export const PREVIEW_HEIGHT = { normal: 210, keyboard: 130 } as const;
const PLAN_RATIO = 600 / 480;
/**
 * P3-2f7e (F5): the enlarged preview: 55 % of the window, but leaving the title and the first field (160 pt) visible
 * in the 90 % sheet under `headerRest` (handle, summary, control row and the line under it); never narrower than the
 * sheet's inner width allows, never smaller than the normal preview.
 */
export function expandedPreviewHeight(windowHeight: number, innerWidth: number, headerRest: number): number {
  const height = Math.min(0.55 * windowHeight, 0.9 * windowHeight - headerRest - 160);
  return Math.max(PREVIEW_HEIGHT.normal, Math.min(height, innerWidth / PLAN_RATIO));
}
function useKeyboardShown(): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const ios = Platform.OS === 'ios';
    const show = Keyboard.addListener(ios ? 'keyboardWillShow' : 'keyboardDidShow', () => setShown(true));
    const hide = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => setShown(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  return shown;
}
/** 5 cm steps, rounded to millimetres (1.2 + 0.05 is 1.25, not 1.2500000000000002). */
const STEP = 0.05;
const round1mm = (value: number) => Math.round(value * 1000) / 1000;
/** P3-2f7b: the stepper floor of Katlanır cam on a parapet (mirrors `PARAPET_MIN_SILL`; a stepper rule only). */
const MIN_PARAPET_SILL = 0.3;
const MIN_HEIGHT = 0.3;
const MAX_HEIGHT = 6;
const MAX_SILL = Number.POSITIVE_INFINITY; // E22g: bounded by ceiling − height only; a measured elevated sill is never capped at 3 m
export type StepField = 'width' | 'offset' | 'height' | 'sill';
const STEP_LABEL: Record<StepField, string> = {
  width: 'capture.openings.stepWidth', offset: 'capture.openings.stepDistance', height: 'capture.openings.stepHeight', sill: 'capture.openings.stepSill',
};

/** "Bitti" always writes the shown kind (P3-2f §4); a hidden swing is NONE from the start (sliding door, folding glazing). */
function initialDraft(original: ReviewOpening): ReviewOpening {
  const opening = { ...original, kind: effectiveOpeningKind(original) };
  return showsSwing(opening) ? opening : { ...opening, swing: 'NONE' };
}

/**
 * Edits opening `index`, or with `adding` the new opening of the add flow (P3-2f §5.3; it is appended through `onAdd`).
 * The width keeps the chosen edge (`resizeAnchored`) from `base`, which is reset after a wall, offset or anchor change.
 */
export function OpeningEditor({ polygon, ceilingHeight, openings, index, adding, autoMark = false, connectedIds, entranceNotes = false, disabled, objects = [], onApply, onRemove, onMerge, onAdd, onAnnounce, onClose }:
  Pick<OpeningReviewProps, 'polygon' | 'ceilingHeight' | 'openings' | 'connectedIds' | 'disabled' | 'onApply' | 'onRemove' | 'onMerge' | 'onAdd'> & {
    /** The room's visible captured objects, drawn in the preview (P3-2f6b) and checked against the opening (2f6g). */
    objects?: RoomDocument['capturedObjects'];
    index: number;
    /** The add flow's new opening; `index` is then ignored. */
    adding?: CapturedOpening;
    /** P3-2f7f (F6): the add flow from the list starts mark mode once a screen reader is known to be off. */
    autoMark?: boolean;
    /**
     * The "first DOOR = entrance" notes (single-room review only, opt-in): the home review has no single-room entrance.
     * Folding glazing is no entrance (`isEntranceOpening`).
     */
    entranceNotes?: boolean;
    /** Merge and add results, for the list's polite live region (P3-2f §6). */
    onAnnounce?: (text: string) => void;
    onClose: () => void;
  }) {
  const { t, i18n } = useTranslation();
  const isAdd = !!adding;
  const original: ReviewOpening = adding ?? openings[index]!;
  // The opening as the editor opened on it: a merge binding checks it is still at its index (P3-2f6c).
  const [openedWith] = useState<ReviewOpening>(() => original);
  const editIndex = isAdd ? openings.length : index;
  const others = isAdd ? openings : openings.filter((_, i) => i !== index);
  const [draft, setDraft] = useState<ReviewOpening>(() => initialDraft(original));
  // P3-2f7c (F13): what "dirty" is judged against; taken once, never recomputed from props.
  const [initial] = useState<ReviewOpening>(() => initialDraft(original));
  const [base, setBase] = useState<ReviewOpening>(() => initialDraft(original));
  const [anchor, setAnchor] = useState<ResizeAnchor>('centre');
  // Remounts the length fields after a programmatic change (whole wall, add defaults), so they show the new value.
  const [revision, setRevision] = useState(0);
  // Per-field sync after a step (P3-2f7b): a step re-shows only its own field, so a half-typed value elsewhere stays.
  const [stepSync, setStepSync] = useState<Record<StepField, number>>({ width: 0, offset: 0, height: 0, sill: 0 });
  // The add flow re-applies the kind's default size until a measure is edited by hand.
  const [untouched, setUntouched] = useState(true);
  const [wholeWall, setWholeWall] = useState<{ offset: number; width: number } | null>(null);
  const [splitMode, setSplitMode] = useState(false);
  const [split, setSplit] = useState<OpeningSplit>({ doorWidth: Math.min(0.9, original.width - 0.3), doorSide: 'end' });
  const walls = capturedWalls(polygon);
  const wallLength = (wallIndex: number) => walls[wallIndex]?.length ?? Number.NaN;
  const kind = effectiveOpeningKind(draft);
  const parts = splitMode ? splitCapturedOpening({ floorPolygon: polygon, ceilingHeight }, draft, split) : [draft];
  const candidate = isAdd ? [...openings, ...(parts ?? [draft])] : openings.flatMap((opening, i) => i === index ? parts ?? [draft] : [opening]);
  const issues = validateCapturedOpenings(polygon, candidate, ceilingHeight)
    .filter((issue) => issue.index === editIndex || (splitMode && issue.index === editIndex + 1));
  const errors = [...new Set(issues.filter((issue) => issue.blocking).map((issue) => t(`capture.openings.reasons.${issue.reason}`)))];
  if (!parts) errors.push(t('capture.openings.splitInvalid'));
  const errorText = errors.join(' ');
  useEffect(() => { if (errorText) announceError(errorText); }, [errorText]);
  const entrance = entranceNotes && !isAdd ? entranceOpeningIndex(openings) : -1;
  const isEntrance = entrance >= 0 && entrance === index;
  // A split's door part is a plain door, so a split before the entrance makes a new one.
  const draftEntrance = splitMode || isEntranceOpening(draft);
  const changesEntrance = (isEntrance && !draftEntrance) || (entrance >= 0 && index < entrance && draftEntrance);
  // P3-2f §5.4: a linked opening keeps a door type (or its own); the window kinds and the passage are disabled.
  const connected = !isAdd && !!original.id && !!connectedIds?.includes(original.id);
  // Folding glazing stays offered: a linked opening takes it at floor level, and only the parapet is disabled.
  const kindBlocked = (value: OpeningKind) => connected && value !== kind && breaksConnection(original.type, kindType(value));
  const parapetBlocked = connected && breaksConnection(original.type, 'WINDOW');
  // Door text for doors, opening text for the other types (passages, windows).
  const linkedText = (opening: Pick<CapturedOpening, 'type'>) =>
    t(opening.type === 'DOOR' ? 'capture.openings.connected' : 'capture.openings.connectedOpening');
  const connectedText = linkedText(original);
  const hideConnectedText = t(original.type === 'DOOR' ? 'capture.openings.hideConnected' : 'capture.openings.hideConnectedOpening');
  const [hideConfirm, setHideConfirm] = useState(false);
  // The part that keeps the id: the edited opening, or a split's remainder.
  const keptPart = parts?.[0] ?? draft;
  const movedText = connected && linkMoved(original, keptPart) ? t('capture.openings.connectedMoved') : '';
  useEffect(() => (movedText ? announce(movedText) : undefined), [movedText]);
  const rebase = (next: ReviewOpening) => { setDraft(next); setBase(next); };
  const programmatic = (next: ReviewOpening) => { rebase(next); setRevision((value) => value + 1); };
  const patch = (value: OpeningPatch) => { setDraft((previous) => editedOpening(polygon, previous, value)); setUntouched(false); };
  const setKind = (next: OpeningKind, position?: FoldingPosition) => {
    // Re-selecting the kind in effect changes nothing (no sill or swing reset).
    if (next === kind && position === undefined) return;
    let opening: ReviewOpening = openingWithKind(polygon, draft, next, position);
    if (connected && breaksConnection(original.type, opening.type)) {
      // A linked opening switching into folding glazing starts at floor level (on a parapet it would be a window).
      if (next !== 'FOLDING_GLAZING' || position !== undefined) return;
      opening = openingWithKind(polygon, draft, next, 'floor');
      if (breaksConnection(original.type, opening.type)) return;
    }
    if (opening.type === 'DOOR') setSplitMode(false);
    if (next !== 'PASSAGE') setWholeWall(null);
    if (isAdd && untouched) {
      const size = defaultOpeningSize(opening.type, wallLength(opening.wallIndex), ceilingHeight);
      const offset = placeOnWall(polygon, others, opening.wallIndex, size.width, draft.offset + draft.width / 2);
      // A default width that does not fit keeps the current width, but takes the kind's height and sill.
      programmatic(offset !== null ? { ...opening, ...size, offset } : { ...opening, height: size.height, sillHeight: size.sillHeight });
      return;
    }
    // P3-2f7b (F3, F15): a manual or added opening switched from a door or passage into Pencere or Sabit cam with sill 0
    // gets the window sill; the height is clamped under the ceiling. A scanned opening keeps its sill (Q3).
    if ((next === 'WINDOW' || next === 'FIXED_GLAZING') && draft.type !== 'WINDOW' && opening.type === 'WINDOW'
      && (opening.sillHeight ?? 0) === 0 && (isAdd || !original.captureConfidence)) {
      const sillHeight = defaultOpeningSize('WINDOW', wallLength(opening.wallIndex), ceilingHeight).sillHeight;
      const height = Number.isFinite(opening.height) && Number.isFinite(ceilingHeight)
        ? Math.max(MIN_HEIGHT, Math.min(opening.height, round1mm(ceilingHeight - sillHeight))) : opening.height;
      programmatic({ ...opening, sillHeight, height });
      return;
    }
    setDraft(opening);
  };
  const setWall = (wallIndex: number) => {
    let next = editedOpening(polygon, draft, { wallIndex });
    // A new opening goes to a free spot on its new wall when there is one.
    const offset = isAdd && wallIndex !== draft.wallIndex ? placeOnWall(polygon, others, wallIndex, next.width) : null;
    if (offset !== null) next = { ...next, offset };
    setWholeWall(null);
    rebase(next);
  };
  const setWidth = (width: number) => {
    const resized = resizeAnchored(base, width, anchor, wallLength(base.wallIndex));
    setDraft((previous) => ({ ...previous, width: resized.width, offset: round1mm(resized.offset) }));
    setUntouched(false);
    setWholeWall(null);
  };
  const setOffset = (offset: number) => {
    rebase(editedOpening(polygon, draft, { offset }));
    setUntouched(false);
    setWholeWall(null);
  };
  // P3-2f6b steppers: the value a ±5 cm step gives, through the same calls as typing; null when it changes nothing.
  const wallSpan = wallLength(draft.wallIndex);
  const offsetStep = (sign: 1 | -1): number | null => {
    if (![draft.offset, draft.width, wallSpan].every(Number.isFinite)) return null;
    const next = Math.max(0, Math.min(round1mm(draft.offset + sign * STEP), round1mm(Math.max(0, wallSpan - draft.width))));
    // Only a move in the button's direction (a draft past the wall end is not pulled back by "+").
    return sign * (next - draft.offset) > 1e-9 ? next : null;
  };
  const widthStep = (sign: 1 | -1): number | null => {
    if (![draft.width, base.width, base.offset, wallSpan].every(Number.isFinite)) return null;
    const width = Math.max(MIN_WIDTH, Math.min(round1mm(draft.width + sign * STEP), wallSpan));
    return sign * (width - draft.width) > 1e-9 ? width : null;
  };
  // P3-2f7b: height up to ceiling − sill (a height already above it goes there with one "−"); sill only for windows.
  const sill = draft.sillHeight ?? 0;
  const heightStep = (sign: 1 | -1): number | null => {
    if (![draft.height, sill, ceilingHeight].every(Number.isFinite)) return null;
    const max = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, round1mm(ceilingHeight - sill)));
    if (draft.height > max + 1e-9) return sign < 0 ? max : null;
    const next = Math.max(MIN_HEIGHT, Math.min(round1mm(draft.height + sign * STEP), max));
    return sign * (next - draft.height) > 1e-9 ? next : null;
  };
  const sillStep = (sign: 1 | -1): number | null => {
    if (draft.type !== 'WINDOW' || ![draft.height, sill, ceilingHeight].every(Number.isFinite)) return null;
    const min = kind === 'FOLDING_GLAZING' ? MIN_PARAPET_SILL : 0;
    const max = Math.max(min, Math.min(MAX_SILL, round1mm(ceilingHeight - draft.height)));
    const next = Math.max(min, Math.min(round1mm(sill + sign * STEP), max));
    return sign * (next - sill) > 1e-9 ? next : null;
  };
  const stepValue = (field: StepField, sign: 1 | -1) => field === 'offset' ? offsetStep(sign) : field === 'width' ? widthStep(sign)
    : field === 'height' ? heightStep(sign) : sillStep(sign);
  const step = (field: StepField, sign: 1 | -1) => {
    const value = stepValue(field, sign);
    if (value === null) return;
    if (field === 'offset') setOffset(value);
    else if (field === 'width') setWidth(value);
    else if (field === 'height') patch({ height: value });
    else patch({ sillHeight: value });
    // The stepped field shows the new value without a remount, so it keeps focus and the keyboard.
    setStepSync((current) => ({ ...current, [field]: current[field] + 1 }));
    announce(t('capture.openings.stepAnnounce', { label: t(STEP_LABEL[field]), value: formatLength(value, i18n.language) }));
  };
  const stepRow = (field: StepField) => <StepRow field={field} disabled={disabled} canMinus={stepValue(field, -1) !== null}
    canPlus={stepValue(field, 1) !== null} onStep={step} />;
  const keyboardShown = useKeyboardShown();
  // P3-2f7e: the enlarged, zoomable preview.
  const [expanded, setExpanded] = useState(false);
  const [headerRest, setHeaderRest] = useState(120);
  const windowSize = useWindowDimensions();
  const toggleExpanded = () => {
    if (!expanded) Keyboard.dismiss();
    setExpanded(!expanded);
  };
  // P3-2f7f: mark the span with two taps on the enlarged plan. The plan is decorative for VoiceOver, so marking is
  // offered only while a screen reader is known to be off (Q5); fields and steppers are the VoiceOver path.
  const screenReader = useScreenReaderEnabled();
  const canMark = screenReader === false && !splitMode && !disabled;
  const [mark, setMark] = useState<{ step: 'start' } | { step: 'end'; along1: number } | null>(null);
  const [markError, setMarkError] = useState('');
  const [focusRequest, setFocusRequest] = useState<{ wall: number; nonce: number } | undefined>(undefined);
  const focusOn = (wall: number) => setFocusRequest((previous) => ({ wall, nonce: (previous?.nonce ?? 0) + 1 }));
  const startMark = () => {
    Keyboard.dismiss();
    setExpanded(true);
    focusOn(draft.wallIndex);
    setMark({ step: 'start' });
    setMarkError('');
  };
  const endMark = () => { setMark(null); setMarkError(''); };
  const autoMarked = useRef(false);
  useEffect(() => {
    if (!autoMark || !isAdd || autoMarked.current || screenReader !== false || disabled) return;
    autoMarked.current = true;
    startMark();
  }, [screenReader]); // eslint-disable-line react-hooks/exhaustive-deps
  const showMarkError = (text: string) => { setMarkError(text); announceError(text); };
  // A screen reader turning on mid-mark ends mark mode (the plan is hidden from it).
  useEffect(() => { if (screenReader === true) endMark(); }, [screenReader]); // eslint-disable-line react-hooks/set-state-in-effect
  // Snap targets: the other openings' edges on that wall and the draft's own edges (F10). An untouched new opening's
  // edges are only the default placeholder, so they are left out.
  const ownEdges = !(isAdd && untouched);
  const markTargets = (wallIndex: number) => [
    ...others.filter((opening) => opening.wallIndex === wallIndex).flatMap((opening) => [opening.offset, opening.offset + opening.width]),
    ...(ownEdges && draft.wallIndex === wallIndex ? [draft.offset, draft.offset + draft.width] : []),
  ].filter(Number.isFinite);
  const onMarkWall = (wallIndex: number, along: number, metresPerPoint?: number) => {
    if (!mark) return;
    const snapDistance = markSnapDistance(metresPerPoint);
    if (mark.step === 'start') {
      // The canvas prefers the draft's wall, so only a tap clearly on another wall moves the opening there (F1).
      if (wallIndex !== draft.wallIndex) { setWall(wallIndex); focusOn(wallIndex); }
      setMark({ step: 'end', along1: markSnap(along, wallLength(wallIndex), markTargets(wallIndex), snapDistance) });
      setMarkError('');
      return;
    }
    if (wallIndex !== draft.wallIndex) { showMarkError(t('capture.openings.markSameWall', { number: draft.wallIndex + 1 })); return; }
    const span = markedSpan(mark.along1, along, wallLength(wallIndex), markTargets(wallIndex), snapDistance);
    if (!span.ok) { showMarkError(t('capture.openings.markTooNarrow')); return; }
    programmatic({ ...draft, offset: span.offset, width: span.width });
    setUntouched(false);
    setWholeWall(null);
    endMark();
    announce(t('capture.openings.markDone', { offset: formatLength(span.offset, i18n.language), width: formatLength(span.width, i18n.language) }));
  };
  // P3-2f8c: on the enlarged plan the kept part's ends (and its middle) can be dragged along the wall, whenever marking
  // is possible and no mark is in progress (Q1: also for an opening opened without marking). Hidden with the keyboard,
  // on a wall shorter than 0.30 m and for a half-typed measure. Fields and steppers stay the VoiceOver path.
  const showHandles = expanded && !keyboardShown && canMark && !mark && [keptPart.offset, keptPart.width].every(Number.isFinite)
    && wallLength(keptPart.wallIndex) >= MIN_WIDTH - 1e-9;
  const onSpanDrag = (target: SpanHandleTarget, along: number, metresPerPoint: number) => {
    // The other openings' edges and the wall ends; never the draft's own edges, which would pin the handle.
    const targets = others.filter((opening) => opening.wallIndex === draft.wallIndex)
      .flatMap((opening) => [opening.offset, opening.offset + opening.width]).filter(Number.isFinite);
    rebase({ ...draft, ...dragSpan(draft, target, along, wallLength(draft.wallIndex), targets, markSnapDistance(metresPerPoint)) });
    // The width field re-shows through its sync key; the offset field remounts with the width (accepted, §5.4).
    setStepSync((current) => ({ ...current, width: current.width + 1, offset: current.offset + 1 }));
    setUntouched(false);
    setWholeWall(null);
  };
  const chipRow = useRef<ScrollView>(null);
  const chipX = useRef<Record<number, number>>({});
  const scrollToWall = (wallIndex: number) => {
    const x = chipX.current[wallIndex];
    if (x !== undefined) chipRow.current?.scrollTo({ x: Math.max(0, x - spacing[4]), animated: true });
  };
  useEffect(() => { scrollToWall(draft.wallIndex); }, [draft.wallIndex]);
  const wallHasOthers = others.some((opening) => opening.wallIndex === draft.wallIndex);
  const toggleWholeWall = (on: boolean) => {
    if (on && wallHasOthers) return;
    setUntouched(false);
    if (on) {
      setWholeWall({ offset: draft.offset, width: draft.width });
      programmatic({ ...draft, offset: 0, width: wallLength(draft.wallIndex) });
    } else {
      if (wholeWall) programmatic({ ...draft, ...wholeWall });
      setWholeWall(null);
    }
  };
  const kindLabel = t(`capture.openings.kinds.${kind}`);
  const position: FoldingPosition = draft.type === 'WINDOW' ? 'parapet' : 'floor';
  // Merge (P3-2f §5.3, 2f6c): one button per neighbour of the draft in place (`candidate`); it applies the draft and
  // merges in one update. Not offered while splitting or adding; disabled for a half-typed measure, or a blocking issue
  // of the draft other than its overlap with that neighbour (which the merge resolves).
  const finiteDraft = [draft.width, draft.offset, draft.height, draft.sillHeight ?? 0].every(Number.isFinite);
  // While a measure is half-typed the stored neighbours stay listed (disabled), so the buttons do not flicker.
  const merges = !isAdd && !splitMode && onMerge ? adjacentOpenings(finiteDraft ? candidate : openings, index).map((neighbour) => ({
    neighbour,
    blocked: !finiteDraft || blockedExceptOverlapWith({ floorPolygon: polygon, ceilingHeight }, candidate, index, neighbour),
    result: mergeReviewOpenings({ floorPolygon: polygon, ceilingHeight }, candidate, index, neighbour, connectedIds),
  })) : [];
  // P3-2f6g: an added or moved opening may hit a captured object in front of the wall (a warning, never blocking).
  const stored = !isAdd ? openings[index] : undefined;
  const moved = !stored || keptPart.wallIndex !== stored.wallIndex || !Object.is(keptPart.offset, stored.offset)
    || !Object.is(keptPart.width, stored.width) || (keptPart.swing ?? 'NONE') !== (stored.swing ?? 'NONE') || (parts?.length ?? 1) > 1;
  const visibleObjects = objects.filter((object) => object.visible);
  const hitObjects = moved ? [...new Set((parts ?? [draft]).flatMap((part) => objectsAgainstOpening(polygon, part, visibleObjects)))] : [];
  const locale = i18n.language.startsWith('tr') ? 'tr' : 'en';
  const objectWarning = hitObjects.length ? t('capture.openings.objectOverlap', {
    objects: [...new Set(hitObjects.map((object) => captureCategoryName(object.category, undefined, locale, object.rawCategory)
      ?? t('capture.openings.objectFallback')))].join(', '),
  }) : '';
  const hitKey = hitObjects.map((object) => object.id).join(',');
  // Spoken once per change of the overlapping set, not on every keystroke.
  useEffect(() => { if (objectWarning) announce(objectWarning); }, [hitKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // P3-2f6b: the live preview draws `candidate` (the draft in place, or its split parts) on every change.
  const previewIds: string[] = [];
  const previewOpenings = candidate.map((opening, i) => {
    const id = opening.id && !previewIds.includes(opening.id) ? opening.id : `draft-${i}`;
    previewIds.push(id);
    return { ...opening, id, sillHeight: opening.sillHeight ?? 0, swing: opening.swing ?? 'NONE' };
  });
  const previewDocument = {
    schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: polygon, ceilingHeight, openings: previewOpenings,
    capturedObjects: [], raisedAreas: [], ceilingAreas: [], structures: [],
  } as RoomDocument;
  const previewHeight = keyboardShown ? PREVIEW_HEIGHT.keyboard
    : expanded ? expandedPreviewHeight(windowSize.height, windowSize.width - 2 * spacing[4], headerRest) : PREVIEW_HEIGHT.normal;
  const shownLength = (value: number) => formatLength(value, i18n.language) || '–';
  const previewSummary = t(keptPart.type === 'WINDOW' ? 'capture.openings.previewSummarySill' : 'capture.openings.previewSummary', {
    wall: keptPart.wallIndex + 1, offset: shownLength(keptPart.offset), width: shownLength(keptPart.width), sill: shownLength(keptPart.sillHeight ?? 0),
  });
  const title = !isAdd ? t('capture.openings.editTitle')
    : t(original.type === 'OPENING' ? 'capture.openings.addPassage' : 'capture.openings.add');
  // P3-2f7c: swipe down on the handle to close; Android back and the VoiceOver escape take the same path. A dirty
  // draft asks first ("Vazgeç" stays immediate).
  const dirty = !disabled && openingEditorDirty(draft, initial, splitMode);
  const reducedMotion = useReducedMotion();
  const translateY = useSharedValue(0);
  const sheetHeight = useSharedValue(0);
  const closing = useSharedValue(false);
  const requestClose = () => {
    Keyboard.dismiss();
    if (!dirty) { onClose(); return; }
    // `closing` stays set until the next drag starts, so this drag's finalize does not spring a second time.
    translateY.set(reducedMotion ? 0 : withSpring(0));
    Alert.alert(t('capture.openings.discardTitle'), t('capture.openings.discardMessage'), [
      { text: t('capture.openings.keepEditing'), style: 'cancel' },
      { text: t('capture.openings.discardChanges'), style: 'destructive', onPress: onClose },
    ]);
  };
  // Rebuilt each render with `requestClose`, so the drag always closes with the current draft's dirty state. (A ref and
  // a memoised gesture would read the ref during render, which the React compiler rules reject.)
  const sheetPan = Gesture.Pan().activeOffsetY([-Infinity, 8]).failOffsetX([-24, 24]).hitSlop({ top: 12, bottom: 12 })
    .onStart(() => { closing.value = false; })
    .onUpdate((event) => { translateY.value = Math.max(0, event.translationY); })
    .onEnd((event) => {
      if (sheetDragOutcome({ translationY: event.translationY, velocityY: event.velocityY, sheetHeight: sheetHeight.value }) !== 'close') return;
      closing.value = true;
      scheduleOnRN(requestClose);
    })
    // A cancelled or failed drag never leaves the sheet half down.
    .onFinalize(() => { if (!closing.value) translateY.value = reducedMotion ? 0 : withSpring(0); });
  const sheetStyle = useAnimatedStyle(() => ({ transform: [{ translateY: translateY.value }] }));
  return <Modal visible transparent animationType="slide" onRequestClose={requestClose}>
    <GestureHandlerRootView style={{ flex: 1 }}>
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: colors.scrim }}>
      <Animated.View testID="capture-opening-modal" accessibilityViewIsModal onAccessibilityEscape={requestClose}
        onLayout={(event) => { sheetHeight.set(event.nativeEvent.layout.height); }}
        style={[{ maxHeight: '90%', backgroundColor: colors.white, padding: spacing[4], paddingBottom: spacing[8] }, sheetStyle]}>
        {/* The grabber is decorative: "Vazgeç" and the escape gesture are the accessible paths. */}
        <GestureDetector gesture={sheetPan}>
          <View testID="capture-opening-handle" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden
            style={{ height: 20, marginTop: -spacing[1], alignItems: 'center', justifyContent: 'center' }}>
            <View style={{ width: 36, height: 5, borderRadius: 3, backgroundColor: colors.ink[300] }} />
          </View>
        </GestureDetector>
        {/* P3-2f6b: a fixed preview above the fields; decorative for VoiceOver (the summary line and the chips speak it). */}
        <View style={{ gap: spacing[1], marginBottom: spacing[2] }}>
          <View testID="capture-opening-preview" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden
            style={{ height: previewHeight, width: previewHeight * PLAN_RATIO, alignSelf: 'center' }}>
            <FloorPlanCanvas document={previewDocument} objects={visibleObjects} highlightObjectIds={hitObjects.map((object) => object.id)}
              highlightOpeningId={previewIds[editIndex]} wallNumbers selectedWall={keptPart.wallIndex} wallStart={keptPart.wallIndex}
              offsetDimension={{ wallIndex: keptPart.wallIndex, offset: keptPart.offset }} zoomable focusWall={focusRequest}
              // Taps reach the plan only while marking (a stray tap does nothing).
              {...(mark ? { onWall: onMarkWall, preferWall: draft.wallIndex, onMiss: () => showMarkError(t('capture.openings.markMiss')) } : {})}
              markAlong={mark?.step === 'end' ? { wallIndex: draft.wallIndex, along: mark.along1 } : undefined}
              spanHandles={showHandles ? { wallIndex: keptPart.wallIndex, offset: keptPart.offset, width: keptPart.width, onDrag: onSpanDrag } : undefined} />
          </View>
          <View style={{ gap: spacing[1] }} onLayout={(event) => setHeaderRest(20 + spacing[2] + event.nativeEvent.layout.height)}>
            <Text testID="capture-opening-preview-summary" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700], textAlign: 'center' }}>
              {previewSummary}
            </Text>
            {/* P3-2f7e (F5): one control row under the preview. */}
            <View testID="capture-opening-preview-controls" style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: spacing[2] }}>
              {/* The plan is hidden from screen readers, so enlarging it is offered only without one. */}
              {screenReader !== true && <Button testID="capture-opening-preview-expand" size="sm" variant="secondary" accessibilityState={{ expanded }} onPress={toggleExpanded}>
                {t(expanded ? 'capture.openings.collapsePlan' : 'capture.openings.expandPlan')}
              </Button>}
              {canMark && <Button testID="capture-opening-mark" size="sm" variant="secondary" onPress={startMark}>{t('capture.openings.mark')}</Button>}
              {canMark && mark && <Button testID="capture-opening-mark-cancel" size="sm" variant="ghost" onPress={endMark}>{t('capture.openings.markCancel')}</Button>}
            </View>
            {/* While marking, the prompt takes the zoom help's place, so the header does not jump. */}
            {mark ? <Text testID="capture-opening-mark-prompt" accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE}
              style={{ color: colors.ink[950], textAlign: 'center', fontWeight: '600' }}>
              {t(mark.step === 'start' ? 'capture.openings.markStart' : 'capture.openings.markEnd')}
            </Text> : expanded && <Text testID={showHandles ? 'capture-opening-drag-help' : 'capture-opening-zoom-help'} maxFontSizeMultiplier={MAX_FONT_SCALE}
              style={{ color: colors.ink[700], textAlign: 'center' }}>
              {t(showHandles ? 'capture.openings.dragHelp' : 'capture.openings.zoomHelp')}
            </Text>}
            {mark && !!markError && <Text testID="capture-opening-mark-error" maxFontSizeMultiplier={MAX_FONT_SCALE}
              style={{ color: colors.danger, textAlign: 'center' }}>{markError}</Text>}
          </View>
        </View>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: spacing[3] }}>
          <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{title}</Text>
          <Choice testID="capture-opening-kind" label={t('capture.openings.type')} value={kindLabel} selected={kind} disabled={disabled}
            options={OPENING_KINDS.map((value) => ({ value, label: t(`capture.openings.kinds.${value}`),
              ...(kindBlocked(value) ? { disabled: true, hint: connectedText } : {}) }))}
            onSelect={(value) => setKind(value as OpeningKind)} />
          {connected && <Text testID="capture-opening-connected" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{connectedText}</Text>}
          {!!movedText && <Text testID="capture-opening-connected-moved" accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE}
            style={{ color: colors.ink[700] }}>{movedText}</Text>}
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.openings.kindHelp')}</Text>
          {kind === 'FOLDING_GLAZING' && <Choice testID="capture-opening-folding-position" label={t('capture.openings.foldingPosition')}
            value={t(`capture.openings.folding.${position}`)} selected={position} disabled={disabled}
            options={(['floor', 'parapet'] as const).map((value) => ({ value, label: t(`capture.openings.folding.${value}`),
              ...(value === 'parapet' && parapetBlocked && position !== 'parapet' ? { disabled: true, hint: connectedText } : {}) }))}
            onSelect={(value) => setKind('FOLDING_GLAZING', value as FoldingPosition)} />}
          {/* P3-2f6b: wall chips; a tap moves the opening at once, so the preview shows the wall. */}
          <View testID="capture-opening-wall" accessibilityRole="radiogroup" accessibilityLabel={t('configurator.wall')} style={{ gap: spacing[1] }}>
            <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('configurator.wall')}</Text>
            <ChipRow ref={chipRow}>
              {walls.map((wall) => {
                const selected = wall.index === draft.wallIndex;
                return <Chip key={wall.index} testID={`capture-opening-wall-chip-${wall.index}`} active={selected} disabled={disabled}
                  accessibilityRole="radio" accessibilityState={{ selected, disabled }}
                  accessibilityLabel={t('capture.openings.wallChip', { number: wall.index + 1, length: formatLength(wall.length, i18n.language) })}
                  onLayout={(event) => {
                    chipX.current[wall.index] = event.nativeEvent.layout.x;
                    if (wall.index === draft.wallIndex) scrollToWall(wall.index);
                  }}
                  onPress={() => { if (!selected) setWall(wall.index); }}>
                  {t('configurator.wallNumber', { number: wall.index + 1 })}
                </Chip>;
              })}
            </ChipRow>
          </View>
          {kind === 'PASSAGE' && <>
            <Checkbox testID="capture-opening-whole-wall" label={t('capture.openings.wholeWall')} checked={!!wholeWall}
              disabled={disabled || (!wholeWall && wallHasOthers)} onChange={toggleWholeWall}
              hint={!wholeWall && wallHasOthers ? t('capture.openings.wholeWallBlocked') : undefined} />
            {!wholeWall && wallHasOthers && <Text testID="capture-opening-whole-wall-blocked" maxFontSizeMultiplier={MAX_FONT_SCALE}
              style={{ color: colors.ink[700] }}>{t('capture.openings.wholeWallBlocked')}</Text>}
            <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.openings.passageHelp')}</Text>
          </>}
          <LengthField key={`width-${revision}`} testID="capture-opening-width" label={t('configurator.openingWidth')} value={draft.width} onChange={setWidth} syncKey={stepSync.width} onFocus={endMark} />
          {stepRow('width')}
          <Text testID="capture-opening-frame-help" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.openings.frameHelp')}</Text>
          <Choice testID="capture-opening-anchor" label={t('capture.openings.anchor')} value={t(`capture.openings.anchors.${anchor}`)}
            selected={anchor} disabled={disabled}
            options={RESIZE_ANCHORS.map((value) => ({ value, label: t(`capture.openings.anchors.${value}`) }))}
            onSelect={(value) => { setAnchor(value as ResizeAnchor); setBase(draft); }} />
          <LengthField key={`height-${revision}`} testID="capture-opening-height" label={t('configurator.openingHeight')} value={draft.height}
            onChange={(height) => patch({ height })} syncKey={stepSync.height} onFocus={endMark} />
          {stepRow('height')}
          <LengthField key={`offset-${draft.wallIndex}-${draft.width}-${revision}`} testID="capture-opening-offset" label={t('capture.openings.offsetLabel')}
            value={draft.offset} onChange={setOffset} syncKey={stepSync.offset} onFocus={endMark} />
          {stepRow('offset')}
          <Text testID="capture-opening-offset-help" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.openings.offsetHelp')}</Text>
          {draft.type === 'WINDOW' && <>
            <LengthField key={`sill-${kind}-${revision}`} testID="capture-opening-sill" label={t('capture.openings.sillLabel')}
              value={draft.sillHeight ?? 0} onChange={(sillHeight) => patch({ sillHeight })} syncKey={stepSync.sill} onFocus={endMark} />
            {stepRow('sill')}
            <Text testID="capture-opening-sill-help" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.openings.sillHelp')}</Text>
          </>}
          {showsSwing(draft) && <>
            <Choice testID="capture-opening-swing" label={t('capture.openings.swingLabel')} value={t(`configurator.swings.${draft.swing ?? 'NONE'}`)}
              selected={draft.swing ?? 'NONE'}
              options={(['NONE', ...SWINGS] as const).map((swing) => ({ value: swing, label: t(`configurator.swings.${swing}`) }))}
              onSelect={(swing) => patch({ swing: swing as CapturedOpening['swing'] })} />
            <Text testID="capture-opening-swing-help" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.openings.swingHelp')}</Text>
          </>}
          {!isAdd && draft.type !== 'DOOR' && <>
            <Button testID="capture-opening-split" variant="secondary" disabled={disabled || (!splitMode && (draft.width < 0.6 || !Number.isFinite(draft.width)))}
              accessibilityState={{ expanded: splitMode }} onPress={() => {
                setSplitMode(!splitMode);
                endMark();
                setSplit({ doorWidth: Math.min(0.9, draft.width - 0.3), doorSide: 'end' });
              }}>{t('capture.openings.split')}</Button>
            <Text testID="capture-opening-split-help" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.openings.splitHelp')}</Text>
            {splitMode && <>
              <LengthField testID="capture-split-width" label={t('capture.openings.doorWidth')}
                value={split.doorWidth} onChange={(doorWidth) => setSplit((previous) => ({ ...previous, doorWidth }))} />
              <Choice testID="capture-split-side" label={t('capture.openings.doorSide')} value={t(`capture.openings.${split.doorSide}`)}
                selected={split.doorSide}
                options={(['start', 'end'] as const).map((side) => ({ value: side, label: t(`capture.openings.${side}`) }))}
                onSelect={(side) => setSplit((previous) => ({ ...previous, doorSide: side as OpeningSplit['doorSide'] }))} />
            </>}
          </>}
          {merges.map(({ neighbour, blocked, result }) => {
            const other = openings[neighbour]!;
            // The stored linked opening (not the draft): its link is what a moved centre can break.
            const linked = [openings[index]!, other].find((opening) => !!opening.id && !!connectedIds?.includes(opening.id));
            // A half-typed measure: the button is disabled and no stale reason is shown (P3-2f6c).
            const reason = !finiteDraft ? '' : !result.ok ? result.reason === 'CONNECTED' ? t('capture.openings.mergeConnected')
              : result.reason === 'CONNECTED_KIND' && linked ? linkedText(linked) : t('capture.openings.mergeInvalid') : '';
            // The merged opening keeps the linked id; a centre that moves far can break the link (§5.4, R4).
            const mergeMoved = finiteDraft && result.ok && !!linked && linkMoved(linked, result.opening) ? t('capture.openings.connectedMoved') : '';
            // The wider one's kind wins, so a kind just chosen on the narrower one is lost: say what the result is.
            const mergeResult = result.ok && !blocked ? t('capture.openings.mergeResult', {
              kind: t(`capture.openings.kinds.${effectiveOpeningKind(result.opening)}`), width: formatLength(result.opening.width, i18n.language),
            }) : '';
            return <View key={neighbour} style={{ gap: spacing[1] }}>
              <Button testID={`capture-opening-merge-${neighbour}`} variant="secondary" block disabled={disabled || blocked || !result.ok}
                accessibilityHint={[mergeResult, reason, mergeMoved].filter(Boolean).join(' ') || undefined} onPress={() => {
                  if (blocked || !result.ok || !onMerge?.(index, neighbour, { ...draft }, openedWith)) return;
                  onAnnounce?.(t('capture.openings.merged', { width: formatLength(result.opening.width, i18n.language) }));
                  onClose();
                }}>
                {t('capture.openings.merge', { kind: t(`capture.openings.kinds.${effectiveOpeningKind(other)}`), width: formatLength(other.width, i18n.language) })}
              </Button>
              {!!mergeResult && <Text testID={`capture-opening-merge-${neighbour}-result`} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
                maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{mergeResult}</Text>}
              {!!mergeMoved && <Text testID={`capture-opening-merge-${neighbour}-moved`} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
                maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{mergeMoved}</Text>}
              {!result.ok && !!reason && <Text testID={`capture-opening-merge-${neighbour}-blocked`} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
                maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{reason}</Text>}
            </View>;
          })}
          {!!errorText && <Text testID="capture-opening-error" accessibilityRole="alert" accessibilityLiveRegion="assertive"
            maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.danger }}>{errorText}</Text>}
          {[...new Set(issues.filter((issue) => !issue.blocking).map((issue) => issue.reason))].map((reason) =>
            <Text key={reason} maxFontSizeMultiplier={MAX_FONT_SCALE}>{t(`capture.openings.reasons.${reason}`)}</Text>)}
          {!!objectWarning && <Text testID="capture-opening-object-warning" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>
            {objectWarning}
          </Text>}
          {changesEntrance && <Text testID="capture-opening-entrance-note" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.entranceChanges')}</Text>}
          {isEntrance && <Text testID="capture-opening-hide-entrance-note" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.hideEntranceChanges')}</Text>}
          {!isAdd && !hideConfirm && <View style={{ marginTop: spacing[4], gap: spacing[1] }}>
            <Button testID="capture-opening-hide" variant="dangerOutline" block disabled={disabled} onPress={() => {
              // A linked opening asks first: hiding it breaks the link (P3-2f §5.4).
              if (connected) { setHideConfirm(true); announce(hideConnectedText); return; }
              if (onRemove(index)) onClose();
            }}>{t('capture.openings.hide')}</Button>
            <Text testID="capture-opening-hide-help" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.openings.hideHelp')}</Text>
          </View>}
          {hideConfirm && <View testID="capture-opening-hide-confirm-step" style={{ gap: spacing[2] }}>
            <Text testID="capture-opening-hide-connected" maxFontSizeMultiplier={MAX_FONT_SCALE}>{hideConnectedText}</Text>
            <Button testID="capture-opening-hide-confirm" variant="danger" disabled={disabled} onPress={() => {
              if (onRemove(index)) onClose();
            }}>{t('capture.openings.hide')}</Button>
            <Button testID="capture-opening-hide-cancel" variant="secondary" onPress={() => setHideConfirm(false)}>{t('common.cancel')}</Button>
          </View>}
          <Button testID="capture-opening-done" block disabled={disabled || !!errorText || (isAdd && !onAdd)} onPress={() => {
            if (isAdd) {
              if (!onAdd?.(draft)) return;
              onAnnounce?.(t('capture.openings.added', { kind: kindLabel, wall: draft.wallIndex + 1 }));
              onClose();
            } else if (parts && onApply(index, parts, original.id)) onClose();
          }}>{t('capture.native.done')}</Button>
          <Button testID="capture-opening-cancel" block variant="secondary" onPress={onClose}>{t('common.cancel')}</Button>
        </ScrollView>
      </Animated.View>
    </KeyboardAvoidingView>
    </GestureHandlerRootView>
  </Modal>;
}

/** P3-2f6b: "−5 cm" / "+5 cm" under a measure, on their own line (≥ 44 pt, disabled at a limit). */
function StepRow({ field, disabled, canMinus, canPlus, onStep }: {
  field: StepField; disabled: boolean; canMinus: boolean; canPlus: boolean; onStep: (field: StepField, sign: 1 | -1) => void;
}) {
  const { t } = useTranslation();
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
    <Button testID={`capture-opening-${field}-minus`} size="sm" variant="secondary" disabled={disabled || !canMinus}
      accessibilityLabel={t(`capture.openings.${field}Minus`)} onPress={() => onStep(field, -1)}>{t('capture.openings.stepMinus')}</Button>
    <Button testID={`capture-opening-${field}-plus`} size="sm" variant="secondary" disabled={disabled || !canPlus}
      accessibilityLabel={t(`capture.openings.${field}Plus`)} onPress={() => onStep(field, 1)}>{t('capture.openings.stepPlus')}</Button>
  </View>;
}
