import { router } from 'expo-router';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useMe } from '../../api/client';
import { useSession } from '../../auth/session';
import { colors, spacing, typography } from '../../theme';
import { Button, Card, ListRow, Screen, toast } from '../../ui';

const heading = { color: colors.ink[950], fontSize: typography.sizes[24], fontWeight: typography.weights.bold } as const;
export default function ProfileScreen() {
  const { t } = useTranslation();
  const status = useSession((state) => state.status);
  const principal = useSession((state) => state.principal);
  const logout = useSession((state) => state.logout);
  const me = useMe();
  return <Screen scroll><View style={{ gap: spacing[5] }}>
    <Text accessibilityRole="header" style={heading}>{t('nav.profile')}</Text>
    {status === 'guest' ? <Card style={{ gap: spacing[4] }}>
      <Text style={{ color: colors.ink[950], fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{t('gate.profile.title')}</Text>
      <Text style={{ color: colors.ink[700], fontSize: typography.sizes[15] }}>{t('auth.signInHint')}</Text>
      <Button onPress={() => router.push({ pathname: '/auth/login', params: { returnTo: '/profile' } })}>{t('auth.signIn')}</Button>
    </Card> : status === 'authenticated' ? <Card style={{ gap: spacing[4] }}>
      <Text style={{ color: colors.ink[950], fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{me.data?.name ?? t('profile.account')}</Text>
      <Text style={{ color: colors.ink[700], fontSize: typography.sizes[15] }}>{me.data?.email ?? principal?.email}</Text>
      {!!(me.data?.role ?? principal?.role) && <Text style={{ color: colors.ink[700], fontSize: typography.sizes[15] }}>{t(`profile.roles.${me.data?.role ?? principal?.role}`)}</Text>}
      {!!me.data?.entitlements?.plan?.name && <Text style={{ color: colors.ink[700], fontSize: typography.sizes[15] }}>{t('profile.planShort')}: {me.data.entitlements.plan.name}</Text>}
      <ListRow title={t('nav.favorites')} onPress={() => router.push('/favorites')} />
      {me.isError && <Button variant="secondary" onPress={() => { void me.refetch(); }}>{t('common.retry')}</Button>}
      <Button variant="secondary" onPress={() => void logout().catch(() => toast.show(t('profile.signOutError')))}>{t('auth.signOut')}</Button>
    </Card> : null}
  </View></Screen>;
}
