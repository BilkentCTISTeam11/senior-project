import { describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema } from '@keyif/scene-schema';
import { summarizeCost, type PricedProduct } from './cost';
import {
  openingProductIds,
  openingProductRefs,
  OPENING_PRODUCT_TOLERANCE,
  productFitsOpening,
} from './openingProducts';

const door = '00000000-0000-4000-8000-0000000000d1';
const windowId = '00000000-0000-4000-8000-0000000000e1';
const variant = '00000000-0000-4000-8000-0000000000a1';
const room = RoomDocumentSchema.parse({
  schemaVersion: 1,
  units: 'm',
  source: 'CONFIGURATOR_RECT',
  originClass: 'A',
  floorPolygon: [
    [0, 0],
    [4, 0],
    [4, 3],
    [0, 3],
  ],
  ceilingHeight: 2.6,
  openings: [
    { id: 'd', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.05, sillHeight: 0, offset: 1 },
    { id: 'w', wallIndex: 1, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 0.5 },
  ],
});
const priced = (productId: string, openingType: 'DOOR' | 'WINDOW', price: number): PricedProduct => ({
  productId,
  name: openingType === 'DOOR' ? 'Panel Kapı' : 'PVC Pencere',
  price,
  currency: 'TRY',
  vendor: { id: 'v', slug: 'v', companyName: 'Vendor' },
  variants: [{ id: variant, name: 'Ceviz', priceDelta: 250 }],
  opening: { openingType },
});
const scene = (openings: ReturnType<typeof emptyScene>['openings']) => ({
  ...emptyScene('room'),
  openings,
});

describe('productFitsOpening', () => {
  it('accepts a product within the tolerance on both sides', () => {
    expect(productFitsOpening({ width: 0.9, height: 2.05 }, { width: 0.9, height: 2.05 })).toBe(true);
    expect(
      productFitsOpening(
        { width: 0.9 + OPENING_PRODUCT_TOLERANCE, height: 2.0 },
        { width: 0.9, height: 2.05 },
      ),
    ).toBe(true);
  });

  it('rejects a product too wide or too tall', () => {
    expect(productFitsOpening({ width: 0.8, height: 2.05 }, { width: 0.9, height: 2.05 })).toBe(false);
    expect(productFitsOpening({ width: 0.9, height: 2.2 }, { width: 0.9, height: 2.05 })).toBe(false);
  });
});

describe('opening product refs', () => {
  it('lists only finishes with a product, and drops openings the room no longer has', () => {
    const s = scene([
      { openingId: 'd', productId: door, variantId: variant },
      { openingId: 'w', style: 'GRID' },
      { openingId: 'gone', productId: windowId },
    ]);
    expect(openingProductRefs(s, room)).toEqual([{ openingId: 'd', productId: door, variantId: variant }]);
    expect(openingProductIds(s)).toEqual([door, windowId]);
  });
});

describe('summarizeCost with opening products (task 50-A)', () => {
  const products = new Map([
    [door, priced(door, 'DOOR', 4600)],
    [windowId, priced(windowId, 'WINDOW', 3200)],
  ]);

  it('prices a fitted door like a placed item, variant delta included', () => {
    const cost = summarizeCost(scene([{ openingId: 'd', productId: door, variantId: variant }]), products, room);
    expect(cost.lines).toEqual([
      expect.objectContaining({ itemId: 'opening:d', productId: door, variantName: 'Ceviz', unitPrice: 4850 }),
    ]);
    expect(cost.total).toBe(4850);
    expect(cost.vendors[0]).toMatchObject({ itemCount: 1, subtotal: 4850 });
  });

  it('leaves a product of the wrong type, or an unknown one, unpriced', () => {
    const cost = summarizeCost(
      scene([
        { openingId: 'd', productId: windowId },
        { openingId: 'w', productId: '00000000-0000-4000-8000-000000000099' },
      ]),
      products,
      room,
    );
    expect(cost.lines).toEqual([]);
    expect(cost.unpriced).toEqual(['opening:d', 'opening:w']);
  });

  it('prices nothing for openings without a room', () => {
    expect(summarizeCost(scene([{ openingId: 'd', productId: door }]), products).lines).toEqual([]);
  });
});
