import { router } from 'expo-router';
import { Building2 } from 'lucide-react-native';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, View } from 'react-native';
import { BUILDING_MASSING_CAPABILITY, useServerCapabilityRead } from '../../api/serverCapabilities';
import { useBuildings, type BuildingListItem } from '../../buildings/buildings.api';
import { colors, spacing } from '../../theme';
import { AppBar, Button, EmptyState, ListGroup, ListRow, Screen, Spinner } from '../../ui';

/**
 * P3-8a Rev 3 R3-8: the user's buildings, read-only. Reached from the "Binalarım" row of the Rooms tab (shown only when a building exists), so
 * the empty state below is for the rare race (the last building was deleted on the web meanwhile). No create, edit or delete here.
 */
export default function BuildingsScreen() {
  const { t } = useTranslation();
  // Reached by a deep link too: an API without `building-massing@1` is not asked for buildings (the Rooms tab's row has the same gate).
  const { status: capability, retry: retryCapability } = useServerCapabilityRead(BUILDING_MASSING_CAPABILITY);
  const buildings = useBuildings(capability === 'present');
  const close = useCallback(() => { if (router.canGoBack()) router.back(); else router.replace('/rooms'); }, []);
  const open = (item: BuildingListItem) => router.push({ pathname: '/buildings/[id]', params: { id: item.id } });
  const data = buildings.data;
  return <Screen padded={false}>
    <AppBar title={t('buildings.listTitle')} back safeArea={false} onBack={close} />
    {capability === 'absent' ? <EmptyState icon={<Building2 size={32} color={colors.ink[300]} />} title={t('buildings.listTitle')} body={t('buildings.unavailable')} />
      : capability === 'error' ? <EmptyState title={t('common.error')} body={t('buildings.loadError')} action={<Button onPress={retryCapability}>{t('common.retry')}</Button>} />
      : capability === 'loading' || (!data && buildings.isPending) ? <Spinner /> : !data ? <EmptyState title={t('common.error')} body={t('buildings.loadError')} action={<Button loading={buildings.isFetching} onPress={() => { void buildings.refetch(); }}>{t('common.retry')}</Button>} />
      : data.length === 0 ? <EmptyState icon={<Building2 size={32} color={colors.ink[300]} />} title={t('buildings.empty')} body={t('buildings.emptyBody')} />
      : <ScrollView contentContainerStyle={{ padding: spacing.gutter, paddingBottom: spacing[12] }}>
        <ListGroup>{data.map((item) => <View key={item.id} testID={`building-row-${item.id}`}>
          <ListRow title={item.name} subtitle={[item.blockName, `${t('buildings.levels', { count: item.levelCount })} · ${t('buildings.units', { count: item.unitCount })}`].filter(Boolean).join('\n')} onPress={() => open(item)} />
        </View>)}</ListGroup>
      </ScrollView>}
  </Screen>;
}
