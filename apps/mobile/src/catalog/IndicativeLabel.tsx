import { Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, typography } from '../theme';

/**
 * CV2-16b1a "Tahmini": the price of an importer-bound vendor is an estimate. A separate, non-interactive label after
 * the price; screen readers hear the reason with it.
 */
export function IndicativeLabel({ testID = 'price-indicative' }: { testID?: string }) {
  const { t } = useTranslation();
  return (
    <Text
      testID={testID}
      accessibilityLabel={`${t('catalog.indicative')}, ${t('catalog.indicativeHint')}`}
      style={{
        color: colors.warningText,
        fontSize: typography.sizes[12],
        fontWeight: typography.weights.medium,
      }}
    >
      {t('catalog.indicative')}
    </Text>
  );
}
