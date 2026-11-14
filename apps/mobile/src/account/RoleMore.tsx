import { router } from 'expo-router';
import { useState } from 'react';
import { Linking, Modal, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useMe } from '../api/client';
import { useSession } from '../auth/session';
import { WEB_URL } from '../config';
import { spacing } from '../theme';
import { activeObjectCaptureGrant, objectCaptureFeatureOn, withdrawObjectCaptureConsent } from '../objectCapture/consent';
import { purgeLocalEvidence } from '../objectCapture/evidenceUpload';
import { AppBar, Button, Card, ListGroup, ListRow, Screen, toast } from '../ui';
import { moreRows } from './model';

export function RoleMore() {
  const { t, i18n } = useTranslation();
  const me = useMe();
  const principal = useSession((state) => state.principal);
  const logout = useSession((state) => state.logout);
  const rows = moreRows(principal?.role ?? 'GUEST');
  // OC-06 06b: the scan-photos consent of this person. Shown while the feature is on, and always while a grant is
  // active, so that a grant can be taken back whatever the vendor's status.
  const grant = principal?.role === 'VENDOR_USER' ? activeObjectCaptureGrant(me.data) : null;
  const scanPhotos = principal?.role === 'VENDOR_USER' && (!!grant || objectCaptureFeatureOn(me.data));
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  async function withdraw() {
    const userId = principal?.id;
    if (busy || !userId) return;
    setBusy(true);
    try {
      await withdrawObjectCaptureConsent();
      // The server has expired the stored photos; the ones still on this phone go now.
      await purgeLocalEvidence(userId);
      setConfirm(false);
    } catch { toast.show(t('common.error')); }
    finally { setBusy(false); }
  }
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
      {scanPhotos && <ListGroup>
        {grant
          ? <ListRow title={t('objectCapture.consent.row')} subtitle={t('capture.consentGiven', { date: new Date(grant.grantedAt).toLocaleDateString(i18n.language) })}
              meta={t('capture.withdraw')} onPress={() => setConfirm(true)} />
          : <ListRow title={t('objectCapture.consent.row')} subtitle={t('objectCapture.consent.rowOff')} plain />}
      </ListGroup>}
      {me.isError && <Button variant="secondary" onPress={() => { void me.refetch(); }}>{t('common.retry')}</Button>}
      {rows.includes('signOut') && <Button variant="secondary" onPress={() => { void logout().catch(() => toast.show(t('profile.signOutError'))); }}>{t('auth.signOut')}</Button>}
    </View>
    <Modal visible={confirm} transparent animationType="fade" onRequestClose={() => { if (!busy) setConfirm(false); }}>
      <View accessibilityViewIsModal style={{ flex: 1, justifyContent: 'center', padding: spacing.gutter, backgroundColor: '#0008' }}>
        <Card style={{ gap: spacing[4] }}>
          <Text>{t('objectCapture.consent.withdrawConfirm')}</Text>
          <Button variant="danger" loading={busy} accessibilityLabel={t('capture.withdraw')} onPress={() => { void withdraw(); }}>{t('capture.withdraw')}</Button>
          <Button variant="secondary" disabled={busy} accessibilityLabel={t('common.cancel')} onPress={() => setConfirm(false)}>{t('common.cancel')}</Button>
        </Card>
      </View>
    </Modal>
  </Screen>;
}
