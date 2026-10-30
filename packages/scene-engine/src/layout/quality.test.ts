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
    dims('blind', 'stor', [1.13, 0.05, 1.43], 'WALL'),
    dims('mirror', 'ayna', [0.6, 0.03, 1], 'WALL'),
    dims('bed', 'yatak', [1.6, 2, 1]),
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
const measure = (
  items: PlacedItem[],
  relations: unknown = { items: [] },
  inRoom: ReturnType<typeof room> = room(),
) => {
  const scene = { ...emptyScene('quality'), items };
  return layoutQuality({ room: inRoom, products, relations }, { scene, placed: items });
};
// An L: 4 x 2 m along z = 0-2, plus 2 x 2 m at x = 0-2 up to z = 4 (12 m2). Wall 2 (4,2)->(2,2) is a reflex-corner wall.
const lRoom = () =>
  RoomDocumentSchema.parse({
    ...room(),
    floorPolygon: [
      [0, 0],
      [4, 0],
      [4, 2],
      [2, 2],
      [2, 4],
      [0, 4],
    ],
    openings: [],
  });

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

  it('floats an item far from walls and from what it relates to; a group partner counts only when it is near', () => {
    const facing = { items: [{ item: 'chair', facing: 'desk' }, { item: 'desk' }] };
    const desk = item('desk', 2, 0.3);
    const near = measure([desk, item('chair', 2, 1.1, Math.PI)], facing);
    expect(near).toMatchObject({ floating: 0, relatedItems: 2, nearestRelatedGapM: 0.2 });
    const far = measure([desk, item('chair', 2, 2.5, Math.PI)], facing);
    expect(far).toMatchObject({ floorItems: 2, floating: 1, floatingRatio: 0.5 });
    expect(far.nearestRelatedGapM).toBeCloseTo(1.6, 4);
    expect(measure([item('coffee', 2, 2.5)])).toMatchObject({
      floating: 1,
      floatingByCategory: { sehpa: 1 },
    });
    // Seating somewhere in the room is not enough (1.3 m away); within 0.6 m it is the coffee table's group.
    expect(measure([item('coffee', 2, 2.5), item('sofa', 2, 0.45)])).toMatchObject({
      floating: 1,
    });
    expect(measure([item('coffee', 2, 1.6), item('sofa', 2, 0.45)])).toMatchObject({
      floating: 0,
    });
    // A dining chair at a desk without any relation edge is grouped by kind, not floating; far away it floats.
    expect(measure([desk, item('dining', 2, 1, Math.PI)])).toMatchObject({
      floating: 0,
      relatedItems: 0,
      floatingByCategory: {},
    });
    expect(measure([desk, item('dining', 2, 2.5, Math.PI)])).toMatchObject({
      floating: 1,
      floatingByCategory: { sandalye: 1 },
    });
    // A dining table alone in the middle is a group anchor, never floating.
    expect(measure([item('table', 2, 2.5)])).toMatchObject({ floating: 0 });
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

  it('counts FLOOR furniture taller than the sill within 0.4 m of a window span, never window treatments or wall decor', () => {
    const curtain = item('curtain', 1.9, 4.95, 0, { anchor: 'WALL', wallIndex: 2 });
    const blind = item('blind', 1.9, 4.975, 0, { anchor: 'WALL', wallIndex: 2 });
    const mirror = item('mirror', 2.8, 4.985, 0, { anchor: 'WALL', wallIndex: 2 });
    blind.position.y = 0.8;
    mirror.position.y = 1.2;
    expect(measure([blind, mirror]).windowFrontItems).toBe(0);
    expect(measure([item('wardrobe', 1.9, 4.7, Math.PI)]).windowFrontItems).toBe(1);
    expect(measure([item('low', 1.9, 4.8, Math.PI)]).windowFrontItems).toBe(0);
    expect(measure([curtain]).windowFrontItems).toBe(0);
    expect(measure([item('wardrobe', 3.5, 4.7, Math.PI)]).windowFrontItems).toBe(0);
  });

  it('handles an L-shaped room, a column, a WALL-only scene, a room without openings and a bed', () => {
    // Wall contact on the reflex wall (z = 2 for x 2-4), density over the L only (25 of 1 200 cells).
    const l = measure([item('box', 3.02, 1.72)], { items: [] }, lRoom());
    expect(l).toMatchObject({ floorItems: 1, floating: 0, walkwayWidthM: 0.9 });
    expect(l.densityRatio).toBeCloseTo(25 / 1200, 4);
    // A column: a box 5 cm from its face stands against it; the column area is not free floor.
    const pillar = RoomDocumentSchema.parse({
      ...room(),
      structures: [{ id: 'c1', kind: 'COLUMN', x: 2.02, z: 2.52, width: 0.4, depth: 0.4 }],
    });
    const col = measure([item('box', 2.02, 2.02)], { items: [] }, pillar);
    expect(col).toMatchObject({ floating: 0 });
    expect(col.densityRatio).toBeCloseTo(25 / 1984, 4);
    expect(measure([item('box', 2.02, 1.2)], { items: [] }, pillar).floating).toBe(1);
    // Only WALL items: no FLOOR population.
    const wallOnly = measure([item('curtain', 1.9, 4.95, 0, { anchor: 'WALL', wallIndex: 2 })]);
    expect(wallOnly).toMatchObject({
      floorItems: 0,
      floatingRatio: null,
      nearestRelatedGapM: null,
    });
    // No openings: nothing to reach, the widest walkway.
    expect(
      measure(
        [item('box', 2, 2.5)],
        { items: [] },
        RoomDocumentSchema.parse({ ...room(), openings: [] }),
      ).walkwayWidthM,
    ).toBe(0.9);
    // A bare bed is checked: head to wall 0 is right, long side on wall 3 is wrong.
    expect(measure([item('bed', 2, 1)])).toMatchObject({
      orientationChecked: 1,
      orientationErrors: 0,
    });
    expect(measure([item('bed', 1, 2.5, Math.PI / 2)])).toMatchObject({
      orientationChecked: 1,
      orientationErrors: 0,
    });
    expect(measure([item('bed', 0.8, 2.5, 0)])).toMatchObject({
      orientationChecked: 1,
      orientationErrors: 1,
    });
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
