import type { Me } from '@keyif/api-client';
import type { DetectorMode } from '../../capture/detectorClasses';
import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { AccessibilityInfo, findNodeHandle, InteractionManager, Platform, Text, View, type ScrollView } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Box, ChevronRight, Compass, Eye, LayoutTemplate } from 'lucide-react-native';
import { useMe } from '../../api/client';
import { queryClient } from '../../api/queryClient';
import { useSession } from '../../auth/session';
import { CaptureNormalizationError, type CaptureProbeSetup } from '../../capture/types';
import { captureNativeErrorCode, startCapture } from '../../capture/capture';
import { syncDetectorModel } from '../../capture/detectorModel';
import { consentCurrent, declineKey, consentText, nextConsentCard } from '../../capture/detectorConsent';
import { useConsentDeclines } from '../../capture/consentDeclines';
import { DetectorConsentCard } from '../../capture/DetectorConsentCard';
import { ScanNotice } from '../../capture/ScanNotice';
import { detectorDeviceSupported, detectorReadiness, scanEnded, scanStarted } from '../../capture/detectorState';
import { sweepDetectorData } from '../../capture/detectorConsentPurge';
import { readHomeDetectorToggle, writeHomeDetectorToggle } from '../../capture/homeDetectorToggle';
import { homeDetectorPlan, NO_HOME_DETECTOR } from '../../capture/homeStartOptions';
import { captureConsentRequiredVersion, hasActiveCaptureConsent, hasCurrentCaptureConsent } from '../../capture/flow';
import { CAPTURE_CONSENT_TEXT_VERSION } from '../../i18n';
import { sampleScan } from '../../capture/sample';
import { reviewCapture, useCaptureStore } from '../../capture/store';
import { placementSearch } from '../../rooms/placement';
import { colors, spacing } from '../../theme';
import { MAX_FONT_SCALE } from '../../ui/fontScale';
import { AppBar, Button, Card, Checkbox, Chip, Field, Screen, Spinner } from '../../ui';
import { isHomeCaptureAvailable, newSessionId, startHomeCapture } from '../../capture/homeCapture';
import { useHome } from '../../capture/homeCapture.api';
import { resumeLevelChoices } from '../../capture/homePlacement';
import { forgetResumeIntent, rememberResumeIntent } from '../../capture/resumeIntents';
import { scheduleHomeUpload, useHomeCaptureStore } from '../../capture/homeUploader';
import { captureLinkMode, captureReturnTo } from '../../capture/captureLink';
import { ErrorText } from '../../ui/ErrorText';

const probeSetups: CaptureProbeSetup[] = [
  'off', 'default', 'customSession', 'customSessionRerun', 'customSessionMesh', 'level2', 'level3', 'level4',
];

const tips = [
  ['curtains', Eye], ['doors', ChevronRight], ['walk', Compass], ['steps', Box], ['zones', LayoutTemplate],
  ['light', Eye], ['corners', Compass], ['mirrors', Eye],
] as const;

export default function Capture() {
  const { place, mode, compose, resumeHome, level: shownLevel } = useLocalSearchParams<{ place?: string; mode?: string; compose?: string; resumeHome?: string; level?: string }>();
  const { t, i18n } = useTranslation();
  const status = useSession((s) => s.status);
  const me = useMe();
  const [detector, setDetector] = useState<DetectorMode>('off');
  const [probe, setProbe] = useState<CaptureProbeSetup>('off');
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const captureRunning = useRef(false);
  const [message, setMessage] = useState<string | null>(null);
  const [homeIntro, setHomeIntro] = useState(false);
  const [homeName, setHomeName] = useState('');
  // M9-3c: the optional detector consent cards (T2, T3, T3b) and the scan notice (T4).
  const declined = useConsentDeclines((state) => state.declined);
  const owner = useSession((state) => state.principal?.id);
  const [consentGranted, setConsentGranted] = useState(false);
  // T4: the notice is open or closed, and the scan it starts ('room' = the single-room scan, 'home' = the home scan). The target stays while the
  // sheet fades out, so its photo line does not change under the person's eyes.
  const [notice, setNotice] = useState(false);
  const [noticeTarget, setNoticeTarget] = useState<'room' | 'home'>('room');
  const openNotice = (target: 'room' | 'home') => { setNoticeTarget(target); setNotice(true); };
  // M9-2 D7 (development builds only): the home detector toggle of the measurement round's OFF arm. Read once at mount into state, so starting a
  // scan reads it synchronously (hard rule H2); production builds never read it.
  const [homeDetectorOn, setHomeDetectorOn] = useState(true);
  useEffect(() => {
    if (!__DEV__) return;
    let live = true;
    void readHomeDetectorToggle().then((on) => { if (live) setHomeDetectorOn(on); });
    return () => { live = false; };
  }, []);
  // Cards only where the detector can run (iOS, capability class A): nothing to grant elsewhere.
  const consentCard = detectorDeviceSupported() ? nextConsentCard(me.data, declined, owner) : null;
  const startButton = useRef<View>(null);
  // The 400 ms wait between the notice sheet closing and the native scan starting: cleared when the screen goes (no scan may start
  // from a screen that is no longer there).
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (noticeTimer.current) clearTimeout(noticeTimer.current); noticeTimer.current = null; }, []);
  const hadConsentCard = useRef(false);
  /** VoiceOver focus back to "Taramayı başlat" when a consent card or the scan notice closes (its focused control is gone). */
  const focusStart = (target: RefObject<View | null> = startButton) => {
    if (Platform.OS !== 'ios' && Platform.OS !== 'android') return;
    const task = InteractionManager.runAfterInteractions(() => {
      const handle = findNodeHandle(target.current);
      if (handle != null) AccessibilityInfo.setAccessibilityFocus(handle);
    });
    return task;
  };
  useEffect(() => {
    if (consentCard) { hadConsentCard.current = true; return; }
    if (!hadConsentCard.current) return;
    hadConsentCard.current = false;
    setConsentGranted(false);
    return focusStart()?.cancel;
  }, [consentCard]);
  const homeAvailable = isHomeCaptureAvailable();
  // P3-5a: `resumeHome` (from the home screen's "Odaya devam / oda ekle") makes this session add rooms to that home.
  const resumeId = typeof resumeHome === 'string' && resumeHome ? resumeHome : null;
  const resumeData = useHome(resumeId);
  const resumeReady = resumeId === null || !!resumeData.data;
  // P3-5a: the level the resumed scan starts on: one of the home's levels or a new one above/below; the level the home screen shows is the default.
  const levelChoices = useMemo(() => resumeLevelChoices(resumeData.data?.levels ?? []), [resumeData.data?.levels]);
  const [levelPick, setLevelPick] = useState<string | null>(null);
  const defaultLevel = levelChoices.find((choice) => choice.kind === 'level' && choice.key === shownLevel) ?? levelChoices[0];
  const baseChoice = levelChoices.find((choice) => choice.key === levelPick) ?? defaultLevel;
  const homeIntroHeader = useRef<Text>(null);
  const homeStartButton = useRef<View>(null);
  const homeBeginButton = useRef<View>(null);
  const homeIntroSeen = useRef(false);
  // P3-2i: a `mode=home` link points at "Evi tara" (or the consent box first); it never starts a scan by itself.
  const homeCue = homeAvailable && captureLinkMode(mode) === 'home';
  // Adding rooms to a home (P3-5a) is a home scan: it is the main action there, not the standalone single-room scan.
  const homePrimary = homeCue || (homeAvailable && resumeId !== null);
  const scrollRef = useRef<ScrollView>(null);
  const consentBox = useRef<View>(null);
  const homeCueScrolled = useRef(false);
  const homeCueFocused = useRef(false);
  // Focus follows the intro: its header when it opens, the "Evi tara" button when it closes.
  useEffect(() => {
    if (Platform.OS !== 'ios' && Platform.OS !== 'android') return;
    if (!homeIntro && !homeIntroSeen.current) return;
    homeIntroSeen.current = true;
    const handle = findNodeHandle(homeIntro ? homeIntroHeader.current : homeStartButton.current);
    if (handle != null) AccessibilityInfo.setAccessibilityFocus(handle);
  }, [homeIntro]);
  const requiredVersion = captureConsentRequiredVersion(me.data);
  const current = hasCurrentCaptureConsent(me.data?.consents, requiredVersion);
  const outdated = hasActiveCaptureConsent(me.data?.consents) && !current;
  const updateRequired = requiredVersion > CAPTURE_CONSENT_TEXT_VERSION;
  const consentPending = !current && !updateRequired;
  useEffect(() => {
    if (Platform.OS !== 'ios' && Platform.OS !== 'android') return;
    if (!homeCue || homeCueFocused.current || !me.data) return;
    const handle = findNodeHandle(consentPending ? consentBox.current : homeStartButton.current);
    if (handle == null) return;
    homeCueFocused.current = true;
    // After the deep-link push transition, or VoiceOver moves focus back to the header.
    const task = InteractionManager.runAfterInteractions(() => AccessibilityInfo.setAccessibilityFocus(handle));
    return () => task.cancel();
  }, [homeCue, me.data, consentPending]);
  const newestActiveConsent = me.data?.consents.find((c) => c.type === 'CAPTURE' && c.withdrawnAt === null);
  // Flagged accounts fetch the detector model in the background; capture never waits for it.
  // A /me refresh during a scan waits for the next one: no download, compile or warm-up alongside RoomPlan.
  useEffect(() => {
    if (me.data && !captureRunning.current) void syncDetectorModel(me.data);
  }, [me.data]);
  const consentChanges: string[] = [];
  if (outdated && newestActiveConsent) {
    for (let version = (newestActiveConsent.textVersion ?? 2) + 1; version <= CAPTURE_CONSENT_TEXT_VERSION; version++) {
      const key = `capture.consentChanges.v${version}`;
      if (i18n.exists(key)) consentChanges.push(t(key));
    }
  }
  if (status === 'guest')
    return (
      <Redirect
        href={{
          pathname: '/auth/gate',
          params: { feature: 'rooms', returnTo: captureReturnTo(mode, place, compose) },
        }}
      />
    );
  /** T4: before every scan the detector will assist, the short notice first; "Anladım" starts the scan. */
  function requestStart() {
    if (captureRunning.current || updateRequired || (!current && !accepted)) return;
    const resuming = !!useCaptureStore.getState().input;
    if (!resuming && me.data?.entitlements.captureEnabled && detectorReadiness().state !== 'off' && consentCurrent(me.data, 'OBJECT_PHOTOS')) {
      openNotice('room');
      return;
    }
    void capture(false);
  }
  async function capture(sample: boolean) {
    if (captureRunning.current || updateRequired || (!current && !accepted)) return;
    if (!me.data?.entitlements.captureEnabled) {
      router.push('/plans?reason=capture');
      return;
    }
    const principalId = useSession.getState().principal?.id;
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
          : await startCapture(__DEV__ ? { probe, ...(detector !== 'off' ? { detector } : {}) } : undefined);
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
      router.replace(`/rooms/capture-review${placementSearch(place, compose)}`);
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
      setMessage(text);
    } finally {
      captureRunning.current = false;
      setBusy(false);
    }
  }
  /**
   * M9-2 §6.1: the home scan's detector plan (mode from flag, consents and readiness only; never the single-room DEBUG switch). Computed
   * synchronously from the `/me` the screen holds; `enabled` is the development-only toggle (always true in production builds).
   */
  const homePlan = () => homeDetectorPlan(me.data, detectorReadiness(), { language: i18n.language.startsWith('tr') ? 'tr' : 'en', enabled: !__DEV__ || homeDetectorOn });
  /** M9-2 M3: the intro's begin button. When the detector will run, the T4 notice comes first (without the photo line: home takes no crops). */
  function requestHomeStart() {
    if (captureRunning.current || updateRequired || (!current && !accepted) || !resumeReady) return;
    if (homePlan().mode) {
      openNotice('home');
      return;
    }
    void captureHome(false);
  }
  function openHomeIntro() {
    if (captureRunning.current || updateRequired || (!current && !accepted)) return;
    if (!me.data?.entitlements.captureEnabled) {
      router.push('/plans?reason=capture');
      return;
    }
    setMessage(null);
    if (resumeId === null) setHomeName((name) => name || t('capture.home.defaultName'));
    setHomeIntro(true);
  }
  /** P3-2 §2.1: one RoomPlan session for the whole home; rooms upload while it runs, then the review opens. */
  async function captureHome(noticeAccepted: boolean) {
    if (captureRunning.current || updateRequired || (!current && !accepted) || !resumeReady) return;
    if (!me.data?.entitlements.captureEnabled) {
      router.push('/plans?reason=capture');
      return;
    }
    const ownerKey = useSession.getState().principal?.id;
    if (!ownerKey) return;
    const sessionId = newSessionId();
    if (!current && accepted) {
      useHomeCaptureStore.setState((state) => ({ consent: { ...state.consent, [sessionId]: { version: CAPTURE_CONSENT_TEXT_VERSION, at: new Date().toISOString() } } }));
    }
    // M9-2 H2: every detector option (mode, classes, limits, version, mark keys, labels) is computed here, before the resume intent is stored.
    // Without the T4 notice's "Anladım" the detector does not run, whatever the readiness did meanwhile.
    const plan = noticeAccepted ? homePlan() : NO_HOME_DETECTOR;
    setMessage(null);
    captureRunning.current = true;
    setBusy(true);
    try {
      const name = resumeId !== null ? (resumeData.data?.name ?? t('capture.home.defaultName')).slice(0, 80) : homeName.trim().slice(0, 80) || t('capture.home.defaultName');
      // The uploader posts every room of this session with this homeId (written into its ledger by the first pass, before any room is posted).
      // The intent is also stored on the phone before the scan can produce a room: an app kill before that pass must not make a second home.
      if (resumeId !== null) {
        const intent = { homeId: resumeId, baseElevation: baseChoice?.elevation ?? 0 };
        try {
          await rememberResumeIntent(ownerKey, sessionId, intent);
        } catch {
          throw Object.assign(new Error('STORAGE_FAILED'), { code: 'STORAGE_FAILED' });
        }
        useHomeCaptureStore.setState((state) => ({ resume: { ...state.resume, [sessionId]: intent } }));
      }
      // H2: nothing is awaited and nothing returns between the resume intent and the native start. The scan flag brackets the native call only.
      scanStarted();
      let result: Awaited<ReturnType<typeof startHomeCapture>>;
      try {
        result = await startHomeCapture({ ownerKey, sessionId, homeName: name, ...plan.options, ...(plan.mode ? { markLabels: plan.markLabels } : {}) });
      } finally {
        scanEnded();
        // M9-2 H1: the sweep skipped every withdrawal strip while the scan ran and nothing else re-triggers it. The native session is inactive by now.
        if (useSession.getState().principal?.id === ownerKey) void sweepDetectorData(queryClient.getQueryData<Me>(['me']), ownerKey).catch(() => {});
      }
      if (useSession.getState().principal?.id !== ownerKey) return;
      void scheduleHomeUpload(ownerKey, result.sessionId);
      setHomeIntro(false);
      router.replace(`/rooms/home-review?session=${encodeURIComponent(result.sessionId)}`);
    } catch (error) {
      if (useSession.getState().principal?.id !== ownerKey) return;
      const code = captureNativeErrorCode(error);
      if (code === 'CANCELLED') {
        // No session was kept: the resume intent of this scan goes with it.
        useHomeCaptureStore.setState((state) => {
          const { [sessionId]: _cancelled, ...resume } = state.resume;
          return { resume };
        });
        void forgetResumeIntent(ownerKey, sessionId).catch(() => {});
        return;
      }
      const known = ['BUSY', 'CAMERA_DENIED', 'INTERRUPTED', 'STORAGE_FAILED', 'UNSUPPORTED'];
      setMessage(t(code && known.includes(code) ? `capture.home.errors.${code}` : 'capture.home.errors.generic'));
    } finally {
      captureRunning.current = false;
      setBusy(false);
    }
  }
  /** Scrolls the home cue's target into view once, when its layout is known (me.data has loaded by then). */
  function scrollToHomeCue(target: View | null) {
    if (!homeCue || homeCueScrolled.current || !target) return;
    // Fabric's measureLayout needs a host instance, not a node handle; the target lives in the content container.
    const inner = (scrollRef.current as unknown as { getInnerViewRef?: () => unknown } | null)?.getInnerViewRef?.();
    if (!inner) return;
    target.measureLayout(inner as never, (_x, y) => {
      homeCueScrolled.current = true;
      scrollRef.current?.scrollTo({ y: Math.max(0, y - spacing[4]), animated: true });
    }, () => {});
  }
  return (
    <Screen scroll scrollRef={scrollRef}>
      <AppBar title={t('capture.title')} back safeArea={false} />
      <View style={{ gap: spacing[4] }}>
        {updateRequired ? (
          <Card><Text testID="capture-update-required" accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.updateRequired')}</Text></Card>
        ) : outdated && (
          <Card style={{ gap: spacing[2] }}>
            <Text testID="capture-reconsent" accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.reconsent')}</Text>
            {consentChanges.map((change, index) => <Text key={index} testID="capture-consent-change" maxFontSizeMultiplier={MAX_FONT_SCALE}>• {change}</Text>)}
          </Card>
        )}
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
        <Card style={!message ? { padding: 0, borderWidth: 0, backgroundColor: colors.transparent } : undefined}>
          <ErrorText testID="capture-error">{message}</ErrorText>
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
            {consentPending && (
              <View ref={consentBox} collapsable={false} onLayout={() => scrollToHomeCue(consentBox.current)}>
                <Checkbox
                  testID="capture-consent"
                  checked={accepted}
                  onChange={setAccepted}
                  label={t('capture.accept')}
                />
              </View>
            )}
            {consentCard && (
              <DetectorConsentCard
                key={consentCard}
                testID={`capture-consent-card-${consentCard}`}
                type={consentCard}
                me={me.data}
                focusOnMount={consentGranted}
                onGranted={() => setConsentGranted(true)}
                onDismiss={() => useConsentDeclines.getState().decline(declineKey(owner, consentCard, consentText(consentCard)?.version ?? 0))}
              />
            )}
            <Button
              ref={startButton}
              testID="capture-start"
              variant={homePrimary ? 'secondary' : 'primary'}
              loading={busy}
              disabled={updateRequired || (!current && !accepted)}
              accessibilityHint={!current && !accepted ? t('capture.consentHint') : undefined}
              onPress={requestStart}
            >
              {t(useCaptureStore.getState().input ? 'capture.continueReview' : 'capture.start')}
            </Button>
            {homeAvailable && !homeIntro && (
              <Button
                ref={homeStartButton}
                testID="capture-home-start"
                variant={homePrimary ? 'primary' : 'secondary'}
                onLayout={consentPending ? undefined : () => scrollToHomeCue(homeStartButton.current)}
                disabled={busy || updateRequired || (!current && !accepted) || !resumeReady}
                accessibilityHint={!current && !accepted ? t('capture.consentHint') : t(resumeId ? 'capture.home.resume.startHint' : 'capture.home.startHint')}
                onPress={openHomeIntro}
              >
                {t(resumeId ? 'capture.home.resume.start' : 'capture.home.start')}
              </Button>
            )}
            {homeAvailable && resumeId !== null && resumeData.isError && !resumeData.data && (
              <View testID="capture-home-resume-error" style={{ gap: spacing[2] }}>
                <ErrorText>{t('capture.home.resume.loadError')}</ErrorText>
                <Button testID="capture-home-resume-retry" size="sm" variant="secondary" onPress={() => { void resumeData.refetch(); }}>{t('common.retry')}</Button>
              </View>
            )}
            {homeAvailable && homeIntro && (
              <Card testID="capture-home-intro" style={{ gap: spacing[3] }}>
                <Text ref={homeIntroHeader} accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: '600' }}>
                  {t(resumeId ? 'capture.home.resume.introTitle' : 'capture.home.introTitle')}
                </Text>
                <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.home.intro')}</Text>
                {resumeId ? (
                  <>
                    <Text testID="capture-home-resume-note" maxFontSizeMultiplier={MAX_FONT_SCALE}>
                      {t('capture.home.resume.intro', { name: resumeData.data?.name ?? '', count: resumeData.data?.spaces.length ?? 0 })}
                    </Text>
                    {levelChoices.length > 0 && (
                      <View testID="capture-home-levels" style={{ gap: spacing[2] }}>
                        <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: '600' }}>{t('capture.home.resume.levelTitle')}</Text>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
                          {levelChoices.map((choice) => (
                            <Chip key={choice.key} testID={`capture-home-level-${choice.key}`} active={baseChoice?.key === choice.key} disabled={busy}
                              onPress={() => setLevelPick(choice.key)}>
                              {choice.kind === 'level' ? choice.name! : t(choice.kind === 'up' ? 'capture.home.resume.levelNewUp' : 'capture.home.resume.levelNewDown')}
                            </Chip>
                          ))}
                        </View>
                        <Text testID="capture-home-levels-help" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.home.resume.levelHelp')}</Text>
                      </View>
                    )}
                  </>
                ) : (
                  <Field
                    testID="capture-home-name"
                    label={t('capture.home.nameLabel')}
                    value={homeName}
                    maxLength={80}
                    onChangeText={setHomeName}
                    maxFontSizeMultiplier={MAX_FONT_SCALE}
                  />
                )}
                <Button
                  ref={homeBeginButton}
                  testID="capture-home-begin"
                  loading={busy}
                  disabled={updateRequired || (!current && !accepted)}
                  onPress={requestHomeStart}
                >
                  {t('capture.home.begin')}
                </Button>
                <Button testID="capture-home-cancel" variant="ghost" disabled={busy} onPress={() => setHomeIntro(false)}>
                  {t('capture.home.cancel')}
                </Button>
              </Card>
            )}
            {__DEV__ && (
              <Card testID="capture-probe" style={{ gap: spacing[2] }}>
                <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.probe.title')}</Text>
                {probeSetups.map((setup) => (
                  <Button key={setup} testID={`capture-probe-${setup}`} variant={probe === setup ? 'primary' : 'secondary'}
                    accessibilityRole="radio" accessibilityState={{ checked: probe === setup }}
                    disabled={busy} onPress={() => setProbe(setup)}>
                    {t(`capture.probe.${setup}`)}
                  </Button>
                ))}
                <Button testID="capture-multiroom-probe" variant="ghost" disabled={busy} onPress={() => router.push('/dev/multiroom')}>
                  {t('dev.multiroom.open')}
                </Button>
              </Card>
            )}
            {__DEV__ && homeAvailable && (
              <Card testID="capture-home-detector" style={{ gap: spacing[2] }}>
                <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.homeDetector.title')}</Text>
                {([true, false] as const).map((on) => (
                  <Button key={String(on)} testID={`capture-home-detector-${on ? 'on' : 'off'}`} variant={homeDetectorOn === on ? 'primary' : 'secondary'}
                    accessibilityRole="radio" accessibilityState={{ checked: homeDetectorOn === on }}
                    disabled={busy} onPress={() => { setHomeDetectorOn(on); void writeHomeDetectorToggle(on); }}>
                    {t(on ? 'capture.homeDetector.on' : 'capture.homeDetector.off')}
                  </Button>
                ))}
              </Card>
            )}
            {__DEV__ && (
              <Card testID="capture-detector" style={{ gap: spacing[2] }}>
                <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.detector.title')}</Text>
                {(['off', 'ane', 'gpu'] as const).map((mode) => (
                  <Button key={mode} testID={`capture-detector-${mode}`} variant={detector === mode ? 'primary' : 'secondary'}
                    accessibilityRole="radio" accessibilityState={{ checked: detector === mode }}
                    disabled={busy} onPress={() => setDetector(mode)}>
                    {t(`capture.detector.${mode}`)}
                  </Button>
                ))}
              </Card>
            )}
            {__DEV__ && (
              <Button
                testID="capture-sample"
                variant="secondary"
                disabled={busy || updateRequired || (!current && !accepted)}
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
      <ScanNotice
        visible={notice}
        // The home scan takes no object photos, so its notice carries no photo line (M9-2 M3).
        photos={noticeTarget === 'room' && consentCurrent(me.data, 'OBJECT_PHOTOS')}
        home={noticeTarget === 'home'}
        onCancel={() => { setNotice(false); focusStart(noticeTarget === 'home' ? homeBeginButton : startButton); }}
        onContinue={() => {
          setNotice(false);
          // The native scan is presented only after the sheet's fade-out: a native view controller cannot be presented while an
          // RN Modal is still dismissing on iOS.
          if (noticeTimer.current) clearTimeout(noticeTimer.current);
          noticeTimer.current = setTimeout(() => { noticeTimer.current = null; if (noticeTarget === 'home') void captureHome(true); else void capture(false); }, 400);
        }}
      />
    </Screen>
  );
}
