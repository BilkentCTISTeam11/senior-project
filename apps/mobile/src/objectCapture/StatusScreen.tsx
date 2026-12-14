import { captureReviewBandKey } from '@keyif/scene-schema';
import { Redirect, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Image } from 'expo-image';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, Text, View } from 'react-native';
import { useSession } from '../auth/session';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { colors, spacing } from '../theme';
import { useAnnouncement } from '../ui/announce';
import { ErrorText } from '../ui/ErrorText';
import { AppBar, Button, Screen, Spinner } from '../ui';
import { useVendorMe } from '../vendor/vendor.api';
import { ScanAdviceCard, useAdviceEntries, type AdviceView } from './AdviceCard';
import { aiReviewHeld, aiReviewPending, closedSideAdviceOf, vendorAiReviewOf } from './aiReview';
import { CAPTURE_HOLD_SENTENCES_RELEASED, CAPTURE_REFINE_SENTENCES_RELEASED } from './unreadSentences';
import { refinementNoteKey, refinementOf, type ScanRefinement } from './refinement';
import { assetReasonText } from './assetReason';
import { canScanVendorProduct, objectCaptureScanEnabled, isScanId, isProcessingAsset, type ScanAsset } from './model';
import { holdEvidenceForCloseUp, resendWithCloseUps } from './evidenceUpload';
import { forgetAssetLeaveAdvice } from './leaveAdvice';
import { requestLeaveCheck, useLeaveCheck } from './leaveCheck.api';
import { getObjectCaptureSupport } from './objectCapture';
import { phonePhotosEnabled, takePhonePhoto, type PhonePhoto } from './photos';
import { assetPollLimit, assetPollLimitRefining, hasScaleMismatch, pollScanAsset, repairFollowOf, scanPreviewOf } from './polling';
import { arErrorKey, cancelARQuickLook, viewInAR } from '../product/ar';
import { loadScanAsset } from './products.api';
import { useEvidenceOutbox } from './useEvidenceOutbox';

export function ObjectCaptureStatusScreen() {
  const { t } = useTranslation();
  const params = useLocalSearchParams<{ productId?: string; assetId?: string; productName?: string; cleanupFailed?: string }>();
  const principal = useSession((state) => state.principal);
  const vendor = useVendorMe();
  const supported = Platform.OS === 'ios' && getObjectCaptureSupport() === 'supported';
  if (principal?.role !== 'VENDOR_USER' || !supported) return <Redirect href="/" />;
  // OC-19: a deep link while the scan is off goes home at once (no wait for the vendor's status).
  if (!objectCaptureScanEnabled()) return <Redirect href="/(vendor)/vendor" />;
  if (!vendor.data) return <Screen><AppBar title={t('objectCapture.flow.statusTitle')} back />
    {vendor.isError ? <Button accessibilityLabel={t('common.retry')} onPress={() => { void vendor.refetch(); }}>{t('common.retry')}</Button> : <Spinner />}</Screen>;
  if (!canScanVendorProduct(Platform.OS, 'supported', vendor.data.status)) return <Redirect href="/(vendor)/vendor" />;
  const productId = typeof params.productId === 'string' ? params.productId : '';
  const assetId = typeof params.assetId === 'string' ? params.assetId : '';
  if (!isScanId(productId) || !isScanId(assetId)) return <Screen><AppBar title={t('objectCapture.flow.statusTitle')} back />
    <ErrorText>{t('objectCapture.flow.statusError')}</ErrorText>
    <Button accessibilityLabel={t('objectCapture.flow.done')} onPress={() => router.replace('/(vendor)/vendor')}>{t('objectCapture.flow.done')}</Button></Screen>;
  return <ScanStatus key={`${principal.id}:${productId}:${assetId}`} productId={productId} assetId={assetId}
    productName={typeof params.productName === 'string' ? params.productName : ''} cleanupFailed={params.cleanupFailed === '1'} />;
}

/**
 * OC-06 06c-4 / OC-09 M1c: what the status screen shows of the asset's `aiReview`, through the shared parsers and
 * `useAdviceEntries`. Null when there is nothing to show.
 */
function useScanAdvice(value: unknown): AdviceView | null {
  const { t, i18n } = useTranslation();
  const entriesOf = useAdviceEntries();
  const review = vendorAiReviewOf(value);
  if (!review) return null;
  if (review.status === 'PENDING') return 'PENDING';
  const exists = (key: string) => i18n.exists(key);
  const entries = entriesOf(review.advice);
  const bandKey = review.band ? captureReviewBandKey(review.band) : null;
  const band = bandKey && exists(bandKey) ? t(bandKey) : null;
  const none = review.adviceSent === 0;
  return entries.length || band || none ? { entries, band, none } : null;
}

/**
 * OC-06 06c-3 with 06f: a close-up for each `TAKE_CLOSEUP` entry of the leave check (at most two, slots 10 and 11), then the
 * whole set sent again and checked once more. Shown only in a build with the phone's camera (`phonePhotosEnabled`). Every
 * failure ends in the "not available now" line; nothing here holds the vendor or the scan.
 */
function useCloseUps(productId: string, assetId: string, advice: readonly { code: string }[]) {
  const { t } = useTranslation();
  const [photos, setPhotos] = useState<Record<number, PhonePhoto>>({});
  const [state, setState] = useState<'idle' | 'taking' | 'sending' | 'done' | 'failed'>('idle');
  const enabled = phonePhotosEnabled();
  const wanted = advice.map((entry, index) => entry.code === 'TAKE_CLOSEUP' ? index : -1).filter((index) => index >= 0).slice(0, 2);
  const open = enabled && wanted.length > 0 && (state === 'idle' || state === 'taking');
  const take = async (index: number) => {
    if (state !== 'idle') return;
    setState('taking');
    const photo = await takePhonePhoto();
    if (photo) setPhotos((current) => ({ ...current, [index]: photo }));
    setState((current) => current === 'taking' ? 'idle' : current);
  };
  const send = async () => {
    if (state !== 'idle') return;
    const closeUps = wanted.flatMap((index) => photos[index] ? [{ uri: photos[index].uri, bytes: 0 }] : []);
    if (!closeUps.length) return;
    setState('sending');
    const sent = await resendWithCloseUps(assetId, closeUps);
    if (sent) void requestLeaveCheck(productId, assetId, undefined, 2);
    setState(sent ? 'done' : 'failed');
  };
  const action = (_entry: unknown, index: number): ReactNode => {
    if (!open || !wanted.includes(index)) return null;
    const photo = photos[index];
    return <View style={{ gap: spacing[2] }}>
      {photo && <Image testID={`object-capture-closeup-${index}`} source={{ uri: photo.uri }} accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: 64, height: 64, borderRadius: 8 }} contentFit="cover" />}
      <Button testID={`object-capture-closeup-take-${index}`} variant="secondary" accessibilityLabel={t('objectCapture.native.manualShot')} loading={state === 'taking'} onPress={() => { void take(index); }}>{t('objectCapture.native.manualShot')}</Button>
    </View>;
  };
  const footer: ReactNode = <>
    {open && Object.keys(photos).length > 0 && <Button testID="object-capture-closeup-send" accessibilityLabel={t('objectCapture.precheck.check')} disabled={state !== 'idle'} onPress={() => { void send(); }}>{t('objectCapture.precheck.check')}</Button>}
    {state === 'sending' && <Spinner />}
    {state === 'failed' && <Text accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('objectCapture.precheck.unavailable')}</Text>}
  </>;
  return { action, footer };
}

function ScanStatus({ productId, assetId, productName, cleanupFailed }: {
  productId: string; assetId: string; productName: string; cleanupFailed: boolean;
}) {
  const { t } = useTranslation();
  const [asset, setAsset] = useState<ScanAsset | null>(null);
  const [error, setError] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const active = useRef(false);
  const stopPolling = useRef<(() => void) | null>(null);
  const expiresAt = useRef<number | null>(null);
  // OC-06 06d-4: the repair child this root is followed to, once the root names it.
  const child = useRef<string | null>(null);
  // OC-00 rule 28 (a): the root was in review when its child was followed; `unfollowed`: that child ended rejected or failed
  // (no repair was made), so the root, the model in review, is shown again and its child is not followed a second time.
  const rootInReview = useRef(false);
  const unfollowed = useRef(false);
  // The same, for rendering (the poller's callbacks read the ref).
  const [shownRootAgain, setShownRootAgain] = useState(false);
  // OC-11 slice 2b: when the poll started; whether a refine run was seen (the limit is then 25 minutes from the start, RQ6);
  // and the refinement of a refined child that ended with the uploaded scan (RAW), kept for the root shown again after it.
  const startedAt = useRef<number | null>(null);
  const refineSeen = useRef(false);
  const [refineWait, setRefineWait] = useState(false);
  const [leftRefinement, setLeftRefinement] = useState<ScanRefinement | null>(null);
  // The AR preview of the server's file; it is cancelled when the screen loses focus.
  const [arBusy, setArBusy] = useState(false);
  const [arError, setArError] = useState<string | null>(null);
  const arOpen = useRef(false);
  // OC-06 06c-2: the scan's reference frames are sent from here too; the model's status never depends on them.
  const evidence = useEvidenceOutbox(assetId);
  const evidenceFailed = evidence === 'failed';
  // 06c-3 with 06f: with the phone's camera in this build, the frames stay on the phone while this screen is open, so
  // that a close-up the leave check asks for can be added to them.
  useEffect(() => phonePhotosEnabled() ? holdEvidenceForCloseUp(assetId) : undefined, [assetId]);
  // OC-06 06c-3: once they are stored (201), the leave check, while the vendor is still beside the product; or the answer
  // kept on the phone from an earlier visit. Nothing is shown for an error, a timeout, an unreadable answer or an empty
  // list; nothing here waits for it. Always the root's: the leave check is made on the root's frames.
  const leaveAdvice = useLeaveCheck(productId, assetId, evidence === 'sent');
  const closeUps = useCloseUps(productId, assetId, leaveAdvice);
  const entriesOf = useAdviceEntries();
  const leaveEntries = entriesOf(leaveAdvice, closeUps.action);
  const startPolling = useCallback(() => {
    if (!active.current) return;
    stopPolling.current?.();
    if (expiresAt.current === null) { startedAt.current = Date.now(); expiresAt.current = startedAt.current + assetPollLimit; }
    setError(false);
    stopPolling.current = pollScanAsset({
      remainingMs: expiresAt.current - Date.now(),
      limitMs: refineSeen.current ? assetPollLimitRefining : assetPollLimit,
      load: async (signal) => {
        const shown = await loadScanAsset(productId, child.current ?? assetId, signal);
        // Rule 28 (a): the checkpoint child of a root in review ended without a repair; the root is read again at once.
        if (child.current && rootInReview.current && (shown.status === 'REJECTED' || shown.status === 'FAILED')) {
          child.current = null; unfollowed.current = true; setShownRootAgain(true);
          // 2b: a refined child that ended with the uploaded scan says so only on itself; the root shown now does not.
          // (A refined child an admin turned down is not RAW: the root shown again then gets no refinement line.)
          const left = refinementOf(shown.refinement);
          setLeftRefinement(left?.state === 'RAW' ? left : null);
          return loadScanAsset(productId, assetId, signal);
        }
        return shown;
      },
      // 2b (RQ6): while the shown model is being refined, checking goes on up to 25 minutes from the start.
      extendTo: (result) => {
        if (refinementOf(result.refinement)?.state !== 'RUNNING' || startedAt.current === null) return null;
        if (!refineSeen.current) { refineSeen.current = true; setRefineWait(true); }
        expiresAt.current = Math.max(expiresAt.current ?? 0, startedAt.current + assetPollLimitRefining);
        return expiresAt.current;
      },
      onAsset: (result) => {
        // Every answer carries the id asked for: the root's, or, once followed, its repair child's (06d-4).
        if (result.id !== (child.current ?? assetId)) throw new Error('Unexpected asset id');
        if (!child.current && !unfollowed.current) {
          const follow = repairFollowOf(result);
          if (follow.kind === 'follow') { child.current = follow.childId; rootInReview.current = follow.rootInReview; }
        }
        setAsset(result);
      },
      onError: () => setError(true),
      onTimeout: () => setTimedOut(true),
      // A root that is being completed is polled on (for its child), within the same limit; then its child as any asset.
      // Rule 28 (a): also while the server's file for the preview is still to come.
      keepPolling: (result) => (result.id === assetId && !unfollowed.current && repairFollowOf(result).kind !== 'show') || aiReviewPending(result.aiReview)
        || scanPreviewOf(result, assetId).kind === 'waiting',
    });
  }, [assetId, productId]);
  useFocusEffect(useCallback(() => {
    active.current = true;
    startPolling();
    return () => {
      active.current = false; stopPolling.current?.();
      if (arOpen.current) void cancelARQuickLook().catch(() => {});
    };
  }, [startPolling]));
  // 06d-4 rule 2: the root's size-only rejection reads as still being worked on until its child shows or the limit passes
  // (rule 5). It is told with the phone's existing "checking your model" line: no sentence of its own.
  const completing = !!asset && asset.id === assetId && !shownRootAgain && repairFollowOf(asset).kind !== 'show' && !timedOut;
  const approved = asset?.status === 'VALIDATED';
  // An approved model's frames are gone on the server, and so is the point of its kept leave-check answer.
  useEffect(() => { if (approved) void forgetAssetLeaveAdvice(assetId); }, [approved, assetId]);
  const processing = !asset || isProcessingAsset(asset.status) || completing;
  const reason = asset && !completing && (asset.status === 'REJECTED' || asset.status === 'FAILED') ? assetReasonText(asset.rejectionReason) : '';
  // OC-11 A: a scan the score gate holds goes to no one in the team, so "Sent for review" is false for it. Its status line says
  // that it was not sent (the hold's sentences, `unreadSentences.ts`, were read and released by the owner on 2026-11-16).
  const held = !!asset && !completing && asset.status === 'ADMIN_REVIEW' && aiReviewHeld(asset.aiReview);
  // OC-11 slice 2b (rule 32 c): the shown model's refinement; the root shown again after its refined child ended with the
  // uploaded scan carries the child's (RAW). While a run lasts the shown version is the child, still processing: no AR.
  const refinement = shownRootAgain ? leftRefinement : refinementOf(asset?.refinement);
  const refining = processing && refinement?.state === 'RUNNING';
  const statusText = held
    ? CAPTURE_HOLD_SENTENCES_RELEASED ? t('objectCapture.hold.title') : ''
    : refining && CAPTURE_REFINE_SENTENCES_RELEASED ? t('objectCapture.flow.refining')
      : t(`objectCapture.flow.status.${completing ? 'VALIDATING' : asset?.status ?? 'PENDING'}`);
  // 2026-11-26 (the owner's partial scan): a held scan's card says it resembled the product too little; a refinement line
  // beside it ("no fault that could be fixed was found") read as the opposite, so a held scan shows the hold card alone.
  const refineNoteKey = !processing && !held && CAPTURE_REFINE_SENTENCES_RELEASED ? refinementNoteKey(refinement) : null;
  // Only the model's own processing can time out visibly; tips still pending at the deadline say "not ready yet" instead.
  const modelTimedOut = timedOut && processing;
  // `pollTimeout` names 10 minutes: after the longer wait of a refine run its own sentence, or, until that is read, the
  // approved "no need to wait" line.
  // `evidenceNotSent` says the model is not affected: false once a refine run was seen (without frames it cannot compare and
  // correct). Its own sentence then, or, until that is read, no line (no approved sentence says it truly).
  const evidenceText = !refineWait ? t('objectCapture.flow.evidenceNotSent')
    : CAPTURE_REFINE_SENTENCES_RELEASED ? t('objectCapture.flow.evidenceNotSentRefine') : '';
  const timeoutText = !refineWait ? t('objectCapture.flow.pollTimeout')
    : CAPTURE_REFINE_SENTENCES_RELEASED ? t('objectCapture.flow.pollTimeoutMinutes', { minutes: assetPollLimitRefining / 60_000 })
      : t('objectCapture.flow.noNeedToWait');
  const advice = useScanAdvice(asset?.aiReview);
  const adviceReady = advice !== null && advice !== 'PENDING';
  // OC-07 07e: the closed-side flag's advice (owner-approved 2026-11-15), once the model shown is done: not while a root is
  // being completed, whose repair child may withhold it (a back panel on the side the camera never saw).
  const closedSideEntries = entriesOf(asset && !processing ? closedSideAdviceOf(asset.repairReview) : []);
  // While this screen still waits for the model, its repair or its tips: the result reaches the web panel's model page
  // (status, reason, versions with the repair child, tips) whether or not the screen stays open.
  const waiting = !error && !timedOut && (processing || advice === 'PENDING');
  // OC-00 rule 28 (a): the AR preview opens only once the server is done, and only on the server's own file.
  const preview = asset && !completing ? scanPreviewOf(asset, assetId) : null;
  const previewUrl = preview?.kind === 'ready' ? preview.usdzUrl : null;
  const openPreview = async () => {
    if (!previewUrl || arOpen.current) return;
    arOpen.current = true; setArBusy(true); setArError(null);
    try {
      await viewInAR({ name: productName, asset: { usdzUrl: previewUrl } as Parameters<typeof viewInAR>[0]['asset'] });
    } catch (failure) {
      const key = arErrorKey(failure);
      if (active.current && key) setArError(t(key));
    } finally { arOpen.current = false; setArBusy(false); }
  };
  // Rule 28 (b): a model turned down for its size opens the product's own page, where the listed size is corrected (and the
  // stored scan can be checked again against it from the model page); anything else opens the model page.
  const panelPath = reason && asset && hasScaleMismatch(asset.rejectionReason) ? `/vendor/products/${productId}` : `/vendor/products/${productId}/model`;
  useAnnouncement([!processing ? statusText : '', reason, cleanupFailed ? t('objectCapture.flow.cleanupFailed') : '', modelTimedOut ? timeoutText : '', error ? t('objectCapture.flow.statusError') : '', adviceReady || leaveEntries.length > 0 || closedSideEntries.length > 0 ? t('objectCapture.advice.title') : ''].filter(Boolean).join('. ') || null);
  return <Screen scroll padded={false}>
    <AppBar title={t('objectCapture.flow.statusTitle')} back safeArea={false} />
    <View style={{ padding: spacing.gutter, gap: spacing[4] }} testID="object-capture-status">
      {!!productName && <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{productName}</Text>}
      {processing && !error && !timedOut && <Spinner />}
      <Text accessibilityRole={processing ? 'text' : 'alert'} accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE}>
        {statusText}
      </Text>
      {refineNoteKey && <Text testID="object-capture-refine" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t(refineNoteKey)}</Text>}
      {waiting && <Text testID="object-capture-no-need-to-wait" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('objectCapture.flow.noNeedToWait')}</Text>}
      <Text testID="object-capture-reason" accessibilityRole={reason ? 'alert' : 'text'} accessibilityLiveRegion="assertive" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.danger }}>{reason}</Text>
      <Text accessibilityLiveRegion="assertive" maxFontSizeMultiplier={MAX_FONT_SCALE}>{cleanupFailed ? t('objectCapture.flow.cleanupFailed') : ''}</Text>
      <Text testID="object-capture-evidence" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{evidenceFailed ? evidenceText : ''}</Text>
      <Text testID="object-capture-timeout" accessibilityRole={modelTimedOut ? 'alert' : 'text'} accessibilityLiveRegion="assertive" maxFontSizeMultiplier={MAX_FONT_SCALE}>{modelTimedOut ? timeoutText : ''}</Text>
      <Text testID="object-capture-status-error" accessibilityRole={error ? 'alert' : 'text'} accessibilityLiveRegion="assertive" maxFontSizeMultiplier={MAX_FONT_SCALE}>{error ? t('objectCapture.flow.statusError') : ''}</Text>
      {error && !timedOut && <Button accessibilityLabel={t('common.retry')} variant="secondary" onPress={startPolling}>{t('common.retry')}</Button>}
      {leaveEntries.length > 0 && <ScanAdviceCard testID="object-capture-leave-check" advice={{ entries: leaveEntries, band: null, none: false }} stopped={false} footer={closeUps.footer} />}
      {closedSideEntries.length > 0 && <ScanAdviceCard testID="object-capture-closed-side" advice={{ entries: closedSideEntries, band: null, none: false }} stopped={false} />}
      {held && CAPTURE_HOLD_SENTENCES_RELEASED && <Text testID="object-capture-hold" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('objectCapture.hold.body')}</Text>}
      {/* OC-11 A: the "our team decides" line is false for a held scan; the tips themselves are shown as for any judged scan. */}
      {advice && <ScanAdviceCard advice={advice} stopped={timedOut || error} decides={!held} />}
      {held && CAPTURE_HOLD_SENTENCES_RELEASED && <Button testID="object-capture-reshoot" accessibilityLabel={t('objectCapture.hold.reshoot')} onPress={() => router.replace({ pathname: '/vendor-scan', params: { productId } })}>{t('objectCapture.hold.reshoot')}</Button>}
      {previewUrl && <Button testID="object-capture-preview" accessibilityLabel={t('objectCapture.flow.preview')} variant="secondary" loading={arBusy} onPress={() => { void openPreview(); }}>{t('objectCapture.flow.preview')}</Button>}
      {!!arError && <ErrorText testID="object-capture-preview-error">{arError}</ErrorText>}
      <Button accessibilityLabel={t('objectCapture.flow.openPanel')} variant="secondary" onPress={() => router.push({ pathname: '/vendor-panel', params: { path: panelPath } })}>{t('objectCapture.flow.openPanel')}</Button>
      <Button accessibilityLabel={t('objectCapture.flow.done')} onPress={() => router.replace('/(vendor)/vendor')}>{t('objectCapture.flow.done')}</Button>
    </View>
  </Screen>;
}
