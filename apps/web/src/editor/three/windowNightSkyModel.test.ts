import { describe, expect, it } from 'vitest';
import { Color } from 'three';
import { skyGradient } from './skylight/skylightSky';
import { opensOnNightSky, WINDOW_NIGHT_SKY_INSET, windowNightSkyCard, windowNightSkyColors } from './windowNightSkyModel';

// S1-03c: which openings look out on the night sky card, its size and place, and its colours (spec L4, shot H2).
const luma = (hex: string) => {
  const c = new Color(hex).convertLinearToSRGB();
  return 255 * (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b);
};

describe('window night sky card', () => {
  it('windows always; pass-through OPENING never; a fitted door only with reported glass; any other door only when GLAZED', () => {
    expect(opensOnNightSky({ type: 'WINDOW', style: 'SINGLE', fitted: false, glass: undefined })).toBe(true);
    expect(opensOnNightSky({ type: 'WINDOW', style: 'GRID', fitted: true, glass: undefined })).toBe(true);
    expect(opensOnNightSky({ type: 'OPENING', style: 'SINGLE', fitted: false, glass: undefined })).toBe(false);
    expect(opensOnNightSky({ type: 'OPENING', style: 'GLAZED', fitted: false, glass: true })).toBe(false);
    expect(opensOnNightSky({ type: 'DOOR', style: 'GLAZED', fitted: false, glass: undefined })).toBe(true);
    expect(opensOnNightSky({ type: 'DOOR', style: 'PANEL', fitted: false, glass: undefined })).toBe(false);
    expect(opensOnNightSky({ type: 'DOOR', style: 'FLAT', fitted: false, glass: undefined })).toBe(false);
    expect(opensOnNightSky({ type: 'DOOR', style: 'GLAZED', fitted: true, glass: true })).toBe(true);
    // A fitted solid door (even if its procedural style says GLAZED), or one whose model has not reported yet.
    expect(opensOnNightSky({ type: 'DOOR', style: 'GLAZED', fitted: true, glass: false })).toBe(false);
    expect(opensOnNightSky({ type: 'DOOR', style: 'PANEL', fitted: true, glass: undefined })).toBe(false);
  });

  it('is exactly the opening, just inside the wall\'s outer face (local z from the room-side plane)', () => {
    expect(windowNightSkyCard({ width: 1.2, height: 1.3 }, 0.2)).toEqual({ width: 1.2, height: 1.3, z: -0.2 + WINDOW_NIGHT_SKY_INSET });
    expect(WINDOW_NIGHT_SKY_INSET).toBeGreaterThan(0);
    expect(WINDOW_NIGHT_SKY_INSET).toBeLessThan(0.02);
  });

  it('reuses the skylight night mid tone (#0d1a38) as its darkest stop and goes lighter, blue-dominant, never near black', () => {
    const { top, horizon } = windowNightSkyColors();
    expect(top).toBe(skyGradient(true, '#bfc0c0').mid);
    expect(top).toBe('#0d1a38');
    for (const hex of [top, horizon]) {
      const c = new Color(hex);
      expect(c.b).toBeGreaterThan(c.g);
      expect(c.g).toBeGreaterThan(c.r);
      expect(luma(hex)).toBeGreaterThanOrEqual(20);
    }
    expect(luma(horizon)).toBeGreaterThan(luma(top));
  });
});
