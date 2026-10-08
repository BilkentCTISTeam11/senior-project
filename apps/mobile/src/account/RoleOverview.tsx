import { usePanelAdminMe } from '../panel/panel.api';
import { router } from 'expo-router';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useMe } from '../api/client';
import { adminToolsForAreas, vendorTools } from '../panel/tools';
import { colors, spacing, typography } from '../theme';
import { AppBar, Button, Card, Screen, Spinner, ListGroup, ListRow } from '../ui';

export function RoleOverview({ vendor = false }: { vendor?: boolean }) {
  const { t } = useTranslation();
  const me = useMe();
  const adminMe = usePanelAdminMe();
  const tools = vendor ? vendorTools : adminToolsForAreas(adminMe.data?.areas);
  const panelRoute = vendor ? '/vendor-panel' : '/admin-panel';
  return <Screen scroll padded={false}>
    <AppBar title={t('roleShell.overview')} safeArea={false} />
    <View style={{ paddingHorizontal: spacing.gutter, gap: spacing[4] }}>
      <Card style={{ gap: spacing[4] }}>
        {vendor ? <>
          {me.isPending && <Spinner />}
          {!!me.data && <>
            <Text accessibilityRole="header" style={{ color: colors.ink[950], fontSize: typography.sizes[20], fontWeight: typography.weights.bold }}>{me.data.vendor?.companyName ?? me.data.name}</Text>
            <Text style={{ color: colors.ink[700] }}>{t('account.vendorStatus', { status: t(`account.vendorStatuses.${me.data.vendor?.status ?? 'PENDING'}`) })}</Text>
          </>}
          {me.isError && <><Text accessibilityRole="alert">{t('common.error')}</Text><Button onPress={() => { void me.refetch(); }}>{t('common.retry')}</Button></>}
        </> : <Text style={{ color: colors.ink[700] }}>{t('roleShell.adminPlaceholder')}</Text>}

      </Card>
      <Text accessibilityRole="header" style={{ color: colors.ink[950], fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{t('panel.webTools')}</Text>
      {!vendor && adminMe.isPending && <Spinner />}
      {!vendor && adminMe.isError && <><Text accessibilityRole="alert">{t('common.error')}</Text><Button onPress={() => { void adminMe.refetch(); }}>{t('common.retry')}</Button></>}
      <ListGroup>{tools.map((tool) => <ListRow key={tool.key} title={t(`panel.tools.${tool.key}`)} onPress={() => router.push({ pathname: panelRoute, params: { path: tool.path, title: tool.key } })} />)}</ListGroup>
      <Button block onPress={() => router.push({ pathname: panelRoute, params: { path: vendor ? '/vendor' : '/admin' } })}>{t('panel.openFull')}</Button>
    </View>
  </Screen>;
}
