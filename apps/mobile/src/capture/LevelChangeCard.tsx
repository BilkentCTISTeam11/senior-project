import { Pressable, Switch, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Button, Card, Field } from '../ui';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { spacing } from '../theme';
import { isLevelWall, levelWalls, type deriveLevel, type LevelState } from './levels';
import { updateLevel } from './store';
import type { CaptureRoomInput } from './types';

export function LevelChangeCard({ input, derived, disabled, hasHint, embedded = false }: {
  input: CaptureRoomInput; derived: ReturnType<typeof deriveLevel>; disabled: boolean; hasHint: boolean;
  /** LV-3 part 2: the fields of a corrected (already added) measured step: no card, title or switch of their own. */
  embedded?: boolean;
}) {
  const { t } = useTranslation();
  const level = derived.level;
  if (!level && !hasHint) return null;
  const fields = ['along', 'length', 'depth', 'elevation'] as const;
  const edit = (key: keyof LevelState, value: number) => updateLevel({ [key]: value });
  const Wrapper = embedded ? View : Card;
  return <Wrapper testID={embedded ? 'capture-level-fields' : 'capture-level'} style={{ gap: spacing[3] }}>
    {!embedded && <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.level.title')}</Text>}
    {!level ? <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.level.reasons.wall')}</Text> : <>
      {!embedded && <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 44, gap: spacing[2] }}>
        <Text style={{ flex: 1 }} maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.level.save')}</Text>
        <Switch testID="capture-level-enabled" accessibilityLabel={t('capture.level.save')} disabled={disabled}
          accessibilityState={{ disabled, checked: level.enabled }} value={level.enabled} onValueChange={(enabled) => { updateLevel({ enabled }); }} />
      </View>}
      <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.level.checkSize')}</Text>
      {!level.enabled && derived.proposalReason && <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t(`capture.level.reasons.${derived.proposalReason}`)}</Text>}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
        {levelWalls(input).filter(isLevelWall).map((wall) => <Pressable key={wall.index} testID={`capture-level-wall-${wall.index}`}
          accessibilityRole="radio" accessibilityLabel={t('capture.level.wall', { number: wall.index + 1 })}
          accessibilityState={{ checked: level.wallIndex === wall.index, disabled }} disabled={disabled}
          style={{ minHeight: 44, minWidth: 44, justifyContent: 'center' }} onPress={() => updateLevel({ wallIndex: wall.index })}>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{`${level.wallIndex === wall.index ? '◉' : '○'} ${t('capture.level.wall', { number: wall.index + 1 })}`}</Text>
        </Pressable>)}
      </View>
      {fields.map((key) => {
        const label = t(`capture.level.${key}`);
        const value = Number.isFinite(level[key]) ? Math.round(level[key] * 100) : '';
        const step = key === 'elevation' ? 0.01 : 0.05;
        return <View key={key} style={{ gap: spacing[2] }}>
          <Field testID={`capture-level-${key}`} label={label} keyboardType="number-pad" editable={!disabled}
            maxFontSizeMultiplier={MAX_FONT_SCALE} value={String(value)}
            onChangeText={(text) => { if (/^\d*$/.test(text)) edit(key, text === '' ? NaN : Number(text) / 100); }} />
          <View style={{ flexDirection: 'row', gap: spacing[2] }}>
            {[-1, 1].map((direction) => <Button key={direction} testID={`capture-level-${key}-${direction < 0 ? 'minus' : 'plus'}`}
              variant="secondary" disabled={disabled} accessibilityLabel={t(direction < 0 ? 'capture.level.decrease' : 'capture.level.increase', { field: label })}
              onPress={() => edit(key, Math.round(((Number.isFinite(level[key]) ? level[key] : 0) + direction * step) * 100) / 100)}>
              {direction < 0 ? '−' : '+'}
            </Button>)}
          </View>
        </View>;
      })}
      {derived.reason && <Text testID="capture-level-reason" accessibilityRole="alert" accessibilityLiveRegion="polite"
        maxFontSizeMultiplier={MAX_FONT_SCALE}>{t(`capture.level.reasons.${derived.reason}`)}</Text>}
    </>}
  </Wrapper>;
}
