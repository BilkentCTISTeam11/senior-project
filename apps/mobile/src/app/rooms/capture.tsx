import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useMe } from '../../api/client';
import { useSession } from '../../auth/session';
import { CaptureNormalizationError } from '../../capture/types';
import { startCapture } from '../../capture/capture';
import { hasCaptureConsent } from '../../capture/flow';
import { sampleScan } from '../../capture/sample';
import { reviewCapture, useCaptureStore } from '../../capture/store';
import { placementSearch } from '../../rooms/placement';
import { spacing } from '../../theme';
import { AppBar, Button, Checkbox, Screen, Spinner, toast } from '../../ui';

export default function Capture() {
  const { place } = useLocalSearchParams<{ place?: string }>();
  const { t, i18n } = useTranslation();
  const status = useSession((s) => s.status);
  const me = useMe();
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const active = hasCaptureConsent(me.data?.consents);
  if (status === 'guest')
    return (
      <Redirect
        href={{
          pathname: '/auth/gate',
          params: { feature: 'rooms', returnTo: `/rooms/capture${placementSearch(place)}` },
        }}
      />
    );
  async function capture(sample: boolean) {
    if (busy || (!active && !accepted)) return;
    if (!me.data?.entitlements.captureEnabled) {
      router.push('/plans?reason=capture');
      return;
    }
    setBusy(true);
    try {
      const existing = useCaptureStore.getState();
      if (existing.input && !sample) useCaptureStore.setState({ consent: accepted });
      else
        reviewCapture(
          sample ? sampleScan() : await startCapture(),
          accepted,
          t('capture.defaultName', { date: new Date().toLocaleDateString(i18n.language) }),
        );
      router.replace(`/rooms/capture-review${placementSearch(place)}`);
    } catch (error) {
      const normalizerCode = error instanceof CaptureNormalizationError ? error.code : undefined;
      const messageKey =
        normalizerCode === 'NO_FLOOR' ||
        normalizerCode === 'TOO_COMPLEX' ||
        normalizerCode === 'INVALID_POLYGON'
          ? `capture.errors.${normalizerCode}`
          : error instanceof Error && error.message === 'UNSUPPORTED'
            ? 'capture.unsupported'
            : 'capture.scanError';
      toast.show(t(messageKey));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Screen scroll>
      <AppBar title={t('capture.title')} back safeArea={false} />
      <View style={{ gap: spacing[4] }}>
        <Text>{t('capture.consentBody')}</Text>
        {me.isPending ? (
          <Spinner />
        ) : me.isError ? (
          <Button
            onPress={() => {
              void me.refetch();
            }}
          >
            {t('common.retry')}
          </Button>
        ) : (
          <>
            {!active && (
              <Checkbox
                testID="capture-consent"
                checked={accepted}
                onChange={setAccepted}
                label={t('capture.accept')}
              />
            )}
            <Button
              testID="capture-start"
              loading={busy}
              disabled={!active && !accepted}
              onPress={() => {
                void capture(false);
              }}
            >
              {t(useCaptureStore.getState().input ? 'capture.continueReview' : 'capture.start')}
            </Button>
            {__DEV__ && (
              <Button
                testID="capture-sample"
                variant="secondary"
                disabled={busy || (!active && !accepted)}
                onPress={() => {
                  void capture(true);
                }}
              >
                {t('capture.sample')}
              </Button>
            )}
          </>
        )}
      </View>
    </Screen>
  );
}
