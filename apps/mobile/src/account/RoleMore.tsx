import { router } from 'expo-router';
import { Linking, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useMe } from '../api/client';
import { useSession } from '../auth/session';
import { WEB_URL } from '../config';
import { spacing } from '../theme';
import { AppBar, Button, ListGroup, ListRow, Screen, toast } from '../ui';
import { moreRows } from './model';

export function RoleMore() {
  const { t, i18n } = useTranslation();
  const me = useMe();
  const principal = useSession((state) => state.principal);
  const logout = useSession((state) => state.logout);
  const rows = moreRows(principal?.role ?? 'GUEST');
  return <Screen scroll padded={false}>
    <AppBar title={t('roleShell.more')} safeArea={false} />
    <View style={{ paddingHorizontal: spacing.gutter, gap: spacing[4] }}>
      <ListGroup>
        <ListRow title={me.data?.name ?? t('fields.name')} plain />
        <ListRow title={me.data?.email ?? principal?.email ?? t('fields.email')} plain />
      </ListGroup>
      <ListGroup>
        {rows.includes('account') && <ListRow title={t('account.accountInfo')} onPress={() => router.push('/settings/account')} />}
        {rows.includes('password') && <ListRow title={t('settings.changePassword')} onPress={() => router.push('/settings/password')} />}
        {rows.includes('language') && <ListRow title={t('settings.language')} meta={t(`settings.languages.${i18n.language === 'en' ? 'en' : 'tr'}`)} onPress={() => router.push('/settings/language')} />}
        {rows.includes('privacy') && <ListRow title={t('register.privacyLink')} onPress={() => { void Linking.openURL(`${WEB_URL.replace(/\/$/, '')}/privacy`).catch(() => toast.show(t('common.error'))); }} />}
      </ListGroup>
      {me.isError && <Button variant="secondary" onPress={() => { void me.refetch(); }}>{t('common.retry')}</Button>}
      {rows.includes('signOut') && <Button variant="secondary" onPress={() => { void logout().catch(() => toast.show(t('profile.signOutError'))); }}>{t('auth.signOut')}</Button>}
    </View>
  </Screen>;
}
