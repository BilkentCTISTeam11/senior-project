import { describe, expect, it } from 'vitest';
import {
  BUILTIN_FLOOR_KEY,
  BUILTIN_WALL_KEY,
  DEFAULT_DOOR_PRODUCT_ID,
  DEFAULT_FLOOR_SURFACE,
  DEFAULT_WALL_SURFACE,
  NEW_ROOM_SURFACE_PRODUCT_IDS,
} from './newRoomDefaults';
import { effectiveFit, type OpeningFitContext, type OpeningFitSpec } from './openingProducts';

/** CV2-19 C: the default door (Amerikan 6 panel, 86 cm leaf: outer 1.016 x 2.106 m) fitted into a 0.90 x 2.10 template door. */
const spec: OpeningFitSpec = { openingType: 'DOOR', operation: 'SINGLE_LEAF', clearWidth: 0.86, clearHeight: 2.0 } as OpeningFitSpec;
const product = { width: 1.016, height: 2.106 };
const opening = { type: 'DOOR' as const, width: 0.9, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' as const, offset: 1 };
const context: OpeningFitContext = { wallLength: 4, ceilingHeight: 2.7, siblings: [] };

describe('default door fit (CV2-19 C)', () => {
  it('resizes the 0.90 template door to 1.016 x 2.106, recentred, and passes validation', () => {
    const fit = effectiveFit(spec, product, opening, context);
    expect(fit.state).toBe('RESIZE');
    expect(fit.blocked).toBeNull();
    expect(fit.patch).toMatchObject({ width: 1.016, height: 2.106, sillHeight: 0 });
    expect(fit.patch!.offset).toBeCloseTo(1 - (1.016 - 0.9) / 2, 6);
  });

  it('is refused on a wall shorter than the door (TOO_WIDE)', () => {
    expect(effectiveFit(spec, product, { ...opening, offset: 0.02 }, { ...context, wallLength: 0.95 }).blocked).toBe('TOO_WIDE');
  });

  it('is refused next to a window it would overlap (OVERLAPS)', () => {
    const siblings = [{ offset: 1.9, width: 1 }];
    expect(effectiveFit(spec, product, opening, { ...context, siblings }).blocked).toBe('OVERLAPS');
  });

  it('is refused under a 2.0 m ceiling (TOO_TALL)', () => {
    expect(effectiveFit(spec, product, opening, { ...context, ceilingHeight: 2.0 }).blocked).toBe('TOO_TALL');
  });
});

describe('new-room default constants', () => {
  it('are distinct uuids with the built-in keys as the MaterialRef fallback', () => {
    const ids = [...NEW_ROOM_SURFACE_PRODUCT_IDS, DEFAULT_DOOR_PRODUCT_ID];
    expect(new Set(ids).size).toBe(3);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(DEFAULT_WALL_SURFACE).toMatchObject({ key: BUILTIN_WALL_KEY, productKey: 'renoda-paint:kar-beyazi' });
    expect(DEFAULT_FLOOR_SURFACE).toMatchObject({ key: BUILTIN_FLOOR_KEY, productKey: 'polyhaven:laminate-floor-02' });
  });
});
