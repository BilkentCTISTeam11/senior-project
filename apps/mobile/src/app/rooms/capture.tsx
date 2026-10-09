import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useMe } from '../../api/client';
import { useSession } from '../../auth/session';
import { CaptureNormalizationError } from '../../capture/types';
import { captureNativeErrorCode, startCapture } from '../../capture/capture';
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
  const captureRunning = useRef(false);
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
    if (captureRunning.current || (!active && !accepted)) return;
    if (!me.data?.entitlements.captureEnabled) {
      router.push('/plans?reason=capture');
      return;
    }
    const principalId = useSession.getState().principal?.id;
    captureRunning.current = true;
    setBusy(true);
    let rawScanKept = false;
    try {
      const existing = useCaptureStore.getState();
      if (existing.input && !sample) useCaptureStore.setState({ consent: accepted });
      else {
        const { scan, rawScan } = sample
          ? { scan: sampleScan(), rawScan: null }
          : await startCapture();
        rawScanKept = rawScan !== null;
        // A native scan can outlive the authenticated screen/session that started it.
        if (useSession.getState().principal?.id !== principalId) return;
        reviewCapture(
          scan,
          accepted,
          t('capture.defaultName', { date: new Date().toLocaleDateString(i18n.language) }),
          rawScan?.id ?? null,
        );
      }
      router.replace(`/rooms/capture-review${placementSearch(place)}`);
    } catch (error) {
      if (useSession.getState().principal?.id !== principalId) return;
      const nativeCode = captureNativeErrorCode(error);
      if (nativeCode === 'CANCELLED') return;
      const normalizerCode = error instanceof CaptureNormalizationError ? error.code : undefined;
      const messageKey =
        normalizerCode === 'NO_FLOOR' ||
        normalizerCode === 'TOO_COMPLEX' ||
        normalizerCode === 'INVALID_POLYGON'
          ? `capture.errors.${normalizerCode}`
          : nativeCode === 'UNSUPPORTED'
            ? 'capture.unsupported'
            : nativeCode === 'CAMERA_DENIED' ||
                nativeCode === 'INTERRUPTED' ||
                nativeCode === 'BUSY' ||
                nativeCode === 'PROCESSING_FAILED'
              ? `capture.errors.${nativeCode}`
              : 'capture.scanError';
      toast.show(
        t(messageKey) + (normalizerCode && rawScanKept ? ` ${t('capture.rawScanKept')}` : ''),
      );
    } finally {
      captureRunning.current = false;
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
