import { Compass } from 'lucide-react-native';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, typography, spacing } from '../../theme';
import { BrandMark, EmptyState, Screen } from '../../ui';

const heading = { color: colors.ink[950], fontSize: typography.sizes[24], fontWeight: typography.weights.bold } as const;
export default function DiscoverScreen() {
  const { t } = useTranslation();
  return <Screen><View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[3] }}><BrandMark /><Text accessibilityRole="header" style={heading}>{t('app.name')}</Text></View><EmptyState icon={<Compass size={40} color={colors.emerald[600]} />} title={t('nav.discover')} body={t('mobile.sectionComing')} /></Screen>;
}
