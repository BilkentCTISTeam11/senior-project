import Constants from 'expo-constants';
import { router } from 'expo-router';
import { useState } from 'react';
import { Modal, Platform, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { withdrawCaptureConsent } from '../../capture/capture.api';
import { captureConsentRequiredVersion, hasActiveCaptureConsent, hasCurrentCaptureConsent } from '../../capture/flow';
import { CAPTURE_CONSENT_TEXT_VERSION } from '../../i18n';
import { useCaptureStore } from '../../capture/store';
import { deleteRoomScans, usePurgeWithdrawnRoomScans } from '../../capture/rawScans';
import { purgeHomeCaptures } from '../../capture/homeCaptureControl';
import { deleteProductDepthRecordings } from '../../objectCapture/depthCapture';
import { DetectorConsentSettings } from '../../capture/DetectorConsentSettings';
import { detectorConsentRowsShown } from '../../capture/DetectorConsentSettings';
import { useSession } from '../../auth/session';
import { capabilityClass } from '../../capabilities';
import { useMe } from '../../api/client';
import { colors, spacing, typography } from '../../theme';
import { AppBar, Button, Card, ListGroup, ListRow, Screen, toast } from '../../ui';

export default function Settings() {
  const { t, i18n } = useTranslation();
  const me = useMe();
  const ownerKey = useSession((state) => state.principal?.id);
  const showRawScans = Platform.OS === 'ios' && capabilityClass === 'A';
  const activeConsent = hasActiveCaptureConsent(me.data?.consents);
  const newestActiveConsent = me.data?.consents.find((c) => c.type === 'CAPTURE' && c.withdrawnAt === null);
  const requiredVersion = captureConsentRequiredVersion(me.data);
  const outdatedConsent = activeConsent && !hasCurrentCaptureConsent(me.data?.consents, requiredVersion);
  const consentDate = newestActiveConsent ? t('capture.consentGiven', { date: new Date(newestActiveConsent.grantedAt).toLocaleDateString(i18n.language) }) : '';
  const consentNotice = requiredVersion > CAPTURE_CONSENT_TEXT_VERSION ? t('capture.updateRequired')
    : outdatedConsent ? t('capture.consentNeedsConfirmation') : '';
  usePurgeWithdrawnRoomScans(me.data?.consents);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  async function withdraw() {
    if (busy) return;
    setBusy(true);
    try {
      if (ownerKey) {
        const before = Date.now();
        const results = await Promise.allSettled([deleteRoomScans(ownerKey, before), purgeHomeCaptures(ownerKey, before),
          // OC-12 P2.5 review I3: and every product capture recording of this owner.
          deleteProductDepthRecordings(ownerKey)]);
        if (results.some((result) => result.status === 'rejected') && useSession.getState().principal?.id === ownerKey) {
          toast.show(t('common.error'));
        }
      }
      if (useSession.getState().principal?.id !== ownerKey) return;
      await withdrawCaptureConsent();
      if (useSession.getState().principal?.id === ownerKey) {
        useCaptureStore.setState({ consent: false });
        setConfirm(false);
      }
    } catch {
      toast.show(t('common.error'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Screen scroll padded={false}>
      <AppBar title={t('settings.title')} back safeArea={false} />
      <View style={{ paddingHorizontal: spacing.gutter, gap: spacing[4] }}>
        <Text accessibilityRole="header" style={{ color: colors.ink[700], fontWeight: typography.weights.semibold }}>
          {t('profile.account')}
        </Text>
        <ListGroup>
          <ListRow
            title={t('account.accountInfo')}
            onPress={() => router.push('/settings/account')}
          />
          {me.data?.role === 'END_USER' && (
            <ListRow title={t('profile.plan')} onPress={() => router.push('/plans')} />
          )}
          <ListRow
            title={t('settings.changePassword')}
            onPress={() => router.push('/settings/password')}
          />
          {me.data?.role === 'END_USER' && (
            <ListRow title={t('settings.deleteAccount')} onPress={() => router.push('/settings/delete-account')} />
          )}
        </ListGroup>
        <Text accessibilityRole="header" style={{ color: colors.ink[700], fontWeight: typography.weights.semibold }}>
          {t('account.appSection')}
        </Text>
        <ListGroup>
          <ListRow
            title={t('settings.language')}
            meta={t(`settings.languages.${i18n.language === 'en' ? 'en' : 'tr'}`)}
            onPress={() => router.push('/settings/language')}
          />
          <ListRow
            title={t('account.version')}
            meta={Constants.expoConfig?.version ?? '0.1.0'}
            plain
          />
        </ListGroup>
        {!!me.data?.consents.length && (
          <>
            <Text accessibilityRole="header" style={{ color: colors.ink[700], fontWeight: typography.weights.semibold }}>
              {t('consentHistory.title')}
            </Text>
            {me.data.consents.map(({ type, grantedAt, withdrawnAt }, index) => (
              <Card key={index}>
                <Text style={{ fontWeight: typography.weights.semibold }}>{t(`consentHistory.types.${type}`, { defaultValue: type })}</Text>
                <Text>{t('consentHistory.granted', { date: new Date(grantedAt).toLocaleDateString(i18n.language) })}</Text>
                <Text>{withdrawnAt ? t('consentHistory.withdrawn', { date: new Date(withdrawnAt).toLocaleDateString(i18n.language) }) : t('consentHistory.active')}</Text>
              </Card>
            ))}
          </>
        )}
        {(activeConsent || showRawScans || detectorConsentRowsShown(me.data)) && (
          <>
            <Text accessibilityRole="header" style={{ color: colors.ink[700], fontWeight: typography.weights.semibold }}>
              {t('capture.privacy')}
            </Text>
            <ListGroup>
              {activeConsent && (
                <ListRow
                  title={t('capture.settingsConsent')}
                  subtitle={[consentDate, consentNotice].filter(Boolean).join('\n')}
                  meta={t('capture.withdraw')}
                  onPress={() => setConfirm(true)}
                />
              )}
              <DetectorConsentSettings me={me.data} />
              {showRawScans && (
                <ListRow
                  title={t('rawScans.title')}
                  onPress={() => router.push('/settings/raw-scans')}
                />
              )}
            </ListGroup>
          </>
        )}
      </View>
      <Modal
        visible={confirm}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!busy) setConfirm(false);
        }}
      >
        <View
          accessibilityViewIsModal
          style={{
            flex: 1,
            justifyContent: 'center',
            padding: spacing.gutter,
            backgroundColor: '#0008',
          }}
        >
          <Card style={{ gap: spacing[4] }}>
            <Text>{t('capture.withdrawConfirm')}</Text>
            <Button
              variant="danger"
              loading={busy}
              onPress={() => {
                void withdraw();
              }}
            >
              {t('capture.withdraw')}
            </Button>
            <Button variant="secondary" disabled={busy} onPress={() => setConfirm(false)}>
              {t('common.cancel')}
            </Button>
          </Card>
        </View>
      </Modal>
    </Screen>
  );
}
