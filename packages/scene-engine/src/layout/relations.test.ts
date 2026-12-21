import { describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import {
  dependenciesOf,
  LayoutRelationsSchema,
  layoutRelationErrors,
  validateLayoutRelations,
} from './relations';
import { solveLayout } from './coffeeFront';
import { wallsOf } from '../polygon';
import { alongWall } from '../wallMount';
import type { LayoutInput } from './types';

const input: LayoutInput = {
  room: RoomDocumentSchema.parse({
    schemaVersion: 1,
    source: 'TEMPLATE',
    originClass: 'C',
    floorPolygon: [
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
    ],
    ceilingHeight: 3,
    openings: [
      { id: 'window', type: 'WINDOW', wallIndex: 2, offset: 1, width: 1, height: 1, sillHeight: 1 },
    ],
  }),
  scene: emptyScene('relations'),
  products: new Map([
    [
      'desk',
      { productId: 'desk', width: 1, depth: 1, height: 1, anchorType: 'FLOOR', carriesItems: true },
    ],
    ['lamp', { productId: 'lamp', width: 0.2, depth: 0.2, height: 0.3, anchorType: 'SURFACE' }],
  ]),
  fixtures: new Map(),
  requests: [
    { itemId: 'desk', productId: 'desk', variantId: null, assetVersion: 1, anchor: 'FLOOR' },
    { itemId: 'lamp', productId: 'lamp', variantId: null, assetVersion: 1, anchor: 'SURFACE' },
  ],
  relations: {},
};

describe('centeredOn a window', () => {
  const window = {
    id: 'window', type: 'WINDOW', wallIndex: 0, offset: 1.4, width: 1.4, height: 1.2, sillHeight: 0.8,
  } as const;
  const windowCentre = window.offset + window.width / 2;
  const room = RoomDocumentSchema.parse({
    ...input.room, floorPolygon: [[0, 0], [4.5, 0], [4.5, 3.8], [0, 3.8]], openings: [window],
  });
  const wardrobe: PlacedItem = {
    id: 'wardrobe', productId: 'wardrobe', variantId: null, assetVersion: 1, anchor: 'FLOOR',
    origin: 'MANUAL', position: { x: 1.95, y: 0, z: 0.45 }, rotationY: 0,
  };
  const solve = (
    categorySlug: string, width: number, depth: number, height: number,
    options: { room?: LayoutInput['room']; against?: boolean; fixed?: PlacedItem; fixedSize?: [number, number] } = {},
  ) => {
    const [fixedWidth, fixedDepth] = options.fixedSize ?? [0.22, 0.6];
    const result = solveLayout({
      ...input, room: options.room ?? room,
      scene: { ...input.scene, items: options.fixed ? [options.fixed] : [] },
      products: new Map([
        ['item', { productId: 'item', categorySlug, width, depth, height, anchorType: 'FLOOR' }],
        ['wardrobe', { productId: 'wardrobe', categorySlug: 'gardirop', width: fixedWidth, depth: fixedDepth, height: 2, anchorType: 'FLOOR' }],
      ]),
      requests: [{ itemId: 'item', productId: 'item', variantId: null, assetVersion: 1, anchor: 'FLOOR' }],
      relations: {
        items: [{
          item: 'item',
          centeredOn: { type: 'opening', openingId: window.id },
          ...(options.against === false ? {} : { against: { wallIndex: 0 } }),
        }],
      },
    });
    expect(result.status).toBe('COMPLETE');
    expect(result.validation.issues.filter((issue) => issue.severity === 'BLOCK')).toEqual([]);
    return { result, item: result.placed[0]! };
  };

  it.each([
    ['yemek-masasi', 1.6, 0.9, 0.75],
    ['yan-sehpa', 0.6, 0.45, 0.55],
    ['kanepe', 2.4, 0.95, 0.85],
    ['kitaplik', 0.6, 0.45, 0.85],
  ] as const)('aligns %s (%s m wide) on the window wall', (category, width, depth, height) => {
    const { item } = solve(category, width, depth, height);
    expect(item.position.x).toBeCloseTo(windowCentre, 6);
    // The sofa and the shelf reach above the sill and take the existing window snap clearance.
    expect(item.position.z).toBeCloseTo(depth / 2 + (height > window.sillHeight ? 0.1205 : 0), 2);
    expect(item.rotationY).toBeCloseTo(0, 6);
  });

  it('aligns along the direction of a slanted wall', () => {
    const slanted = RoomDocumentSchema.parse({
      ...room, floorPolygon: [[0, 0], [4.5, 1], [4.5, 4.8], [0, 3.8]],
    });
    const { item } = solve('yemek-masasi', 1.6, 0.9, 0.75, { room: slanted });
    const wall = wallsOf(slanted.floorPolygon)[0]!;
    expect(alongWall(wall, item.position.x, item.position.z)).toBeCloseTo(windowCentre, 6);
    expect(item.position.x * wall.inwardNormal[0] + item.position.z * wall.inwardNormal[1]).toBeCloseTo(0.45, 2);
  });

  it('can centre on the window line at a free-floor distance', () => {
    const { item } = solve('yemek-masasi', 1.6, 0.9, 0.75, { against: false });
    expect(item.position.x).toBeCloseTo(windowCentre, 6);
    expect(item.position.z).toBeCloseTo(1.9, 6);
  });

  it('searches further along the window line when the preferred free-floor depth is blocked', () => {
    const deepRoom = RoomDocumentSchema.parse({
      ...room, floorPolygon: [[0, 0], [4.5, 0], [4.5, 8], [0, 8]],
    });
    const { item } = solve('yan-sehpa', 0.6, 0.45, 0.55, {
      room: deepRoom, against: false, fixed: { ...wardrobe, position: { x: 2.1, y: 0, z: 4 } }, fixedSize: [0.6, 6],
    });
    expect(item.position.x).toBeCloseTo(windowCentre, 6);
    expect(Math.abs(item.position.z - 4)).toBeGreaterThanOrEqual(3.225);
  });

  it('takes the closest valid sampled wall position when a fixed wardrobe blocks the centre', () => {
    const { item, result } = solve('yemek-masasi', 1.6, 0.9, 0.75, { fixed: wardrobe });
    expect(item.position.x).toBeCloseTo(2.9, 6);
    expect(item.position.z).toBeCloseTo(0.45, 2);
    expect(result.scene.items.find((entry) => entry.id === wardrobe.id)).toEqual(wardrobe);
  });
});

describe('layout relation boundary', () => {
  it('parses exact strict JSON, supplies bounded defaults and separates facing from dependencies', () => {
    const result = LayoutRelationsSchema.parse({
      items: [{ item: 'a', beside: { itemId: 'b', side: 'left' }, facing: 'c' }],
    });
    expect(result.zones).toEqual([]);
    expect(result.items[0]!.beside!.gapM).toBe(0.15);
    expect(dependenciesOf(result.items[0]!)).toEqual(['b']);
    expect(
      validateLayoutRelations(
        input,
        LayoutRelationsSchema.parse({
          items: [
            { item: 'desk', facing: 'lamp' },
            { item: 'lamp', onSurface: 'desk' },
          ],
        }),
      ),
    ).toEqual([]);
  });

  it.each([
    { items: [{ item: 'a', invented: true }] },
    { items: [{ item: 'a', against: { wallIndex: 'wall:2' } }] },
    { items: [{ item: 'a', beside: { itemId: 'b', side: 'left', gapM: 3 } }] },
    { items: [{ item: 'a', above: 'b', under: ['b'] }] },
    { items: [{ item: 'a', onSurface: 'a' }] },
    { items: [{ item: 'a', facing: 'a' }] },
    {
      items: [{ item: 'a', against: { wallIndex: 0 }, centeredOn: { type: 'wall', wallIndex: 1 } }],
    },
    { items: [{ item: 'a' }, { item: 'a' }] },
    { items: Array.from({ length: 65 }, (_, i) => ({ item: `item-${i}` })) },
    {
      items: [],
      zones: [
        {
          id: 'z',
          polygon: [
            [0, 0],
            [2, 2],
            [0, 2],
            [2, 0],
          ],
        },
      ],
    },
    {
      items: [],
      zones: [
        {
          id: 'z',
          polygon: [
            [0, 0],
            [1, 0],
            [1, 1],
          ],
        },
        {
          id: 'z',
          polygon: [
            [0, 0],
            [1, 0],
            [1, 1],
          ],
        },
      ],
    },
    {
      items: [],
      zones: [
        {
          id: 'z',
          polygon: [
            [0, 0],
            [Infinity, 0],
            [1, 1],
          ],
        },
      ],
    },
  ])('rejects malformed/conflicting relations %#', (value) => {
    expect(LayoutRelationsSchema.safeParse(value).success).toBe(false);
  });

  it.each([
    [
      { item: 'desk', facing: 'missing' },
      { item: 'lamp', onSurface: 'desk' },
    ],
    [
      { item: 'desk', against: { wallIndex: 4 } },
      { item: 'lamp', onSurface: 'desk' },
    ],
    [
      { item: 'desk', zone: 'missing' },
      { item: 'lamp', onSurface: 'desk' },
    ],
    [
      { item: 'desk', above: 'lamp' },
      { item: 'lamp', onSurface: 'desk' },
    ],
    [
      { item: 'desk', under: ['lamp'] },
      { item: 'lamp', onSurface: 'desk' },
    ],
    [{ item: 'desk' }, { item: 'lamp', onWindow: 'opening:window' }],
    [{ item: 'unknown' }, { item: 'lamp', onSurface: 'desk' }],
    [{ item: 'desk' }, { item: 'lamp' }],
  ])('rejects invalid contextual references %#', (...items) => {
    expect(validateLayoutRelations(input, LayoutRelationsSchema.parse({ items }))).not.toEqual([]);
  });

  it('rejects zones outside the room and hosts without catalogue support', () => {
    const relations = LayoutRelationsSchema.parse({
      zones: [
        {
          id: 'outside',
          polygon: [
            [3, 3],
            [5, 3],
            [3, 5],
          ],
        },
      ],
      items: [{ item: 'desk' }, { item: 'lamp', onSurface: 'desk' }],
    });
    expect(validateLayoutRelations(input, relations)).toContain('ZONE_OUTSIDE');
    const products = new Map(input.products);
    products.set('desk', { ...products.get('desk')!, carriesItems: false });
    expect(validateLayoutRelations({ ...input, products }, relations)).toContain('NO_SUPPORT');
  });

  it('attributes each failure to its request and relation index', () => {
    const relations = LayoutRelationsSchema.parse({
      items: [
        { item: 'lamp', onSurface: 'desk' },
        { item: 'desk', against: { wallIndex: 9 }, zone: 'missing' },
      ],
    });
    expect(layoutRelationErrors(input, relations)).toEqual([
      { code: 'UNKNOWN_WALL', itemId: 'desk', requestIndex: 0, relationIndex: 1 },
      { code: 'UNKNOWN_ZONE', itemId: 'desk', requestIndex: 0, relationIndex: 1 },
    ]);
    // The code-only view stays sorted and unique.
    expect(validateLayoutRelations(input, relations)).toEqual(['UNKNOWN_WALL', 'UNKNOWN_ZONE']);
    const unattributed = layoutRelationErrors(input, LayoutRelationsSchema.parse({ items: [] }));
    expect(unattributed).toEqual([
      { code: 'RELATION_COUNT', itemId: null, requestIndex: null, relationIndex: null },
    ]);
  });
});
