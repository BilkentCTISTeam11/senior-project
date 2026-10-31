import { effectiveOpeningKind, type OpeningCaptureConfidence, type OpeningKind, type Vec2 } from '@keyif/scene-schema';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Choice, LengthField } from '../rooms/OpeningEditors';
import { capturedWalls, formatLength, SWINGS, validateCapturedOpenings, type CapturedOpeningIssue } from '../rooms/configurator';
import { colors, spacing } from '../theme';
import { Button, Card } from '../ui';
import { announceError } from '../ui/announceError';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import {
  editedOpening, OPENING_KINDS, openingWithKind, showsSwing, splitCapturedOpening,
  type CapturedOpening, type FoldingPosition, type OpeningPatch, type OpeningSplit,
} from './openingEdits';
import { isChecked, openingReviewReasons, openingsToCheck, type OpeningReviewReason } from './openingReview';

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
  /** Ids of openings linked to other rooms (home review, 2f4). */
  connectedIds?: readonly string[];
  disabled: boolean;
  /** Replace opening `index` by one part (edit) or two (split); false keeps the editor open. */
  onApply: (index: number, parts: CapturedOpening[]) => boolean;
  onRemove: (index: number) => boolean;
  /** 2f3. */
  onMerge?: (a: number, b: number) => boolean;
  /** 2f3. */
  onAdd?: (opening: CapturedOpening) => boolean;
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

export function OpeningList({ openings, confidences, disabled, edited = [], issues, onSelect }: Pick<OpeningReviewProps, 'openings' | 'confidences' | 'disabled'> & {
  edited?: readonly boolean[];
  /** `validateCapturedOpenings` issues of the whole list, shown under their rows. */
  issues: readonly CapturedOpeningIssue[];
  onSelect: (index: number) => void;
}) {
  const { t, i18n } = useTranslation();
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
          <Button testID={`capture-opening-check-${index}`} block variant="secondary" disabled={disabled}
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
        <Button testID={`capture-opening-${index}`} block variant="secondary" disabled={disabled}
          accessibilityLabel={spoken.join(' · ')} onPress={() => onSelect(index)}>{label}</Button>
        {badges.map((badge) => <Text key={badge} maxFontSizeMultiplier={MAX_FONT_SCALE}>{badge}</Text>)}
        {issues.filter((issue) => issue.index === index).map((issue) =>
          <Text key={issue.reason} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: issue.blocking ? colors.danger : colors.ink[700] }}>
            {t(`capture.openings.reasons.${issue.reason}`)}
          </Text>)}
      </View>;
    })}
  </Card>;
}

export function OpeningEditor({ polygon, ceilingHeight, openings, index, disabled, onApply, onRemove, onClose }:
  Pick<OpeningReviewProps, 'polygon' | 'ceilingHeight' | 'openings' | 'disabled' | 'onApply' | 'onRemove'> & { index: number; onClose: () => void }) {
  const { t } = useTranslation();
  const original = openings[index]!;
  // "Bitti" always writes the shown kind, so confirming an opening counts as checking it (P3-2f §4).
  // A hidden swing is NONE from the start (sliding door, folding glazing).
  const [draft, setDraft] = useState<ReviewOpening>(() => {
    const opening = { ...original, kind: effectiveOpeningKind(original) };
    return showsSwing(opening) ? opening : { ...opening, swing: 'NONE' };
  });
  const [splitMode, setSplitMode] = useState(false);
  const [split, setSplit] = useState<OpeningSplit>({ doorWidth: Math.min(0.9, original.width - 0.3), doorSide: 'end' });
  const walls = capturedWalls(polygon);
  const kind = effectiveOpeningKind(draft);
  const parts = splitMode ? splitCapturedOpening({ floorPolygon: polygon, ceilingHeight }, draft, split) : [draft];
  const candidate = openings.flatMap((opening, i) => i === index ? parts ?? [draft] : [opening]);
  const issues = validateCapturedOpenings(polygon, candidate, ceilingHeight)
    .filter((issue) => issue.index === index || (splitMode && issue.index === index + 1));
  const errors = [...new Set(issues.filter((issue) => issue.blocking).map((issue) => t(`capture.openings.reasons.${issue.reason}`)))];
  if (!parts) errors.push(t('capture.openings.splitInvalid'));
  const errorText = errors.join(' ');
  useEffect(() => { if (errorText) announceError(errorText); }, [errorText]);
  const firstDoor = openings.findIndex((opening) => opening.type === 'DOOR');
  const isEntrance = original.type === 'DOOR' && firstDoor === index;
  const createsEntrance = firstDoor >= 0 && index < firstDoor && (draft.type === 'DOOR' || splitMode);
  const patch = (value: OpeningPatch) => setDraft((previous) => editedOpening(polygon, previous, value));
  const setKind = (next: OpeningKind, position?: FoldingPosition) => {
    // Re-selecting the kind in effect changes nothing (no sill or swing reset).
    if (next === kind && position === undefined) return;
    const opening = openingWithKind(polygon, draft, next, position);
    setDraft(opening);
    if (opening.type === 'DOOR') setSplitMode(false);
  };
  const kindLabel = t(`capture.openings.kinds.${kind}`);
  const position: FoldingPosition = draft.type === 'WINDOW' ? 'parapet' : 'floor';
  return <Modal visible transparent animationType="slide" onRequestClose={onClose}>
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: colors.scrim }}>
      <View testID="capture-opening-modal" accessibilityViewIsModal
        style={{ maxHeight: '90%', backgroundColor: colors.white, padding: spacing[4], paddingBottom: spacing[8] }}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: spacing[3] }}>
          <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.editTitle')}</Text>
          <Choice testID="capture-opening-kind" label={t('capture.openings.type')} value={kindLabel} selected={kind} disabled={disabled}
            options={OPENING_KINDS.map((value) => ({ value, label: t(`capture.openings.kinds.${value}`) }))}
            onSelect={(value) => setKind(value as OpeningKind)} />
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.openings.kindHelp')}</Text>
          {kind === 'FOLDING_GLAZING' && <Choice testID="capture-opening-folding-position" label={t('capture.openings.foldingPosition')}
            value={t(`capture.openings.folding.${position}`)} selected={position} disabled={disabled}
            options={(['floor', 'parapet'] as const).map((value) => ({ value, label: t(`capture.openings.folding.${value}`) }))}
            onSelect={(value) => setKind('FOLDING_GLAZING', value as FoldingPosition)} />}
          <Choice testID="capture-opening-wall" label={t('configurator.wall')} value={t('configurator.wallNumber', { number: draft.wallIndex + 1 })}
            selected={String(draft.wallIndex)}
            options={walls.map((wall) => ({ value: String(wall.index), label: t('configurator.wallNumber', { number: wall.index + 1 }) }))}
            onSelect={(wall) => patch({ wallIndex: Number(wall) })} />
          <LengthField testID="capture-opening-width" label={t('configurator.openingWidth')} value={draft.width} onChange={(width) => patch({ width })} />
          <LengthField testID="capture-opening-height" label={t('configurator.openingHeight')} value={draft.height} onChange={(height) => patch({ height })} />
          <LengthField key={`offset-${draft.wallIndex}-${draft.width}`} testID="capture-opening-offset" label={t('configurator.offset')}
            value={draft.offset} onChange={(offset) => patch({ offset })} />
          {draft.type === 'WINDOW' && <LengthField key={`sill-${kind}`} testID="capture-opening-sill" label={t('configurator.sill')}
            value={draft.sillHeight ?? 0} onChange={(sillHeight) => patch({ sillHeight })} />}
          {showsSwing(draft) && <Choice testID="capture-opening-swing" label={t('configurator.swing')} value={t(`configurator.swings.${draft.swing ?? 'NONE'}`)}
            selected={draft.swing ?? 'NONE'}
            options={(['NONE', ...SWINGS] as const).map((swing) => ({ value: swing, label: t(`configurator.swings.${swing}`) }))}
            onSelect={(swing) => patch({ swing: swing as CapturedOpening['swing'] })} />}
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.frameHelp')}</Text>
          {draft.type !== 'DOOR' && <>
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
          {!!errorText && <Text testID="capture-opening-error" accessibilityRole="alert" accessibilityLiveRegion="assertive"
            maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.danger }}>{errorText}</Text>}
          {[...new Set(issues.filter((issue) => !issue.blocking).map((issue) => issue.reason))].map((reason) =>
            <Text key={reason} maxFontSizeMultiplier={MAX_FONT_SCALE}>{t(`capture.openings.reasons.${reason}`)}</Text>)}
          {((isEntrance && draft.type !== 'DOOR') || createsEntrance) && <Text testID="capture-opening-entrance-note" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.entranceChanges')}</Text>}
          {isEntrance && <Text testID="capture-opening-hide-entrance-note" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.hideEntranceChanges')}</Text>}
          <Button testID="capture-opening-hide" variant="ghost" disabled={disabled} onPress={() => {
            if (onRemove(index)) onClose();
          }}>{t('capture.openings.hide')}</Button>
          <Button testID="capture-opening-done" block disabled={disabled || !!errorText} onPress={() => {
            if (parts && onApply(index, parts)) onClose();
          }}>{t('capture.native.done')}</Button>
          <Button testID="capture-opening-cancel" block variant="secondary" onPress={onClose}>{t('common.cancel')}</Button>
        </ScrollView>
      </View>
    </KeyboardAvoidingView>
  </Modal>;
}
