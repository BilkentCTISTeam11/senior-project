import type { RoomDocument, RoomStructure, StructureOpening, Vec2 } from '@keyif/scene-schema';
import { useState } from 'react';
import { Modal, ScrollView, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useTranslation } from 'react-i18next';
import { FloorPlanCanvas } from '../rooms/FloorPlanCanvas';
import { formatLength } from '../rooms/configurator';
import { colors, spacing } from '../theme';
import { AppBar, Button } from '../ui';
import { useAnnouncement } from '../ui/announce';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { newSessionId } from './homeCapture';
import {
  newInteriorWall, newInteriorWallReasons, nudgedEnds, snapDirection, snapInteriorPoint, withMarkedLength, type MarkedEnd, type NewWallReason,
} from './interiorWallEdits';
import type { ReviewOpening } from './OpeningList';

const STEP = 0.05;
const round1mm = (value: number) => Math.round(value * 1000) / 1000;
const markedLength = (ends: readonly MarkedEnd[]) => ends.length === 2
  ? Math.hypot(ends[1]!.point[0] - ends[0]!.point[0], ends[1]!.point[1] - ends[0]!.point[1]) : 0;

/**
 * P3-2g-f part B (f3, §5 with §12 items 2–4): "İç duvar ekle". The enlarged, zoomable plan takes two taps, one per end;
 * a third tap replaces the nearer end. Each end snaps to a wall line, then a corner, and the direction to 90° against
 * the longest room wall. Two ±5 cm steppers set the length (from the start end) and shift the wall across its
 * direction. Apply stays disabled, with the reasons shown here, while a check fails; it appends the wall to the
 * sheet's draft (`onApply`), and Save sends it.
 */
export function InteriorWallAdder({ document, polygon, ceilingHeight, openings, structures, structureOpenings, structureLabels, objects, disabled, onApply, onClose }: {
  /** The sheet's plan document (outer openings of the draft). */
  document: RoomDocument;
  polygon: Vec2[];
  ceilingHeight: number;
  openings: readonly ReviewOpening[];
  /** The draft structures and their openings (the new wall is checked against them). */
  structures: readonly RoomStructure[];
  structureOpenings: readonly StructureOpening[];
  structureLabels?: Readonly<Record<string, string>>;
  objects?: RoomDocument['capturedObjects'];
  disabled: boolean;
  /** Appends the wall to the draft; false keeps the sheet open. */
  onApply: (structure: RoomStructure) => boolean;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [ends, setEnds] = useState<MarkedEnd[]>([]);
  const [nudge, setNudge] = useState(0);
  // A fresh id per sheet (stored verbatim by the API, §12 A1).
  const [id] = useState(() => newSessionId());
  const onFreePoint = (raw: Vec2, metresPerPoint: number) => {
    if (disabled) return;
    const snapped = snapInteriorPoint(polygon, structures, raw, metresPerPoint);
    setNudge(0);
    setEnds((current) => {
      if (current.length === 0) return [snapped];
      if (current.length === 1) return [current[0]!, snapDirection(polygon, current[0]!.point, snapped)];
      const [a, b] = current as [MarkedEnd, MarkedEnd];
      const nearerStart = Math.hypot(raw[0] - a.point[0], raw[1] - a.point[1]) <= Math.hypot(raw[0] - b.point[0], raw[1] - b.point[1]);
      return nearerStart ? [snapDirection(polygon, b.point, snapped), b] : [a, snapDirection(polygon, a.point, snapped)];
    });
  };
  const wall = ends.length === 2 ? newInteriorWall(polygon, ends[0]!.point, ends[1]!.point, id) : null;
  const reasons: NewWallReason[] = wall
    ? newInteriorWallReasons({ floorPolygon: polygon, ceilingHeight }, openings, structures, structureOpenings, wall)
    : ends.length === 2 ? ['LENGTH'] : [];
  const length = markedLength(ends);
  const metres = (value: number) => formatLength(value, i18n.language);
  const status = ends.length === 1 ? t('capture.openings.addWall.startMarked')
    : wall ? t('capture.openings.addWall.summary', { length: metres(wall.width) }) : '';
  useAnnouncement(status || null);
  const setLength = (next: number) => {
    if (ends.length !== 2 || !(next > STEP / 2)) return;
    setEnds([ends[0]!, { point: withMarkedLength(ends[0]!.point, ends[1]!.point, round1mm(next)), snap: null }]);
  };
  // An end on a wall line stays on it (re-projected along the wall's direction).
  const shift = (sign: -1 | 1) => {
    if (ends.length !== 2) return;
    setEnds((current) => current.length === 2 ? nudgedEnds(polygon, structures, current as [MarkedEnd, MarkedEnd], sign * STEP) : current);
    setNudge((value) => round1mm(value + sign * STEP));
  };
  const apply = () => {
    if (disabled || !wall || reasons.length) return;
    if (onApply(wall)) onClose();
  };
  const placed = ends.length === 2;
  return <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
    <GestureHandlerRootView style={{ flex: 1 }}>
      <View testID="interior-wall-add-sheet" accessibilityViewIsModal style={{ flex: 1, backgroundColor: colors.ink[50] }}>
        <AppBar title={t('capture.openings.addWall.title')} back onBack={onClose} />
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: spacing.gutter, gap: spacing[3] }}>
          {/* The plan is decorative for VoiceOver (P3-2f §6); the steppers below are its accessible part. */}
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
            <FloorPlanCanvas document={document} objects={objects} wallNumbers zoomable
              structures={wall ? [...structures, wall] : [...structures]} structureOpenings={[...structureOpenings]} structureLabels={structureLabels}
              highlightStructureId={wall?.id} freeMarks={ends.map((end) => end.point)} onFreePoint={onFreePoint} />
          </View>
          <Text testID="interior-wall-add-help" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: '600' }}>{t('capture.openings.addWall.help')}</Text>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.openings.addWall.helpMore')}</Text>
          {!!status && <Text testID="interior-wall-add-status" accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE}>{status}</Text>}
          <Text testID="interior-wall-add-length" maxFontSizeMultiplier={MAX_FONT_SCALE}>
            {t('capture.openings.addWall.length', { value: wall ? metres(wall.width) : '–' })}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
            <Button testID="interior-wall-add-length-minus" size="sm" variant="secondary" disabled={disabled || !placed || length - STEP < STEP}
              accessibilityLabel={t('capture.openings.addWall.lengthMinus')} onPress={() => setLength(length - STEP)}>{t('capture.openings.stepMinus')}</Button>
            <Button testID="interior-wall-add-length-plus" size="sm" variant="secondary" disabled={disabled || !placed}
              accessibilityLabel={t('capture.openings.addWall.lengthPlus')} onPress={() => setLength(length + STEP)}>{t('capture.openings.stepPlus')}</Button>
          </View>
          <Text testID="interior-wall-add-nudge" maxFontSizeMultiplier={MAX_FONT_SCALE}>
            {t('capture.openings.addWall.nudge', { value: Math.round(nudge * 100) })}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
            <Button testID="interior-wall-add-nudge-minus" size="sm" variant="secondary" disabled={disabled || !placed}
              accessibilityLabel={t('capture.openings.addWall.nudgeMinus')} onPress={() => shift(-1)}>{t('capture.openings.stepMinus')}</Button>
            <Button testID="interior-wall-add-nudge-plus" size="sm" variant="secondary" disabled={disabled || !placed}
              accessibilityLabel={t('capture.openings.addWall.nudgePlus')} onPress={() => shift(1)}>{t('capture.openings.stepPlus')}</Button>
          </View>
          {reasons.map((reason) => <Text key={reason} testID={`interior-wall-add-reason-${reason}`} maxFontSizeMultiplier={MAX_FONT_SCALE}
            style={{ color: colors.danger }}>{t(`capture.openings.addWall.reasons.${reason}`)}</Text>)}
          <Button testID="interior-wall-add-apply" block disabled={disabled || !wall || reasons.length > 0} onPress={apply}>{t('capture.openings.addWall.apply')}</Button>
          <Button testID="interior-wall-add-cancel" block variant="secondary" onPress={onClose}>{t('common.cancel')}</Button>
        </ScrollView>
      </View>
    </GestureHandlerRootView>
  </Modal>;
}
