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

describe('mobile asset URL mapping for recess participants (CV2-09b1)', () => {
  const current = { id: 'cur', version: 3, tier: 'GLB', glbUrl: '/current.glb', mobileGlbUrl: '/current.mobile.glb', recessShape: 'RECTANGLE' };
  const guest = (extra: Partial<EditorProduct> = {}) =>
    ({
      id: 'sink',
      resolvedRecessDepth: 0.2,
      recessEligible: true,
      asset: { ...current },
      currentValidatedAsset: { ...current },
      assetVersions: [{ version: 3, glbUrl: '/current.glb', mobileGlbUrl: '/current.mobile.glb' }],
      ...extra,
    }) as unknown as EditorProduct;

  it('never replaces the primary currentValidatedAsset.glbUrl by the mobile derivative', () => {
    const [mapped] = mapMobileAssetUrls([guest()], 'touch');
    expect(mapped!.currentValidatedAsset?.glbUrl).toBe('/current.glb');
    // Ordinary products with a current asset also keep that field primary.
    const [ordinary] = mapMobileAssetUrls([guest({ resolvedRecessDepth: 0, recessEligible: false })], 'touch');
    expect(ordinary!.currentValidatedAsset?.glbUrl).toBe('/current.glb');
  });

  it('a positive-depth guest keeps the primary url in asset and assetVersions on touch, equal to desktop', () => {
    const [touch] = mapMobileAssetUrls([guest()], 'touch');
    const [desktop] = mapMobileAssetUrls([guest()], 'desktop');
    expect(touch!.asset?.glbUrl).toBe('/current.glb');
    expect(touch!.assetVersions[0]!.glbUrl).toBe('/current.glb');
    expect(touch).toEqual(desktop);
    expect(touch!.asset?.glbUrl).toBe(touch!.currentValidatedAsset?.glbUrl);
  });

  it('keeps today mapping for ordinary items, including a gate-off sink with populated raw metadata and a recess root', () => {
    const gateOff = guest({ resolvedRecessDepth: 0, recessEligible: false, recessPlacementReason: null });
    const root = guest({ id: 'counter', resolvedRecessDepth: 0, acceptsRecessed: true });
    const [off, rootMapped] = mapMobileAssetUrls([gateOff, root], 'touch');
    expect(off!.asset?.glbUrl).toBe('/current.mobile.glb');
    expect(off!.assetVersions[0]!.glbUrl).toBe('/current.mobile.glb');
    expect(rootMapped!.asset?.glbUrl).toBe('/current.mobile.glb');
    expect(rootMapped!.currentValidatedAsset?.glbUrl).toBe('/current.glb');
  });

  it('a missing current asset is not replaced by a legacy fallback on touch', () => {
    const [mapped] = mapMobileAssetUrls([guest({ currentValidatedAsset: null })], 'touch');
    expect(mapped!.currentValidatedAsset).toBeNull();
  });
});

