import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from 'lucide-react-native';
import { useState, type ReactNode } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, radii, spacing, typography } from '../theme';
import { Button, Chip, ChipRow, IconButton } from '../ui';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { AlignSummary } from './HomePlacementPanel';
import { NUDGE_CM, NUDGE_LONG_CM } from './placementLayout';
import type { BlockDoorModel, BlockLinkModel, BlockPanelModel, PendingBlockView } from './useBlockPlacement';
import type { NudgeDirection } from './useHomePlacement';

/**
 * P3-5b / P3-5c: the cards of the block placement on the home screen: the pending-scan card ("N yeni oda yerleştirilmeyi bekliyor" / "Yerleştir"), the
 * panel under the plan while the block mode is open (marks, rotate, nudge, Geri al / Vazgeç / Kaydet, and "Kapıdan yerleştir"), and the card of a door
 * link that could not be made. Everything they show is computed by `useBlockPlacement`; they only draw and report presses.
 */

const toneColor = { danger: colors.danger, warn: colors.warningText, info: colors.ink[700] } as const;

function Note({ children, color = colors.ink[700], testID }: { children: ReactNode; color?: string; testID?: string }) {
  return <Text testID={testID} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color, fontSize: typography.sizes[13] }}>{children}</Text>;
}

/** A pending scan of the home, with the button that opens the block mode. */
export function HomeBlockCard({ block, onPlace, waiting = false }: { block: PendingBlockView; onPlace: () => void; waiting?: boolean }) {
  const { t } = useTranslation();
  return <View testID={`home-block-card-${block.key}`} style={{ gap: spacing[2], padding: spacing[3], borderRadius: radii.card, borderWidth: 1, borderColor: colors.copper[500], backgroundColor: colors.copper[100] }}>
    <Text testID={`home-block-title-${block.key}`} accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold, fontSize: typography.sizes[15] }}>
      {t('homes.block.cardTitle', { count: block.count })}
    </Text>
    <Note>{t('homes.block.cardHint')}</Note>
    {waiting && <Note testID={`home-block-waiting-${block.key}`} color={colors.warningText}>{t('homes.block.scanRunning')}</Note>}
    <Button testID={`home-block-place-${block.key}`} size="sm" disabled={waiting} onPress={onPlace}>{t('homes.block.place')}</Button>
  </View>;
}

/** "Kapıyı bağla": the placement was saved, the door link was not. */
export function HomeBlockLinkCard({ model }: { model: BlockLinkModel }) {
  const { t } = useTranslation();
  return <View testID="home-block-link-card" style={{ gap: spacing[2], padding: spacing[3], borderRadius: radii.card, borderWidth: 1, borderColor: colors.warning, backgroundColor: colors.white }}>
    <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{t('homes.block.linkTitle')}</Text>
    <Note testID="home-block-link-text">{model.text}</Note>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
      <Button testID="block-link-retry" size="sm" loading={model.busy} onPress={model.onRetry}>{t('homes.block.linkRetry')}</Button>
      <Button testID="block-link-close" size="sm" variant="secondary" disabled={model.busy} onPress={model.onClose}>{t('homes.block.linkClose')}</Button>
    </View>
  </View>;
}

const nudgeIcon = { left: ArrowLeft, right: ArrowRight, up: ArrowUp, down: ArrowDown } as const;

function DoorPicker({ model, busy }: { model: BlockDoorModel; busy: boolean }) {
  const { t } = useTranslation();
  const label = (key: string, options?: Record<string, unknown>) => t(`homes.block.door.${key}`, options);
  const rooms = (title: string, list: BlockDoorModel['oldRooms'], selected: string | null, onPick: (id: string) => void, prefix: string) => <View style={{ gap: spacing[1] }}>
    <Note color={colors.ink[950]}>{title}</Note>
    {list.length === 0 ? <Note testID={`${prefix}-none`} color={colors.ink[500]}>{label('noDoors')}</Note>
      : <ChipRow>{list.map((room) => <Chip key={room.id} testID={`${prefix}-room-${room.id}`} active={room.id === selected} disabled={busy} onPress={() => onPick(room.id)}>{room.name}</Chip>)}</ChipRow>}
  </View>;
  const doors = (list: BlockDoorModel['oldDoors'], selected: string | null, onPick: (id: string) => void, prefix: string) => list.length > 0 && <View style={{ gap: spacing[1] }}>
    {list.map((door) => <Chip key={door.id} testID={`${prefix}-door-${door.id}`} accessibilityLabel={door.text} active={door.id === selected} disabled={busy} onPress={() => onPick(door.id)}>{door.text}</Chip>)}
  </View>;
  const result = model.result;
  return <View testID="block-door-picker" style={{ gap: spacing[3] }}>
    <Note testID="block-door-help">{label('help')}</Note>
    {rooms(label('oldRooms'), model.oldRooms, model.oldRoomId, model.onOldRoom, 'block-door-old')}
    {doors(model.oldDoors, model.oldDoorId, model.onOldDoor, 'block-door-old')}
    {rooms(label('newRooms'), model.newRooms, model.newRoomId, model.onNewRoom, 'block-door-new')}
    {doors(model.newDoors, model.newDoorId, model.onNewDoor, 'block-door-new')}
    {result && <View style={{ gap: spacing[2] }}>
      <Note testID="block-door-result" color={result.reason === 'OK' ? colors.ink[950] : colors.warningText}>{result.text}</Note>
      {result.candidates.length > 0 && <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
        {result.candidates.map((candidate, index) => <Button key={candidate.key} testID={`block-door-candidate-${index}`} size="sm" variant="secondary" disabled={busy} onPress={() => result.onCandidate(index)}>{candidate.text}</Button>)}
      </View>}
    </View>}
    {(result || model.oldRoomId || model.newRoomId) && <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
      <Button testID="block-door-clear" size="sm" variant="secondary" disabled={busy} onPress={model.onClear}>{label('clear')}</Button>
      <Button testID="block-door-manual" size="sm" variant="secondary" disabled={busy} onPress={model.onToggle}>{label('manual')}</Button>
    </View>}
  </View>;
}

export function HomeBlockPanel({ model }: { model: BlockPanelModel }) {
  const { t } = useTranslation();
  const [step, setStep] = useState<number>(NUDGE_CM);
  const busy = model.saving;
  const label = (key: string, options?: Record<string, unknown>) => t(`homes.placement.${key}`, options);
  const nudge = (direction: NudgeDirection, key: string) => {
    const Icon = nudgeIcon[direction];
    return <IconButton key={direction} testID={`block-nudge-${direction}`} accessibilityLabel={label(key, { cm: step })} icon={<Icon size={22} color={colors.ink[950]} />}
      disabled={busy} accessibilityState={{ disabled: busy }}
      onPress={() => model.onNudge(direction, step === NUDGE_LONG_CM)} onLongPress={() => model.onNudge(direction, true)} delayLongPress={400} />;
  };

  return <View testID="block-panel" style={{ gap: spacing[3] }}>
    <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{t('homes.block.title')}</Text>
    <Text testID="block-count" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.medium }}>{t('homes.block.cardTitle', { count: model.count })}</Text>
    <Note testID="block-banner">{t('homes.block.banner')}</Note>

    {model.levels.length >= 2 && <View accessibilityRole="tablist" accessibilityLabel={label('levels')} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
      {model.levels.map((l) => <Chip key={l.id} testID={`block-level-${l.id}`} accessibilityRole="tab" active={l.id === model.levelId} disabled={busy} onPress={() => model.onLevel(l.id)}>{l.name}</Chip>)}
    </View>}

    <Note testID="block-hint">{t('homes.block.hint')}</Note>
    <View style={{ gap: spacing[1] }}>
      {model.marks.lines.map((line) => <Note key={line.key} testID={`block-mark-${line.key}`} color={toneColor[line.tone]}>{line.text}</Note>)}
    </View>

    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing[2] }}>
      <Button testID="block-rotate-left" size="sm" variant="secondary" accessibilityLabel={label('rotateLeft')} disabled={busy} onPress={() => model.onRotate(1)}>{'1° ↺'}</Button>
      <Button testID="block-rotate-right" size="sm" variant="secondary" accessibilityLabel={label('rotateRight')} disabled={busy} onPress={() => model.onRotate(-1)}>{'1° ↻'}</Button>
      <Button testID="block-turn-90-left" size="sm" variant="secondary" accessibilityLabel={label('turn90Left')} disabled={busy} onPress={() => model.onRotate(90)}>{'90° ↺'}</Button>
      <Button testID="block-turn-90-right" size="sm" variant="secondary" accessibilityLabel={label('turn90Right')} disabled={busy} onPress={() => model.onRotate(-90)}>{'90° ↻'}</Button>
    </View>

    <View testID="block-nudge" style={{ gap: spacing[1] }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[1] }}>
        {nudge('left', 'nudgeLeft')}{nudge('up', 'nudgeUp')}{nudge('down', 'nudgeDown')}{nudge('right', 'nudgeRight')}
      </View>
      <View accessibilityRole="radiogroup" accessibilityLabel={label('nudgeStep')} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[2] }}>
        <Note>{label('nudgeStep')}</Note>
        {[NUDGE_CM, NUDGE_LONG_CM].map((cm) => <Chip key={cm} testID={`block-step-${cm}`} accessibilityLabel={label('nudgeStepValue', { cm })} active={cm === step} disabled={busy} onPress={() => setStep(cm)}>{label('chip', { cm })}</Chip>)}
      </View>
    </View>

    <View testID="block-align" style={{ gap: spacing[2] }}>
      <Button testID="block-align-run" size="sm" variant="secondary" disabled={model.align.disabled} onPress={model.align.onRun}>{label('align.run')}</Button>
      {model.align.computing && <Note testID="block-align-computing">{label('align.computing')}</Note>}
      {model.align.note && <Note testID="block-align-note" color={colors.warningText}>{model.align.note}</Note>}
      {model.align.noteLines.map((line) => <Note key={line.key} testID={`block-align-note-${line.key}`} color={toneColor[line.tone]}>{line.text}</Note>)}
      {model.align.summary && <AlignSummary summary={model.align.summary} label={label} />}
    </View>

    <View style={{ gap: spacing[2] }}>
      <Button testID="block-door-open" size="sm" variant="secondary" disabled={busy} onPress={model.door.onToggle}>
        {t(model.door.open ? 'homes.block.door.close' : 'homes.block.door.open')}
      </Button>
      {model.door.open && <DoorPicker model={model.door} busy={busy} />}
      {/* Visible with the picker closed too: the pair a snap made stays until "Kapıyı değiştir" drops it (review 2 minor 6). */}
      {model.door.linkNote && <Note testID="block-door-link-note">{model.door.linkNote}</Note>}
    </View>

    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
      <Button testID="block-undo" size="sm" variant="secondary" disabled={!model.canUndo} onPress={model.onUndo}>{label('undo')}</Button>
      <Button testID="block-cancel" size="sm" variant="secondary" disabled={busy} onPress={model.onCancel}>{label('cancel')}</Button>
      <Button testID="block-save" size="sm" loading={model.saving} onPress={model.onSave}>{label('save')}</Button>
    </View>
    <Note testID="block-footer" color={colors.ink[500]}>{label('footer')}</Note>
  </View>;
}
