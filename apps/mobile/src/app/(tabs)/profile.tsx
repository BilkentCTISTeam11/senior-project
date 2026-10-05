import { ApiError } from '@keyif/api-client';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { resendVerification } from '../../account/account.api';
import { notificationsFor, profileRows } from '../../account/model';
import { useMe } from '../../api/client';
import { useSession } from '../../auth/session';
import { useUnreadCount } from '../../messaging/messaging.api';
import { colors, radii, spacing, typography } from '../../theme';
import { Button, Card, ListGroup, ListRow, Screen, toast } from '../../ui';

export default function ProfileScreen() {
  const { t } = useTranslation();
  const status = useSession((state) => state.status);
  const principal = useSession((state) => state.principal);
  const logout = useSession((state) => state.logout);
  const me = useMe();
  const unread = useUnreadCount();
  const refetchMe = me.refetch;
  const [resendSeconds, setResendSeconds] = useState(0);
  const [resending, setResending] = useState(false);
  const resendUntil = useRef(0);
  const resendPending = useRef(false);
  useFocusEffect(useCallback(() => {
    if (status === 'authenticated') void refetchMe();
  }, [status, refetchMe]));
  useEffect(() => {
    if (resendSeconds <= 0) return;
    const timer = setInterval(() => setResendSeconds(Math.max(0, Math.ceil((resendUntil.current - Date.now()) / 1000))), 1000);
    return () => clearInterval(timer);
  }, [resendSeconds]);
  async function resend() {
    if (resendPending.current || Date.now() < resendUntil.current) return;
    resendPending.current = true;
    resendUntil.current = Date.now() + 60_000;
    setResendSeconds(60);
    setResending(true);
    try { await resendVerification(); toast.show(t('account.verificationResent')); }
    catch (error) {
      toast.show(error instanceof ApiError && (error.statusCode === 429 || error.code === 'THROTTLED')
        ? t('account.verificationThrottled') : t('common.error'));
    } finally { resendPending.current = false; setResending(false); }
  }
  const role = me.data?.role ?? principal?.role ?? 'GUEST';
  const rows: readonly string[] = profileRows(role);
  const notifications = notificationsFor(me.data, unread.data?.unread ?? 0);
  const rooms = me.data?.entitlements.rooms;
  return <Screen scroll><View style={{ gap: spacing[5], paddingBottom: spacing[12] + 76 }}>
    <Text accessibilityRole="header" style={{ color: colors.ink[950], fontSize: typography.sizes[24], fontWeight: typography.weights.bold }}>{t('nav.profile')}</Text>
    {status === 'guest' ? <Card style={{ gap: spacing[4] }}>
      <Text style={{ color: colors.ink[950], fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{t('gate.profile.title')}</Text>
      <Text style={{ color: colors.ink[700], fontSize: typography.sizes[15] }}>{t('auth.signInHint')}</Text>
      <Button block onPress={() => router.push({ pathname: '/auth/login', params: { returnTo: '/profile' } })}>{t('auth.signIn')}</Button>
      <Button block variant="secondary" onPress={() => router.push({ pathname: '/auth/register', params: { returnTo: '/profile' } })}>{t('auth.register')}</Button>
    </Card> : status === 'authenticated' ? <>
      <Card style={{ gap: spacing[2] }}>
        <View style={{ height: 52, width: 52, borderRadius: radii.pill, backgroundColor: colors.emerald[100], alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ color: colors.emerald[600], fontSize: typography.sizes[24], fontWeight: typography.weights.bold }}>{(me.data?.name ?? principal?.email ?? '?').charAt(0).toUpperCase()}</Text>
        </View>
        <Text style={{ color: colors.ink[950], fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{me.data?.name ?? t('profile.account')}</Text>
        <Text style={{ color: colors.ink[700] }}>{me.data?.email ?? principal?.email}</Text>
        {!!me.data?.entitlements.plan.name && <Text style={{ color: colors.ink[700] }}>{t('profile.planShort')}: {me.data.entitlements.plan.name}{rooms ? ` · ${t('profile.roomsUsed', { used: rooms.used, limit: rooms.limit ?? t('plans.unlimited') })}` : ''}</Text>}
      </Card>
      {me.data && !me.data.emailVerified && <Card style={{ gap: spacing[3], borderColor: colors.copper[500] }}>
        <Text style={{ color: colors.ink[950] }}>{t('profile.verifyPending')}</Text>
        <Button size="sm" variant="secondary" loading={resending} disabled={resendSeconds > 0} onPress={() => { void resend(); }}>{resendSeconds > 0 ? t('account.resendIn', { seconds: resendSeconds }) : t('account.resendVerification')}</Button>
      </Card>}
      <ListGroup><ListRow title={`${t('profile.notifications')}${notifications.length > 0 ? ` · ${notifications.length}` : ''}`} onPress={() => router.push('/notifications')} /></ListGroup>
      <Text style={{ color: colors.ink[500], fontWeight: typography.weights.semibold }}>{t('profile.account')}</Text>
      <ListGroup>
        {rows.includes('settings') && <ListRow title={t('profile.settings')} onPress={() => router.push('/settings')} />}
        {rows.includes('plans') && <ListRow title={t('profile.plan')} onPress={() => router.push('/plans')} />}
      </ListGroup>
      <Text style={{ color: colors.ink[500], fontWeight: typography.weights.semibold }}>{t('profile.myContent')}</Text>
      <ListGroup><ListRow title={t('nav.favorites')} onPress={() => router.push('/favorites')} /><ListRow title={t('rooms.showIntroduction')} onPress={() => router.push('/rooms/onboarding')} /></ListGroup>
      {role === 'VENDOR_USER' && <>
        <Text style={{ color: colors.ink[500], fontWeight: typography.weights.semibold }}>{t('account.vendorSection')}</Text>
        <ListGroup><ListRow title={t('account.vendorStatus', { status: t(`account.vendorStatuses.${me.data?.vendor?.status ?? 'PENDING'}`) })} plain /></ListGroup>
      </>}
      {me.isError && <Button variant="secondary" onPress={() => { void me.refetch(); }}>{t('common.retry')}</Button>}
      <Button variant="secondary" onPress={() => void logout().catch(() => toast.show(t('profile.signOutError')))}>{t('auth.signOut')}</Button>
    </> : null}
  </View></Screen>;
}
