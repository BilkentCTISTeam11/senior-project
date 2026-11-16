import { router } from 'expo-router';
import { Building2, ChevronRight } from 'lucide-react-native';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { BUILDING_MASSING_CAPABILITY, useServerCapability } from '../api/serverCapabilities';
import { colors, radii, spacing, typography } from '../theme';
import { useBuildings } from './buildings.api';
import { hasBuildings } from './model';

/**
 * P3-8a Rev 3 R3-8 (Q2): the "Binalarım" row at the top of the Rooms tab, only for a user who has at least one building (nobody gets an
 * empty entry for a feature they cannot create on the phone). Nothing is requested unless the server lists `building-massing@1` (the shared
 * once-per-app-run `/health` read) and the user is signed in; then ONE `GET /buildings` per mount of the tab, at most once a minute
 * (`useBuildings`: staleTime 60 s, no retry, so a failure or an old API means no row and no repeat requests).
 */
export function BuildingsEntry({ enabled }: { enabled: boolean }) {
  const { t } = useTranslation();
  const capable = useServerCapability(BUILDING_MASSING_CAPABILITY);
  const buildings = useBuildings(enabled && capable);
  if (!hasBuildings(buildings.data)) return null;
  const count = buildings.data.length;
  return <Pressable testID="buildings-entry" accessibilityRole="button" accessibilityLabel={t('buildings.entry.label', { count })} onPress={() => router.push('/buildings')}
    style={{ minHeight: 56, padding: spacing[4], borderRadius: radii.card, borderWidth: 1, borderColor: colors.ink[200], backgroundColor: colors.white, flexDirection: 'row', alignItems: 'center', gap: spacing[3] }}>
    <Building2 size={24} color={colors.emerald[600]} />
    <View style={{ flex: 1 }}>
      <Text style={{ color: colors.ink[950], fontSize: typography.sizes[20], fontWeight: typography.weights.semibold }}>{t('buildings.entry.title')}</Text>
      <Text style={{ color: colors.ink[500] }}>{t('buildings.entry.summary', { count })}</Text>
    </View>
    <ChevronRight size={22} color={colors.ink[700]} />
  </Pressable>;
}
