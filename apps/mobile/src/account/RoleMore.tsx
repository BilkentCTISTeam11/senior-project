import { router } from 'expo-router';
import { useState } from 'react';
import { Linking, Modal, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useMe } from '../api/client';
import { useSession } from '../auth/session';
import { WEB_URL } from '../config';
import { spacing } from '../theme';
import { ConsentCard } from '../legal/ConsentCard';
import {
  activeObjectCaptureGrant, grantObjectCaptureConsent, objectCaptureConsentText, objectCaptureFeatureOn, withdrawObjectCaptureConsent,
} from '../objectCapture/consent';
import { purgeLocalEvidence } from '../objectCapture/evidenceUpload';
import { AppBar, Button, Card, ListGroup, ListRow, Screen, toast } from '../ui';
import { moreRows } from './model';
import { SupportRows } from './SupportRows';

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
      // The server has expired the stored photos; the ones still on this phone go now. When they cannot be deleted the
      // dialog stays open: the withdrawal is not reported as finished, and "Withdraw" can be pressed again.
      await purgeLocalEvidence(userId);
      setConfirm(false);
    } catch { toast.show(t('common.error')); }
    finally { setBusy(false); }
  }
  // A vendor who went on without consent can give it here later: the row opens the same card as the scan flow.
  const consentText = scanPhotos && !grant && objectCaptureFeatureOn(me.data) ? objectCaptureConsentText(me.data, i18n.language) : null;
  const [asking, setAsking] = useState(false);
  const [grantError, setGrantError] = useState<string | null>(null);
  async function give() {
    if (busy || !consentText) return;
    setBusy(true); setGrantError(null);
    try { await grantObjectCaptureConsent(consentText); setAsking(false); }
    catch { setGrantError(t('objectCapture.consent.grantFailed')); }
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
        <SupportRows privacy={false} />
        {rows.includes('privacy') && <ListRow title={t('register.privacyLink')} onPress={() => { void Linking.openURL(`${WEB_URL.replace(/\/$/, '')}/privacy`).catch(() => toast.show(t('common.error'))); }} />}
      </ListGroup>
      {scanPhotos && <ListGroup>
        {grant
          ? <ListRow title={t('objectCapture.consent.row')} subtitle={t('capture.consentGiven', { date: new Date(grant.grantedAt).toLocaleDateString(i18n.language) })}
              meta={t('capture.withdraw')} onPress={() => setConfirm(true)} />
          : consentText
            ? <ListRow title={t('objectCapture.consent.row')} subtitle={t('objectCapture.consent.rowOff')} meta={t('objectCapture.consent.rowGive')}
                onPress={() => { setGrantError(null); setAsking(true); }} />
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
    <Modal visible={asking && !!consentText} animationType="slide" onRequestClose={() => { if (!busy) setAsking(false); }}>
      <ScrollView accessibilityViewIsModal contentContainerStyle={{ padding: spacing.gutter, paddingVertical: spacing[8], gap: spacing[4] }}>
        {consentText && <ConsentCard testID="more-consent" text={consentText} busy={busy} error={grantError}
          labels={{ checkbox: t('objectCapture.consent.checkbox'), grant: t('objectCapture.consent.rowGive'),
            decline: t('common.cancel'), draft: t('objectCapture.consent.draft') }}
          onGrant={() => { void give(); }} onDecline={() => setAsking(false)} />}
      </ScrollView>
    </Modal>
  </Screen>;
}
