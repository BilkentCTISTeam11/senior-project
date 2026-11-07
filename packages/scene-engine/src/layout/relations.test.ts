import { describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema } from '@keyif/scene-schema';
import {
  dependenciesOf,
  LayoutRelationsSchema,
  layoutRelationErrors,
  validateLayoutRelations,
} from './relations';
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
