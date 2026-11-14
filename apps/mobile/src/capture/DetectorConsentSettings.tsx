import type { Me } from '@keyif/api-client';
import { useState } from 'react';
import { Modal, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSession } from '../auth/session';
import { colors, spacing, typography } from '../theme';
import { Button, Card, ListRow, toast } from '../ui';
import { announce } from '../ui/announce';
import { ErrorText } from '../ui/ErrorText';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { DetectorConsentCard } from './DetectorConsentCard';
import {
  consentCurrent, consentUpdateRequired, DETECTOR_CONSENT_TYPES, detectorAccountFlagged, PREREQUISITE, type DetectorConsentType,
} from './detectorConsent';
import { consentErrorKey, markWithdrawnInCache, withdrawDetectorConsent } from './detectorConsent.api';
import { purgeLocalForWithdrawal } from './detectorConsentPurge';

/**
 * M9-3c: one Settings row per detector consent (TRAINING is 3t). A granted row withdraws through the T5 confirmation; a missing one
 * opens the same card as the capture screen when its prerequisite is current. Rendered inside the Privacy group, flagged accounts only.
 */
export function DetectorConsentSettings({ me }: { me: Me | undefined }) {
  const { t, i18n } = useTranslation();
  const [granting, setGranting] = useState<DetectorConsentType | null>(null);
  const [withdrawing, setWithdrawing] = useState<DetectorConsentType | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  if (!detectorAccountFlagged(me)) return null;

  async function withdraw(type: DetectorConsentType) {
    const owner = useSession.getState().principal?.id;
    if (!owner || busy) return;
    setBusy(true);
    setError(null);
    // First of all: running uploads read the `/me` cache and stop at once; undone if the API call fails.
    const undo = markWithdrawnInCache(type);
    try {
      // The CAPTURE pattern: the phone's own copies first, then the server (which cascades and purges its side).
      const local = await purgeLocalForWithdrawal(owner, type);
      if (useSession.getState().principal?.id !== owner) return;
      if (!local) toast.show(t('common.error'));
      const purge = await withdrawDetectorConsent(type);
      if (useSession.getState().principal?.id !== owner) return;
      const message = t(`consent.legal.after.${purge}`);
      setResult(message);
      announce(message);
      setWithdrawing(null);
    } catch (failure) {
      undo();
      const key = consentErrorKey(failure);
      setError(t(key === 'generic' ? 'consent.errors.withdrawGeneric' : `consent.errors.${key}`));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {DETECTOR_CONSENT_TYPES.map((type) => {
        const current = consentCurrent(me, type);
        const given = me?.consents.find((c) => c.type === type && !c.withdrawnAt);
        const prerequisite = PREREQUISITE[type];
        const update = consentUpdateRequired(me, type);
        const canGrant = !current && !update && (!prerequisite || consentCurrent(me, prerequisite));
        const subtitle = current && given ? t('consent.status.given', { date: new Date(given.grantedAt).toLocaleDateString(i18n.language) })
          : update ? t('consent.status.update')
            : given ? t('consent.status.reconsent') : t('consent.status.notGiven');
        const onPress = current ? () => { setError(null); setWithdrawing(type); } : canGrant ? () => setGranting(type) : undefined;
        return (
          <ListRow
            key={type}
            title={t(`consent.rows.${type}`)}
            subtitle={subtitle}
            meta={current ? t('consent.withdraw') : canGrant ? t('consent.allow') : undefined}
            onPress={onPress}
            plain={!onPress}
          />
        );
      })}
      {result && (
        <View style={{ padding: spacing[4] }}>
          <Text testID="consent-withdraw-result" accessibilityRole="alert" accessibilityLiveRegion="polite" accessibilityLanguage="tr" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontSize: typography.sizes[14] }}>
            {result}
          </Text>
        </View>
      )}
      <Modal visible={granting !== null} transparent animationType="fade" onRequestClose={() => setGranting(null)}>
        <View accessibilityViewIsModal style={{ flex: 1, justifyContent: 'center', backgroundColor: '#0008' }}>
          <ScrollView contentContainerStyle={{ padding: spacing.gutter, justifyContent: 'center', flexGrow: 1 }}>
            {granting && <DetectorConsentCard testID="consent-settings-card" type={granting} me={me} onDismiss={() => setGranting(null)} onGranted={() => setGranting(null)} />}
          </ScrollView>
        </View>
      </Modal>
      <Modal visible={withdrawing !== null} transparent animationType="fade" onRequestClose={() => { if (!busy) setWithdrawing(null); }}>
        <View accessibilityViewIsModal style={{ flex: 1, justifyContent: 'center', padding: spacing.gutter, backgroundColor: '#0008' }}>
          {withdrawing && (
            <Card testID="consent-withdraw-dialog" style={{ gap: spacing[3] }}>
              <Text accessibilityRole="header" accessibilityLanguage="tr" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontSize: typography.sizes[17], fontWeight: typography.weights.semibold }}>
                {t(`consent.legal.withdraw.${withdrawing}.title`)}
              </Text>
              {(t(`consent.legal.withdraw.${withdrawing}.items`, { returnObjects: true }) as unknown as string[]).map((item, index) => (
                <Text key={index} accessibilityLanguage="tr" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>• {item}</Text>
              ))}
              <ErrorText testID="consent-withdraw-error">{error}</ErrorText>
              <Button testID="consent-withdraw-confirm" variant="danger" loading={busy} onPress={() => { void withdraw(withdrawing); }}>{t('consent.withdraw')}</Button>
              <Button testID="consent-withdraw-cancel" variant="secondary" disabled={busy} onPress={() => setWithdrawing(null)}>{t('consent.cancel')}</Button>
            </Card>
          )}
        </View>
      </Modal>
    </>
  );
}
