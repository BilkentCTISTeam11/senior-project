import { Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, typography } from '../theme';

/**
 * S5 "Gösterim ürünü · satışta değil": a display product (Renoda Açık Katalog / ABO data, CC BY 4.0) is shown but never
 * sold, quoted or inquired about. Replaces the "Tahmini" label (whose hint says "ask the vendor for a quote"); screen
 * readers hear the reason with it.
 */
export function DisplayOnlyLabel({ testID = 'display-only' }: { testID?: string }) {
  const { t } = useTranslation();
  return (
    <Text
      testID={testID}
      accessibilityLabel={`${t('catalog.displayOnly')}, ${t('catalog.displayOnlyHint')}`}
      style={{
        color: colors.ink[700],
        fontSize: typography.sizes[12],
        fontWeight: typography.weights.medium,
      }}
    >
      {t('catalog.displayOnly')}
    </Text>
  );
}
