import { usePanelAdminMe } from '../panel/panel.api';
import { router } from 'expo-router';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { VendorOverview } from '../vendor/VendorOverview';
import { adminToolsForAreas } from '../panel/tools';
import { colors, spacing, typography } from '../theme';
import { AppBar, Button, Card, Screen, Spinner, ListGroup, ListRow } from '../ui';

export function RoleOverview({ vendor = false }: { vendor?: boolean }) {
  return vendor ? <VendorOverview /> : <AdminOverview />;
}

function AdminOverview() {
  const { t } = useTranslation();
  const adminMe = usePanelAdminMe();
  const tools = adminToolsForAreas(adminMe.data?.areas);
  const panelRoute = '/admin-panel';
  return <Screen scroll padded={false}>
    <AppBar title={t('roleShell.overview')} safeArea={false} />
    <View style={{ paddingHorizontal: spacing.gutter, gap: spacing[4] }}>
      <Card style={{ gap: spacing[4] }}>
        <Text style={{ color: colors.ink[700] }}>{t('roleShell.adminPlaceholder')}</Text>

      </Card>
      <Text accessibilityRole="header" style={{ color: colors.ink[950], fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{t('panel.webTools')}</Text>
      {adminMe.isPending && <Spinner />}
      {adminMe.isError && <><Text accessibilityRole="alert">{t('common.error')}</Text><Button onPress={() => { void adminMe.refetch(); }}>{t('common.retry')}</Button></>}
      <ListGroup>{tools.map((tool) => <ListRow key={tool.key} title={t(`panel.tools.${tool.key}`)} onPress={() => router.push({ pathname: panelRoute, params: { path: tool.path, title: tool.key } })} />)}</ListGroup>
      <Button block onPress={() => router.push({ pathname: panelRoute, params: { path: '/admin' } })}>{t('panel.openFull')}</Button>
    </View>
  </Screen>;
}
