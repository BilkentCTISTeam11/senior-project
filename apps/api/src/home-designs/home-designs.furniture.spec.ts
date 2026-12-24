import { describe, expect, it } from 'vitest';
import type { HomeItemDims, PricedProduct } from '@keyif/scene-engine';
import { buildFurniture, type FurnitureRoomInput } from './home-designs.furniture';

/** PRO-V1-3: the pure half of `GET /home-designs/:id/furniture`. */
const rect = (w: number, d: number) => [[0, 0], [w, 0], [w, d], [0, d]];
const dims = new Map<string, HomeItemDims>([
  ['sofa', { width: 2, depth: 0.9, height: 0.8 }],
  ['cab', { width: 0.6, depth: 0.35, height: 0.7 }],
  ['vase', { width: 0.2, depth: 0.2, height: 0.3 }],
  ['door', { width: 0.9, depth: 0.05, height: 2.1, opening: { openingType: 'DOOR' } }],
  ['tpl', { width: 0.6, depth: 0.56, height: 0.72 }],
]);
const priced = (id: string, name: string, extra: Partial<PricedProduct> = {}): [string, PricedProduct] => [
  id, { productId: id, name, price: 100, currency: 'TRY', vendor: { id: 'v1', slug: 'atolye', companyName: 'Ahşap Atölye' }, variants: [{ id: 'v-grey', name: 'Gri', priceDelta: 0 }], ...extra },
];
const catalogue = new Map<string, PricedProduct>([priced('sofa', 'Kanepe'), priced('cab', 'Üst dolap'), priced('vase', 'Vazo'), priced('tpl', 'Modül', { configTemplate: { lineId: 'l1' } })]);
/** The catalogue (listing) sizes; empty: every size falls back to the 3D size in `dims`. */
const noListing = new Map<string, { width: number; depth: number; height: number }>();
const it_ = (id: string, productId: string, over: Record<string, unknown> = {}) => ({
  id, productId, variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: 1.5 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', ...over,
});
const room = (items: unknown[], over: Partial<FurnitureRoomInput> = {}): FurnitureRoomInput => ({ spaceId: 's1', floorPolygon: rect(4, 3), ceilingHeight: 2.5, items, ...over });

describe('buildFurniture', () => {
  it('returns each drawable item with position, yaw, unclamped size, name, variant and vendor', () => {
    const out = buildFurniture([room([it_('a', 'sofa', { variantId: 'v-grey', rotationY: 0.3, position: { x: 1.5, y: 0, z: 1 } })])], dims, catalogue, noListing);
    expect(out.items).toEqual([{
      spaceId: 's1', itemId: 'a', productId: 'sofa', variantId: 'v-grey', name: 'Kanepe', variantName: 'Gri', vendorName: 'Ahşap Atölye',
      x: 1.5, y: 0, z: 1, w: 2, d: 0.9, h: 0.8, r: 0.3,
    }]);
    expect(out.skipped.unknownProduct).toBe(0);
  });

  it('keeps the product height when the box view clamps it to the ceiling', () => {
    const out = buildFurniture([room([it_('hi', 'cab', { position: { x: 2, y: 2, z: 1 } })], { ceilingHeight: 2.4 })], dims, catalogue, noListing);
    expect(out.items[0]).toMatchObject({ y: 2, h: 0.7 });
  });

  it('faces a WALL item into the room (the stored yaw is ignored, as in the home view)', () => {
    const out = buildFurniture([room([it_('w', 'cab', { anchor: 'WALL', wallIndex: 0, rotationY: 2.2, position: { x: 2, y: 1.4, z: 0.2 } })])], dims, catalogue, noListing);
    expect(out.items[0]!.r).toBe(0);
  });

  it('leaves out surface guests, door/window products, ceiling items and malformed items; counts unknown products', () => {
    const out = buildFurniture([room([
      it_('host', 'sofa'),
      it_('guest', 'vase', { anchor: 'SURFACE', parentItemId: 'host', position: { x: 2, y: 0.8, z: 1.5 } }),
      it_('door', 'door'),
      it_('lamp', 'cab', { anchor: 'CEILING', position: { x: 2, y: 2.2, z: 1 } }),
      it_('gone', 'deleted-product'),
      { id: 'bad' },
    ])], dims, catalogue, noListing);
    expect(out.items.map((i) => i.itemId)).toEqual(['host']);
    expect(out.skipped.unknownProduct).toBe(1);
  });

  it('gives a configurable template no vendor and a variant no longer in the catalogue no name', () => {
    const out = buildFurniture([room([it_('t', 'tpl'), it_('v', 'sofa', { variantId: 'v-deleted', position: { x: 2, y: 0, z: 2 } })])], dims, catalogue, noListing);
    expect(out.items.find((i) => i.itemId === 't')).toMatchObject({ vendorName: null, name: 'Modül' });
    expect(out.items.find((i) => i.itemId === 'v')).toMatchObject({ variantId: 'v-deleted', variantName: null });
  });

  it('skips a room without a usable outline (its items have no frame)', () => {
    const out = buildFurniture([room([it_('a', 'sofa')], { floorPolygon: [[0, 0]] }), room([it_('b', 'sofa')], { spaceId: 's2' })], dims, catalogue, noListing);
    expect(out.items.map((i) => [i.spaceId, i.itemId])).toEqual([['s2', 'b']]);
  });

  it('draws and lists the catalogue size, not the measured 3D model size (Ege Kanepe 228×98)', () => {
    // `dims` is the engine size: the GLB's measured bounds (2 × 0.9 × 0.8 here); the listing says 2.28 × 0.98 × 0.85.
    const listing = new Map([['sofa', { width: 2.28, depth: 0.98, height: 0.85 }]]);
    const out = buildFurniture([room([it_('a', 'sofa')])], dims, catalogue, listing);
    expect(out.items[0]).toMatchObject({ w: 2.28, d: 0.98, h: 0.85 });
  });

  it('falls back to the 3D size, axis by axis, where the catalogue has no size', () => {
    const listing = new Map([['sofa', { width: 2.28, depth: 0, height: Number.NaN }]]);
    const out = buildFurniture([room([it_('a', 'sofa'), it_('c', 'cab', { position: { x: 1, y: 0, z: 1 } })])], dims, catalogue, listing);
    expect(out.items.find((i) => i.itemId === 'a')).toMatchObject({ w: 2.28, d: 0.9, h: 0.8 });
    // Not in the listing at all: the 3D size.
    expect(out.items.find((i) => i.itemId === 'c')).toMatchObject({ w: 0.6, d: 0.35, h: 0.7 });
  });

  it('keeps a configured module at its own configured size, whatever the catalogue lists', () => {
    const listing = new Map([['tpl', { width: 0.6, depth: 0.56, height: 0.72 }]]);
    const config = { templateRev: 1, width: 0.8, height: 0.9, depth: 0.58, options: {} };
    const out = buildFurniture([room([it_('t', 'tpl', { config })])], dims, catalogue, listing);
    expect(out.items[0]).toMatchObject({ w: 0.8, d: 0.58, h: 0.9 });
  });

  describe('off-platform products (PRO-V1-8)', () => {
    const own = 'external:0a8f3f0e-6a0b-7c1d-8e2f-000000000001';
    const boxed = it_('x', own, { external: { kind: 'GENERAL', width: 1, depth: 0.5, height: 0.8 } });

    it('draws the row\'s size and name, marked as external and without a vendor', () => {
      const row = { kind: 'GENERAL' as const, anchor: 'FLOOR' as const, width: 1.2, depth: 0.6, height: 0.7, name: 'Mermer sehpa' };
      const out = buildFurniture([room([boxed, it_('a', 'sofa', { position: { x: 2, y: 0, z: 2.4 } })])], dims, catalogue, noListing, new Map([[own, row]]));
      expect(out.items[0]).toMatchObject({ itemId: 'x', name: 'Mermer sehpa', vendorName: null, variantName: null, w: 1.2, d: 0.6, h: 0.7, external: true });
      expect(out.items[1]).not.toHaveProperty('external');
      expect(out.skipped.unknownProduct).toBe(0);
    });

    it('keeps the box of a deleted product, without a name (the web writes the label)', () => {
      const out = buildFurniture([room([boxed])], dims, catalogue, noListing, new Map());
      expect(out.items[0]).toMatchObject({ name: '', vendorName: null, w: 1, d: 0.5, h: 0.8, external: true });
      expect(out.skipped.unknownProduct).toBe(0);
    });
  });
});
