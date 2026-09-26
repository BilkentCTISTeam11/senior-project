import { User } from 'lucide-react-native';
import { Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, typography } from '../../theme';
import { EmptyState, Screen } from '../../ui';

const heading = { color: colors.ink[950], fontSize: typography.sizes[24], fontWeight: typography.weights.bold } as const;
export default function ProfileScreen() {
  const { t } = useTranslation();
  return <Screen><Text accessibilityRole="header" style={heading}>{t('nav.profile')}</Text><EmptyState icon={<User size={40} color={colors.emerald[600]} />} title={t('nav.profile')} body={t('mobile.sectionComing')} /></Screen>;
}
