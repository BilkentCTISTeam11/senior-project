import type { RoomDocument, RoomStructure, StructureOpening, Vec2 } from '@keyif/scene-schema';
import { useState } from 'react';
import { Modal, ScrollView, Switch, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useTranslation } from 'react-i18next';
import { STRUCTURE_DROP_CAPABILITY, useServerCapability } from '../api/serverCapabilities';
import { FloorPlanCanvas } from '../rooms/FloorPlanCanvas';
import { formatLength } from '../rooms/configurator';
import { usePlanScrollLock } from '../rooms/planScrollLock';
import { usePinnedPlan } from '../rooms/pinnedPlan';
import { colors, spacing } from '../theme';
import { AppBar, Button, Chip } from '../ui';
import { useAnnouncement } from '../ui/announce';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { newSessionId } from './homeCapture';
import {
  DEFAULT_DROP_CM, DROP_STEP_CM, maxDropCm, MIN_DROP_CM, NEW_WALL_THICKNESS, newInteriorWall, newInteriorWallReasons, nudgedEnds, snapDirection, snapInteriorPoint,
  withMarkedLength, type MarkedEnd, type NewWallReason, type StructureCheckRoom,
} from './interiorWallEdits';
import type { ReviewOpening } from './OpeningList';

const STEP = 0.05;
/** P3-2g-g D5: the thickness stepper, whole centimetres. */
const MIN_THICKNESS_CM = 5;
const MAX_THICKNESS_CM = 50;
/** P3-2g-g R11: a tap within this many screen points of an end mark selects that end (the 22 pt hit area, not drawn). */
const END_HIT = 22;
const round1mm = (value: number) => Math.round(value * 1000) / 1000;
const markedLength = (ends: readonly MarkedEnd[]) => ends.length === 2
  ? Math.hypot(ends[1]!.point[0] - ends[0]!.point[0], ends[1]!.point[1] - ends[0]!.point[1]) : 0;
/** The nearest end within `radius` metres of `point`, else null. */
const endAt = (ends: readonly MarkedEnd[], point: Vec2, radius: number): 0 | 1 | null => {
  let hit: 0 | 1 | null = null, best = radius;
  for (const i of [0, 1] as const) {
    const end = ends[i];
    const distance = end ? Math.hypot(point[0] - end.point[0], point[1] - end.point[1]) : Infinity;
    if (distance <= best) { hit = i; best = distance; }
  }
  return hit;
};

/**
 * P3-2g-f part B (f3, §5 with §12 items 2–4): "İç duvar ekle". The enlarged, zoomable plan takes two taps, one per end.
 * Each end snaps to a wall line, then a corner, and the direction to 90° against the longest room wall. Apply stays
 * disabled, with the reasons shown here, while a check fails; it appends the wall to the sheet's draft (`onApply`), and
 * Save sends it.
 *
 * P3-2g-g part D (with R10, R11): the ends are small numbered dots, filled when snapped, and a line names each end's snap;
 * the length is drawn beside the wall. A tap within 22 pt of an end selects it as the active end without moving it; any
 * other tap moves the active end (end 2 by default; "Uzat" shows and sets it). The ±5 cm length stepper moves only the
 * active end, the side shift moves both, and a ±1 cm stepper sets the thickness (5–50 cm). Two fingers on the plan stop
 * the sheet's scroll, so the pinch stays on the plan (`usePlanScrollLock`).
 */
export function InteriorWallAdder({ document, polygon, ceilingHeight, raisedAreas, ceilingAreas, ceilingFrame, openings, structures, structureOpenings, structureLabels, objects, disabled, onApply, onClose }: {
  /** The sheet's plan document (outer openings of the draft). */
  document: RoomDocument;
  polygon: Vec2[];
  ceilingHeight: number;
  /** P3-2g-i: the loaded room's raised floor, dropped ceiling and frame (headroom under a hanging wall); none when absent. */
  raisedAreas?: RoomDocument['raisedAreas'];
  ceilingAreas?: RoomDocument['ceilingAreas'];
  ceilingFrame?: RoomDocument['ceilingFrame'];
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
  /** R11: the end a plan tap and the length stepper move (0 = end 1, 1 = end 2). */
  const [active, setActive] = useState<0 | 1>(1);
  const [nudge, setNudge] = useState(0);
  const [thicknessCm, setThicknessCm] = useState(Math.round(NEW_WALL_THICKNESS * 100));
  // P3-2g-i: "Tavandan sarkan" is offered only when the server carries `drop` (GET /health `structure-drop@1`).
  const dropSupported = useServerCapability(STRUCTURE_DROP_CAPABILITY);
  const [hangsOn, setHangsOn] = useState(false);
  const [dropChoiceCm, setDropChoiceCm] = useState(DEFAULT_DROP_CM);
  const hangs = hangsOn && dropSupported;
  const planScroll = usePlanScrollLock();
  const { pinned, showPanel, maxWidth: planMaxWidth } = usePinnedPlan();
  // A fresh id per sheet. Only a draft key: the server mints the stored id of a new structure (since the 2026-11-10 merge of main),
  // and the sheet replaces its state from the Save response.
  const [id] = useState(() => newSessionId());
  const onFreePoint = (raw: Vec2, metresPerPoint: number) => {
    if (disabled) return;
    if (ends.length === 2) {
      const hit = endAt(ends, raw, END_HIT * metresPerPoint);
      if (hit !== null) { setActive(hit); return; }
    }
    const snapped = snapInteriorPoint(polygon, structures, raw, metresPerPoint);
    setNudge(0);
    if (ends.length === 0) { setEnds([snapped]); return; }
    if (ends.length === 1) { setEnds([ends[0]!, snapDirection(polygon, ends[0]!.point, snapped)]); setActive(1); return; }
    const fixed = ends[1 - active]!;
    const moved = snapDirection(polygon, fixed.point, snapped);
    setEnds(active === 0 ? [moved, fixed] : [fixed, moved]);
  };
  const thickness = thicknessCm / 100;
  const checkRoom: StructureCheckRoom = { floorPolygon: polygon, ceilingHeight, raisedAreas, ceilingAreas, ceilingFrame };
  const flat = ends.length === 2 ? newInteriorWall(polygon, ends[0]!.point, ends[1]!.point, id, thickness) : null;
  // R1: the drop is clamped live, so `h − drop − the highest raised floor under the wall` stays at 1.80 m or more.
  const maxDrop = maxDropCm(checkRoom, flat);
  const dropCm = Math.max(MIN_DROP_CM, Math.min(dropChoiceCm, maxDrop));
  const wall = flat && hangs ? newInteriorWall(polygon, ends[0]!.point, ends[1]!.point, id, thickness, dropCm) : flat;
  const reasons: NewWallReason[] = wall
    ? newInteriorWallReasons(checkRoom, openings, structures, structureOpenings, wall)
    : ends.length === 2 ? ['LENGTH'] : [];
  const length = markedLength(ends);
  const metres = (value: number) => formatLength(value, i18n.language);
  const status = ends.length === 1 ? t('capture.openings.addWall.startMarked')
    : wall ? t('capture.openings.addWall.summary', { length: metres(wall.width) }) : '';
  useAnnouncement(status || null);
  // D2: one line naming each end's snap.
  const snaps = ends.map((end, i) => t('capture.openings.addWall.endSnap', { n: i + 1, state: t(`capture.openings.addWall.snap.${end.snap ?? 'free'}`) }))
    .join(' · ');
  // R11: only the active end moves; the stepped end is free (its snap is cleared).
  const setLength = (next: number) => {
    if (ends.length !== 2 || !(next > STEP / 2)) return;
    const fixed = ends[1 - active]!;
    const moved: MarkedEnd = { point: withMarkedLength(fixed.point, ends[active]!.point, round1mm(next)), snap: null };
    setEnds(active === 0 ? [moved, fixed] : [fixed, moved]);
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
  // The plan is decorative for VoiceOver (P3-2f §6); the steppers below are its accessible part.
  const planView = <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
          <FloorPlanCanvas document={document} objects={objects} wallNumbers zoomable onMultiTouch={pinned ? undefined : planScroll.onMultiTouch}
            structures={wall ? [...structures, wall] : [...structures]} structureOpenings={[...structureOpenings]} structureLabels={structureLabels}
            highlightStructureId={wall?.id} onFreePoint={onFreePoint}
            freeMarks={ends.map((end, i) => ({ point: end.point, snapped: end.snap !== null, label: String(i + 1) }))}
            activeFreeMark={placed ? active : undefined}
            freeLength={wall ? { text: t('configurator.metres', { value: metres(wall.width) }), halfThickness: thickness / 2 } : undefined} />
        </View>;
  return <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
    <GestureHandlerRootView style={{ flex: 1 }}>
      <View testID="interior-wall-add-sheet" accessibilityViewIsModal style={{ flex: 1, backgroundColor: colors.ink[50] }}>
        <AppBar title={t('capture.openings.addWall.title')} back onBack={onClose} />
        {showPanel && <View testID="interior-wall-add-plan-panel" style={{ alignItems: 'center', paddingHorizontal: spacing.gutter, paddingTop: spacing[2] }}>
          <View style={{ width: '100%', maxWidth: planMaxWidth }}>{planView}</View>
        </View>}
        <ScrollView testID="interior-wall-add-scroll" scrollEnabled={pinned ? undefined : planScroll.scrollEnabled} keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: spacing.gutter, gap: spacing[3] }}>
          {!pinned && planView}
          <Text testID="interior-wall-add-help" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: '600' }}>{t('capture.openings.addWall.help')}</Text>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.openings.addWall.helpMore')}</Text>
          {!!status && <Text testID="interior-wall-add-status" accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE}>{status}</Text>}
          {!!snaps && <Text testID="interior-wall-add-snaps" maxFontSizeMultiplier={MAX_FONT_SCALE}
            style={{ color: colors.ink[700] }}>{snaps}</Text>}
          <Text testID="interior-wall-add-length" maxFontSizeMultiplier={MAX_FONT_SCALE}>
            {t('capture.openings.addWall.length', { value: wall ? metres(wall.width) : '–' })}
          </Text>
          {/* D4: which end the length stepper (and a plan tap) moves; it mirrors the end selected on the plan. */}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing[2] }}>
            <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.addWall.extend')}</Text>
            {([0, 1] as const).map((end) => <Chip key={end} testID={`interior-wall-add-end-${end + 1}`} active={active === end} disabled={disabled || !placed}
              accessibilityLabel={t('capture.openings.addWall.extendEndLabel', { n: end + 1 })} onPress={() => setActive(end)}>
              {t('capture.openings.addWall.extendEnd', { n: end + 1 })}
            </Chip>)}
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
            <Button testID="interior-wall-add-length-minus" size="sm" variant="secondary" disabled={disabled || !placed || length - STEP < STEP}
              accessibilityLabel={t('capture.openings.addWall.lengthMinus')} onPress={() => setLength(length - STEP)}>{t('capture.openings.stepMinus')}</Button>
            <Button testID="interior-wall-add-length-plus" size="sm" variant="secondary" disabled={disabled || !placed}
              accessibilityLabel={t('capture.openings.addWall.lengthPlus')} onPress={() => setLength(length + STEP)}>{t('capture.openings.stepPlus')}</Button>
          </View>
          <Text testID="interior-wall-add-thickness" maxFontSizeMultiplier={MAX_FONT_SCALE}>
            {t('capture.openings.addWall.thickness', { value: thicknessCm })}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
            <Button testID="interior-wall-add-thickness-minus" size="sm" variant="secondary" disabled={disabled || thicknessCm <= MIN_THICKNESS_CM}
              accessibilityLabel={t('capture.openings.addWall.thicknessMinus')}
              onPress={() => setThicknessCm((value) => Math.max(MIN_THICKNESS_CM, value - 1))}>{t('capture.openings.addWall.thicknessStepMinus')}</Button>
            <Button testID="interior-wall-add-thickness-plus" size="sm" variant="secondary" disabled={disabled || thicknessCm >= MAX_THICKNESS_CM}
              accessibilityLabel={t('capture.openings.addWall.thicknessPlus')}
              onPress={() => setThicknessCm((value) => Math.min(MAX_THICKNESS_CM, value + 1))}>{t('capture.openings.addWall.thicknessStepPlus')}</Button>
          </View>
          {dropSupported && <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[2], minHeight: 44 }}>
            <Switch testID="interior-wall-add-hangs" accessibilityLabel={t('capture.openings.addWall.hangs')} value={hangs} disabled={disabled}
              onValueChange={setHangsOn} />
            <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ flex: 1 }}>{t('capture.openings.addWall.hangs')}</Text>
          </View>}
          {hangs && <>
            <Text testID="interior-wall-add-drop" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.addWall.drop', { value: dropCm })}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
              <Button testID="interior-wall-add-drop-minus" size="sm" variant="secondary" disabled={disabled || dropCm - DROP_STEP_CM < MIN_DROP_CM}
                accessibilityLabel={t('capture.openings.addWall.dropMinus')} onPress={() => setDropChoiceCm(dropCm - DROP_STEP_CM)}>{t('capture.openings.addWall.dropStepMinus')}</Button>
              <Button testID="interior-wall-add-drop-plus" size="sm" variant="secondary" disabled={disabled || dropCm + DROP_STEP_CM > maxDrop}
                accessibilityLabel={t('capture.openings.addWall.dropPlus')} onPress={() => setDropChoiceCm(dropCm + DROP_STEP_CM)}>{t('capture.openings.addWall.dropStepPlus')}</Button>
            </View>
            <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.openings.addWall.dropHelp')}</Text>
          </>}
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
