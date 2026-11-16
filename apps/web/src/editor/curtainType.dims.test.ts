import { describe, expect, it } from 'vitest';
import { curtainLayerRole } from '@keyif/scene-engine';
import { dimsOf } from './editor.store';
import { product } from './recessTestKit';

/** CV2-21 21a0: the editor reads the catalogue's curtain type first (via the shared `productDimsOf`); the name fallback is for null only. */
describe('editor dims carry the catalogue curtain type', () => {
  const curtain = (id: string, name: string, extra: Record<string, unknown> = {}) =>
    product(id, { name, anchorType: 'WALL', allowedAnchors: ['WALL'], categorySlug: 'perde', ...extra });

  it('a typed perde product: the type wins over a misleading name', () => {
    const products = { a: curtain('a', 'Tül görünümlü kadife', { curtain: { curtainType: 'DRAPE' } }) };
    const dims = dimsOf(products).get('a')!;
    expect(dims.curtainType).toBe('DRAPE');
    expect(curtainLayerRole(dims)).toBe('DRAPE');
  });

  it('an untyped perde product (curtain null or absent) falls back to the name', () => {
    const products = { a: curtain('a', 'Tül perde', { curtain: null }), b: curtain('b', 'Blackout perde') };
    const map = dimsOf(products);
    expect(map.get('a')!.curtainType).toBeUndefined();
    expect(curtainLayerRole(map.get('a')!)).toBe('SHEER');
    expect(curtainLayerRole(map.get('b')!)).toBe('BLACKOUT');
  });

  it('a stale type on a product that left perde is ignored (R8)', () => {
    const products = { a: curtain('a', 'Stor', { categorySlug: 'stor', curtain: { curtainType: 'SHEER' } }) };
    expect(dimsOf(products).get('a')!.curtainType).toBeUndefined();
  });
});
