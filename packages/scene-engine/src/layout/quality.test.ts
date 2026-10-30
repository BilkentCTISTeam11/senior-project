import { describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import type { ProductDims } from '../validation';
import { layoutKinds, LAYOUT_KIND_SLUGS } from './kinds';
import { layoutDensity, layoutQuality } from './quality';
import { solveLayout } from './solve';
import type { LayoutInput } from './types';

// 4 x 5 m; wall 0 (z = 0) has the door, wall 2 (z = 5) a window at x 1.3-2.5 with a 0.9 m sill.
// Inward normals: wall 0 +Z (rotationY 0), wall 1 -X (-PI/2), wall 2 -Z (PI), wall 3 +X (PI/2).
const room = () =>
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
    openings: [
      { id: 'door', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, offset: 0.2 },
      {
        id: 'window',
        wallIndex: 2,
        type: 'WINDOW',
        width: 1.2,
        height: 1.2,
        sillHeight: 0.9,
        offset: 1.5,
      },
    ],
  });
const dims = (
  productId: string,
  categorySlug: string | undefined,
  size: [number, number, number],
  anchorType: ProductDims['anchorType'] = 'FLOOR',
): ProductDims => ({
  productId,
  width: size[0],
  depth: size[1],
  height: size[2],
  anchorType,
  ...(categorySlug ? { categorySlug } : {}),
});
const products = new Map<string, ProductDims>(
  [
    dims('wardrobe', 'gardirop', [1, 0.6, 2]),
    dims('box', undefined, [0.5, 0.5, 0.5]),
    dims('desk', 'calisma-masasi', [1.2, 0.6, 0.75]),
    dims('chair', 'calisma-koltugu', [0.6, 0.6, 1.1]),
    dims('sofa', 'kanepe', [2, 0.9, 0.8]),
    dims('coffee', 'sehpa', [1, 0.6, 0.4]),
    dims('table', 'yemek-masasi', [1.2, 0.8, 0.75]),
    dims('dining', 'sandalye', [0.4, 0.4, 0.8]),
    dims('low', 'konsol-dresuar', [1, 0.4, 0.8]),
    dims('rug', 'hali', [2, 1.5, 0.01]),
    dims('curtain', 'perde', [1.4, 0.1, 2.4], 'WALL'),
  ].map((d) => [d.productId, d]),
);
const item = (id: string, x: number, z: number, rotationY = 0, extra: Partial<PlacedItem> = {}) =>
  ({
    id,
    productId: extra.productId ?? id,
    variantId: null,
    assetVersion: 1,
    anchor: 'FLOOR',
    position: { x, y: 0, z },
    rotationY,
    origin: 'AI',
    ...extra,
  }) as PlacedItem;
const measure = (items: PlacedItem[], relations: unknown = { items: [] }) => {
  const scene = { ...emptyScene('quality'), items };
  return layoutQuality({ room: room(), products, relations }, { scene, placed: items });
};

describe('layout kinds (AI-07 E9 spec 3.1)', () => {
  it('classifies listed slugs exactly and never lets the tall-shallow heuristic reach seats or lamps', () => {
    expect(layoutKinds(products.get('wardrobe')!, 'FLOOR')).toEqual(['wallHugging']);
    expect(layoutKinds(products.get('desk')!, 'FLOOR')).toEqual(['table', 'wallHugging']);
    // calisma-koltugu (1.1 m high, 0.6 m deep) and lambader match the heuristic's numbers but are listed.
    expect(layoutKinds(products.get('chair')!, 'FLOOR')).toEqual(['solidSeat']);
    expect(layoutKinds({ categorySlug: 'lambader', height: 1.7, depth: 0.45 }, 'FLOOR')).toEqual([
      'lamp',
    ]);
    expect(layoutKinds({ categorySlug: 'televizyon', height: 0.6, depth: 0.1 }, 'WALL')).toEqual(
      [],
    );
    expect(layoutKinds({ categorySlug: 'televizyon', height: 0.6, depth: 0.1 }, 'FLOOR')).toEqual([
      'focal',
    ]);
    expect(layoutKinds({ categorySlug: 'yeni', height: 1.2, depth: 0.5 }, 'FLOOR')).toEqual([
      'wallHugging',
    ]);
    expect(layoutKinds({ categorySlug: 'yeni', height: 1.2, depth: 0.5 }, 'WALL')).toEqual([]);
    expect(layoutKinds({ categorySlug: 'yeni', height: 0.9, depth: 0.5 }, 'FLOOR')).toEqual([]);
    expect(LAYOUT_KIND_SLUGS.seating).not.toContain('kose-kanepe');
  });
});

describe('layoutQuality (AI-07 E9a)', () => {
  it('counts a side-on `against` item as an orientation error and a back-to-wall one as right', () => {
    const against = { items: [{ item: 'wardrobe', against: { wallIndex: 3 } }] };
    const back = measure([item('wardrobe', 0.3, 2.5, Math.PI / 2)], against);
    expect(back).toMatchObject({ orientationChecked: 1, orientationErrors: 0, floating: 0 });
    const side = measure([item('wardrobe', 0.5, 2.5, 0)], against);
    expect(side).toMatchObject({ orientationChecked: 1, orientationErrors: 1, floating: 0 });
  });

  it('checks a bare wall-hugging item standing at a wall, accepting either wall of a corner', () => {
    expect(measure([item('wardrobe', 0.5, 2.5, 0)])).toMatchObject({
      orientationChecked: 1,
      orientationErrors: 1,
    });
    // Corner: back to wall 3, one side flush with wall 0.
    expect(measure([item('wardrobe', 0.3, 0.5, Math.PI / 2)])).toMatchObject({
      orientationChecked: 1,
      orientationErrors: 0,
    });
    // Mid-room: not checked for orientation, but floating.
    expect(measure([item('wardrobe', 2, 2.5, 0)])).toMatchObject({
      orientationChecked: 0,
      floating: 1,
      floatingRatio: 1,
    });
  });

  it('floats an item far from walls and from what it relates to; a free-standing item with its group present is exempt', () => {
    const facing = { items: [{ item: 'chair', facing: 'desk' }, { item: 'desk' }] };
    const desk = item('desk', 2, 0.3);
    const near = measure([desk, item('chair', 2, 1.1, Math.PI)], facing);
    expect(near).toMatchObject({ floating: 0, relatedItems: 2, nearestRelatedGapM: 0.2 });
    const far = measure([desk, item('chair', 2, 2.5, Math.PI)], facing);
    expect(far).toMatchObject({ floorItems: 2, floating: 1, floatingRatio: 0.5 });
    expect(far.nearestRelatedGapM).toBeCloseTo(1.6, 4);
    expect(measure([item('coffee', 2, 2.5)])).toMatchObject({ floating: 1 });
    expect(measure([item('coffee', 2, 2.5), item('sofa', 2, 0.45)])).toMatchObject({
      floating: 0,
    });
    // A rug never anchors an item: the sofa on a rug in the middle still floats.
    expect(
      measure([item('sofa', 2, 2.5), item('rug', 2, 2.5)], {
        items: [{ item: 'sofa' }, { item: 'rug', under: ['sofa'] }],
      }),
    ).toMatchObject({ floorItems: 1, floating: 1, relatedItems: 0, nearestRelatedGapM: null });
  });

  it('reports the widest walkway that keeps every opening reachable', () => {
    expect(measure([]).walkwayWidthM).toBe(0.9);
    // A 3.25 m wide block from wall 3 leaves a 0.75 m passage to the window.
    const block = new Map(products).set('block', dims('block', undefined, [3.25, 1, 1]));
    const scene = { ...emptyScene('quality'), items: [item('block', 1.625, 2.5)] };
    expect(
      layoutQuality(
        { room: room(), products: block, relations: { items: [] } },
        { scene, placed: [] },
      ).walkwayWidthM,
    ).toBe(0.7);
  });

  it('measures density over the union of footprints and does not count a chair tucked at a table twice', () => {
    const scene = (items: PlacedItem[]) => ({ ...emptyScene('quality'), items });
    // Centres off the 10 cm raster's cell centres, so each footprint covers whole cells: 25, 96 and 16 of 2 000.
    expect(layoutDensity(room(), scene([item('box', 2.02, 2.52)]), products)).toBeCloseTo(
      0.0125,
      4,
    );
    const tucked = [item('table', 2.02, 2.52), item('dining', 2.02, 2.97, Math.PI)];
    expect(layoutDensity(room(), scene(tucked), products)).toBeCloseTo(0.048, 4);
    expect(layoutDensity(room(), scene([item('dining', 2.02, 2.97)]), products)).toBeCloseTo(
      0.008,
      4,
    );
    expect(layoutDensity(room(), scene([item('rug', 2, 2.5)]), products)).toBe(0);
  });

  it('counts non-curtain items taller than the sill within 0.4 m of a window span', () => {
    const curtain = item('curtain', 1.9, 4.95, 0, { anchor: 'WALL', wallIndex: 2 });
    expect(measure([item('wardrobe', 1.9, 4.7, Math.PI)]).windowFrontItems).toBe(1);
    expect(measure([item('low', 1.9, 4.8, Math.PI)]).windowFrontItems).toBe(0);
    expect(measure([curtain]).windowFrontItems).toBe(0);
    expect(measure([item('wardrobe', 3.5, 4.7, Math.PI)]).windowFrontItems).toBe(0);
  });

  it('is deterministic on a solver result, which reports the search budget it used', () => {
    const input: LayoutInput = {
      room: room(),
      scene: emptyScene('quality'),
      products,
      fixtures: new Map(),
      requests: ['wardrobe', 'desk', 'chair'].map((id) => ({
        itemId: id,
        productId: id,
        variantId: null,
        assetVersion: 1,
        anchor: 'FLOOR' as const,
      })),
      relations: {
        items: [
          { item: 'wardrobe', against: { wallIndex: 3 } },
          { item: 'desk', against: { wallIndex: 1 } },
          { item: 'chair', facing: 'desk' },
        ],
      },
    };
    const result = solveLayout(input);
    expect(result.status).toBe('COMPLETE');
    expect(result.search.total).toBeGreaterThan(0);
    expect(result.search.cost).toBeGreaterThan(result.search.total);
    const quality = layoutQuality(input, result);
    expect(quality.floorItems).toBe(3);
    expect(quality.orientationChecked).toBe(2);
    expect(JSON.stringify(layoutQuality(input, solveLayout(input)))).toBe(JSON.stringify(quality));
  });
});
