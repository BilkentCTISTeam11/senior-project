import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Choice, LengthField } from '../rooms/OpeningEditors';
import { capturedWalls, formatLength, SWINGS, validateCapturedOpenings, type CapturedOpeningIssue } from '../rooms/configurator';
import { colors, spacing } from '../theme';
import { Button, Card } from '../ui';
import { announceError } from '../ui/announceError';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { applyOpeningCorrection, removeOpening } from './store';
import { editedOpening, splitCapturedOpening, type CapturedOpening, type OpeningPatch, type OpeningSplit } from './openingEdits';
import type { CaptureMeta, CaptureRoomInput } from './types';

interface Props {
  input: CaptureRoomInput;
  meta: CaptureMeta | null;
  edited: boolean[];
  disabled: boolean;
  selected: number | null;
  onSelect: (index: number | null) => void;
  issues: CapturedOpeningIssue[];
}

export function OpeningCorrections({ input, meta, edited, disabled, selected, onSelect, issues }: Props) {
  const { t, i18n } = useTranslation();
  return <Card testID="capture-openings" style={{ gap: spacing[3] }}>
    <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.title')}</Text>
    {!input.openings.length && <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.empty')}</Text>}
    {input.openings.map((opening, index) => {
      const label = t('capture.openings.row', {
        type: t(`configurator.${opening.type}`), wall: opening.wallIndex + 1, width: formatLength(opening.width, i18n.language),
      });
      const badges = [edited[index] ? t('capture.openings.edited') : '',
        meta?.openings[index]?.confidence === 'low' ? t('capture.openings.lowConfidence') : ''].filter(Boolean);
      return <View key={index} style={{ gap: spacing[1] }}>
        <Button testID={`capture-opening-${index}`} block variant="secondary" disabled={disabled}
          accessibilityLabel={[label, ...badges].join(' · ')} onPress={() => onSelect(index)}>{label}</Button>
        {badges.map((badge) => <Text key={badge} maxFontSizeMultiplier={MAX_FONT_SCALE}>{badge}</Text>)}
        {issues.filter((issue) => issue.index === index).map((issue) =>
          <Text key={issue.reason} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: issue.blocking ? colors.danger : colors.ink[700] }}>
            {t(`capture.openings.reasons.${issue.reason}`)}
          </Text>)}
      </View>;
    })}
    {selected !== null && input.openings[selected] && <OpeningEditor key={selected} input={input} index={selected}
      original={input.openings[selected]!} disabled={disabled} onClose={() => onSelect(null)} />}
  </Card>;
}

function OpeningEditor({ input, index, original, disabled, onClose }: {
  input: CaptureRoomInput; index: number; original: CapturedOpening; disabled: boolean; onClose: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<CapturedOpening>(() => ({ ...original }));
  const [splitMode, setSplitMode] = useState(false);
  const [split, setSplit] = useState<OpeningSplit>({ doorWidth: Math.min(0.9, original.width - 0.3), doorSide: 'end' });
  const walls = capturedWalls(input.floorPolygon);
  const parts = splitMode ? splitCapturedOpening(input, draft, split) : [draft];
  const candidate = input.openings.flatMap((opening, i) => i === index ? parts ?? [draft] : [opening]);
  const issues = validateCapturedOpenings(input.floorPolygon, candidate, input.ceilingHeight)
    .filter((issue) => issue.index === index || (splitMode && issue.index === index + 1));
  const errors = [...new Set(issues.filter((issue) => issue.blocking).map((issue) => t(`capture.openings.reasons.${issue.reason}`)))];
  if (!parts) errors.push(t('capture.openings.splitInvalid'));
  const errorText = errors.join(' ');
  useEffect(() => { if (errorText) announceError(errorText); }, [errorText]);
  const firstDoor = input.openings.findIndex((opening) => opening.type === 'DOOR');
  const isEntrance = original.type === 'DOOR' && firstDoor === index;
  const createsEntrance = firstDoor >= 0 && index < firstDoor && (draft.type === 'DOOR' || splitMode);
  const patch = (value: OpeningPatch) => {
    setDraft((previous) => editedOpening(input.floorPolygon, previous, value));
    if (value.type === 'DOOR') setSplitMode(false);
  };
  return <Modal visible transparent animationType="slide" onRequestClose={onClose}>
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: colors.scrim }}>
      <View testID="capture-opening-modal" accessibilityViewIsModal
        style={{ maxHeight: '90%', backgroundColor: colors.white, padding: spacing[4], paddingBottom: spacing[8] }}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: spacing[3] }}>
          <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.editTitle')}</Text>
          <Choice testID="capture-opening-type" label={t('capture.openings.type')} value={t(`configurator.${draft.type}`)}
            options={(['DOOR', 'WINDOW', 'OPENING'] as const).map((type) => ({ value: type, label: t(`configurator.${type}`) }))}
            onSelect={(type) => patch({ type: type as CapturedOpening['type'] })} />
          <Choice testID="capture-opening-wall" label={t('configurator.wall')} value={t('configurator.wallNumber', { number: draft.wallIndex + 1 })}
            options={walls.map((wall) => ({ value: String(wall.index), label: t('configurator.wallNumber', { number: wall.index + 1 }) }))}
            onSelect={(wall) => patch({ wallIndex: Number(wall) })} />
          <LengthField testID="capture-opening-width" label={t('configurator.openingWidth')} value={draft.width} onChange={(width) => patch({ width })} />
          <LengthField testID="capture-opening-height" label={t('configurator.openingHeight')} value={draft.height} onChange={(height) => patch({ height })} />
          <LengthField key={`offset-${draft.wallIndex}-${draft.width}`} testID="capture-opening-offset" label={t('configurator.offset')}
            value={draft.offset} onChange={(offset) => patch({ offset })} />
          {draft.type === 'WINDOW' && <LengthField testID="capture-opening-sill" label={t('configurator.sill')}
            value={draft.sillHeight ?? 0} onChange={(sillHeight) => patch({ sillHeight })} />}
          {draft.type === 'DOOR' && <>
            <Choice testID="capture-opening-swing" label={t('configurator.swing')} value={t(`configurator.swings.${draft.swing ?? 'NONE'}`)}
              options={(['NONE', ...SWINGS] as const).map((swing) => ({ value: swing, label: t(`configurator.swings.${swing}`) }))}
              onSelect={(swing) => patch({ swing: swing as CapturedOpening['swing'] })} />
          </>}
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
            if (removeOpening(index)) onClose();
          }}>{t('capture.openings.hide')}</Button>
          <Button testID="capture-opening-done" block disabled={disabled || !!errorText} onPress={() => {
            if (applyOpeningCorrection(index, draft, splitMode ? split : undefined)) onClose();
          }}>{t('capture.native.done')}</Button>
          <Button testID="capture-opening-cancel" block variant="secondary" onPress={onClose}>{t('common.cancel')}</Button>
        </ScrollView>
      </View>
    </KeyboardAvoidingView>
  </Modal>;
}
