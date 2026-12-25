import type { ProductDetail } from '@keyif/api-client';

export type ARProduct = Pick<ProductDetail, 'name' | 'asset'>;

/** HTTPS is intentional: RN Linking does not parse intent:// into an Android Intent. */
export function sceneViewerUrl(product: ARProduct): string {
  const glb = product.asset?.mobileGlbUrl || product.asset?.glbUrl || '';
  return `https://arvr.google.com/scene-viewer/1.2?file=${encodeURIComponent(glb)}&mode=ar_preferred&resizable=false&title=${encodeURIComponent(product.name)}&disable_occlusion=true`;
}

/**
 * Why the AR button can or cannot be shown. `NO_MODEL`: the product has no 3D model at all (nothing to explain); `NO_AR_FILE`: it
 * has one, but not the file this phone's viewer needs (USDZ on iOS); `NO_DEVICE_SUPPORT`: this phone or app build has no AR viewer.
 */
export type ARAvailability = 'READY' | 'NO_MODEL' | 'NO_AR_FILE' | 'NO_DEVICE_SUPPORT';

export function arErrorKey(error: unknown): string | null {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  switch (code) {
    case 'CANCELLED': return null;
    case 'INTERRUPTED': return 'ar.errors.interrupted';
    case 'DOWNLOAD_FAILED': return 'ar.errors.downloadFailed';
    case 'INVALID_FILE': return 'ar.errors.invalidFile';
    case 'BUSY': return 'ar.errors.busy';
    default: return 'ar.errors.unsupported';
  }
}
