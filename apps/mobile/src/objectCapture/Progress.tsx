import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { colors, spacing } from '../theme';

export function ScanProgress({ fraction, label }: { fraction: number; label: string }) {
  const { t } = useTranslation();
  const percent = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
  const text = t('objectCapture.flow.progress', { percent });
  return <View style={{ gap: spacing[2] }}>
    <Text accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden maxFontSizeMultiplier={MAX_FONT_SCALE}>{text}</Text>
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label} accessibilityValue={{ min: 0, max: 100, now: percent, text }}
      style={{ height: 8, backgroundColor: colors.ink[200], borderRadius: 4, overflow: 'hidden' }}>
      <View style={{ width: `${percent}%`, height: 8, backgroundColor: colors.emerald[500] }} />
    </View>
  </View>;
}
