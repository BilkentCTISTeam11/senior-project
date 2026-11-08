import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { ChevronRight, LayoutTemplate, PencilRuler, Sparkles } from 'lucide-react-native';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { aiConfiguratorPath, placementSearch } from '../../rooms/placement';
import { useSession } from '../../auth/session';
import { useMe } from '../../api/client';
import { captureEntry } from '../../capture/flow';
import { capabilityClass } from '../../capabilities';
import { colors, spacing, typography } from '../../theme';
import { AppBar, Card, Screen } from '../../ui';

export default function NewRoom() {
  const { place, compose } = useLocalSearchParams<{ place?: string; compose?: string }>();
  const { t } = useTranslation();
  const me = useMe();
  const entry = captureEntry(
    capabilityClass,
    !me.isPending && !me.isError && me.data ? me.data.entitlements.captureEnabled : undefined,
  );
  const aiEnabled = !me.isPending && !me.isError && me.data?.entitlements.aiEnabled === true;
  const status = useSession((s) => s.status);
  if (status === 'guest')
    return (
      <Redirect
        href={{
          pathname: '/auth/gate',
          params: { feature: 'rooms', returnTo: `/rooms/new${placementSearch(place, compose)}` },
        }}
      />
    );
  return (
    <Screen scroll padded={false}>
      <AppBar title={t('rooms.newRoom')} back safeArea={false} />
      <View style={{ padding: spacing.gutter, gap: spacing[5] }}>
        <Text style={{ color: colors.ink[700] }}>{t('rooms.chooseRoute')}</Text>
        <Pressable
          testID="rooms-new-build"
          accessibilityRole="button"
          accessibilityLabel={t('rooms.buildRoom')}
          accessibilityHint={t('rooms.buildRoomBody')}
          onPress={() => router.push(`/rooms/configurator${placementSearch(place, compose)}`)}
          style={{ minHeight: 44 }}
        >
          <Card
            style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing[3] }}
          >
            <View aria-hidden>
              <PencilRuler size={30} color={colors.emerald[600]} />
            </View>
            <View style={{ flex: 1, gap: spacing[2] }}>
              <Text
                style={{
                  color: colors.ink[950],
                  fontSize: typography.sizes[18],
                  fontWeight: typography.weights.semibold,
                }}
              >
                {t('rooms.buildRoom')}
              </Text>
              <Text numberOfLines={2} style={{ color: colors.ink[700] }}>
                {t('rooms.buildRoomBody')}
              </Text>
            </View>
            <View aria-hidden>
              <ChevronRight size={20} color={colors.ink[300]} />
            </View>
          </Card>
        </Pressable>
        {aiEnabled && (
          <Pressable
            testID="rooms-new-ai"
            accessibilityRole="button"
            accessibilityLabel={t('rooms.routes.ai.title')}
            accessibilityHint={t('rooms.routes.ai.body')}
            onPress={() => router.push(aiConfiguratorPath(place, compose))}
            style={{ minHeight: 44 }}
          >
            <Card
              style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing[3] }}
            >
              <View aria-hidden>
                <Sparkles size={30} color={colors.emerald[600]} />
              </View>
              <View style={{ flex: 1, gap: spacing[2] }}>
                <Text
                  style={{
                    color: colors.ink[950],
                    fontSize: typography.sizes[18],
                    fontWeight: typography.weights.semibold,
                  }}
                >
                  {t('rooms.routes.ai.title')}
                </Text>
                <Text numberOfLines={2} style={{ color: colors.ink[700] }}>
                  {t('rooms.routes.ai.body')}
                </Text>
              </View>
              <View aria-hidden>
                <ChevronRight size={20} color={colors.ink[300]} />
              </View>
            </Card>
          </Pressable>
        )}
        <Pressable
          testID="rooms-new-template"
          accessibilityRole="button"
          accessibilityLabel={t('rooms.useTemplate')}
          accessibilityHint={t('rooms.useTemplateBody')}
          onPress={() => router.replace(`/rooms/templates${placementSearch(place, compose)}`)}
          style={{ minHeight: 44 }}
        >
          <Card
            style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing[3] }}
          >
            <View aria-hidden>
              <LayoutTemplate size={30} color={colors.emerald[600]} />
            </View>
            <View style={{ flex: 1, gap: spacing[2] }}>
              <Text
                style={{
                  color: colors.ink[950],
                  fontSize: typography.sizes[18],
                  fontWeight: typography.weights.semibold,
                }}
              >
                {t('rooms.useTemplate')}
              </Text>
              <Text numberOfLines={2} style={{ color: colors.ink[700] }}>
                {t('rooms.useTemplateBody')}
              </Text>
            </View>
            <View aria-hidden>
              <ChevronRight size={20} color={colors.ink[300]} />
            </View>
          </Card>
        </Pressable>
        {(entry === 'capture' || entry === 'premium') && (
          <Pressable
            testID="rooms-new-capture"
            accessibilityRole="button"
            accessibilityLabel={t('capture.title')}
            accessibilityHint={t(entry === 'premium' ? 'capture.premium' : 'capture.entryBody')}
            onPress={() =>
              router.push(
                entry === 'premium'
                  ? '/plans?reason=capture'
                  : `/rooms/capture${placementSearch(place, compose)}`,
              )
            }
            style={{ minHeight: 44 }}
          >
            <Card style={{ gap: spacing[2] }}>
              <Text
                style={{
                  color: colors.ink[950],
                  fontSize: typography.sizes[18],
                  fontWeight: typography.weights.semibold,
                }}
              >
                {t('capture.title')}
              </Text>
              <Text>{t(entry === 'premium' ? 'capture.premium' : 'capture.entryBody')}</Text>
            </Card>
          </Pressable>
        )}
        {capabilityClass === 'B' && (
          <Card>
            <Text style={{ color: colors.ink[700] }}>{t('rooms.depthNote')}</Text>
          </Card>
        )}
      </View>
    </Screen>
  );
}
