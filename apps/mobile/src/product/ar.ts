import { sceneViewerUrl, type ARProduct } from './arCommon';
export { arErrorKey, sceneViewerUrl, type ARProduct } from './arCommon';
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

export async function canViewInAR(product: ARProduct): Promise<boolean> {
  try {
    if (Platform.OS === 'ios') {
      const native = nativeAR();
      return !!product.asset?.usdzUrl && !!native?.presentARQuickLook && native.isARSupported();
    }
    if (Platform.OS === 'android' && (product.asset?.mobileGlbUrl || product.asset?.glbUrl)) {
      return await Linking.canOpenURL(sceneViewerUrl(product));
    }
  } catch { /* Missing dev-client methods or URL handlers simply hide the button. */ }
  return false;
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

