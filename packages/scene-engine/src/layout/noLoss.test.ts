import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema } from '@keyif/scene-schema';
import { footprintCorners } from '../geometry';
import { footprintOf } from '../validation';
import { LayoutRelationsSchema } from './relations';
import { pointRelationDistance } from './scoring';
import { solveLayout } from './solve';
import { LAYOUT_LIMITS, type LayoutInput, type LayoutResult } from './types';

/**
 * AI-07 E9 no-loss retry (judge follow-up, `AI-07-E9-judge.md`): an input whose kept solve leaves an item without an admissible
 * pose is solved once more with that item first; the retry is kept only when it places more items.
 */

const load = (key: string): LayoutInput => {
  const raw = JSON.parse(readFileSync(join(__dirname, '__fixtures__', `e9-${key}.json`), 'utf8'));
  return { ...raw, products: new Map(raw.products), fixtures: new Map(raw.fixtures) };
};
function solveTwice(input: LayoutInput): LayoutResult {
  const first = solveLayout(input);
  expect(JSON.stringify(solveLayout(structuredClone(input)))).toBe(JSON.stringify(first));
  return first;
}
/** The same input with its requests, relation items and product map in reverse order. */
function reversed(input: LayoutInput): LayoutInput {
  const relations = input.relations as { items: unknown[] };
  return {
    ...structuredClone(input),
    products: new Map([...input.products].reverse()),
    requests: [...input.requests].reverse(),
    relations: { ...relations, items: [...relations.items].reverse() },
  };
}
const byId = (result: LayoutResult) =>
  JSON.stringify([...result.placed].sort((a, b) => (a.id < b.id ? -1 : 1)));
/** The x extent of a placed item's footprint. */
const extentX = (input: LayoutInput, result: LayoutResult, id: string): [number, number] => {
  const item = result.placed.find((i) => i.id === id)!;
  const xs = footprintCorners(
    footprintOf(item, input.products.get(item.productId)!, input.room.floorPolygon),
  ).map(([x]) => x);
  return [Math.min(...xs), Math.max(...xs)];
};

describe('AI-07 E9 no-loss retry', () => {
  it('c31|1 (judge): the desk, bookcase and lamp a back-to-wall wardrobe crowded out are placed again', () => {
    // 3.8 x 3.2 m guest office. Haiku names the west wall (3.2 m) for the 2.29 m wardrobe, the desk and the bookcase. E9d put
    // the wardrobe flat on it first; desk and bookcase were WALKWAY_BLOCKED and the lamp on the desk DEPENDENCY_UNPLACED (4 of
    // 7 placed; E8 placed 6). The retry solves desk and bookcase first.
    const input = load('nl-c31');
    const result = solveTwice(input);
    const ids = new Set(result.placed.map((i) => i.id));
    for (const suffix of ['s1', 's2', 's3', 's4', 's7'])
      expect(ids.has(`ai-d0ce5d6042-${suffix}`)).toBe(true);
    expect(result.placed.length).toBeGreaterThanOrEqual(6);
    expect(result.search.noLossRetry).toEqual({ kept: 'retry', promoted: 2 });
    expect(result.search.preferenceResolve).toBeDefined();
    // Desk and bookcase keep their named (west) wall.
    for (const suffix of ['s2', 's4'])
      expect(extentX(input, result, `ai-d0ce5d6042-${suffix}`)[0]).toBeLessThan(0.02);
    expect(result.validation.ok).toBe(true);
    expect(result.unreachableOpeningIds).toEqual([]);
    expect(result.search.cost).toBeLessThanOrEqual(LAYOUT_LIMITS.cost);
    expect(byId(solveLayout(reversed(input)))).toBe(byId(result));
  });

  it('a promoted item that depends on a placed one is solved in a transaction with it (corpus cell a90bfb8163b8)', () => {
    // 3.4 x 3.1 m: a 1.95 m sofa and an armchair `beside` it on the right, both `against` the east wall (3.1 m, a door at its
    // foot). With the sofa back to the wall the armchair fits nowhere (E8 5 placed, E9d 3). Promotion cannot move the armchair
    // ahead of its target, so the sofa's poses are searched with it; the sofa ends side-on to its wall, which the retry weighs
    // as one broken field against an item left out.
    const input = load('nl-b09');
    const result = solveTwice(input);
    expect(result.status).toBe('COMPLETE');
    expect(result.search.noLossRetry).toEqual({ kept: 'retry', promoted: 1 });
    expect(result.search.transactions).toBeGreaterThanOrEqual(1);
    // The armchair keeps its named (east) wall; its `beside` point is a residual it misses, as in E8 (both layouts match).
    const relations = LayoutRelationsSchema.parse(input.relations);
    const armchair = relations.items.find((r) => r.item === 'ai-e2299f6843-s2')!;
    expect(armchair.against).toEqual({ wallIndex: 1 });
    expect(extentX(input, result, armchair.item)[1]).toBeGreaterThan(3.38);
    expect(result.validation.ok).toBe(true);
    expect(result.unreachableOpeningIds).toEqual([]);
    expect(byId(solveLayout(reversed(input)))).toBe(byId(result));
  });

  it('explicit point relations still win: a retry that would move a `beside` nightstand off its bed is not kept (32125a68e97f)', () => {
    // 3.4 x 3.1 m bedroom: bed centred on the west wall with a nightstand `beside` it on each side, a wardrobe on the east wall,
    // a curtain. The retry places the curtain too, but only by turning the bed and pushing a nightstand 2.8 m off its point.
    const input = load('nl-b10');
    const result = solveTwice(input);
    expect(result.search.noLossRetry).toEqual({ kept: 'first', promoted: 1 });
    expect(result.placed.length).toBe(input.requests.length - 1);
    const relations = LayoutRelationsSchema.parse(input.relations);
    for (const r of relations.items.filter((x) => x.beside)) {
      const item = result.placed.find((i) => i.id === r.item)!;
      expect(pointRelationDistance(input, result.scene, item, r, relations)).toBeLessThan(0.1);
    }
  });

  it('does not run when every item is placed', () => {
    const room = RoomDocumentSchema.parse({
      schemaVersion: 1,
      source: 'TEMPLATE',
      originClass: 'C',
      floorPolygon: [
        [0, 0],
        [5, 0],
        [5, 4],
        [0, 4],
      ],
      ceilingHeight: 2.8,
      openings: [],
    });
    const input: LayoutInput = {
      room,
      scene: emptyScene('nl'),
      products: new Map([
        [
          'sofa',
          {
            productId: 'sofa',
            categorySlug: 'kanepe',
            width: 2,
            depth: 0.9,
            height: 0.8,
            anchorType: 'FLOOR',
          },
        ],
      ]),
      fixtures: new Map(),
      requests: [
        { itemId: 'sofa', productId: 'sofa', variantId: null, assetVersion: 1, anchor: 'FLOOR' },
      ],
      relations: { items: [{ item: 'sofa', against: { wallIndex: 0 } }] },
    };
    const result = solveTwice(input);
    expect(result.status).toBe('COMPLETE');
    expect(result.search.noLossRetry).toBeUndefined();
  });

  it('keeps the first result when the retry places no more (a coffee table that fits nowhere)', () => {
    // The same shape as the E9c release test: a 2.1 x 1.6 m coffee table in a 2.2 m room fits in no pose.
    const room = RoomDocumentSchema.parse({
      schemaVersion: 1,
      source: 'TEMPLATE',
      originClass: 'C',
      floorPolygon: [
        [0, 0],
        [2.2, 0],
        [2.2, 2.2],
        [0, 2.2],
      ],
      ceilingHeight: 2.8,
      openings: [],
    });
    const products = [
      { productId: 'sofa', categorySlug: 'kanepe', width: 1.8, depth: 0.9, height: 0.8 },
      { productId: 'coffee', categorySlug: 'sehpa', width: 2.1, depth: 1.6, height: 0.45 },
    ].map((p) => ({ ...p, anchorType: 'FLOOR' as const }));
    const input: LayoutInput = {
      room,
      scene: emptyScene('nl'),
      products: new Map(products.map((p) => [p.productId, p])),
      fixtures: new Map(),
      requests: products.map((p) => ({
        itemId: p.productId,
        productId: p.productId,
        variantId: null,
        assetVersion: 1,
        anchor: 'FLOOR' as const,
      })),
      relations: { items: [{ item: 'sofa', against: { wallIndex: 2 } }, { item: 'coffee' }] },
    };
    const result = solveTwice(input);
    expect(result.search.noLossRetry).toEqual({ kept: 'first', promoted: 1 });
    expect(result.placed.map((i) => i.id)).toEqual(['sofa']);
    expect(result.search.cost).toBeLessThanOrEqual(LAYOUT_LIMITS.cost);
  });
});
