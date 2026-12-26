import { sceneViewerUrl, type ARAvailability, type ARProduct } from './arCommon';
export { arErrorKey, sceneViewerUrl, type ARAvailability, type ARProduct } from './arCommon';
import { requireOptionalNativeModule } from 'expo';
import { Linking, Platform } from 'react-native';

type ARModule = {
  isARSupported(): boolean;
  presentARQuickLook(url: string, title: string): Promise<void>;
  cancelARQuickLook?(): Promise<void>;
};
function nativeAR(): ARModule | null {
  return Platform.OS === 'ios' ? requireOptionalNativeModule<ARModule>('KeyifCapabilities') : null;
}

export async function cancelARQuickLook(): Promise<void> {
  await nativeAR()?.cancelARQuickLook?.();
}

export async function arAvailability(product: ARProduct): Promise<ARAvailability> {
  const asset = product.asset;
  const glb = asset?.mobileGlbUrl || asset?.glbUrl;
  if (Platform.OS === 'web' || (!glb && !asset?.usdzUrl)) return 'NO_MODEL';
  try {
    if (Platform.OS === 'ios') {
      const native = nativeAR();
      if (!native?.presentARQuickLook || !native.isARSupported()) return 'NO_DEVICE_SUPPORT';
      return asset?.usdzUrl ? 'READY' : 'NO_AR_FILE';
    }
    if (Platform.OS === 'android') {
      if (!glb) return 'NO_AR_FILE';
      return await Linking.canOpenURL(sceneViewerUrl(product)) ? 'READY' : 'NO_DEVICE_SUPPORT';
    }
  } catch { /* Missing dev-client methods or URL handlers: no viewer on this phone. */ }
  return 'NO_DEVICE_SUPPORT';
}

export async function viewInAR(product: ARProduct): Promise<void> {
  if (Platform.OS === 'ios' && product.asset?.usdzUrl) {
    const native = nativeAR();
    if (native?.presentARQuickLook && native.isARSupported()) {
      return native.presentARQuickLook(product.asset.usdzUrl, product.name);
    }
  }
  if (Platform.OS === 'android' && (product.asset?.mobileGlbUrl || product.asset?.glbUrl)) {
    await Linking.openURL(sceneViewerUrl(product));
    return;
  }
  throw Object.assign(new Error('UNSUPPORTED'), { code: 'UNSUPPORTED' });
}

