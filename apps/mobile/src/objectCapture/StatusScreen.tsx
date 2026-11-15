import { captureAdviceParts, captureReviewBandKey } from '@keyif/scene-schema';
import { Redirect, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, Text, View } from 'react-native';
import { useSession } from '../auth/session';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { colors, spacing, typography } from '../theme';
import { useAnnouncement } from '../ui/announce';
import { ErrorText } from '../ui/ErrorText';
import { AppBar, Button, Card, Screen, Spinner } from '../ui';
import { useVendorMe } from '../vendor/vendor.api';
import { aiReviewPending, vendorAiReviewOf } from './aiReview';
import { assetReasonText } from './assetReason';
import { canScanVendorProduct, isScanId, isProcessingAsset, type ScanAsset } from './model';
import { useLeaveCheck } from './leaveCheck.api';
import { getObjectCaptureSupport } from './objectCapture';
import { assetPollLimit, pollScanAsset } from './polling';
import { loadScanAsset } from './products.api';
import { useEvidenceOutbox } from './useEvidenceOutbox';

export function ObjectCaptureStatusScreen() {
  const { t } = useTranslation();
  const params = useLocalSearchParams<{ productId?: string; assetId?: string; productName?: string; cleanupFailed?: string }>();
  const principal = useSession((state) => state.principal);
  const vendor = useVendorMe();
  const supported = Platform.OS === 'ios' && getObjectCaptureSupport() === 'supported';
  if (principal?.role !== 'VENDOR_USER' || !supported) return <Redirect href="/" />;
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

type AdviceEntry = { sentence: string; part: string | null };
type AdviceView = 'PENDING' | { entries: AdviceEntry[]; band: string | null; none: boolean };

/**
 * The sentences of advice entries through the shared, owner-approved texts (`captureAdviceParts`): an entry with an unknown
 * code or without a sentence is left out, never replaced by another text and never printed as a key.
 */
function useAdviceEntries(): (advice: readonly unknown[]) => AdviceEntry[] {
  const { t, i18n } = useTranslation();
  const exists = (key: string) => i18n.exists(key);
  return (advice) => advice.flatMap((entry) => {
    const texts = captureAdviceParts(entry, (key) => t(key), exists);
    return texts ? [texts] : [];
  });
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

function ScanAdviceCard({ advice, stopped, testID = 'object-capture-advice' }: { advice: AdviceView; stopped: boolean; testID?: string }) {
  const { t } = useTranslation();
  const muted = { color: colors.ink[700], fontSize: typography.sizes[14] };
  return <Card testID={testID} style={{ gap: spacing[3] }}>
    <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: typography.weights.semibold }}>{t('objectCapture.advice.title')}</Text>
    {advice === 'PENDING'
      // No reason and no promise once polling has stopped (OC-09 D6): only that the tips are not ready.
      ? <Text accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t(stopped ? 'objectCapture.advice.notReady' : 'objectCapture.advice.preparing')}</Text>
      : <>
        {/* The band is told by its words alone; every band looks the same. */}
        {advice.band && <Text testID="object-capture-band" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ alignSelf: 'flex-start', fontWeight: typography.weights.semibold, borderWidth: 1, borderColor: colors.ink[200], borderRadius: 999, paddingHorizontal: spacing[3], paddingVertical: spacing[1] }}>{advice.band}</Text>}
        {advice.entries.map((entry, index) => <View key={`${index}:${entry.sentence}`} accessible style={{ gap: spacing[1] }}>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{entry.sentence}</Text>
          {entry.part && <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={muted}>{t('objectCapture.advice.part', { part: entry.part })}</Text>}
        </View>)}
        {advice.none && !advice.entries.length && <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('objectCapture.advice.none')}</Text>}
        {(advice.entries.length > 0 || !!advice.band) && <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={muted}>{t('objectCapture.advice.decides')}</Text>}
      </>}
  </Card>;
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
  // OC-06 06c-2: the scan's reference frames are sent from here too; the model's status never depends on them.
  const evidence = useEvidenceOutbox(assetId);
  const evidenceFailed = evidence === 'failed';
  // OC-06 06c-3: once they are stored (201), the leave check, while the vendor is still beside the product. Nothing is
  // shown for an error, a timeout, an unreadable answer or an empty list; nothing here waits for it.
  const leaveAdvice = useLeaveCheck(productId, assetId, evidence === 'sent');
  const entriesOf = useAdviceEntries();
  const leaveEntries = entriesOf(leaveAdvice);
  const startPolling = useCallback(() => {
    if (!active.current) return;
    stopPolling.current?.();
    if (expiresAt.current === null) expiresAt.current = Date.now() + assetPollLimit;
    setError(false);
    stopPolling.current = pollScanAsset({
      remainingMs: expiresAt.current - Date.now(),
      load: (signal) => loadScanAsset(productId, assetId, signal),
      onAsset: (result) => {
        if (result.id !== assetId) throw new Error('Unexpected asset id');
        setAsset(result);
      },
      onError: () => setError(true),
      onTimeout: () => setTimedOut(true),
      keepPolling: (result) => aiReviewPending(result.aiReview),
    });
  }, [assetId, productId]);
  useFocusEffect(useCallback(() => {
    active.current = true;
    startPolling();
    return () => { active.current = false; stopPolling.current?.(); };
  }, [startPolling]));
  const processing = !asset || isProcessingAsset(asset.status);
  const reason = asset && (asset.status === 'REJECTED' || asset.status === 'FAILED') ? assetReasonText(asset.rejectionReason) : '';
  const statusText = t(`objectCapture.flow.status.${asset?.status ?? 'PENDING'}`);
  // Only the model's own processing can time out visibly; tips still pending at the deadline say "not ready yet" instead.
  const modelTimedOut = timedOut && processing;
  const advice = useScanAdvice(asset?.aiReview);
  const adviceReady = advice !== null && advice !== 'PENDING';
  useAnnouncement([!processing ? statusText : '', reason, cleanupFailed ? t('objectCapture.flow.cleanupFailed') : '', modelTimedOut ? t('objectCapture.flow.pollTimeout') : '', error ? t('objectCapture.flow.statusError') : '', adviceReady || leaveEntries.length > 0 ? t('objectCapture.advice.title') : ''].filter(Boolean).join('. ') || null);
  return <Screen scroll padded={false}>
    <AppBar title={t('objectCapture.flow.statusTitle')} back safeArea={false} />
    <View style={{ padding: spacing.gutter, gap: spacing[4] }} testID="object-capture-status">
      {!!productName && <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{productName}</Text>}
      {processing && !error && !timedOut && <Spinner />}
      <Text accessibilityRole={processing ? 'text' : 'alert'} accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE}>
        {statusText}
      </Text>
      <Text testID="object-capture-reason" accessibilityRole={reason ? 'alert' : 'text'} accessibilityLiveRegion="assertive" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.danger }}>{reason}</Text>
      <Text accessibilityLiveRegion="assertive" maxFontSizeMultiplier={MAX_FONT_SCALE}>{cleanupFailed ? t('objectCapture.flow.cleanupFailed') : ''}</Text>
      <Text testID="object-capture-evidence" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{evidenceFailed ? t('objectCapture.flow.evidenceNotSent') : ''}</Text>
      <Text testID="object-capture-timeout" accessibilityRole={modelTimedOut ? 'alert' : 'text'} accessibilityLiveRegion="assertive" maxFontSizeMultiplier={MAX_FONT_SCALE}>{modelTimedOut ? t('objectCapture.flow.pollTimeout') : ''}</Text>
      <Text testID="object-capture-status-error" accessibilityRole={error ? 'alert' : 'text'} accessibilityLiveRegion="assertive" maxFontSizeMultiplier={MAX_FONT_SCALE}>{error ? t('objectCapture.flow.statusError') : ''}</Text>
      {error && !timedOut && <Button accessibilityLabel={t('common.retry')} variant="secondary" onPress={startPolling}>{t('common.retry')}</Button>}
      {leaveEntries.length > 0 && <ScanAdviceCard testID="object-capture-leave-check" advice={{ entries: leaveEntries, band: null, none: false }} stopped={false} />}
      {advice && <ScanAdviceCard advice={advice} stopped={timedOut || error} />}
      <Button accessibilityLabel={t('objectCapture.flow.openPanel')} variant="secondary" onPress={() => router.push({ pathname: '/vendor-panel', params: { path: `/vendor/products/${productId}/model` } })}>{t('objectCapture.flow.openPanel')}</Button>
      <Button accessibilityLabel={t('objectCapture.flow.done')} onPress={() => router.replace('/(vendor)/vendor')}>{t('objectCapture.flow.done')}</Button>
    </View>
  </Screen>;
}
