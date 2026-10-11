import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, AppState, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Box, ChevronRight, Compass, Eye, LayoutTemplate } from 'lucide-react-native';
import { useMe } from '../../api/client';
import { useSession } from '../../auth/session';
import { CaptureNormalizationError, type CaptureProbeSetup } from '../../capture/types';
import { captureNativeErrorCode, startCapture } from '../../capture/capture';
import { hasCaptureConsent } from '../../capture/flow';
import { sampleScan } from '../../capture/sample';
import { reviewCapture, useCaptureStore } from '../../capture/store';
import { placementSearch } from '../../rooms/placement';
import { colors, spacing } from '../../theme';
import { MAX_FONT_SCALE } from '../../ui/fontScale';
import { AppBar, Button, Card, Checkbox, Screen, Spinner, toast } from '../../ui';

const probeSetups: CaptureProbeSetup[] = ['off', 'default', 'customSession', 'customSessionRerun'];

const tips = [
  ['curtains', Eye], ['doors', ChevronRight], ['walk', Compass], ['steps', Box], ['zones', LayoutTemplate],
  ['light', Eye], ['corners', Compass], ['mirrors', Eye],
] as const;

export default function Capture() {
  const { place } = useLocalSearchParams<{ place?: string }>();
  const { t, i18n } = useTranslation();
  const status = useSession((s) => s.status);
  const me = useMe();
  const [probe, setProbe] = useState<CaptureProbeSetup>('off');
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const captureRunning = useRef(false);
  const pendingAnnounce = useRef<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active' && pendingAnnounce.current) {
        const text = pendingAnnounce.current;
        pendingAnnounce.current = null;
        AccessibilityInfo.announceForAccessibility(text);
      }
    });
    return () => subscription.remove();
  }, []);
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
    pendingAnnounce.current = null;
    setMessage(null);
    captureRunning.current = true;
    setBusy(true);
    let rawScanKept = false;
    try {
      const existing = useCaptureStore.getState();
      if (existing.input && !sample) useCaptureStore.setState({ consent: accepted });
      else {
        const { scan, rawScan } = sample
          ? { scan: sampleScan(), rawScan: null }
          : await startCapture(__DEV__ ? { probe } : undefined);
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
                nativeCode === 'PROCESSING_FAILED' ||
                nativeCode === 'SCENE_TOO_LARGE' ||
                nativeCode === 'TOO_HOT' ||
                nativeCode === 'TRACKING_LOST'
              ? `capture.errors.${nativeCode}`
              : 'capture.scanError';
      const text = t(messageKey) + (normalizerCode && rawScanKept ? ` ${t('capture.rawScanKept')}` : '');
      pendingAnnounce.current = AppState.currentState === 'active' ? null : text;
      setMessage(text);
      if (AppState.currentState === 'active') toast.show(text);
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
        <Card testID="capture-tips" style={{ gap: spacing[3] }}>
          <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: '600' }}>
            {t('capture.tips.title')}
          </Text>
          {tips.map(([key, Icon]) => {
            const text = t(`capture.tips.${key}`);
            return (
              <View key={key} accessible accessibilityLabel={text} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing[3] }}>
                <View testID={`capture-tip-icon-${key}`} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
                  <Icon size={20} color={colors.ink[700]} />
                </View>
                <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ flexShrink: 1, color: colors.ink[700] }}>{text}</Text>
              </View>
            );
          })}
        </Card>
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
            {message && <Card><Text testID="capture-error" accessibilityRole="alert" accessibilityLiveRegion="assertive" maxFontSizeMultiplier={MAX_FONT_SCALE}>{message}</Text></Card>}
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
              <Card testID="capture-probe" style={{ gap: spacing[2] }}>
                <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.probe.title')}</Text>
                {probeSetups.map((setup) => (
                  <Button key={setup} testID={`capture-probe-${setup}`} variant="secondary"
                    accessibilityRole="radio" accessibilityState={{ checked: probe === setup }}
                    disabled={busy} onPress={() => setProbe(setup)}>
                    {t(`capture.probe.${setup}`)}
                  </Button>
                ))}
              </Card>
            )}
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
