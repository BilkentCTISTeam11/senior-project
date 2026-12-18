import { router } from 'expo-router';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform } from 'react-native';
import { getObjectCaptureSupport } from '../objectCapture/objectCapture';
import { canScanVendorProduct } from '../objectCapture/model';
import { Button } from '../ui';
import { useVendorMe } from '../vendor/vendor.api';
import { scanProductIdFromPath } from './model';
import { PanelWebView, type PanelWebViewProps } from './PanelWebView';

export function openProductScan(productId: string): void {
  router.push({ pathname: '/vendor-scan', params: { productId } });
}

/**
 * The vendor panel with the 3D scan entry: on a product page (`/vendor/products/<uuid>` and below) the app bar shows
 * "3D tara", and the page's `scan` message opens the same flow. Both only where `canScanVendorProduct` holds.
 */
export function VendorPanelWebView(props: Omit<PanelWebViewProps, 'prefix' | 'onPanelPath' | 'onScanProduct' | 'headerActions'>) {
  const { t } = useTranslation();
  const vendor = useVendorMe();
  const [path, setPath] = useState(props.path);
  const canScan = canScanVendorProduct(Platform.OS, Platform.OS === 'ios' ? getObjectCaptureSupport() : 'unsupported', vendor.data?.status);
  const productId = canScan ? scanProductIdFromPath(path) : null;
  const onPanelPath = useCallback((next: string) => setPath(next), []);
  return <PanelWebView {...props} prefix="/vendor" onPanelPath={onPanelPath}
    onScanProduct={canScan ? openProductScan : undefined}
    headerActions={productId ? <Button testID="panel-scan-product" size="sm" accessibilityLabel={t('panel.scanProduct')} onPress={() => openProductScan(productId)}>{t('panel.scanProduct')}</Button> : null} />;
}
