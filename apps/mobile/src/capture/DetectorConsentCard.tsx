import type { Me } from '@keyif/api-client';
import { useEffect, useRef, useState } from 'react';
import { InteractionManager, Linking, Platform, Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { queryClient } from '../api/queryClient';
import { WEB_URL } from '../config';
import { colors, spacing, typography } from '../theme';
import { Button, Card } from '../ui';
import { announceAfter, focusAccessibility } from '../ui/announce';
import { ErrorText } from '../ui/ErrorText';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { consentText, consentUpdateRequired, type DetectorConsentType } from './detectorConsent';
import { consentErrorKey, grantDetectorConsent } from './detectorConsent.api';
import { syncDetectorModel } from './detectorModel';
import { LegalText } from './LegalText';

/**
 * M9-3c: one optional consent card (T2 DETECTOR, T3 OBJECT_PHOTOS, T3b OBJECT_PHOTOS_GEN). The text is the `@keyif/legal` Turkish text,
 * granted with its version and sha256. "Şimdi değil" only closes the card (the caller decides how long); nothing is stored or sent.
 */
export function DetectorConsentCard({ type, me, onDismiss, onGranted, onBusyChange, focusOnMount = false, testID }: {
  type: DetectorConsentType;
  me: Me | undefined;
  onDismiss: () => void;
  onGranted?: () => void;
  /** Lets a hosting modal ignore its back button while the grant request runs. */
  onBusyChange?: (busy: boolean) => void;
  /** Move VoiceOver focus to the heading when the card appears (after the previous card was granted). */
  focusOnMount?: boolean;
  testID?: string;
}) {
  const { t, i18n } = useTranslation();
  const text = consentText(type);
  const [outdated, setOutdated] = useState(false);
  const updateRequired = outdated || consentUpdateRequired(me, type);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const heading = useRef<Text>(null);
  const busyRef = useRef(false);
  useEffect(() => {
    if (!focusOnMount || (Platform.OS !== 'ios' && Platform.OS !== 'android')) return;
    const task = InteractionManager.runAfterInteractions(() => focusAccessibility(heading.current));
    return () => task.cancel();
  }, [focusOnMount]);
  if (!text) return null;

  async function grant() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    onBusyChange?.(true);
    setError(null);
    try {
      await grantDetectorConsent(type);
      // The weights are downloaded only once DETECTOR and OBJECT_PHOTOS are both current: the sync re-checks `/me` and does nothing (it
      // clears) after DETECTOR alone, and starts after OBJECT_PHOTOS.
      if (type === 'DETECTOR' || type === 'OBJECT_PHOTOS') void syncDetectorModel(queryClient.getQueryData<Me>(['me']));
      // After the focus move to the next card (which would otherwise cut it off). The card often closes right after a grant, so the
      // announcement is not tied to it: it runs on a tracked timer (cancelled by the test setup, never left pending).
      announceAfter(t('consent.saved'), 600, { android: true });
      onGranted?.();
    } catch (failure) {
      const key = consentErrorKey(failure);
      // The account lost the flag, or the chain moved: `/me` decides what is shown next.
      // The server refuses this text version for good: stop offering the grant.
      if (key === 'outdated') setOutdated(true);
      if (key === 'disabled' || key === 'prerequisite') void queryClient.invalidateQueries({ queryKey: ['me'] });
      setError(t(`consent.errors.${key}`));
    } finally {
      busyRef.current = false;
      setBusy(false);
      onBusyChange?.(false);
    }
  }
  const turkishOnly = !i18n.language.startsWith('tr');
  return (
    <Card testID={testID} style={{ gap: spacing[3] }}>
      {turkishOnly && <Text testID={`${testID ?? 'consent'}-turkish-only`} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700], fontSize: typography.sizes[13] }}>{t('consent.turkishOnly')}</Text>}
      {text.draft && <Text testID={`${testID ?? 'consent'}-draft`} accessibilityLanguage="tr" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.danger, fontSize: typography.sizes[13], fontWeight: typography.weights.semibold }}>{t('consent.legal.draft')}</Text>}
      <LegalText markdown={text.markdown} language="tr" headingRef={heading} />
      <Pressable
        testID={`${testID ?? 'consent'}-privacy`}
        accessibilityRole="link"
        accessibilityHint={t('consent.privacyHint')}
        hitSlop={8}
        onPress={() => { Linking.openURL(`${WEB_URL}/privacy`).catch(() => setError(t('consent.errors.generic'))); }}
        style={{ minHeight: 44, justifyContent: 'center' }}
      >
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.emerald[600], textDecorationLine: 'underline', fontSize: typography.sizes[14] }}>{t('consent.privacyLink')}</Text>
      </Pressable>
      {updateRequired && <Text testID={`${testID ?? 'consent'}-update`} accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.danger }}>{t('consent.updateRequired')}</Text>}
      <ErrorText testID={`${testID ?? 'consent'}-error`} style={{ color: colors.danger }}>{error}</ErrorText>
      <View style={{ gap: spacing[2] }}>
        {!updateRequired && (
          <Button testID={`${testID ?? 'consent'}-allow`} loading={busy} onPress={() => { void grant(); }}>{t('consent.allow')}</Button>
        )}
        <Button testID={`${testID ?? 'consent'}-decline`} variant="secondary" disabled={busy} onPress={onDismiss}>{t('consent.notNow')}</Button>
      </View>
    </Card>
  );
}
