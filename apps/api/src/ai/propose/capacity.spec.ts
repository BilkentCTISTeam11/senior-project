import { floorArea, type ProductDims } from '@keyif/scene-engine';
import { SceneDocumentSchema, type SceneDocument } from '@keyif/scene-schema';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { livingRoom } from './__fixtures__/world';
import {
  bandOf, CAPACITY_RULE, FLOOR_OBJECT_CATEGORIES, floorItemsFor, NOT_FLOOR_OBJECT_CATEGORIES, roomCapacity,
} from './capacity';
import { CATEGORY_TREE } from './vocabulary';

/** AI-07 E10e-a (spec 4.6.1): the floor-object table and `roomCapacity`. The eval-only G1 arithmetic is tested in `eval-layout.spec.ts`. */

const fixture = JSON.parse(readFileSync(join(__dirname, '../../../test/live/eval/catalogue.fixture.json'), 'utf8')) as {
  products: { category: string; kind: string; anchor: 'FLOOR' | 'WALL' | 'CEILING' | 'SURFACE'; fixtureType?: string }[];
};
const parents = new Set(Object.values(CATEGORY_TREE).map(([parent]) => parent));
const leaves = Object.keys(CATEGORY_TREE).filter((slug) => !parents.has(slug)).sort();
const RUGS = new Set(['hali', 'kilim', 'paspas']);

describe('AI-07 E10e-a FLOOR_OBJECT_CATEGORIES', () => {
  it('every leaf of the category tree is a visible decision: in the table or listed with a reason, never both, nothing else', () => {
    const listed = [...FLOOR_OBJECT_CATEGORIES, ...Object.keys(NOT_FLOOR_OBJECT_CATEGORIES)].sort();
    expect(listed).toEqual(leaves);
    expect([...FLOOR_OBJECT_CATEGORIES].filter((c) => c in NOT_FLOOR_OBJECT_CATEGORIES)).toEqual([]);
  });

  it('rugs and light fixtures are never in the table', () => {
    for (const c of ['hali', 'lambader', 'masa-lambasi', 'avize-sarkit', 'plafonyer', 'spot', 'duvar-aplik']) expect(FLOOR_OBJECT_CATEGORIES.has(c), c).toBe(false);
    for (const c of RUGS) expect(FLOOR_OBJECT_CATEGORIES.has(c), c).toBe(false);
  });

  // One case per fixture category: mostly `FLOOR`, no rug and no light fixture <=> in the table.
  const byCategory = new Map<string, typeof fixture.products>();
  for (const p of fixture.products.filter((x) => x.kind === 'OBJECT')) byCategory.set(p.category, [...(byCategory.get(p.category) ?? []), p]);
  for (const [category, products] of [...byCategory].sort(([a], [b]) => (a < b ? -1 : 1))) {
    it(`fixture category ${category}`, () => {
      const floor = products.filter((p) => p.anchor === 'FLOOR').length > products.length / 2;
      const light = products.some((p) => (p.fixtureType ?? 'NONE') !== 'NONE');
      expect(FLOOR_OBJECT_CATEGORIES.has(category)).toBe(floor && !RUGS.has(category) && !light);
    });
  }
});

const dims = (entries: [string, Partial<ProductDims> & { width: number; depth: number }][]): Map<string, ProductDims> =>
  new Map(entries.map(([id, d]) => [id, { height: 0.8, anchorType: 'FLOOR', ...d } as ProductDims]));
const scene = (items: { id: string; productId: string; x: number; z: number }[]): SceneDocument => SceneDocumentSchema.parse({
  schemaVersion: 1, roomId: 'r1',
  items: items.map((i) => ({ id: i.id, productId: i.productId, anchor: 'FLOOR', assetVersion: 1, position: { x: i.x, y: 0, z: i.z }, rotationY: 0 })),
});

describe('AI-07 E10e-a roomCapacity', () => {
  const room = livingRoom();
  const products = dims([['p-wardrobe', { width: 2, depth: 1, categorySlug: 'gardirop' }], ['p-rug', { width: 2, depth: 1.5, height: 0.01, categorySlug: 'hali' }]]);

  it('is the free floor rounded to 0.5 m2 in an empty room, with the band and N of the frozen rule', () => {
    const c = roomCapacity(room, scene([]), products);
    expect(c.usableFloorM2).toBe(Math.round(floorArea(room) * 2) / 2);
    expect(c.band).toBe(bandOf(c.usableFloorM2));
    expect(c.floorItems).toBe(floorItemsFor(c.usableFloorM2, CAPACITY_RULE));
  });

  it('subtracts existing non-rug floor items; a rug takes nothing', () => {
    const empty = roomCapacity(room, scene([]), products);
    const wardrobe = roomCapacity(room, scene([{ id: 'w', productId: 'p-wardrobe', x: 2, z: 2 }]), products);
    const rug = roomCapacity(room, scene([{ id: 'r', productId: 'p-rug', x: 2, z: 2 }]), products);
    expect(empty.usableFloorM2 - wardrobe.usableFloorM2).toBeCloseTo(2, 0);
    expect(rug.usableFloorM2).toBe(empty.usableFloorM2);
  });

  it('E10e-a review finding 5: subtracts captured floor obstacles and structures; an existing item over an obstacle counts once', () => {
    const empty = roomCapacity(room, scene([]), products).usableFloorM2;
    const obstacle = { id: 'cap-1', category: 'storage', anchor: 'FLOOR', width: 1, depth: 1, height: 1, position: { x: 2, y: 0, z: 2 }, rotationY: 0, visible: true, userCorrected: false };
    const withObstacle = { ...room, capturedObjects: [obstacle] } as typeof room;
    expect(empty - roomCapacity(withObstacle, scene([]), products).usableFloorM2).toBeCloseTo(1, 0);
    const column = { id: 'col-1', kind: 'COLUMN', shape: 'RECT', x: 3.5, z: 3.5, width: 1, depth: 1, rotationY: 0 };
    const withColumn = { ...room, structures: [...(room.structures ?? []), column] } as typeof room;
    expect(empty - roomCapacity(withColumn, scene([]), products).usableFloorM2).toBeCloseTo(1, 0);
    // A 2 x 1 m wardrobe centred on the 1 x 1 m obstacle: the union is the wardrobe's 2 m2, not 3.
    const both = roomCapacity(withObstacle, scene([{ id: 'w', productId: 'p-wardrobe', x: 2, z: 2 }]), products).usableFloorM2;
    expect(empty - both).toBeCloseTo(2, 0);
  });

  it('is deterministic and room-only (the signature takes no brief; item order does not matter)', () => {
    const a = scene([{ id: 'w', productId: 'p-wardrobe', x: 2, z: 2 }, { id: 'r', productId: 'p-rug', x: 3, z: 3 }]);
    const b = { ...a, items: [...a.items].reverse() };
    expect(roomCapacity(room, a, products)).toEqual(roomCapacity(room, b, products));
    expect(roomCapacity(room, a, products)).toEqual(roomCapacity(room, a, products));
    expect(roomCapacity.length).toBe(3);
  });

  it('bands follow the fixed edges 0-8, 8-12, 12-18, 18-26, 26+', () => {
    expect([0, 7.5, 8, 11.5, 12, 17.5, 18, 25.5, 26, 60].map(bandOf)).toEqual(['0-8', '0-8', '8-12', '8-12', '12-18', '12-18', '18-26', '18-26', '26+', '26+']);
  });

  it('both rule kinds give a total count; the per-item rule floors usable / a', () => {
    expect(floorItemsFor(10, { kind: 'perItem', a: 2.5 })).toBe(4);
    expect(floorItemsFor(9.5, { kind: 'perItem', a: 2.5 })).toBe(3);
    expect(floorItemsFor(13, { kind: 'bands', floorItems: { '0-8': 3, '8-12': 5, '12-18': 7, '18-26': 9, '26+': 12 } })).toBe(7);
  });
});
