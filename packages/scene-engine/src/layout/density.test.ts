import { describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import type { ProductDims } from '../validation';
import { layoutDensityEstimate, type DensityRequest } from './density';

/** AI-07 E9e (spec 5 E9e.1, 7): the pre-solve density estimate. */

const room = (captured = false): RoomDocument =>
  RoomDocumentSchema.parse({
    schemaVersion: 1,
    source: 'TEMPLATE',
    originClass: 'C',
    floorPolygon: [
      [0, 0],
      [4, 0],
      [4, 5],
      [0, 5],
    ],
    ceilingHeight: 2.8,
    openings: [],
    ...(captured
      ? {
          capturedObjects: [
            {
              id: 'cap',
              category: 'storage',
              position: { x: 1.02, y: 0, z: 1.02 },
              rotationY: 0,
              width: 1,
              depth: 0.5,
              height: 1.8,
              confidence: 'high',
            },
          ],
        }
      : {}),
  });
const dims = (productId: string, categorySlug: string, size: [number, number, number], anchorType: ProductDims['anchorType'] = 'FLOOR'): ProductDims => ({
  productId,
  width: size[0],
  depth: size[1],
  height: size[2],
  anchorType,
  categorySlug,
});
const products = new Map<string, ProductDims>(
  [
    dims('table', 'yemek-masasi', [1.2, 0.8, 0.75]),
    dims('chair', 'sandalye', [0.4, 0.4, 0.8]),
    dims('stool', 'tabure', [0.4, 0.4, 0.7]),
    dims('wardrobe', 'gardirop', [1, 0.6, 2]),
    dims('rug', 'hali', [2, 1.5, 0.01]),
    dims('pendant', 'avize-sarkit', [0.5, 0.5, 0.6], 'CEILING'),
    dims('bed', 'yatak', [1.6, 2, 1]),
  ].map((d) => [d.productId, d]),
);
const req = (id: string, productId = id, anchor: DensityRequest['anchor'] = products.get(productId)!.anchorType): DensityRequest => ({ id, productId, anchor });
const fixedItem = (id: string, productId: string, x: number, z: number): PlacedItem =>
  ({ id, productId, variantId: null, assetVersion: 1, anchor: 'FLOOR', position: { x, y: 0, z }, rotationY: 0, origin: 'MANUAL' }) as PlacedItem;

describe('AI-07 E9e layoutDensityEstimate', () => {
  it('sums request footprints over free floor; rugs, ceiling items and tucked chairs add nothing', () => {
    const e = layoutDensityEstimate(room(), emptyScene('d'), products, [
      req('t', 'table'), req('c1', 'chair'), req('c2', 'chair'), req('w', 'wardrobe'), req('r', 'rug'), req('p', 'pendant'),
    ]);
    expect(e.freeM2).toBeCloseTo(20, 6);
    expect(e.areas.get('t')).toBeCloseTo(0.96, 6);
    expect(e.areas.get('w')).toBeCloseTo(0.6, 6);
    for (const id of ['c1', 'c2', 'r', 'p']) expect(e.areas.get(id)).toBe(0);
    expect(e.ratio).toBeCloseTo((0.96 + 0.6) / 20, 6);
    expect(e.groups.find((g) => g.anchor === 't')!.members.map((m) => m.id)).toEqual(['c1', 'c2', 'p']);
  });

  it('a chair without a table counts in full', () => {
    const e = layoutDensityEstimate(room(), emptyScene('d'), products, [req('c1', 'chair')]);
    expect(e.areas.get('c1')).toBeCloseTo(0.16, 6);
  });

  it('includes fixed scene items and captured floor obstacles as a union, and a chair tucks at a fixed table', () => {
    const scene = { ...emptyScene('d'), items: [fixedItem('fx', 'wardrobe', 3.02, 4.02), fixedItem('ft', 'table', 2.02, 2.02)] };
    const e = layoutDensityEstimate(room(true), scene, products, [req('c1', 'chair')]);
    // 1 x 0.6 (60 cells) + 1.2 x 0.8 (96 cells) + captured 1 x 0.5 (50 cells), each centred off the 10 cm cell centres.
    expect(e.fixedM2).toBeCloseTo(2.06, 6);
    expect(e.areas.get('c1')).toBe(0);
    // Overlapping fixed items are counted once.
    const twice = { ...emptyScene('d'), items: [fixedItem('a', 'wardrobe', 3.02, 4.02), fixedItem('b', 'wardrobe', 3.02, 4.02)] };
    expect(layoutDensityEstimate(room(), twice, products, []).fixedM2).toBeCloseTo(0.6, 6);
  });

  it('is independent of the request order', () => {
    const list = [req('b', 'bed'), req('w', 'wardrobe'), req('t', 'table'), req('c1', 'chair'), req('s', 'stool')];
    const a = layoutDensityEstimate(room(), emptyScene('d'), products, list);
    const b = layoutDensityEstimate(room(), emptyScene('d'), products, [...list].reverse());
    expect(b.ratio).toBe(a.ratio);
    expect([...b.areas].sort()).toEqual([...a.areas].sort());
    expect(JSON.stringify(b.groups)).toBe(JSON.stringify(a.groups));
  });
});
