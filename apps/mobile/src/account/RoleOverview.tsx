import { Linking, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useMe } from '../api/client';
import { WEB_URL } from '../config';
import { colors, spacing, typography } from '../theme';
import { AppBar, Button, Card, Screen, Spinner, toast } from '../ui';

export function RoleOverview({ vendor = false }: { vendor?: boolean }) {
  const { t } = useTranslation();
  const me = useMe();
  return <Screen scroll padded={false}>
    <AppBar title={t('roleShell.overview')} safeArea={false} />
    <View style={{ paddingHorizontal: spacing.gutter }}>
      <Card style={{ gap: spacing[4] }}>
        {vendor ? <>
          {me.isPending && <Spinner />}
          {!!me.data && <>
            <Text accessibilityRole="header" style={{ color: colors.ink[950], fontSize: typography.sizes[20], fontWeight: typography.weights.bold }}>{me.data.vendor?.companyName ?? me.data.name}</Text>
            <Text style={{ color: colors.ink[700] }}>{t('account.vendorStatus', { status: t(`account.vendorStatuses.${me.data.vendor?.status ?? 'PENDING'}`) })}</Text>
          </>}
          {me.isError && <><Text accessibilityRole="alert">{t('common.error')}</Text><Button onPress={() => { void me.refetch(); }}>{t('common.retry')}</Button></>}
        </> : <Text style={{ color: colors.ink[700] }}>{t('roleShell.adminPlaceholder')}</Text>}
        <Button block onPress={() => { void Linking.openURL(`${WEB_URL.replace(/\/$/, '')}/${vendor ? 'vendor' : 'admin'}`).catch(() => toast.show(t('common.error'))); }}>{t(vendor ? 'roleShell.vendorWeb' : 'roleShell.adminWeb')}</Button>
      </Card>
    </View>
  </Screen>;
}
