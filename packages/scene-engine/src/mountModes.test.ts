import { describe, expect, it } from 'vitest';
import { mountModes } from './mountModes';

describe('mountModes (CV2-12c-2)', () => {
  it('lists the allowed anchors in canonical order', () => {
    expect(mountModes({ anchorType: 'SURFACE', allowedAnchors: ['SURFACE', 'FLOOR', 'WALL'] }, 'vazo-obje')).toEqual(['FLOOR', 'WALL', 'SURFACE']);
    expect(mountModes({ anchorType: 'WALL', allowedAnchors: ['FLOOR', 'WALL'] }, 'klima')).toEqual(['FLOOR', 'WALL']);
  });
  it('falls back to the product anchor without an allowed set', () => {
    expect(mountModes({ anchorType: 'FLOOR' }, 'yatak')).toEqual(['FLOOR']);
  });
  it('offers a TV without a stand-less variant only on top', () => {
    const tv = { anchorType: 'FLOOR', allowedAnchors: ['FLOOR', 'WALL', 'SURFACE'] } as const;
    expect(mountModes(tv, 'televizyon')).toEqual(['SURFACE']);
    expect(mountModes(tv, 'monitor')).toEqual(['SURFACE']);
    expect(mountModes(tv, 'televizyon', { hasWallVariant: true })).toEqual(['FLOOR', 'WALL', 'SURFACE']);
  });
  it('keeps a TV that is itself a wall product, and one with no top mode loses only the wall', () => {
    expect(mountModes({ anchorType: 'WALL', allowedAnchors: ['WALL'] }, 'televizyon')).toEqual(['WALL']);
    expect(mountModes({ anchorType: 'FLOOR', allowedAnchors: ['FLOOR', 'WALL'] }, 'televizyon')).toEqual(['FLOOR']);
  });
});
