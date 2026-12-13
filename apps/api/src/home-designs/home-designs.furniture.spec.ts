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
const it_ = (id: string, productId: string, over: Record<string, unknown> = {}) => ({
  id, productId, variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: 1.5 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', ...over,
});
const room = (items: unknown[], over: Partial<FurnitureRoomInput> = {}): FurnitureRoomInput => ({ spaceId: 's1', floorPolygon: rect(4, 3), ceilingHeight: 2.5, items, ...over });

describe('buildFurniture', () => {
  it('returns each drawable item with position, yaw, unclamped size, name, variant and vendor', () => {
    const out = buildFurniture([room([it_('a', 'sofa', { variantId: 'v-grey', rotationY: 0.3, position: { x: 1.5, y: 0, z: 1 } })])], dims, catalogue);
    expect(out.items).toEqual([{
      spaceId: 's1', itemId: 'a', productId: 'sofa', variantId: 'v-grey', name: 'Kanepe', variantName: 'Gri', vendorName: 'Ahşap Atölye',
      x: 1.5, y: 0, z: 1, w: 2, d: 0.9, h: 0.8, r: 0.3,
    }]);
    expect(out.skipped.unknownProduct).toBe(0);
  });

  it('keeps the product height when the box view clamps it to the ceiling', () => {
    const out = buildFurniture([room([it_('hi', 'cab', { position: { x: 2, y: 2, z: 1 } })], { ceilingHeight: 2.4 })], dims, catalogue);
    expect(out.items[0]).toMatchObject({ y: 2, h: 0.7 });
  });

  it('faces a WALL item into the room (the stored yaw is ignored, as in the home view)', () => {
    const out = buildFurniture([room([it_('w', 'cab', { anchor: 'WALL', wallIndex: 0, rotationY: 2.2, position: { x: 2, y: 1.4, z: 0.2 } })])], dims, catalogue);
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
    ])], dims, catalogue);
    expect(out.items.map((i) => i.itemId)).toEqual(['host']);
    expect(out.skipped.unknownProduct).toBe(1);
  });

  it('gives a configurable template no vendor and a variant no longer in the catalogue no name', () => {
    const out = buildFurniture([room([it_('t', 'tpl'), it_('v', 'sofa', { variantId: 'v-deleted', position: { x: 2, y: 0, z: 2 } })])], dims, catalogue);
    expect(out.items.find((i) => i.itemId === 't')).toMatchObject({ vendorName: null, name: 'Modül' });
    expect(out.items.find((i) => i.itemId === 'v')).toMatchObject({ variantId: 'v-deleted', variantName: null });
  });

  it('skips a room without a usable outline (its items have no frame)', () => {
    const out = buildFurniture([room([it_('a', 'sofa')], { floorPolygon: [[0, 0]] }), room([it_('b', 'sofa')], { spaceId: 's2' })], dims, catalogue);
    expect(out.items.map((i) => [i.spaceId, i.itemId])).toEqual([['s2', 'b']]);
  });
});
