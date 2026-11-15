import { describe, expect, it } from 'vitest';
import { drapeFieldsOf, drapeOf, foldOf, type AssetDrapeColumns } from './drape';
import { currentValidatedAssetOf } from './recess';

const DRAPE: AssetDrapeColumns = { drapeVersion: 1, drapeSide: 0.055, drapeFoot: 0.055, drapeDown: 0.26, drapeRefW: 1, drapeRefL: 2 };
const FOLD: AssetDrapeColumns = {
  foldGlbUrl: 'https://a/f.glb', foldMobileGlbUrl: 'https://a/fm.glb', foldBoundsWidth: 1.1, foldBoundsDepth: 0.6, foldBoundsHeight: 0.2, foldTriangleCount: 3000, foldFileSize: 4321,
};

describe('CV2-24 4c drape DTO mapping', () => {
  it('an ordinary asset has neither drape nor fold', () => {
    expect(drapeFieldsOf({})).toEqual({ drape: null, fold: null });
    expect(drapeFieldsOf(null)).toEqual({ drape: null, fold: null });
    expect(drapeFieldsOf({ drapeVersion: null, foldGlbUrl: null })).toEqual({ drape: null, fold: null });
  });
  it('maps a full drape and a full fold', () => {
    expect(drapeOf({ ...DRAPE, ...FOLD })).toEqual({ version: 1, side: 0.055, foot: 0.055, down: 0.26, refW: 1, refL: 2 });
    expect(foldOf({ ...DRAPE, ...FOLD })).toEqual({
      glbUrl: 'https://a/f.glb', mobileGlbUrl: 'https://a/fm.glb', boundsWidth: 1.1, boundsDepth: 0.6, boundsHeight: 0.2, triangleCount: 3000, fileSize: 4321,
    });
  });
  it('a partial set is flat (never half a drape), and a fold needs the drape', () => {
    expect(drapeOf({ ...DRAPE, drapeDown: null })).toBeNull();
    expect(foldOf({ ...DRAPE, ...FOLD, foldFileSize: null })).toBeNull();
    expect(foldOf(FOLD)).toBeNull();
    expect(foldOf({ ...DRAPE, ...FOLD, drapeVersion: null })).toBeNull();
  });
  it('currentValidatedAssetOf exposes them next to the recess fields', () => {
    const base = { id: 'a', version: 3, tier: 'TIER1_TEAM', glbUrl: 'g', mobileGlbUrl: 'm', heightMap: null, boundsWidth: 1, boundsDepth: 2, boundsHeight: 0.3, recessDepth: null, recessShape: null, isCurrent: true, status: 'VALIDATED' };
    const draped = currentValidatedAssetOf({ ...base, ...DRAPE, ...FOLD } as never);
    expect(draped).toMatchObject({ recessDepth: null, drape: { down: 0.26 }, fold: { fileSize: 4321 } });
    expect(currentValidatedAssetOf(base as never)).toMatchObject({ drape: null, fold: null });
    expect(currentValidatedAssetOf(null)).toBeNull();
  });
});
