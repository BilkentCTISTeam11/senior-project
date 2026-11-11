import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LIGHT_SPEC_BY_PRODUCT_ID, SPOT_ASSET_BY_PRODUCT_ID } from '@keyif/scene-engine';

/**
 * CV2-20 (spec 14.2): the 18 spot products' light data is a static map in `@keyif/scene-engine` (the web cannot read the generator
 * params). This test, like `default-spot-product.spec.ts`, pins it to the generator's per-asset photometry in
 * `tools/catalog-cv216/blender/params-16c1.json` (slim, cylinder) and `params-04g.json` (recessed, deep recessed).
 */
interface Photometry {
  beamDeg: number;
  colorTemp: number;
}
const PARAMS_DIR = resolve(__dirname, '../../../../tools/catalog-cv216/blender');
const photometryByAsset = new Map<string, Photometry>();
for (const file of ['params-16c1.json', 'params-04g.json']) {
  const params = JSON.parse(readFileSync(resolve(PARAMS_DIR, file), 'utf8')) as {
    assets: { assetId: string; photometry: Photometry }[];
  };
  for (const asset of params.assets) photometryByAsset.set(asset.assetId, asset.photometry);
}

describe('LIGHT_SPEC_BY_PRODUCT_ID mirror of the generator photometry', () => {
  it('has exactly the asset set of SPOT_ASSET_BY_PRODUCT_ID, which the generator params list', () => {
    expect([...photometryByAsset.keys()].sort()).toEqual(
      Object.values(SPOT_ASSET_BY_PRODUCT_ID).sort(),
    );
    expect(Object.keys(LIGHT_SPEC_BY_PRODUCT_ID).sort()).toEqual(
      Object.keys(SPOT_ASSET_BY_PRODUCT_ID).sort(),
    );
    expect(Object.keys(LIGHT_SPEC_BY_PRODUCT_ID)).toHaveLength(18);
  });

  it('beamDeg equals photometry.beamDeg, the beam options include it, the CCT list contains photometry.colorTemp', () => {
    for (const [productId, assetId] of Object.entries(SPOT_ASSET_BY_PRODUCT_ID)) {
      const spec = LIGHT_SPEC_BY_PRODUCT_ID[productId]!;
      const photometry = photometryByAsset.get(assetId)!;
      expect(spec.beamDeg, assetId).toBe(photometry.beamDeg);
      expect(spec.beamOptions, assetId).toContain(spec.beamDeg);
      expect(spec.cct, assetId).toContain(photometry.colorTemp);
      expect([...spec.cct], assetId).toEqual([...spec.cct].sort((a, b) => a - b));
      expect(new Set(spec.beamOptions).size, assetId).toBe(spec.beamOptions.length);
      for (const beam of spec.beamOptions) {
        expect(beam).toBeGreaterThanOrEqual(10);
        expect(beam).toBeLessThanOrEqual(150);
      }
      expect((spec.accepts as readonly string[]).includes('CLEAR'), assetId).toBe(false);
    }
  });
});
