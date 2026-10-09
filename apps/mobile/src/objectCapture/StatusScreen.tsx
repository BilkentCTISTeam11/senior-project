import { Redirect, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, Text, View } from 'react-native';
import { useSession } from '../auth/session';
import { colors, spacing } from '../theme';
import { AppBar, Button, Screen, Spinner } from '../ui';
import { useVendorMe } from '../vendor/vendor.api';
import { assetReasonText } from './assetReason';
import { canScanVendorProduct, isScanId, isProcessingAsset, type ScanAsset } from './model';
import { getObjectCaptureSupport } from './objectCapture';
import { assetPollLimit, pollScanAsset } from './polling';
import { loadScanAsset } from './products.api';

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
    <Text accessibilityRole="alert" maxFontSizeMultiplier={1.6}>{t('objectCapture.flow.statusError')}</Text>
    <Button accessibilityLabel={t('objectCapture.flow.done')} onPress={() => router.replace('/(vendor)/vendor')}>{t('objectCapture.flow.done')}</Button></Screen>;
  return <ScanStatus key={`${principal.id}:${productId}:${assetId}`} productId={productId} assetId={assetId}
    productName={typeof params.productName === 'string' ? params.productName : ''} cleanupFailed={params.cleanupFailed === '1'} />;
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
    });
  }, [assetId, productId]);
  useFocusEffect(useCallback(() => {
    active.current = true;
    startPolling();
    return () => { active.current = false; stopPolling.current?.(); };
  }, [startPolling]));
  const processing = !asset || isProcessingAsset(asset.status);
  const reason = asset && (asset.status === 'REJECTED' || asset.status === 'FAILED') ? assetReasonText(asset.rejectionReason) : '';
  return <Screen scroll padded={false}>
    <AppBar title={t('objectCapture.flow.statusTitle')} back safeArea={false} />
    <View style={{ padding: spacing.gutter, gap: spacing[4] }} testID="object-capture-status">
      {!!productName && <Text accessibilityRole="header" maxFontSizeMultiplier={1.6}>{productName}</Text>}
      {processing && !error && !timedOut && <Spinner />}
      <Text accessibilityRole={processing ? 'text' : 'alert'} maxFontSizeMultiplier={1.6}>
        {t(`objectCapture.flow.status.${asset?.status ?? 'PENDING'}`)}
      </Text>
      {!!reason && <Text accessibilityRole="alert" maxFontSizeMultiplier={1.6} style={{ color: colors.danger }}>{reason}</Text>}
      {cleanupFailed && <Text maxFontSizeMultiplier={1.6}>{t('objectCapture.flow.cleanupFailed')}</Text>}
      {timedOut && <Text accessibilityRole="alert" maxFontSizeMultiplier={1.6}>{t('objectCapture.flow.pollTimeout')}</Text>}
      {error && <>
        <Text accessibilityRole="alert" maxFontSizeMultiplier={1.6}>{t('objectCapture.flow.statusError')}</Text>
        {!timedOut && <Button accessibilityLabel={t('common.retry')} variant="secondary" onPress={startPolling}>{t('common.retry')}</Button>}
      </>}
      <Button accessibilityLabel={t('objectCapture.flow.openPanel')} variant="secondary" onPress={() => router.push({ pathname: '/vendor-panel', params: { path: `/vendor/products/${productId}/model` } })}>{t('objectCapture.flow.openPanel')}</Button>
      <Button accessibilityLabel={t('objectCapture.flow.done')} onPress={() => router.replace('/(vendor)/vendor')}>{t('objectCapture.flow.done')}</Button>
    </View>
  </Screen>;
}
