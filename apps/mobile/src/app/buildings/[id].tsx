import { ApiError } from '@keyif/api-client';
import { router, useLocalSearchParams } from 'expo-router';
import { Building2 } from 'lucide-react-native';
import { useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, Text, View } from 'react-native';
import { BUILDING_MASSING_CAPABILITY, useServerCapabilityRead } from '../../api/serverCapabilities';
import { useBuilding } from '../../buildings/buildings.api';
import { buildingPagePath, buildingScope, isSafeId } from '../../buildings/model';
import { PanelWebView } from '../../panel/PanelWebView';
import { colors, spacing, typography } from '../../theme';
import { AppBar, Button, EmptyState, ListGroup, ListRow, Screen, Spinner } from '../../ui';

/** A second `buildingUnit/open` or tap for the same home inside this window is the same intent (a double tap on "Evi aç"). */
const OPEN_DEBOUNCE_MS = 1000;

/**
 * P3-8a Rev 3 R3-8: one building, read-only. The web `/embed/building/:id` view (levels, tap a unit, camera flies to it, a card offers "Evi aç")
 * in the shared WebView host, with the building's name and its level and unit counts from `GET /buildings/:id` and a plain list of its units
 * below. "Evi aç" (the page's `buildingUnit/open`) and a tap on a list row both open the home screen. No deed or bbNo, no edit, no CSV.
 */
export default function BuildingScreen() {
  const { t } = useTranslation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const valid = isSafeId(id);
  // Reached by a deep link or a restored navigation state too: an API without `building-massing@1` is asked for nothing (the building read
  // carries the unit warnings and room summary only with it, and the 3D page is what requests `/massing`), the same gate as the list.
  const { status: capability, retry: retryCapability } = useServerCapabilityRead(BUILDING_MASSING_CAPABILITY);
  const building = useBuilding(valid ? id : null, capability === 'present');
  const close = useCallback(() => { if (router.canGoBack()) router.back(); else router.replace('/buildings'); }, []);
  const lastOpen = useRef<{ homeId: string; at: number } | null>(null);
  const openHome = useCallback((homeId: string) => {
    if (!isSafeId(homeId)) return; // the page and the list only ever send ids of this shape
    const now = Date.now();
    if (lastOpen.current && lastOpen.current.homeId === homeId && now - lastOpen.current.at < OPEN_DEBOUNCE_MS) return;
    lastOpen.current = { homeId, at: now };
    router.push({ pathname: '/homes/[id]', params: { id: homeId } });
  }, []);
  const data = building.data;
  const title = data?.name || t('buildings.screenTitle');
  const gone = !valid || (building.error instanceof ApiError && (building.error.statusCode === 404 || building.error.statusCode === 403));
  const header = <AppBar title={title} back safeArea={false} onBack={close} />;
  if (capability === 'absent') return <Screen padded={false}>{header}<EmptyState icon={<Building2 size={32} color={colors.ink[300]} />} title={t('buildings.screenTitle')} body={t('buildings.unavailable')} /></Screen>;
  if (capability === 'loading') return <Screen padded={false}>{header}<Spinner /></Screen>;
  // The server could not be asked what it supports (offline, timeout): not the same as "does not support", so the common error state with a retry.
  if (capability === 'error') return <Screen padded={false}>{header}<EmptyState title={t('common.error')} body={t('buildings.loadError')} action={<Button onPress={retryCapability}>{t('common.retry')}</Button>} /></Screen>;
  if (gone) return <Screen padded={false}>{header}<EmptyState title={t('common.error')} body={t('buildings.notFound')} /></Screen>;
  if (!data) {
    // Wait for the first read so the screen's title and counts are known before the page loads (the page asks for its own copy of the building).
    return <Screen padded={false}>{header}{building.isError
      ? <EmptyState title={t('common.error')} body={t('buildings.loadError')} action={<Button loading={building.isFetching} onPress={() => { void building.refetch(); }}>{t('common.retry')}</Button>} />
      : <Spinner />}</Screen>;
  }
  const buildingId = data.id;
  return <Screen padded={false}>
    {header}
    <Text testID="building-summary" style={{ paddingHorizontal: spacing.gutter, color: colors.ink[700], fontSize: typography.sizes[15] }}>{t('buildings.levels', { count: data.levelCount })} · {t('buildings.units', { count: data.unitCount })}</Text>
    <View testID="building-web" style={{ flex: 3, marginTop: spacing[2] }}>
      <PanelWebView key={buildingId} bare prefix={buildingScope(id)} path={buildingPagePath(id, __DEV__)} title={title} close={close} onBuildingUnitOpen={openHome} />
    </View>
    <ScrollView testID="building-units" style={{ flex: 2 }} contentContainerStyle={{ padding: spacing.gutter, gap: spacing[2] }}>
      <Text accessibilityRole="header" style={{ color: colors.ink[950], fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{t('buildings.unitsTitle')}</Text>
      {data.units.length === 0 ? <Text style={{ color: colors.ink[500] }}>{t('buildings.unitsEmpty')}</Text> : <ListGroup>{data.units.map((unit) => {
        const name = unit.name || t('buildings.unit.unnamed');
        const lines = [
          [unit.unitNo ? t('buildings.unit.number', { no: unit.unitNo }) : null, t(`buildings.kind.${unit.kind}`, { defaultValue: t('buildings.kind.OTHER') })].filter(Boolean).join(' · '),
          unit.roomSummary ? t('buildings.unit.estimate', { label: unit.roomSummary }) : null,
          unit.warningCount > 0 ? t('buildings.unit.warnings', { count: unit.warningCount }) : null,
        ].filter(Boolean).join('\n');
        return <View key={unit.homeId} testID={`building-unit-${unit.homeId}`}><ListRow title={name} subtitle={lines} accessibilityHint={t('buildings.unit.openHint')} onPress={() => openHome(unit.homeId)} /></View>;
      })}</ListGroup>}
    </ScrollView>
  </Screen>;
}
