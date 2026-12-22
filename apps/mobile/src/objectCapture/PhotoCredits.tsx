import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { colors, spacing, typography } from '../theme';
import { Button } from '../ui';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import type { StartPrice } from './photoModel.api';

/**
 * OC-36: what a start costs and the vendor's balance, above the button that starts it; with too few credits also what to do,
 * and (with `onRefresh`) "Yenile", which reads the balance again. Nothing without a price (an API that sends none).
 */
export function PhotoCredits({ testID, price, busy = false, onRefresh }: { testID: string; price: StartPrice | null; busy?: boolean; onRefresh?: () => void }) {
  const { t } = useTranslation();
  if (!price) return null;
  return <View testID={testID} style={{ gap: spacing[1] }}>
    <Text testID={`${testID}-line`} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>
      {t('objectCapture.photoModel.credits.start', { price: price.price, balance: price.balance })}</Text>
    {price.low && <Text testID={`${testID}-low`} accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE}
      style={{ fontWeight: typography.weights.semibold }}>{t('objectCapture.photoModel.credits.low')}</Text>}
    {price.low && onRefresh && <Button testID={`${testID}-refresh`} size="sm" variant="secondary" disabled={busy}
      onPress={onRefresh}>{t('objectCapture.result.refresh')}</Button>}
  </View>;
}
