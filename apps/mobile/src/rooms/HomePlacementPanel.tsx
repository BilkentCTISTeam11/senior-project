import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronDown, ChevronRight } from 'lucide-react-native';
import { useState, type ReactNode } from 'react';
import { Pressable, Switch, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, radii, spacing, typography } from '../theme';
import { Button, Chip, ChipRow, IconButton } from '../ui';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { THICKNESS_CHOICES_CM } from './placementLayout';
import type { NudgeDirection, PlacementPanelModel } from './useHomePlacement';

/**
 * P3-3d commit 4: the panel under the plan while the phone's layout mode is open: floors, the selected room (shift, warnings, door
 * status), the rotate and nudge buttons, the shared walls with their thickness choices, the snap switch and Geri al / Vazgec /
 * Kaydet. Everything it shows is computed by `useHomePlacement`; it only draws and reports presses.
 */

const toneColor = { danger: colors.danger, warn: colors.warningText, info: colors.ink[700] } as const;

function Note({ children, color = colors.ink[700], testID }: { children: ReactNode; color?: string; testID?: string }) {
  return <Text testID={testID} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color, fontSize: typography.sizes[13] }}>{children}</Text>;
}

const nudgeIcon = { left: ArrowLeft, right: ArrowRight, up: ArrowUp, down: ArrowDown } as const;

export function HomePlacementPanel({ model }: { model: PlacementPanelModel }) {
  const { t } = useTranslation();
  const [advanced, setAdvanced] = useState(false);
  const sel = model.selected;
  const label = (key: string, options?: Record<string, unknown>) => t(`homes.placement.${key}`, options);
  const nudge = (direction: NudgeDirection, key: string) => {
    const Icon = nudgeIcon[direction];
    return <IconButton key={direction} testID={`placement-nudge-${direction}`} accessibilityLabel={label(key)} icon={<Icon size={22} color={colors.ink[950]} />}
      onPress={() => model.onNudge(direction, false)} onLongPress={() => model.onNudge(direction, true)} delayLongPress={400} />;
  };

  return <View testID="placement-panel" style={{ gap: spacing[3] }}>
    <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{label('title')}</Text>
    <Note testID="placement-banner">{label('banner')}</Note>
    <Note testID="placement-rescan-line" color={colors.ink[500]}>{label('rescanLine')}</Note>

    {model.levels.length >= 2 && <View accessibilityRole="tablist" accessibilityLabel={label('levels')} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
      {model.levels.map((l) => <Chip key={l.id} testID={`placement-level-${l.id}`} accessibilityRole="tab" active={l.id === model.levelId} onPress={() => model.onLevel(l.id)}>{l.name}</Chip>)}
    </View>}

    {!sel && <Note testID="placement-hint">{label('hint')}</Note>}
    {sel && <View testID="placement-selected" style={{ gap: spacing[3], padding: spacing[3], borderRadius: radii.card, borderWidth: 1, borderColor: colors.copper[500], backgroundColor: colors.copper[100] }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing[2] }}>
        <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold, fontSize: typography.sizes[15] }}>{label('selected', { name: sel.name })}</Text>
        {sel.handPlaced && <Note testID="placement-hand-placed" color={colors.ink[700]}>{`· ${label('handPlaced')}`}</Note>}
      </View>
      {!sel.placed && <Note testID="placement-not-placed">{label('notPlacedYet')}</Note>}
      {sel.shiftText && <Text testID="placement-shift" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontSize: typography.sizes[14], fontWeight: typography.weights.medium }}>{sel.shiftText}</Text>}
      {sel.lines.map((line) => <Note key={line.key} testID={`placement-line-${line.key}`} color={toneColor[line.tone]}>{line.text}</Note>)}
      {sel.handPlaced && sel.placed && <Note testID="placement-rescan-note" color={colors.ink[500]}>{label('rescanNote')}</Note>}

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing[2] }}>
        <Button testID="placement-rotate-left" size="sm" variant="secondary" accessibilityLabel={label('rotateLeft')} onPress={() => model.onRotate(1)}>{'1° ↺'}</Button>
        <Button testID="placement-rotate-right" size="sm" variant="secondary" accessibilityLabel={label('rotateRight')} onPress={() => model.onRotate(-1)}>{'1° ↻'}</Button>
      </View>

      <View testID="placement-nudge" style={{ gap: spacing[1] }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[1] }}>
          {nudge('left', 'nudgeLeft')}{nudge('up', 'nudgeUp')}{nudge('down', 'nudgeDown')}{nudge('right', 'nudgeRight')}
        </View>
        <Note color={colors.ink[500]}>{label('nudgeHint')}</Note>
      </View>

      <Pressable testID="placement-advanced" accessibilityRole="button" accessibilityState={{ expanded: advanced }} onPress={() => setAdvanced((v) => !v)}
        style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing[1] }}>
        {advanced ? <ChevronDown size={18} color={colors.ink[700]} /> : <ChevronRight size={18} color={colors.ink[700]} />}
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700], fontWeight: typography.weights.medium }}>{label('advanced')}</Text>
      </Pressable>
      {advanced && <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
        <Button testID="placement-turn-90-left" size="sm" variant="secondary" accessibilityLabel={label('turn90Left')} onPress={() => model.onRotate(90)}>{'90° ↺'}</Button>
        <Button testID="placement-turn-90-right" size="sm" variant="secondary" accessibilityLabel={label('turn90Right')} onPress={() => model.onRotate(-90)}>{'90° ↻'}</Button>
      </View>}

      {sel.canRestore && <Button testID="placement-restore" size="sm" variant="secondary" onPress={model.onRestore}>{label('restore')}</Button>}

      {sel.walls.length > 0 && <View style={{ gap: spacing[2] }}>
        <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{label('wallsTitle')}</Text>
        {sel.walls.map((wall) => {
          const open = wall.id === model.bodyId;
          return <View key={wall.id} style={{ gap: spacing[2] }}>
            <Pressable testID={`placement-wall-${wall.id}`} accessibilityRole="button" accessibilityState={{ selected: open }} onPress={() => model.onBody(open ? null : wall.id)}
              style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing[2], borderRadius: radii.md, borderWidth: 1, borderColor: open ? colors.copper[600] : colors.ink[200], backgroundColor: colors.white }}>
              <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950] }}>{label('wallRow', { room: wall.room, cm: wall.thicknessCm })}</Text>
            </Pressable>
            {open && <View style={{ gap: spacing[2] }}>
              <Note testID={`placement-wall-thickness-${wall.id}`}>{label('wallThickness', { cm: wall.thicknessCm })}</Note>
              {wall.loadBearing && <Note testID={`placement-wall-load-${wall.id}`} color={colors.warningText}>{label('loadBearing')}</Note>}
              <ChipRow>
                {THICKNESS_CHOICES_CM.map((cm) => <Chip key={cm} testID={`placement-thickness-${wall.id}-${cm}`} accessibilityLabel={label('setThickness', { cm })} active={cm === wall.thicknessCm} onPress={() => model.onThickness(wall.id, cm)}>{label('chip', { cm })}</Chip>)}
              </ChipRow>
            </View>}
          </View>;
        })}
      </View>}
    </View>}

    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44, gap: spacing[3] }}>
      <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ flex: 1, color: colors.ink[950] }}>{label('snap')}</Text>
      <Switch testID="placement-snap" accessibilityLabel={label('snap')} value={model.snapOn} onValueChange={model.onSnap}
        trackColor={{ false: colors.ink[300], true: colors.emerald[500] }} />
    </View>

    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
      <Button testID="placement-undo" size="sm" variant="secondary" disabled={!model.canUndo} onPress={model.onUndo}>{label('undo')}</Button>
      <Button testID="placement-cancel" size="sm" variant="secondary" onPress={model.onCancel}>{label('cancel')}</Button>
      <Button testID="placement-save" size="sm" loading={model.saving} disabled={!model.hasChanges} onPress={model.onSave}>{label('save')}</Button>
    </View>
    <Note testID="placement-footer" color={colors.ink[500]}>{label('footer')}</Note>
  </View>;
}
