import type { Me } from '@keyif/api-client';
import { useEffect, useRef, useState } from 'react';
import { Modal, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import { colors, spacing, typography } from '../theme';
import { Button, Card, ListRow, toast } from '../ui';
import { announce, focusAccessibility } from '../ui/announce';
import { ErrorText } from '../ui/ErrorText';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { DetectorConsentCard } from './DetectorConsentCard';
import { Bullet } from './LegalText';
import {
  consentCurrent, consentUpdateRequired, DETECTOR_CONSENT_TYPES, detectorAccountFlagged, PREREQUISITE, type DetectorConsentType,
} from './detectorConsent';
import { consentErrorKey, markWithdrawnInCache, withdrawDetectorConsent } from './detectorConsent.api';
import { purgeLocalForWithdrawal } from './detectorConsentPurge';
import { withdrawalEnded, withdrawalStarted } from './detectorState';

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
  const [grantBusy, setGrantBusy] = useState(false);
  const dialogHeading = useRef<Text>(null);
  const resultText = useRef<Text>(null);
  // The delayed result focus/announcement belongs to this screen: it is cleared when the screen goes, and never scheduled after.
  const mounted = useRef(true);
  const resultTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (resultTimer.current) clearTimeout(resultTimer.current);
      resultTimer.current = null;
    };
  }, []);
  if (!detectorAccountFlagged(me)) return null;
  const focus = (target: Text | null) => focusAccessibility(target);

  async function withdraw(type: DetectorConsentType) {
    const owner = useSession.getState().principal?.id;
    if (!owner || busy) return;
    setBusy(true);
    setError(null);
    setResult(null);
    let ended = false;
    // First of all: running uploads read the `/me` cache and stop at once. The mark is provisional (the sweep waits while it lives); a
    // failure refetches `/me` and never restores a snapshot. The server comes before the phone's own purge: a failed call (offline,
    // 5xx) must not leave a consent that still stands with its data gone.
    withdrawalStarted();
    try {
      await markWithdrawnInCache(type);
      const purge = await withdrawDetectorConsent(type);
      withdrawalEnded();
      ended = true;
      if (useSession.getState().principal?.id !== owner) return;
      const local = await purgeLocalForWithdrawal(owner, type);
      if (!local) toast.show(t('common.error'));
      const message = t(`consent.legal.after.${purge}`);
      setResult(message);
      setWithdrawing(null);
      // After the dialog is gone (its dismissal would swallow an immediate announcement); focus follows the message.
      if (!mounted.current) return;
      if (resultTimer.current) clearTimeout(resultTimer.current);
      resultTimer.current = setTimeout(() => { resultTimer.current = null; focus(resultText.current); announce(message); }, 700);
    } catch (failure) {
      if (!ended) withdrawalEnded();
      void queryClient.invalidateQueries({ queryKey: ['me'] });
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
        const blocked = !current && !update && !canGrant;
        const subtitle = current && given ? t('consent.status.given', { date: new Date(given.grantedAt).toLocaleDateString(i18n.language) })
          : update ? t('consent.status.update')
            : blocked ? `${t('consent.status.notGiven')}\n${t('consent.errors.prerequisite')}`
              : given ? t('consent.status.reconsent') : t('consent.status.notGiven');
        const onPress = given ? () => { setError(null); setWithdrawing(type); } : canGrant ? () => { setResult(null); setGranting(type); } : undefined;
        return (
          <ListRow
            key={type}
            title={t(`consent.rows.${type}`)}
            subtitle={subtitle}
            meta={given ? t('consent.withdraw') : canGrant ? t('consent.allow') : undefined}
            accessibilityHint={given ? t('consent.withdrawHint') : canGrant ? t('consent.grantHint') : undefined}
            onPress={onPress}
            plain={!onPress}
          />
        );
      })}
      {result && (
        <View style={{ padding: spacing[4] }}>
          <Text ref={resultText} testID="consent-withdraw-result" accessibilityLiveRegion="polite" accessibilityLanguage="tr" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontSize: typography.sizes[14] }}>
            {result}
          </Text>
        </View>
      )}
      <Modal visible={granting !== null} transparent animationType="fade" onRequestClose={() => { if (!grantBusy) setGranting(null); }}>
        <View accessibilityViewIsModal style={{ flex: 1, justifyContent: 'center', backgroundColor: '#0008' }}>
          <ScrollView contentContainerStyle={{ padding: spacing.gutter, justifyContent: 'center', flexGrow: 1 }}>
            {granting && <DetectorConsentCard testID="consent-settings-card" type={granting} me={me} focusOnMount onBusyChange={setGrantBusy} onDismiss={() => setGranting(null)} onGranted={() => setGranting(null)} />}
          </ScrollView>
        </View>
      </Modal>
      <Modal visible={withdrawing !== null} transparent animationType="fade" onRequestClose={() => { if (!busy) setWithdrawing(null); }} onShow={() => focus(dialogHeading.current)}>
        <View accessibilityViewIsModal style={{ flex: 1, backgroundColor: '#0008' }}>
         <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: spacing.gutter }}>
          {withdrawing && (
            <Card testID="consent-withdraw-dialog" style={{ gap: spacing[3] }}>
              {!i18n.language.startsWith('tr') && <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700], fontSize: typography.sizes[13] }}>{t('consent.turkishOnly')}</Text>}
              <Text accessibilityLanguage="tr" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.danger, fontSize: typography.sizes[13], fontWeight: typography.weights.semibold }}>{t('consent.legal.draft')}</Text>
              <Text ref={dialogHeading} accessibilityRole="header" accessibilityLanguage="tr" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontSize: typography.sizes[17], fontWeight: typography.weights.semibold }}>
                {t(`consent.legal.withdraw.${withdrawing}.title`)}
              </Text>
              {(t(`consent.legal.withdraw.${withdrawing}.items`, { returnObjects: true }) as unknown as string[]).map((item, index) => (
                <Bullet key={index} language="tr">{item}</Bullet>
              ))}
              <ErrorText testID="consent-withdraw-error" style={{ color: colors.danger }}>{error}</ErrorText>
              <Button testID="consent-withdraw-confirm" variant="danger" loading={busy} onPress={() => { void withdraw(withdrawing); }}>{t('consent.withdraw')}</Button>
              <Button testID="consent-withdraw-cancel" variant="secondary" disabled={busy} onPress={() => setWithdrawing(null)}>{t('consent.cancel')}</Button>
            </Card>
          )}
         </ScrollView>
        </View>
      </Modal>
    </>
  );
}
