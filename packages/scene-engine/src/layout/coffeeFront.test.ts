import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema, type RoomDocument } from '@keyif/scene-schema';
import type { ProductDims } from '../validation';
import { coffeeFrontVariant, keepCoffeeFront, solveLayout } from './coffeeFront';
import { layoutQuality } from './quality';
import { LayoutRelationsSchema } from './relations';
import { solveLayout as solveOnce } from './solve';
import type { LayoutInput, LayoutRequest } from './types';

/** AI-20: the coffee-in-front variant solve (`coffeeFront.ts`). */

const roomOf = (width: number, depth: number): RoomDocument =>
  RoomDocumentSchema.parse({
    schemaVersion: 1,
    source: 'TEMPLATE',
    originClass: 'C',
    floorPolygon: [
      [0, 0],
      [width, 0],
      [width, depth],
      [0, depth],
    ],
    ceilingHeight: 2.8,
    openings: [],
  });
const product = (
  productId: string,
  categorySlug: string,
  width: number,
  depth: number,
  height: number,
): ProductDims => ({ productId, categorySlug, width, depth, height, anchorType: 'FLOOR' });
const request = (itemId: string): LayoutRequest => ({
  itemId,
  productId: itemId,
  variantId: null,
  assetVersion: 1,
  anchor: 'FLOOR',
});
const SOFA = product('sofa', 'kanepe', 2.0, 0.9, 0.8);
const COFFEE = product('coffee', 'sehpa', 1.0, 0.6, 0.45);

const inputOf = (relations: Array<Record<string, unknown>>, room = roomOf(6, 4)): LayoutInput => ({
  room,
  scene: emptyScene('coffee-front'),
  products: new Map([SOFA, COFFEE].map((p) => [p.productId, p])),
  fixtures: new Map(),
  requests: [SOFA, COFFEE].map((p) => request(p.productId)),
  relations: { items: relations },
});

describe('coffeeFrontVariant', () => {
  it('drops the centeredOn sofa of a coffee table that has no other position', () => {
    const input = inputOf([
      { item: 'sofa', against: { wallIndex: 0 } },
      { item: 'coffee', centeredOn: { type: 'item', itemId: 'sofa' } },
    ]);
    const variant = coffeeFrontVariant(input)!;
    expect([...variant.coffees]).toEqual(['coffee']);
    const items = LayoutRelationsSchema.parse(variant.input.relations).items;
    expect(items.find((r) => r.item === 'coffee')!.centeredOn).toBeUndefined();
    expect(items.find((r) => r.item === 'sofa')!.against).toEqual({ wallIndex: 0 });
  });

  it('leaves a coffee table with another position, a zone or no relation alone', () => {
    expect(
      coffeeFrontVariant(
        inputOf([
          { item: 'sofa', against: { wallIndex: 0 } },
          {
            item: 'coffee',
            centeredOn: { type: 'item', itemId: 'sofa' },
            beside: { itemId: 'sofa', side: 'right', gapM: 0.1 },
          },
        ]),
      ),
    ).toBeUndefined();
    expect(
      coffeeFrontVariant(
        inputOf([
          { item: 'sofa', against: { wallIndex: 0 } },
          { item: 'coffee', centeredOn: { type: 'wall', wallIndex: 0 } },
        ]),
      ),
    ).toBeUndefined();
    expect(
      coffeeFrontVariant(
        inputOf([{ item: 'sofa', against: { wallIndex: 0 } }, { item: 'coffee' }]),
      ),
    ).toBeUndefined();
  });
});

describe('solveLayout with the coffee-in-front variant', () => {
  it('is the plain solve byte for byte when no coffee table is centred on its sofa', () => {
    const input = inputOf([{ item: 'sofa', against: { wallIndex: 0 } }, { item: 'coffee' }]);
    expect(JSON.stringify(solveLayout(input))).toBe(JSON.stringify(solveOnce(input)));
  });

  it('is deterministic and loses no item', () => {
    const input = inputOf([
      { item: 'sofa', against: { wallIndex: 0 } },
      { item: 'coffee', centeredOn: { type: 'item', itemId: 'sofa' } },
    ]);
    const first = solveLayout(input);
    expect(JSON.stringify(solveLayout(structuredClone(input)))).toBe(JSON.stringify(first));
    expect(first.placed.length).toBeGreaterThanOrEqual(solveOnce(input).placed.length);
    expect(first.unplaced).toEqual([]);
  });

  it('keeps the variant only when it puts a coffee table right and the plain solve did not', () => {
    const input = inputOf([
      { item: 'sofa', against: { wallIndex: 0 } },
      { item: 'coffee', centeredOn: { type: 'item', itemId: 'sofa' } },
    ]);
    const variant = coffeeFrontVariant(input)!;
    const plain = solveOnce(input);
    const front = solveOnce(variant.input);
    // The same result twice is never "better".
    expect(keepCoffeeFront(input, variant.coffees, plain, plain)).toBe(false);
    expect(keepCoffeeFront(input, variant.coffees, front, front)).toBe(false);
  });
});

describe('the frozen hard-suite inputs keep their quality bars with the variant', () => {
  const load = (key: string): LayoutInput => {
    const raw = JSON.parse(readFileSync(join(__dirname, '__fixtures__', `e9-${key}.json`), 'utf8'));
    return { ...raw, products: new Map(raw.products), fixtures: new Map(raw.fixtures) };
  };
  // The e9b bounds and the e9d walkway bars; c16 is the input whose coffee table the variant would have squeezed.
  it.each([
    ['c16', 7, 0, 0, 0.8],
    ['c35', 10, 0, 0, 0],
    ['c19', 8, 0, 1, 0],
    ['c01', 14, 1, 0, 0],
    ['c15', 9, 0, 0, 0],
  ] as const)('%s', (key, placed, floating, orientation, walkway) => {
    const input = load(key);
    const result = solveLayout(input);
    expect(result.validation.ok).toBe(true);
    expect(result.placed.length).toBeGreaterThanOrEqual(placed);
    const quality = layoutQuality(input, result);
    expect(quality.floating).toBeLessThanOrEqual(floating);
    expect(quality.orientationErrors).toBeLessThanOrEqual(orientation);
    expect(quality.walkwayWidthM).toBeGreaterThanOrEqual(walkway);
  });
});
