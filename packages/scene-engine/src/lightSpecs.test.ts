import { describe, expect, it } from 'vitest';
import { SPOT_ASSET_BY_PRODUCT_ID, SPOT_LUMEN_BY_PRODUCT_ID } from './defaultSpotProduct';
import {
  LEGACY_BEAM_DEG,
  LIGHT_SPEC_BY_PRODUCT_ID,
  lightSpecOf,
  stampSpotLook,
} from './lightSpecs';

const idOf = (asset: string) =>
  Object.entries(SPOT_ASSET_BY_PRODUCT_ID).find(([, a]) => a === asset)![0];

describe('LIGHT_SPEC_BY_PRODUCT_ID (spec 9.1, 14.2)', () => {
  it('covers exactly the 18 mapped spot products', () => {
    expect(Object.keys(LIGHT_SPEC_BY_PRODUCT_ID).sort()).toEqual(
      Object.keys(SPOT_LUMEN_BY_PRODUCT_ID).sort(),
    );
    expect(Object.keys(LIGHT_SPEC_BY_PRODUCT_ID)).toHaveLength(18);
  });

  it('follows the 9.1 table per family', () => {
    for (const asset of ['spot-slim-80', 'spot-slim-200', 'spot-rec-80', 'spot-rec-200']) {
      expect(lightSpecOf(idOf(asset))).toMatchObject({
        beamDeg: 100,
        beamOptions: [24, 36, 60, 100],
        accepts: ['OPAL', 'HONEYCOMB', 'SPREAD', 'OVAL', 'WASH'],
      });
    }
    for (const asset of ['spot-cyl-60', 'spot-cyl-110'])
      expect(lightSpecOf(idOf(asset))).toMatchObject({
        beamDeg: 60,
        beamOptions: [24, 36, 60, 100],
      });
    for (const asset of ['spot-recd-60', 'spot-recd-110'])
      expect(lightSpecOf(idOf(asset))).toMatchObject({
        beamDeg: 60,
        beamOptions: [24, 36, 60],
        accepts: ['SPREAD', 'OVAL', 'WASH'],
      });
    expect(lightSpecOf(idOf('spot-slim-100'))!.cct).toEqual([2700, 3000, 4000, 6500]);
  });

  it('is frozen and a product without an entry has no spec', () => {
    expect(Object.isFrozen(LIGHT_SPEC_BY_PRODUCT_ID)).toBe(true);
    expect(lightSpecOf('unknown')).toBeUndefined();
  });
});

describe('stampSpotLook (spec 14.7)', () => {
  const slim = idOf('spot-slim-100');
  const cyl = idOf('spot-cyl-75');
  const deep = idOf('spot-recd-75');

  it('writes nothing for a product whose beam is the legacy look (no fixtures entry, so the AI keeps treating it as untouched)', () => {
    expect(LEGACY_BEAM_DEG).toBe(100);
    expect(stampSpotLook({ productId: slim, fixtureType: 'SPOT' })).toBeNull();
    expect(stampSpotLook({ productId: 'unmapped', fixtureType: 'SPOT' })).toBeNull();
  });

  it('writes the beam ONLY (never colorTemp) for a product whose beam differs from the legacy look', () => {
    expect(stampSpotLook({ productId: cyl, fixtureType: 'SPOT' })).toEqual({
      beam: 60,
      dropped: false,
    });
    expect(stampSpotLook({ productId: deep, fixtureType: 'SPOT' })).toEqual({
      beam: 60,
      dropped: false,
    });
  });

  it('a non-SPOT product gets nothing; a previous look is cleared silently', () => {
    expect(stampSpotLook({ productId: 'chandelier', fixtureType: 'CHANDELIER' })).toBeNull();
    expect(
      stampSpotLook({ productId: 'chandelier', fixtureType: 'CHANDELIER', previous: { beam: 36 } }),
    ).toEqual({ dropped: false });
  });

  it('replace / swap keeps a previous beam and optic while the new product takes them', () => {
    expect(
      stampSpotLook({ productId: cyl, fixtureType: 'SPOT', previous: { beam: 36, optic: 'OPAL' } }),
    ).toEqual({
      beam: 36,
      optic: 'OPAL',
      dropped: false,
    });
    expect(
      stampSpotLook({ productId: slim, fixtureType: 'SPOT', previous: { beam: 100 } }),
    ).toEqual({ beam: 100, dropped: false });
  });

  it('drops what the new product does not take and says so (never silent)', () => {
    // The deep family has no OPAL and no 100 degree beam; its own 60 degrees is then stamped.
    expect(
      stampSpotLook({
        productId: deep,
        fixtureType: 'SPOT',
        previous: { beam: 100, optic: 'OPAL' },
      }),
    ).toEqual({ beam: 60, dropped: true });
    expect(
      stampSpotLook({ productId: slim, fixtureType: 'SPOT', previous: { optic: 'SPREAD' } }),
    ).toEqual({ optic: 'SPREAD', dropped: false });
    // A product without a spec takes any beam but no accessory.
    expect(
      stampSpotLook({
        productId: 'unmapped',
        fixtureType: 'SPOT',
        previous: { beam: 45, optic: 'OPAL' },
      }),
    ).toEqual({ beam: 45, dropped: true });
    expect(
      stampSpotLook({ productId: 'unmapped', fixtureType: 'SPOT', previous: { optic: 'OPAL' } }),
    ).toEqual({ dropped: true });
  });
});
