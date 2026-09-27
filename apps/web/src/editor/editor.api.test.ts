import { describe, expect, it } from 'vitest';
import { mapMobileAssetUrls, type EditorProduct } from './editor.api';

const product = {
  id: 'p',
  asset: { id: 'a', version: 2, tier: 'GLB', glbUrl: '/full.glb', mobileGlbUrl: '/mobile.glb' },
  assetVersions: [
    { version: 2, glbUrl: '/full.glb', mobileGlbUrl: '/mobile.glb' },
    { version: 1, glbUrl: '/old.glb', mobileGlbUrl: null },
  ],
} as EditorProduct;

describe('mobile asset URL mapping', () => {
  it('uses derivatives for touch and falls back for older versions', () => {
    const [mapped] = mapMobileAssetUrls([product], 'touch');
    expect(mapped!.asset?.glbUrl).toBe('/mobile.glb');
    expect(mapped!.assetVersions.map((v) => v.glbUrl)).toEqual(['/mobile.glb', '/old.glb']);
    expect(product.asset?.glbUrl).toBe('/full.glb');
  });

  it('keeps full URLs on desktop', () => {
    expect(mapMobileAssetUrls([product], 'desktop')).toEqual([product]);
  });
});
