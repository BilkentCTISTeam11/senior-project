import { describe, expect, it } from 'vitest';
import { mapEditorAssetUrls, type EditorProduct } from './editor.api';

const product = {
  id: 'p',
  asset: { id: 'a', version: 2, tier: 'GLB', glbUrl: '/full.glb', mobileGlbUrl: '/mobile.glb' },
  assetVersions: [
    { version: 2, glbUrl: '/full.glb', mobileGlbUrl: '/mobile.glb' },
    { version: 1, glbUrl: '/old.glb', mobileGlbUrl: null },
  ],
} as EditorProduct;

describe('editor asset URL mapping (CV2-15: every device tier)', () => {
  it('uses derivatives and falls back for older versions', () => {
    const [mapped] = mapEditorAssetUrls([product]);
    expect(mapped!.asset?.glbUrl).toBe('/mobile.glb');
    expect(mapped!.assetVersions.map((v) => v.glbUrl)).toEqual(['/mobile.glb', '/old.glb']);
    expect(product.asset?.glbUrl).toBe('/full.glb');
  });

  it('maps ordinary items to the derivative', () => {
    const [mapped] = mapEditorAssetUrls([{ ...product, id: 'q' }]);
    expect(mapped!.asset?.glbUrl).toBe('/mobile.glb');
    expect(mapped!.asset?.mobileGlbUrl).toBe('/mobile.glb');
    const [noDerivative] = mapEditorAssetUrls([
      { ...product, asset: { ...product.asset!, mobileGlbUrl: null }, assetVersions: [{ version: 2, glbUrl: '/full.glb' }] },
    ]);
    expect(noDerivative!.asset?.glbUrl).toBe('/full.glb');
    expect(noDerivative!.assetVersions[0]!.glbUrl).toBe('/full.glb');
  });
});

describe('editor asset URL mapping for recess participants (CV2-09b1)', () => {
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
    const [mapped] = mapEditorAssetUrls([guest()]);
    expect(mapped!.currentValidatedAsset?.glbUrl).toBe('/current.glb');
    // Ordinary products with a current asset also keep that field primary.
    const [ordinary] = mapEditorAssetUrls([guest({ resolvedRecessDepth: 0, recessEligible: false })]);
    expect(ordinary!.currentValidatedAsset?.glbUrl).toBe('/current.glb');
  });

  it('a positive-depth guest keeps the primary url in asset and assetVersions', () => {
    const [mapped] = mapEditorAssetUrls([guest()]);
    expect(mapped!.asset?.glbUrl).toBe('/current.glb');
    expect(mapped!.assetVersions[0]!.glbUrl).toBe('/current.glb');
    expect(mapped).toEqual(guest());
    expect(mapped!.asset?.glbUrl).toBe(mapped!.currentValidatedAsset?.glbUrl);
  });

  it('maps ordinary items, including a gate-off sink with populated raw metadata and a recess root', () => {
    const gateOff = guest({ resolvedRecessDepth: 0, recessEligible: false, recessPlacementReason: null });
    const root = guest({ id: 'counter', resolvedRecessDepth: 0, acceptsRecessed: true });
    const [off, rootMapped] = mapEditorAssetUrls([gateOff, root]);
    expect(off!.asset?.glbUrl).toBe('/current.mobile.glb');
    expect(off!.assetVersions[0]!.glbUrl).toBe('/current.mobile.glb');
    expect(rootMapped!.asset?.glbUrl).toBe('/current.mobile.glb');
    expect(rootMapped!.currentValidatedAsset?.glbUrl).toBe('/current.glb');
  });

  it('a missing current asset is not replaced by a legacy fallback', () => {
    const [mapped] = mapEditorAssetUrls([guest({ currentValidatedAsset: null })]);
    expect(mapped!.currentValidatedAsset).toBeNull();
  });
});

describe('bundle members (CV2-15)', () => {
  const current = { id: 'cur', version: 3, tier: 'GLB', glbUrl: '/sink.glb', mobileGlbUrl: '/sink.mobile.glb', recessShape: 'RECTANGLE' };
  const recessMember = {
    id: 'sink',
    resolvedRecessDepth: 0.2,
    recessEligible: true,
    asset: { ...current },
    currentValidatedAsset: { ...current },
    assetVersions: [{ version: 3, glbUrl: '/sink.glb', mobileGlbUrl: '/sink.mobile.glb' }],
  } as unknown as EditorProduct;
  const member = (p: EditorProduct, offsetX: number) => ({ offsetX, offsetY: 0, offsetZ: 0, rotationDelta: 0, product: p });
  const bundle = {
    ...product,
    id: 'set',
    isBundle: true,
    asset: null,
    assetVersions: [],
    bundleMembers: [member(product, 0), member(recessMember, 0.4)],
  } as EditorProduct;

  it('maps ordinary members to the derivative and keeps the primary for a positive-depth recess member', () => {
    const [mapped] = mapEditorAssetUrls([bundle]);
    const [ordinary, sink] = mapped!.bundleMembers!;
    expect(ordinary!.product.asset?.glbUrl).toBe('/mobile.glb');
    expect(ordinary!.product.assetVersions.map((v) => v.glbUrl)).toEqual(['/mobile.glb', '/old.glb']);
    expect(ordinary!.offsetX).toBe(0);
    expect(sink!.product).toEqual(recessMember);
    expect(sink!.product.currentValidatedAsset?.glbUrl).toBe('/sink.glb');
    expect(sink!.offsetX).toBe(0.4);
    // The input is never mutated.
    expect(bundle.bundleMembers![0]!.product.asset?.glbUrl).toBe('/full.glb');
  });

  it('leaves a product without members unchanged in shape', () => {
    const [mapped] = mapEditorAssetUrls([product]);
    expect('bundleMembers' in mapped!).toBe(false);
  });
});
