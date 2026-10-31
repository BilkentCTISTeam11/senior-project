import { effectiveOpeningKind, entranceOpeningIndex, isEntranceOpening, type OpeningCaptureConfidence, type OpeningKind, type Vec2 } from '@keyif/scene-schema';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Choice, LengthField } from '../rooms/OpeningEditors';
import { capturedWalls, formatLength, MAX_OPENINGS, SWINGS, validateCapturedOpenings, type CapturedOpeningIssue } from '../rooms/configurator';
import { colors, spacing } from '../theme';
import { Button, Card, Checkbox } from '../ui';
import { announce, useAnnouncement } from '../ui/announce';
import { announceError } from '../ui/announceError';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import {
  breaksConnection, defaultOpeningSize, editedOpening, kindType, mergeReviewOpenings, newReviewOpening, OPENING_KINDS,
  openingWithKind, placeOnWall, RESIZE_ANCHORS, resizeAnchored, showsSwing, splitCapturedOpening,
  type AddMode, type CapturedOpening, type FoldingPosition, type OpeningPatch, type OpeningSplit, type ResizeAnchor,
} from './openingEdits';
import { adjacentOpenings, isChecked, openingReviewReasons, openingsToCheck, type OpeningReviewReason } from './openingReview';
import type { CaptureRoomInput } from './types';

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
  /** Merge neighbours `a` and `b` into one at the lower index (P3-2f §5.3); false keeps the editor open. */
  onMerge?: (a: number, b: number) => boolean;
  /** Append an opening drawn in review (P3-2f §5.3); false keeps the editor open. */
  onAdd?: (opening: CapturedOpening) => boolean;
}

/** The add flow (P3-2f §5.3): choosing the wall (no `opening` yet), then the editor on the new opening. */
export interface AddState {
  mode: AddMode;
  opening?: CapturedOpening;
  /** The index of the chosen wall that has no room for a new opening. */
  noRoomWall?: number;
}

/** The add-flow step after a wall is picked on the plan (with `along`) or from the list (without). */
export function addStateOnWall(
  input: Pick<CaptureRoomInput, 'floorPolygon' | 'ceilingHeight'>, openings: readonly CapturedOpening[], mode: AddMode,
  wallIndex: number, along?: number,
): AddState {
  const opening = newReviewOpening(input, openings, wallIndex, mode, along);
  return opening ? { mode, opening } : { mode, noRoomWall: wallIndex };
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

export function OpeningList({ openings, confidences, disabled, browsable = false, edited = [], issues, onSelect, onAddStart, adding = false, status = '' }:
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
    {toCheck.length > 0 && <View testID="capture-openings-check" style={{ gap: spacing[2] }}>
      <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: '600' }}>
        {t('capture.openings.checkTitle', { count: toCheck.length })}
      </Text>
      <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.checkHelp')}</Text>
      {toCheck.map((index) => {
        const label = rowLabel(openings[index]!), texts = reasonTexts(index);
        return <View key={index} style={{ gap: spacing[1] }}>
          <Button testID={`capture-opening-check-${index}`} block variant="secondary" disabled={disabled && !browsable}
            accessibilityLabel={[label, ...texts].join(' · ')} onPress={() => onSelect(index)}>{label}</Button>
          {/* The row label already speaks the reasons. */}
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden style={{ gap: spacing[1] }}>
            {texts.map((text) => <Text key={text} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{text}</Text>)}
          </View>
        </View>;
      })}
    </View>}
    {!openings.length && <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.empty')}</Text>}
    {openings.map((opening, index) => {
      const label = rowLabel(opening);
      const checked = isChecked(opening) ? t('capture.openings.checked') : '';
      const editedText = edited[index] ? t('capture.openings.edited') : '';
      const badges = [checked, editedText].filter(Boolean);
      // Reasons are shown in the section above; VoiceOver hears them on every row (P3-2f §6).
      const spoken = [label, ...reasonTexts(index), checked, editedText].filter(Boolean);
      return <View key={opening.id ?? index} style={{ gap: spacing[1] }}>
        <Button testID={`capture-opening-${index}`} block variant="secondary" disabled={disabled && !browsable}
          accessibilityLabel={spoken.join(' · ')} onPress={() => onSelect(index)}>{label}</Button>
        {badges.map((badge) => <Text key={badge} maxFontSizeMultiplier={MAX_FONT_SCALE}>{badge}</Text>)}
        {issues.filter((issue) => issue.index === index).map((issue) =>
          <Text key={issue.reason} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: issue.blocking ? colors.danger : colors.ink[700] }}>
            {t(`capture.openings.reasons.${issue.reason}`)}
          </Text>)}
      </View>;
    })}
    {onAddStart && <>
      <Button testID="capture-opening-add" block variant="secondary" disabled={disabled || adding || full}
        onPress={() => onAddStart('opening')}>{t('capture.openings.add')}</Button>
      <Button testID="capture-opening-add-passage" block variant="secondary" disabled={disabled || adding || full}
        onPress={() => onAddStart('passage')}>{t('capture.openings.addPassage')}</Button>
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

/** "Bitti" always writes the shown kind (P3-2f §4); a hidden swing is NONE from the start (sliding door, folding glazing). */
function initialDraft(original: ReviewOpening): ReviewOpening {
  const opening = { ...original, kind: effectiveOpeningKind(original) };
  return showsSwing(opening) ? opening : { ...opening, swing: 'NONE' };
}

/**
 * Edits opening `index`, or with `adding` the new opening of the add flow (P3-2f §5.3; it is appended through `onAdd`).
 * The width keeps the chosen edge (`resizeAnchored`) from `base`, which is reset after a wall, offset or anchor change.
 */
export function OpeningEditor({ polygon, ceilingHeight, openings, index, adding, connectedIds, entranceNotes = false, disabled, onApply, onRemove, onMerge, onAdd, onAnnounce, onClose }:
  Pick<OpeningReviewProps, 'polygon' | 'ceilingHeight' | 'openings' | 'connectedIds' | 'disabled' | 'onApply' | 'onRemove' | 'onMerge' | 'onAdd'> & {
    index: number;
    /** The add flow's new opening; `index` is then ignored. */
    adding?: CapturedOpening;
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
  const editIndex = isAdd ? openings.length : index;
  const others = isAdd ? openings : openings.filter((_, i) => i !== index);
  const [draft, setDraft] = useState<ReviewOpening>(() => initialDraft(original));
  const [base, setBase] = useState<ReviewOpening>(() => initialDraft(original));
  const [anchor, setAnchor] = useState<ResizeAnchor>('centre');
  // Remounts the length fields after a programmatic change (whole wall, add defaults), so they show the new value.
  const [revision, setRevision] = useState(0);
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
    setDraft((previous) => ({ ...previous, width: resized.width, offset: resized.offset }));
    setUntouched(false);
    setWholeWall(null);
  };
  const setOffset = (offset: number) => {
    rebase(editedOpening(polygon, draft, { offset }));
    setUntouched(false);
    setWholeWall(null);
  };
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
  // Merge (P3-2f §5.3): one button per neighbour, previewed on the stored list. It merges the stored openings, so it
  // waits until the draft's own changes are saved, and is not offered while splitting.
  const initial = initialDraft(original);
  const draftChanged = [...new Set([...Object.keys(draft), ...Object.keys(initial)])]
    .some((key) => !Object.is(draft[key as keyof ReviewOpening], initial[key as keyof ReviewOpening]));
  const merges = !isAdd && !splitMode && onMerge ? adjacentOpenings(openings, index).map((neighbour) => ({
    neighbour, result: mergeReviewOpenings({ floorPolygon: polygon, ceilingHeight }, openings, index, neighbour, connectedIds),
  })) : [];
  const title = !isAdd ? t('capture.openings.editTitle')
    : t(original.type === 'OPENING' ? 'capture.openings.addPassage' : 'capture.openings.add');
  return <Modal visible transparent animationType="slide" onRequestClose={onClose}>
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: colors.scrim }}>
      <View testID="capture-opening-modal" accessibilityViewIsModal
        style={{ maxHeight: '90%', backgroundColor: colors.white, padding: spacing[4], paddingBottom: spacing[8] }}>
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
          <Choice testID="capture-opening-wall" label={t('configurator.wall')} value={t('configurator.wallNumber', { number: draft.wallIndex + 1 })}
            selected={String(draft.wallIndex)} disabled={disabled}
            options={walls.map((wall) => ({ value: String(wall.index), label: t('configurator.wallNumber', { number: wall.index + 1 }) }))}
            onSelect={(wall) => setWall(Number(wall))} />
          {kind === 'PASSAGE' && <>
            <Checkbox testID="capture-opening-whole-wall" label={t('capture.openings.wholeWall')} checked={!!wholeWall}
              disabled={disabled || (!wholeWall && wallHasOthers)} onChange={toggleWholeWall}
              hint={!wholeWall && wallHasOthers ? t('capture.openings.wholeWallBlocked') : undefined} />
            {!wholeWall && wallHasOthers && <Text testID="capture-opening-whole-wall-blocked" maxFontSizeMultiplier={MAX_FONT_SCALE}
              style={{ color: colors.ink[700] }}>{t('capture.openings.wholeWallBlocked')}</Text>}
            <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.openings.passageHelp')}</Text>
          </>}
          <LengthField key={`width-${revision}`} testID="capture-opening-width" label={t('configurator.openingWidth')} value={draft.width} onChange={setWidth} />
          <Choice testID="capture-opening-anchor" label={t('capture.openings.anchor')} value={t(`capture.openings.anchors.${anchor}`)}
            selected={anchor} disabled={disabled}
            options={RESIZE_ANCHORS.map((value) => ({ value, label: t(`capture.openings.anchors.${value}`) }))}
            onSelect={(value) => { setAnchor(value as ResizeAnchor); setBase(draft); }} />
          <LengthField key={`height-${revision}`} testID="capture-opening-height" label={t('configurator.openingHeight')} value={draft.height}
            onChange={(height) => patch({ height })} />
          <LengthField key={`offset-${draft.wallIndex}-${draft.width}-${revision}`} testID="capture-opening-offset" label={t('configurator.offset')}
            value={draft.offset} onChange={setOffset} />
          {draft.type === 'WINDOW' && <LengthField key={`sill-${kind}-${revision}`} testID="capture-opening-sill" label={t('configurator.sill')}
            value={draft.sillHeight ?? 0} onChange={(sillHeight) => patch({ sillHeight })} />}
          {showsSwing(draft) && <Choice testID="capture-opening-swing" label={t('configurator.swing')} value={t(`configurator.swings.${draft.swing ?? 'NONE'}`)}
            selected={draft.swing ?? 'NONE'}
            options={(['NONE', ...SWINGS] as const).map((swing) => ({ value: swing, label: t(`configurator.swings.${swing}`) }))}
            onSelect={(swing) => patch({ swing: swing as CapturedOpening['swing'] })} />}
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.frameHelp')}</Text>
          {!isAdd && draft.type !== 'DOOR' && <>
            <Button testID="capture-opening-split" variant="secondary" disabled={disabled || (!splitMode && (draft.width < 0.6 || !Number.isFinite(draft.width)))}
              accessibilityState={{ expanded: splitMode }} onPress={() => {
                setSplitMode(!splitMode);
                setSplit({ doorWidth: Math.min(0.9, draft.width - 0.3), doorSide: 'end' });
              }}>{t('capture.openings.split')}</Button>
            {splitMode && <>
              <LengthField testID="capture-split-width" label={t('capture.openings.doorWidth')}
                value={split.doorWidth} onChange={(doorWidth) => setSplit((previous) => ({ ...previous, doorWidth }))} />
              <Choice testID="capture-split-side" label={t('capture.openings.doorSide')} value={t(`capture.openings.${split.doorSide}`)}
                selected={split.doorSide}
                options={(['start', 'end'] as const).map((side) => ({ value: side, label: t(`capture.openings.${side}`) }))}
                onSelect={(side) => setSplit((previous) => ({ ...previous, doorSide: side as OpeningSplit['doorSide'] }))} />
            </>}
          </>}
          {merges.length > 0 && draftChanged && <Text testID="capture-opening-merge-save-first" maxFontSizeMultiplier={MAX_FONT_SCALE}
            style={{ color: colors.ink[700] }}>{t('capture.openings.mergeSaveFirst')}</Text>}
          {merges.map(({ neighbour, result }) => {
            const other = openings[neighbour]!;
            const linked = [openings[index]!, other].find((opening) => !!opening.id && !!connectedIds?.includes(opening.id));
            const reason = !result.ok ? result.reason === 'CONNECTED' ? t('capture.openings.mergeConnected')
              : result.reason === 'CONNECTED_KIND' && linked ? linkedText(linked) : t('capture.openings.mergeInvalid')
              : draftChanged ? t('capture.openings.mergeSaveFirst') : '';
            // The merged opening keeps the linked id; a centre that moves far can break the link (§5.4, R4).
            const mergeMoved = result.ok && !!linked && linkMoved(linked, result.opening) ? t('capture.openings.connectedMoved') : '';
            return <View key={neighbour} style={{ gap: spacing[1] }}>
              <Button testID={`capture-opening-merge-${neighbour}`} variant="secondary" block disabled={disabled || !result.ok || draftChanged}
                accessibilityHint={[reason, mergeMoved].filter(Boolean).join(' ') || undefined} onPress={() => {
                  if (!result.ok || draftChanged || !onMerge?.(index, neighbour)) return;
                  onAnnounce?.(t('capture.openings.merged', { width: formatLength(result.opening.width, i18n.language) }));
                  onClose();
                }}>
                {t('capture.openings.merge', { kind: t(`capture.openings.kinds.${effectiveOpeningKind(other)}`), width: formatLength(other.width, i18n.language) })}
              </Button>
              {!!mergeMoved && <Text testID={`capture-opening-merge-${neighbour}-moved`} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
                maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{mergeMoved}</Text>}
              {!result.ok && <Text testID={`capture-opening-merge-${neighbour}-blocked`} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
                maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{reason}</Text>}
            </View>;
          })}
          {!!errorText && <Text testID="capture-opening-error" accessibilityRole="alert" accessibilityLiveRegion="assertive"
            maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.danger }}>{errorText}</Text>}
          {[...new Set(issues.filter((issue) => !issue.blocking).map((issue) => issue.reason))].map((reason) =>
            <Text key={reason} maxFontSizeMultiplier={MAX_FONT_SCALE}>{t(`capture.openings.reasons.${reason}`)}</Text>)}
          {changesEntrance && <Text testID="capture-opening-entrance-note" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.entranceChanges')}</Text>}
          {isEntrance && <Text testID="capture-opening-hide-entrance-note" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.hideEntranceChanges')}</Text>}
          {!isAdd && !hideConfirm && <Button testID="capture-opening-hide" variant="ghost" disabled={disabled} onPress={() => {
            // A linked opening asks first: hiding it breaks the link (P3-2f §5.4).
            if (connected) { setHideConfirm(true); announce(hideConnectedText); return; }
            if (onRemove(index)) onClose();
          }}>{t('capture.openings.hide')}</Button>}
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
      </View>
    </KeyboardAvoidingView>
  </Modal>;
}
