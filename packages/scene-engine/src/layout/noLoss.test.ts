import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import { footprintCorners } from '../geometry';
import { footprintOf } from '../validation';
import { LayoutRelationsSchema } from './relations';
import { pointRelationDistance } from './scoring';
import { keepNoLossRetry, keepReseatFallback, pinnedDrift, reseatedSeats, solveLayout } from './solve';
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
  it('c31|1 (judge): the desk, bookcase and lamp a back-to-wall wardrobe crowded out are placed again, the wardrobe kept', () => {
    // 3.8 x 3.2 m guest office. Haiku names the west wall (3.2 m) for the 2.29 m wardrobe, the desk and the bookcase. E9d put
    // the wardrobe flat on it first; desk and bookcase were WALKWAY_BLOCKED and the lamp on the desk DEPENDENCY_UNPLACED (4 of
    // 7 placed; E8 placed 6). Solving desk and bookcase first drops the wardrobe, a root, so that retry is not kept; the relaxed
    // retry stands the wardrobe side-on on the west wall and places desk, bookcase and lamp (the E8 set; the curtain, a WALL
    // item and no root, has no room, as in E8).
    const input = load('nl-c31');
    const result = solveTwice(input);
    const ids = new Set(result.placed.map((i) => i.id));
    for (const suffix of ['s1', 's2', 's3', 's4', 's5', 's7'])
      expect(ids.has(`ai-d0ce5d6042-${suffix}`)).toBe(true);
    expect(result.placed.length).toBe(6);
    expect(result.search.noLossRetry).toEqual({ kept: 'relaxed', promoted: 2 });
    expect(result.search.preferenceResolve).toBeDefined();
    // Wardrobe, desk and bookcase all touch their named (west) wall; the wardrobe stands side-on (its 2.29 m width across it).
    for (const suffix of ['s2', 's4', 's5'])
      expect(extentX(input, result, `ai-d0ce5d6042-${suffix}`)[0]).toBeLessThan(0.02);
    expect(extentX(input, result, 'ai-d0ce5d6042-s5')[1]).toBeGreaterThan(2.2);
    expect(result.validation.ok).toBe(true);
    expect(result.unreachableOpeningIds).toEqual([]);
    expect(result.search.cost).toBeLessThanOrEqual(LAYOUT_LIMITS.cost);
    expect(byId(solveLayout(reversed(input)))).toBe(byId(result));
  });

  it('review finding 1: a retry never trades a root (the bed) for more items (b23 bedroom-small|1, e9d capture)', () => {
    // Bed, sofa, dining table with four chairs, pendant, rug and bookcase in a small bedroom. E9d places bed and bookcase. The
    // count-only rule kept a retry that placed the dining group instead of the bed; the bed is a root and must stay.
    const input = load('nl-b23');
    const result = solveTwice(input);
    const bed = 'ai-44accf7fc5-s2';
    expect(result.placed.some((i) => i.id === bed)).toBe(true);
    expect(result.placed.some((i) => i.id === 'ai-44accf7fc5-s5')).toBe(true);
    expect(result.search.noLossRetry?.kept).not.toBe('skipped');
  });

  it('review finding 2: an item of a model point relation the retry leaves out counts as drift', () => {
    const input = load('nl-b10');
    const first = solveLayout(input);
    const nightstand = 'ai-ca8daad6e6-s2-1';
    expect(first.placed.some((i) => i.id === nightstand)).toBe(true);
    const without: LayoutResult = {
      ...first,
      placed: first.placed.filter((i) => i.id !== nightstand && i.parentItemId !== nightstand),
      scene: {
        ...first.scene,
        items: first.scene.items.filter(
          (i) => i.id !== nightstand && i.parentItemId !== nightstand,
        ),
      },
    };
    expect(pinnedDrift(input, without, first)).toBe(false);
    expect(pinnedDrift(input, without, first, true)).toBe(true);
    expect(pinnedDrift(input, first, first, true)).toBe(false);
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

  describe('keep rule (no-loss verification suggestion 3)', () => {
    // 8 x 4 m; wall 0 is z = 0 (inward normal +Z: rotationY 0 is back to the wall). Boxes a-e are FLOOR roots `against` wall 0;
    // the mirror m is a WALL item without a point relation (not a root).
    const room = RoomDocumentSchema.parse({
      schemaVersion: 1,
      source: 'TEMPLATE',
      originClass: 'C',
      floorPolygon: [
        [0, 0],
        [8, 0],
        [8, 4],
        [0, 4],
      ],
      ceilingHeight: 2.8,
      openings: [],
    });
    const box = { productId: 'box', width: 1, depth: 0.5, height: 0.8, anchorType: 'FLOOR' as const };
    const mirror = { productId: 'mirror', categorySlug: 'ayna', width: 0.6, depth: 0.03, height: 1, anchorType: 'WALL' as const };
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const input: LayoutInput = {
      room,
      scene: emptyScene('nl-keep'),
      products: new Map([
        ['box', box],
        ['mirror', mirror],
      ]),
      fixtures: new Map(),
      requests: [
        ...ids.map((id) => ({ itemId: id, productId: 'box', variantId: null, assetVersion: 1, anchor: 'FLOOR' as const })),
        { itemId: 'm', productId: 'mirror', variantId: null, assetVersion: 1, anchor: 'WALL' as const },
      ],
      relations: { items: [...ids.map((id) => ({ item: id, against: { wallIndex: 0 } })), { item: 'm' }] },
    };
    const floor = (id: string, i: number, sideOn: boolean): PlacedItem =>
      ({
        id,
        productId: 'box',
        variantId: null,
        assetVersion: 1,
        anchor: 'FLOOR',
        position: { x: 0.8 + i * 1.5, y: 0, z: sideOn ? 0.5 : 0.25 },
        rotationY: sideOn ? Math.PI / 2 : 0,
        origin: 'AI',
      }) as PlacedItem;
    const wallItem = {
      id: 'm',
      productId: 'mirror',
      variantId: null,
      assetVersion: 1,
      anchor: 'WALL',
      wallIndex: 2,
      position: { x: 4, y: 1.2, z: 3.985 },
      rotationY: Math.PI,
      origin: 'AI',
    } as PlacedItem;
    const resultOf = (placed: PlacedItem[]): LayoutResult =>
      ({ placed, scene: { ...emptyScene('nl-keep'), items: placed } }) as unknown as LayoutResult;
    const placedOf = (n: number, sideOn: number) => ids.slice(0, n).map((id, i) => floor(id, i, i < sideOn));

    it('turns at most one more item side-on than it adds: gain + 1 is kept, gain + 2 is not', () => {
      const first = resultOf(placedOf(2, 0));
      // +2 items, 3 side-on (delta 3 = gain + 1): kept.
      expect(keepNoLossRetry(input, first, resultOf(placedOf(4, 3)))).toBe(true);
      // +2 items, 4 side-on (delta 4 = gain + 2): not kept.
      expect(keepNoLossRetry(input, first, resultOf(placedOf(4, 4)))).toBe(false);
      // A tie or a loss in count is never kept.
      expect(keepNoLossRetry(input, first, resultOf(placedOf(2, 0)))).toBe(false);
    });

    it('reseat fallback: at an equal count it is kept only with one more root and no root lost', () => {
      const first = resultOf([...placedOf(1, 0), wallItem]);
      // Box b (a root) for the mirror (not a root): equal count, one more root.
      expect(keepNoLossRetry(input, first, resultOf(placedOf(2, 0)))).toBe(false);
      expect(keepReseatFallback(input, first, resultOf(placedOf(2, 0)))).toBe(true);
      // Equal count, same roots: not kept; a lost root: never.
      expect(keepReseatFallback(input, first, first)).toBe(false);
      expect(keepReseatFallback(input, first, resultOf([floor('b', 1, false), wallItem]))).toBe(false);
    });

    it('gives up a non-root item only for at least two more items: a 1-for-1 swap is not kept, 2-for-1 is', () => {
      const first = resultOf([...placedOf(1, 0), wallItem]);
      // Without the mirror, +1 net (two boxes for one mirror): gain 1 < 2 x 1 dropped.
      expect(keepNoLossRetry(input, first, resultOf(placedOf(3, 0)))).toBe(false);
      // Without the mirror, +2 net (three boxes for one mirror): gain 2 >= 2 x 1.
      expect(keepNoLossRetry(input, first, resultOf(placedOf(4, 0)))).toBe(true);
      // A root (box a) is never given up, whatever the gain.
      const noA = ids.slice(1).map((id, i) => floor(id, i + 1, false));
      expect(keepNoLossRetry(input, first, resultOf([...noA, wallItem]))).toBe(false);
    });
  });

  it('E9e review finding 3 (c34|3, e9c0 capture): re-seated chairs that cost the wardrobe fall back to the chair row', () => {
    // Long narrow studio: with the chairs re-seated around the dining table the wardrobe found no room (5 -> 4 placed against
    // E8). The fallback solve with re-seating off places it again and is kept by the keep rule.
    const input = load('e9e-c34');
    expect(reseatedSeats(input)).toBeGreaterThan(0);
    const result = solveTwice(input);
    const wardrobe = input.requests.find((r) => input.products.get(r.productId)?.categorySlug === 'gardirop')!.itemId;
    expect(result.placed.some((i) => i.id === wardrobe)).toBe(true);
    expect(result.search.reseatFallback).toBe('kept');
    expect(result.validation.ok).toBe(true);
    expect(result.search.cost).toBeLessThanOrEqual(LAYOUT_LIMITS.cost);
    expect(byId(solveLayout(reversed(input)))).toBe(byId(result));
  });

  it('no reseat fallback when nothing was re-seated (c31|1)', () => {
    const input = load('nl-c31');
    expect(reseatedSeats(input)).toBe(0);
    expect(solveLayout(input).search.reseatFallback).toBeUndefined();
  });
});
