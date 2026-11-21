import { useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Button, Card } from '../ui';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { colors, spacing } from '../theme';
import type { FloorCandidate } from './floorCandidates';
import type { FloorStepState } from './floorStep';
import { LevelChangeCard } from './LevelChangeCard';
import type { deriveLevel } from './levels';
import { confirmFloorStep, removeFloorStep, undoFloorStep, updateFloorStep, useCaptureStore } from './store';
import { floorStepUndoable } from './floorStep';
import type { CaptureMeta, CaptureRoomInput } from './types';

const cmOf = (metres: number) => Math.round(metres * 100);

/**
 * LV-3 part 2 §5: one plain card for the measured floor step. Nothing is added without a tap; the plan above shows the
 * raised side. No technical words: confidence only ever appears as "Emin değiliz, kontrol edin" on a LOW reading.
 */
export function FloorStepCard({ input, meta, derived, step, disabled, hasHint }: {
  input: CaptureRoomInput; meta: CaptureMeta; derived: ReturnType<typeof deriveLevel>; step: FloorStepState | null; disabled: boolean; hasHint: boolean;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const undoable = useCaptureStore((state) => floorStepUndoable(state));
  const floor = meta.floor!;
  const proposal = floor.proposal;
  const others = floor.candidates.filter((candidate) => candidate !== proposal && !candidate.proposed);
  const measured = (candidate: FloorCandidate) => <Text key={candidate.regionIndex} testID={`capture-floor-measured-${candidate.regionIndex}`}
    maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.floorStep.measured', { cm: cmOf(candidate.elevation) })}</Text>;
  const rampLine = floor.ramps > 0 && <Text testID="capture-floor-ramp" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.floorStep.ramp')}</Text>;

  // Nothing drawable (or the person removed it): measured heights only; today's box card keeps its own place when it has a candidate.
  if (!proposal) {
    return <>
      <Card testID="capture-floor-step" style={{ gap: spacing[3] }}>
        <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.floorStep.measuredTitle')}</Text>
        {floor.candidates.map(measured)}
        {rampLine}
      </Card>
      {(derived.level || hasHint) && <LevelChangeCard input={input} derived={derived} disabled={disabled} hasHint={hasHint} />}
    </>;
  }

  const cm = cmOf(step?.status === 'added' && step.elevation !== undefined ? step.elevation : derived.area?.elevation ?? proposal.elevation);
  const title = t('capture.floorStep.title', { cm });
  const added = step?.status === 'added';
  const removed = step?.status === 'removed';
  const split = proposal.shape === 'split' || proposal.shape === 'polygon';
  const stepHeight = (delta: number) => updateFloorStep({ elevation: Math.max(0.02, Math.min(1, Math.round((cm / 100 + delta) * 100) / 100)) });
  return <Card testID="capture-floor-step" style={{ gap: spacing[3] }}>
    <Text testID="capture-floor-title" accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{title}</Text>
    {!removed && <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.floorStep.planNote')}</Text>}
    {proposal.confidence === 'LOW' && !removed && <Text testID="capture-floor-low" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.floorStep.low')}</Text>}
    {proposal.edgeUnobserved && !removed && <Text testID="capture-floor-coverage" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.floorStep.coverage')}</Text>}
    {rampLine}
    {removed && <Text testID="capture-floor-removed" accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.floorStep.removed')}</Text>}
    {added && <Text testID="capture-floor-added" accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.floorStep.added')}</Text>}
    {added && derived.reason && <Text testID="capture-level-reason" accessibilityRole="alert" accessibilityLiveRegion="polite"
      maxFontSizeMultiplier={MAX_FONT_SCALE}>{t(`capture.level.reasons.${derived.reason}`)}</Text>}
    {!removed && !added && <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
      <Button testID="capture-floor-yes" disabled={disabled} accessibilityLabel={t('capture.floorStep.yesLabel', { cm })}
        onPress={() => { confirmFloorStep(); }}>{t('capture.floorStep.yes')}</Button>
      <Button testID="capture-floor-fix" variant="secondary" disabled={disabled} accessibilityLabel={t('capture.floorStep.fixLabel')}
        onPress={() => { if (confirmFloorStep()) setEditing(true); }}>{t('capture.floorStep.fix')}</Button>
      <Button testID="capture-floor-remove" variant="dangerOutline" disabled={disabled} accessibilityLabel={t('capture.floorStep.removeLabel')}
        onPress={() => { removeFloorStep(); }}>{t('capture.floorStep.remove')}</Button>
    </View>}
    {added && !editing && <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
      {undoable ? <Button testID="capture-floor-undo" variant="secondary" disabled={disabled} accessibilityLabel={t('capture.floorStep.undoLabel')}
        onPress={() => { undoFloorStep(); }}>{t('capture.floorStep.undo')}</Button>
        : <Text testID="capture-floor-no-undo" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.floorStep.noUndo')}</Text>}
      <Button testID="capture-floor-fix" variant="secondary" disabled={disabled} accessibilityLabel={t('capture.floorStep.fixLabel')}
        onPress={() => setEditing(true)}>{t('capture.floorStep.fix')}</Button>
    </View>}
    {added && editing && <View style={{ gap: spacing[3] }}>
      {split ? <>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.floorStep.height', { cm })}</Text>
        <View style={{ flexDirection: 'row', gap: spacing[2] }}>
          {[-1, 1].map((direction) => <Button key={direction} testID={`capture-floor-height-${direction < 0 ? 'minus' : 'plus'}`} variant="secondary" disabled={disabled}
            accessibilityLabel={t(direction < 0 ? 'capture.floorStep.lower' : 'capture.floorStep.higher')}
            onPress={() => stepHeight(direction * 0.01)}>{direction < 0 ? '−' : '+'}</Button>)}
        </View>
        {proposal.shape === 'polygon' && <Text testID="capture-floor-polygon-note" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.floorStep.polygonNote')}</Text>}
        <Button testID="capture-floor-flip" variant="secondary" disabled={disabled} accessibilityLabel={t('capture.floorStep.flip')}
          onPress={() => updateFloorStep({ flipped: !step?.flipped })}>{t('capture.floorStep.flip')}</Button>
      </> : <LevelChangeCard embedded input={input} derived={derived} disabled={disabled} hasHint={false} />}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
        <Button testID="capture-floor-done" disabled={disabled} onPress={() => setEditing(false)}>{t('capture.floorStep.done')}</Button>
        <Button testID="capture-floor-remove" variant="dangerOutline" disabled={disabled} accessibilityLabel={t('capture.floorStep.removeLabel')}
          onPress={() => { setEditing(false); removeFloorStep(); }}>{t('capture.floorStep.remove')}</Button>
      </View>
    </View>}
    {others.length > 0 && others.map(measured)}
  </Card>;
}
