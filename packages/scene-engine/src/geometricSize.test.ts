import { describe, expect, it } from 'vitest';
import { geometricSize } from './geometricSize';

describe('geometricSize', () => {
  const listing = { width: 1.72, depth: 2.14, height: 1.05 };

  it('prefers measured model bounds over listing dimensions', () => {
    expect(geometricSize({ ...listing, asset: { glbUrl: '/bed.glb', boundsWidth: 1.74, boundsDepth: 2.16, boundsHeight: 1.08 } }))
      .toEqual({ width: 1.74, depth: 2.16, height: 1.08 });
  });

  it('falls back for a missing model or missing measured axis', () => {
    expect(geometricSize({ ...listing, asset: null })).toEqual(listing);
    expect(geometricSize({ ...listing, asset: { glbUrl: null, boundsWidth: 1.74 } })).toEqual(listing);
    expect(geometricSize({ ...listing, asset: { glbUrl: '/bed.glb', boundsWidth: 1.74, boundsDepth: null, boundsHeight: 0 } }))
      .toEqual({ width: 1.74, depth: 2.14, height: 1.05 });
  });
});
