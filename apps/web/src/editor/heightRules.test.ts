import { describe, expect, it } from 'vitest';
import { isHeightAdjustable } from './heightRules';

describe('isHeightAdjustable', () => {
  it('lets hanging ceiling fixtures move, not built-in ones', () => {
    expect(isHeightAdjustable({ anchorType: 'CEILING', fixtureType: 'CHANDELIER' })).toBe(true);
    expect(isHeightAdjustable({ anchorType: 'CEILING', fixtureType: 'PENDANT' })).toBe(true);
    expect(isHeightAdjustable({ anchorType: 'CEILING', fixtureType: 'NONE' })).toBe(true);
    expect(isHeightAdjustable({ anchorType: 'CEILING', fixtureType: 'SPOT' })).toBe(false);
    expect(isHeightAdjustable({ anchorType: 'CEILING', fixtureType: 'LED_STRIP' })).toBe(false);
  });

  it('keeps curtains on their rail but lets other wall items move', () => {
    expect(
      isHeightAdjustable({ anchorType: 'WALL', fixtureType: 'NONE', categorySlug: 'perde' }),
    ).toBe(false);
    expect(
      isHeightAdjustable({ anchorType: 'WALL', fixtureType: 'SCONCE', categorySlug: 'aydinlatma' }),
    ).toBe(true);
    expect(
      isHeightAdjustable({
        anchorType: 'WALL',
        fixtureType: 'LED_STRIP',
        categorySlug: 'led-serit',
      }),
    ).toBe(true);
    expect(isHeightAdjustable({ anchorType: 'WALL', fixtureType: 'NONE' })).toBe(true);
  });

  it('has nothing to say about floor items, which follow the floor', () => {
    expect(isHeightAdjustable({ anchorType: 'FLOOR', fixtureType: 'NONE' })).toBe(false);
    expect(isHeightAdjustable({ anchorType: 'SURFACE', fixtureType: 'TABLE_LAMP' })).toBe(false);
  });
});
