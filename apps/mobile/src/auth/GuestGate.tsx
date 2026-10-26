import { router } from 'expo-router';
import { LockKeyhole } from 'lucide-react-native';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography } from '../theme';
import { Button, Card, Screen } from '../ui';
import type { GateFeature } from './requireAuth';
import { safeReturnTo } from './returnTo';

export function GuestGate({ feature, returnTo }: { feature: GateFeature; returnTo: string }) {
  const { t } = useTranslation();
  return <Screen><View style={{ flex: 1, justifyContent: 'center' }}><Card style={{ alignItems: 'center', gap: spacing[4], paddingVertical: spacing[8] }}>
    <LockKeyhole size={36} color={colors.emerald[600]} />
    <Text accessibilityRole="header" style={{ textAlign: 'center', color: colors.ink[950], fontSize: typography.sizes[20], fontWeight: typography.weights.bold }}>{t(`gate.${feature}.title`)}</Text>
    <Text style={{ textAlign: 'center', color: colors.ink[700], fontSize: typography.sizes[15] }}>{t(`gate.${feature}.body`)}</Text>
    <Button block onPress={() => router.push({ pathname: '/auth/login', params: { returnTo: safeReturnTo(returnTo) } })}>{t('auth.signIn')}</Button>
    <Button block variant="ghost" onPress={() => { if (router.canGoBack()) router.back(); else router.replace('/'); }}>{t('gate.keepBrowsing')}</Button>
  </Card></View></Screen>;
}
