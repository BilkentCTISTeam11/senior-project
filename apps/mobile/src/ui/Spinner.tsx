import { ActivityIndicator, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors } from '../theme';

export function Spinner() {
  const { t } = useTranslation();
  return <View accessibilityLabel={t('common.loading')} accessibilityRole="progressbar"><ActivityIndicator color={colors.emerald[500]} /></View>;
}
