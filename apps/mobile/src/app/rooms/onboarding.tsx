import { Redirect, router } from 'expo-router';
import { ChevronRight, LayoutTemplate, PencilRuler } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSession } from '../../auth/session';
import { capabilityClass } from '../../capabilities';
import { markMobileOnboardingSeen } from '../../rooms/rooms.api';
import { colors, spacing, typography } from '../../theme';
import { Button, Card, Screen, toast } from '../../ui';

export default function RoomsOnboarding() {
  const { t } = useTranslation();
  const status = useSession((s) => s.status);
  const [busy, setBusy] = useState(false);
  if (status === 'guest') return <Redirect href="/rooms" />;
  async function choose(path: '/rooms' | '/rooms/configurator' | '/rooms/templates') {
    if (busy) return;
    setBusy(true);
    try {
      await markMobileOnboardingSeen();
      // Keep My Rooms below the selected route so the editor's back action returns to the list.
      router.dismissTo('/rooms');
      if (path !== '/rooms') router.push(path);
    }
    catch { toast.show(t('common.error')); }
    finally { setBusy(false); }
  }
  return <Screen scroll><View style={{ flex: 1, justifyContent: 'center', gap: spacing[5], paddingBottom: spacing[8] }}>
    <Text accessibilityRole="header" style={{ color: colors.ink[950], fontSize: typography.sizes[24], fontWeight: typography.weights.bold }}>{t('rooms.onboardingTitle')}</Text>
    <Text style={{ color: colors.ink[700], fontSize: typography.sizes[15] }}>{t('rooms.onboardingBody')}</Text>
    {__DEV__ && <Pressable testID="rooms-onboarding-build" accessibilityRole="button" accessibilityLabel={t('rooms.buildRoom')} accessibilityHint={t('rooms.buildRoomBody')} accessibilityState={{ disabled: busy }} disabled={busy} onPress={() => { void choose('/rooms/configurator'); }} style={{ minHeight: 44 }}>
      <Card style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing[3] }}>
        <View aria-hidden><PencilRuler size={28} color={colors.emerald[600]} /></View>
        <View style={{ flex: 1, gap: spacing[2] }}>
          <Text style={{ color: colors.ink[950], fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{t('rooms.buildRoom')}</Text>
          <Text numberOfLines={1} style={{ color: colors.ink[700] }}>{t('rooms.buildRoomBody')}</Text>
        </View>
        <View aria-hidden><ChevronRight size={20} color={colors.ink[300]} /></View>
      </Card>
    </Pressable>}
    <Pressable testID="rooms-onboarding-template" accessibilityRole="button" accessibilityLabel={t('rooms.useTemplate')} accessibilityHint={t('rooms.useTemplateBody')} accessibilityState={{ disabled: busy }} disabled={busy} onPress={() => { void choose('/rooms/templates'); }} style={{ minHeight: 44 }}>
      <Card style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing[3] }}>
        <View aria-hidden><LayoutTemplate size={28} color={colors.emerald[600]} /></View>
        <View style={{ flex: 1, gap: spacing[2] }}>
          <Text style={{ color: colors.ink[950], fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{t('rooms.useTemplate')}</Text>
          <Text numberOfLines={1} style={{ color: colors.ink[700] }}>{t('rooms.useTemplateBody')}</Text>
        </View>
        <View aria-hidden><ChevronRight size={20} color={colors.ink[300]} /></View>
      </Card>
    </Pressable>
    {capabilityClass === 'B' && <Text style={{ color: colors.ink[500] }}>{t('rooms.depthNote')}</Text>}
    <Button testID="rooms-onboarding-skip" variant="ghost" block disabled={busy} onPress={() => { void choose('/rooms'); }}>{t('rooms.skip')}</Button>
  </View></Screen>;
}
