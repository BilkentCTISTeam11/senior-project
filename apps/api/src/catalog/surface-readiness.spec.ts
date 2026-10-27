import { describe, expect, it } from 'vitest';
import { canonicalSurfaceTargets, surfaceDraftReadiness } from './surface-readiness';

const base = { categoryEligible: true, targets: ['FLOOR'], price: 120, vendorStatus: 'APPROVED' };

describe('surfaceDraftReadiness', () => {
  it('reports complete metadata without ever claiming publication or render readiness', () => {
    expect(surfaceDraftReadiness(base)).toEqual({
      checks: { category: true, targets: true, price: true },
      metadataReady: true,
      vendorApproved: true,
      publicationReady: false,
      blockers: ['SURFACE_PUBLICATION_CLOSED', 'SURFACE_APPEARANCE_DEFERRED'],
    });
  });

  it.each([
    ['category', { categoryEligible: false }, { category: false, targets: true, price: true }],
    ['targets', { targets: [] as string[] }, { category: true, targets: false, price: true }],
    ['duplicate targets', { targets: ['FLOOR', 'FLOOR'] }, { category: true, targets: false, price: true }],
    ['unknown target', { targets: ['ROOF'] }, { category: true, targets: false, price: true }],
    ['zero price', { price: 0 }, { category: true, targets: true, price: false }],
    ['NaN price', { price: Number.NaN }, { category: true, targets: true, price: false }],
    ['infinite price', { price: Number.POSITIVE_INFINITY }, { category: true, targets: true, price: false }],
  ])('a failing %s makes the metadata incomplete and says which check failed', (_label, patch, checks) => {
    const result = surfaceDraftReadiness({ ...base, ...patch });
    expect(result.checks).toEqual(checks);
    expect(result.metadataReady).toBe(false);
    expect(result.blockers).toEqual(['SURFACE_PUBLICATION_CLOSED', 'SURFACE_APPEARANCE_DEFERRED', 'SURFACE_METADATA_INCOMPLETE']);
  });

  it.each(['PENDING', 'REJECTED', 'SUSPENDED'])('lists VENDOR_NOT_APPROVED last for a %s vendor, independent of the metadata', (vendorStatus) => {
    const result = surfaceDraftReadiness({ ...base, vendorStatus });
    expect(result).toMatchObject({ vendorApproved: false, metadataReady: true, publicationReady: false });
    expect(result.blockers).toEqual(['SURFACE_PUBLICATION_CLOSED', 'SURFACE_APPEARANCE_DEFERRED', 'VENDOR_NOT_APPROVED']);
    const both = surfaceDraftReadiness({ ...base, vendorStatus, categoryEligible: false });
    expect(both.blockers).toEqual(['SURFACE_PUBLICATION_CLOSED', 'SURFACE_APPEARANCE_DEFERRED', 'SURFACE_METADATA_INCOMPLETE', 'VENDOR_NOT_APPROVED']);
  });

  it('has no object dimension, placement or GLB checks (not applicable, not failing booleans)', () => {
    const result = surfaceDraftReadiness(base);
    expect(Object.keys(result.checks)).toEqual(['category', 'targets', 'price']);
  });
});

describe('canonicalSurfaceTargets', () => {
  it('orders FLOOR/WALL/CEILING and refuses duplicates, nulls, unknowns and empties', () => {
    expect(canonicalSurfaceTargets(['CEILING', 'FLOOR'])).toEqual(['FLOOR', 'CEILING']);
    expect(canonicalSurfaceTargets(['WALL', 'CEILING', 'FLOOR'])).toEqual(['FLOOR', 'WALL', 'CEILING']);
    for (const bad of [[], ['FLOOR', 'FLOOR'], ['FLOOR', null], ['ROOF'], ['floor'], ['FLOOR', 'WALL', 'CEILING', 'FLOOR']]) {
      expect(canonicalSurfaceTargets(bad)).toBeNull();
    }
  });
});
