import { router } from 'expo-router';
import { shellHome } from '../../auth/roles';
import { useSession } from '../../auth/session';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography } from '../../theme';
import { AppBar, Button, Screen } from '../../ui';

export default function VendorSubmitted() {
  const { t } = useTranslation();
  return <Screen padded={false}><AppBar title={t('register.vendor.submittedTitle')} safeArea={false} />
    <View style={{ paddingHorizontal: spacing.gutter, gap: spacing[5] }}>
      <Text style={{ color: colors.ink[950], fontSize: typography.sizes[20], fontWeight: typography.weights.semibold }}>{t('register.vendor.submittedTitle')}</Text>
      <Text style={{ color: colors.ink[700] }}>{t('account.vendorSubmittedBody')}</Text>
      <Button block onPress={() => router.replace(shellHome(useSession.getState().principal?.role))}>{t('roleShell.goToOverview')}</Button>
    </View>
  </Screen>;
}
