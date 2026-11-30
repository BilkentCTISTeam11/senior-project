import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  emptyScene,
  RoomDocumentSchema,
  SceneDocumentSchema,
  type PlacedItem,
} from '@keyif/scene-schema';
import { footprintCorners, polygonDistance } from '../geometry';
import { footprintOf, type ProductDims } from '../validation';
import { walkwayClearance } from '../walkway';
import { solveLayout } from './solve';
import type { LayoutInput } from './types';

const products = new Map<string, ProductDims>([
  ['bed', { productId: 'bed', width: 0.9, depth: 1.7, height: 0.5, anchorType: 'FLOOR' }],
  [
    'nightstand',
    { productId: 'nightstand', width: 0.35, depth: 0.35, height: 0.5, anchorType: 'FLOOR' },
  ],
  ['wardrobe', { productId: 'wardrobe', width: 0.8, depth: 0.5, height: 1.9, anchorType: 'FLOOR' }],
  [
    'rug',
    {
      productId: 'rug',
      width: 1.5,
      depth: 1.8,
      height: 0.02,
      anchorType: 'FLOOR',
      categorySlug: 'hali',
    },
  ],
  ['sofa', { productId: 'sofa', width: 1.4, depth: 0.65, height: 0.8, anchorType: 'FLOOR' }],
  [
    'tv',
    {
      productId: 'tv',
      width: 0.8,
      depth: 0.1,
      height: 0.5,
      anchorType: 'WALL',
      categorySlug: 'televizyon',
    },
  ],
  [
    'curtain',
    {
      productId: 'curtain',
      width: 2.5,
      depth: 0.1,
      height: 2.4,
      anchorType: 'WALL',
      categorySlug: 'perde',
    },
  ],
  [
    'desk',
    {
      productId: 'desk',
      width: 1,
      depth: 0.55,
      height: 0.75,
      anchorType: 'FLOOR',
      categorySlug: 'calisma-masasi',
      carriesItems: true,
      heightMap: { n: 2, min: [0.75, 0.75, 0.75, 0.75], max: [0.75, 0.75, 0.75, 0.75] },
    },
  ],
  [
    'table',
    {
      productId: 'table',
      width: 1.2,
      depth: 0.8,
      height: 0.75,
      anchorType: 'FLOOR',
      categorySlug: 'yemek-masasi',
    },
  ],
  [
    'chair',
    {
      productId: 'chair',
      width: 0.4,
      depth: 0.4,
      height: 0.8,
      anchorType: 'FLOOR',
      categorySlug: 'sandalye',
    },
  ],
  ['pendant', { productId: 'pendant', width: 0.2, depth: 0.2, height: 0.3, anchorType: 'CEILING' }],
  ['lamp', { productId: 'lamp', width: 0.15, depth: 0.15, height: 0.25, anchorType: 'SURFACE' }],
]);

const plans: Record<string, LayoutInput['relations']> = {
  'bedroom-small': {
    items: [
      { item: 'bed', against: { wallIndex: 1 } },
      { item: 'nightstand', beside: { itemId: 'bed', side: 'right', gapM: 0.15 } },
      { item: 'rug', under: ['bed'] },
    ],
  },
  'bedroom-large': {
    items: [
      { item: 'bed', against: { wallIndex: 1 } },
      { item: 'wardrobe', against: { wallIndex: 0 } },
      { item: 'pendant', above: 'bed' },
    ],
  },
  'living-room': {
    items: [
      { item: 'sofa', against: { wallIndex: 1 }, facing: 'tv' },
      { item: 'tv', against: { wallIndex: 3 }, facing: 'sofa' },
      { item: 'rug', under: ['sofa'] },
      { item: 'curtain', onWindow: 'window-main' },
    ],
  },
  studio: {
    zones: [
      {
        id: 'sleep',
        polygon: [
          [0.2, 2.8],
          [2.2, 2.8],
          [2.2, 5.3],
          [0.2, 5.3],
        ],
      },
      {
        id: 'work',
        polygon: [
          [2.8, 0.2],
          [4.6, 0.2],
          [4.6, 1.6],
          [2.8, 1.6],
        ],
      },
    ],
    items: [
      { item: 'bed', zone: 'sleep', centeredOn: { type: 'zone', zoneId: 'sleep' } },
      { item: 'desk', zone: 'work', centeredOn: { type: 'zone', zoneId: 'work' } },
    ],
  },
  'dining-room': {
    items: [
      { item: 'table' },
      { item: 'chair-left', beside: { itemId: 'table', side: 'left', gapM: 0.15 } },
      { item: 'chair-right', beside: { itemId: 'table', side: 'right', gapM: 0.15 } },
      { item: 'pendant', above: 'table' },
    ],
  },
  'home-office': {
    items: [
      { item: 'desk', against: { wallIndex: 3 } },
      { item: 'chair', beside: { itemId: 'desk', side: 'right', gapM: 0.15 } },
      { item: 'lamp', onSurface: 'desk' },
    ],
  },
};

const root = new URL('../../../../', import.meta.url);
const templates = JSON.parse(
  readFileSync(new URL('apps/api/assets/rooms/index.json', root), 'utf8'),
) as Array<{ key: string; file: string }>;

describe('six real room template layout fixtures', () => {
  it('covers every indexed template with an explicit hand-written relation set', () => {
    expect(templates.map((entry) => entry.key).sort()).toEqual(Object.keys(plans).sort());
  });

  it.each(templates)(
    '$key places required furniture with clear access and actual relations',
    ({ key, file }) => {
      const room = RoomDocumentSchema.parse(
        JSON.parse(readFileSync(new URL(`apps/api/assets/rooms/${file}`, root), 'utf8')),
      );
      const relations = plans[key] as {
        items: Array<{
          item: string;
          above?: string;
          under?: string[];
          onSurface?: string;
          beside?: { itemId: string; gapM: number };
          centeredOn?: { type: string; zoneId: string };
        }>;
        zones?: Array<{ id: string; polygon: number[][] }>;
      };
      const input: LayoutInput = {
        room,
        scene: emptyScene(`fixture-${key}`),
        products,
        fixtures: new Map(),
        relations,
        requests: relations.items.map(({ item }) => {
          const productId = item.startsWith('chair-') ? 'chair' : item;
          return {
            itemId: item,
            productId,
            variantId: null,
            assetVersion: 1,
            anchor: products.get(productId)!.anchorType,
          };
        }),
      };
      const result = solveLayout(input);
      expect(result.unplaced).toEqual([]);
      expect(result.status).toBe('COMPLETE');
      expect(result.placed.map((i) => i.id).sort()).toEqual(
        input.requests.map((r) => r.itemId).sort(),
      );
      expect(result.placed.every((i) => i.origin === 'AI')).toBe(true);
      expect(result.validation.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
      expect(result.unreachableOpeningIds).toEqual([]);
      expect(SceneDocumentSchema.safeParse(result.scene).success).toBe(true);
      const byId = new Map(result.placed.map((i) => [i.id, i]));
      const corners = (item: PlacedItem) =>
        footprintCorners(footprintOf(item, products.get(item.productId)!, room.floorPolygon));
      const obstacles = result.scene.items
        .filter((i) => i.anchor === 'FLOOR' && i.productId !== 'rug')
        .map(corners);
      expect(walkwayClearance(room.floorPolygon, room.openings, obstacles, 0.6)).toEqual([]);
      for (const relation of relations.items) {
        const item = byId.get(relation.item)!;
        if (relation.above) {
          const host = byId.get(relation.above)!;
          expect(item.position.x).toBeCloseTo(host.position.x, 4);
          expect(item.position.z).toBeCloseTo(host.position.z, 4);
          expect(item.position.y).toBeCloseTo(
            room.ceilingHeight - products.get(item.productId)!.height,
            4,
          );
        }
        if (relation.onSurface) {
          const host = byId.get(relation.onSurface)!;
          expect(item.parentItemId).toBe(host.id);
          expect(item.position.y).toBeCloseTo(
            host.position.y + products.get(host.productId)!.height,
            4,
          );
        }
        if (relation.under) {
          const host = byId.get(relation.under[0]!)!;
          expect(polygonDistance(corners(item), corners(host))).toBe(0);
        }
        if (relation.beside) {
          const host = byId.get(relation.beside.itemId)!;
          expect(polygonDistance(corners(item), corners(host))).toBeLessThanOrEqual(
            relation.beside.gapM + 0.25,
          );
        }
        if (relation.centeredOn?.type === 'zone') {
          const zone = relations.zones!.find((z) => z.id === relation.centeredOn!.zoneId)!;
          const cx = zone.polygon.reduce((sum, p) => sum + p[0]!, 0) / zone.polygon.length;
          const cz = zone.polygon.reduce((sum, p) => sum + p[1]!, 0) / zone.polygon.length;
          expect(Math.hypot(item.position.x - cx, item.position.z - cz)).toBeLessThanOrEqual(0.4);
        }
      }
      if (key === 'living-room') expect(result.scene.curtainRails).toHaveLength(1);
      expect(solveLayout(input)).toEqual(result);
    },
    20_000,
  );
});
