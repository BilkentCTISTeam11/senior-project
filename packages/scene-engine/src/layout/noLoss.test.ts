import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { perfBudget } from '../testing/perfBudget';
import { emptyScene, RoomDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import { footprintCorners } from '../geometry';
import { footprintOf } from '../validation';
import { LayoutRelationsSchema } from './relations';
import { pointRelationDistance } from './scoring';
import { better, counts } from './importance';
import { GROUP_OPTIONS } from './effective';
import {
  deferredFor,
  essentialTradeOk,
  keepNoLossRetry,
  keepReseatFallback,
  keepWithImportance,
  pinnedDrift,
  reseatedSeats,
  solveLayout,
  solveLayoutWith,
  type DisplacementTrace,
} from './solve';
import { COMFORT_OPTIONS, USE_ZONE_OPTIONS } from './useZones';
import { LAYOUT_LIMITS, type LayoutInput, type LayoutRequest, type LayoutResult } from './types';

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

/** The input with each request's importance from `of` (fields removed where it returns `undefined`). */
const marked = (
  input: LayoutInput,
  of: (r: LayoutRequest, slug: string) => Pick<LayoutRequest, 'priority' | 'essential'> | undefined,
): LayoutInput => ({
  ...input,
  requests: input.requests.map((r) => {
    const { priority: _p, essential: _e, ...plain } = r;
    const fields = of(r, input.products.get(r.productId)?.categorySlug ?? '');
    return fields ? { ...plain, ...fields } : plain;
  }),
});
const stripped = (input: LayoutInput) => marked(input, () => undefined);
/** `solveLayout` that also returns the displacement solve, when one ran (`solveLayoutWith` test seam). */
function traced(input: LayoutInput): { result: LayoutResult; displacement?: DisplacementTrace } {
  let displacement: DisplacementTrace | undefined;
  const result = solveLayoutWith(input, USE_ZONE_OPTIONS, COMFORT_OPTIONS, LAYOUT_LIMITS, (d) => (displacement = d));
  expect(JSON.stringify(result)).toBe(JSON.stringify(solveLayout(input)));
  return { result, ...(displacement ? { displacement } : {}) };
}
/** Placed ids of one category. */
const placedOf = (input: LayoutInput, result: LayoutResult, slug: string) =>
  result.placed.filter((i) => input.products.get(i.productId)?.categorySlug === slug).map((i) => i.id);

describe('AI-07 E10b essential-aware retries (spec 4.4)', () => {
  describe('keep rule (spec 3.2, review finding 2)', () => {
    // 8 x 4 m; boxes are FLOOR roots `against` wall 0, mirrors WALL items (no roots, no point relation).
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
    const floorIds = ['a', 'b', 'c', 'd'];
    const wallIds = ['m1', 'm2', 'm3', 'm4', 'm5'];
    const inputOf = (importance: Record<string, Pick<LayoutRequest, 'priority' | 'essential'>>): LayoutInput => ({
      room,
      scene: emptyScene('e10b-keep'),
      products: new Map([
        ['box', box],
        ['mirror', mirror],
      ]),
      fixtures: new Map(),
      requests: [
        ...floorIds.map((id) => ({ itemId: id, productId: 'box', variantId: null, assetVersion: 1, anchor: 'FLOOR' as const })),
        ...wallIds.map((id) => ({ itemId: id, productId: 'mirror', variantId: null, assetVersion: 1, anchor: 'WALL' as const })),
      ].map((r) => ({ ...r, priority: 3, essential: false, ...importance[r.itemId] })),
      relations: { items: [...floorIds.map((id) => ({ item: id, against: { wallIndex: 0 } })), ...wallIds.map((id) => ({ item: id }))] },
    });
    /** The same, with box c `beside` box b (a model point relation, review finding 6f). */
    const besideOf = (importance: Record<string, Pick<LayoutRequest, 'priority' | 'essential'>>): LayoutInput => {
      const input = inputOf(importance);
      const items = (input.relations as { items: Record<string, unknown>[] }).items;
      return { ...input, relations: { items: items.map((r) => (r.item === 'c' ? { item: 'c', beside: { itemId: 'b', side: 'right', gapM: 0.5 } } : r)) } };
    };
    const item = (id: string): PlacedItem =>
      (floorIds.includes(id)
        ? { id, productId: 'box', variantId: null, assetVersion: 1, anchor: 'FLOOR', position: { x: 0.8 + floorIds.indexOf(id) * 1.5, y: 0, z: 0.25 }, rotationY: 0, origin: 'AI' }
        : { id, productId: 'mirror', variantId: null, assetVersion: 1, anchor: 'WALL', wallIndex: 2, position: { x: 1 + wallIds.indexOf(id), y: 1.2, z: 3.985 }, rotationY: Math.PI, origin: 'AI' }) as PlacedItem;
    const resultOf = (...ids: string[]): LayoutResult =>
      ({ placed: ids.map(item), scene: { ...emptyScene('e10b-keep'), items: ids.map(item) } }) as unknown as LayoutResult;

    it('a p2 traded for an essential is kept; an essential traded for a p2 is not', () => {
      const input = inputOf({ a: { priority: 5, essential: true }, b: { priority: 4, essential: true }, m1: { priority: 2, essential: false } });
      // m1 (p2) gives way to the essential box b: one for one, which the E9 rule never keeps.
      expect(keepNoLossRetry(input, resultOf('a', 'm1'), resultOf('a', 'b'))).toBe(false);
      expect(keepWithImportance(input, resultOf('a', 'm1'), resultOf('a', 'b'))).toBe(true);
      // The reverse: the essential b for m1.
      expect(keepWithImportance(input, resultOf('a', 'b'), resultOf('a', 'm1'))).toBe(false);
    });

    it('without an essential gain the E9 rule decides: one more p4 never beats a non-essential p3 root with its p2 guest', () => {
      // a: the p3 "sofa" (a root), m1: its p2 "coffee table"; the candidate places a p4 "lamp" m2 and m3 instead.
      const input = inputOf({ a: { priority: 3, essential: false }, m1: { priority: 2, essential: false }, m2: { priority: 4, essential: false }, m3: { priority: 4, essential: false } });
      const first = resultOf('a', 'm1');
      const candidate = resultOf('m2', 'm3');
      // The reporting order would prefer the candidate (one more p4)...
      expect(better(counts(input, candidate), counts(input, first))).toBe(true);
      // ...the keep rule does not: no essential gained, so 2-for-1 and roots kept apply.
      expect(keepWithImportance(input, first, candidate)).toBe(false);
      expect(keepWithImportance(input, first, resultOf('m2', 'm3', 'm4', 'm5'))).toBe(false);
    });

    it('decision 3: a non-essential `beside` item may be dropped for an essential; an essential one never', () => {
      const first = resultOf('a', 'b', 'c');
      const candidate = resultOf('a', 'b', 'd');
      const loose = besideOf({ d: { priority: 4, essential: true } });
      // Leaving c out counts as the furthest drift of a model point-relation item...
      expect(pinnedDrift(loose, candidate, first, true)).toBe(true);
      // ...so the E9 rule never keeps it, the essential branch does (c is no essential).
      expect(keepNoLossRetry(loose, first, candidate)).toBe(false);
      expect(keepWithImportance(loose, first, candidate)).toBe(true);
      // An essential c is never dropped.
      expect(keepWithImportance(besideOf({ c: { priority: 3, essential: true }, d: { priority: 4, essential: true } }), first, candidate)).toBe(false);
    });

    it('an essential is never traded for any number of non-essentials', () => {
      const input = inputOf({ m1: { priority: 5, essential: true } });
      const first = resultOf('a', 'm1');
      const many = resultOf('a', 'b', 'c', 'd', 'm2', 'm3');
      // The E9 rule would keep it (+4 for one non-root); with m1 essential it is never kept.
      expect(keepNoLossRetry(input, first, many)).toBe(true);
      expect(keepWithImportance(input, first, many)).toBe(false);
      expect(keepReseatFallback(input, first, many)).toBe(false);
    });

    it('E10b2: an essential root is never traded, whatever the essential gain', () => {
      // Box a is an essential root (a standalone FLOOR item); the candidate gives it up for four essential mirrors.
      const input = inputOf({ a: { priority: 5, essential: true }, m1: { priority: 3, essential: true }, m2: { priority: 3, essential: true }, m3: { priority: 3, essential: true }, m4: { priority: 3, essential: true } });
      expect(keepWithImportance(input, resultOf('a'), resultOf('m1', 'm2', 'm3', 'm4'))).toBe(false);
      expect(keepReseatFallback(input, resultOf('a'), resultOf('m1', 'm2', 'm3', 'm4'))).toBe(false);
    });

    it('E10b2: a non-root essential is traded only for at least two more essentials each (net), never 1-for-1', () => {
      // m1 is an essential WALL item (no root); boxes b, c, d essential.
      const e = { priority: 4, essential: true };
      const input = inputOf({ a: { priority: 5, essential: true }, b: e, c: e, d: e, m1: e });
      const first = resultOf('a', 'm1');
      // 1-for-1 (net 0) and 2-for-1 gross (net +1): rejected.
      expect(keepWithImportance(input, first, resultOf('a', 'b'))).toBe(false);
      expect(keepWithImportance(input, first, resultOf('a', 'b', 'c'))).toBe(false);
      // 3 for 1 (net +2 = two more essentials for the one given up, c31|1): kept, by the reseat keep too.
      expect(keepWithImportance(input, first, resultOf('a', 'b', 'c', 'd'))).toBe(true);
      expect(keepReseatFallback(input, first, resultOf('a', 'b', 'c', 'd'))).toBe(true);
      // Without m1 essential the same trades are judged by the E10b rule (an essential gain, nothing essential lost): kept.
      const optional = inputOf({ a: { priority: 5, essential: true }, b: e, c: e, d: e });
      expect(keepWithImportance(optional, first, resultOf('a', 'b'))).toBe(true);
    });

    it('E10b2: the drift veto overrides the tier: an essential `beside` item is not given up even for net +2 essentials', () => {
      // c (essential, `beside` b, so no root) is given up for d, m1 and m2 (net +2): the tier allows it, the veto does not.
      const e = { priority: 4, essential: true };
      const input = besideOf({ a: e, b: e, c: e, d: e, m1: e, m2: e });
      const first = resultOf('a', 'b', 'c');
      const candidate = resultOf('a', 'b', 'd', 'm1', 'm2');
      expect(essentialTradeOk(input, first, candidate)).toBe(true);
      expect(pinnedDrift(input, candidate, first, true, () => true)).toBe(true);
      expect(keepWithImportance(input, first, candidate)).toBe(false);
      expect(keepReseatFallback(input, first, candidate)).toBe(false);
    });

    it('E10b2: a root and a non-root essential given up together are rejected, whatever the gain', () => {
      const e = { priority: 4, essential: true };
      const input = inputOf({ a: e, b: e, c: e, d: e, m1: e, m2: e, m3: e, m4: e, m5: e });
      // a (root) and m1 (no root) for b, c, d, m2-m5: net +5, but a root is lost.
      const candidate = resultOf('b', 'c', 'd', 'm2', 'm3', 'm4', 'm5');
      expect(essentialTradeOk(input, resultOf('a', 'm1'), candidate)).toBe(false);
      expect(keepWithImportance(input, resultOf('a', 'm1'), candidate)).toBe(false);
    });
  });

  it('E10b2 c31|1 (e9c0, emulated importance): the desk, bookcase and lamp are placed again for the named curtain', { timeout: perfBudget(30_000) }, () => {
    // The c31|1 judge case under named -> essential (every requested category essential): the relaxed retry places desk,
    // bookcase and lamp without the curtain (three essentials for one non-root essential), as E8 and E9 do; E10b rejected it.
    const input = load('e10b2-c31');
    const result = solveTwice(input);
    expect(result.placed).toHaveLength(6);
    for (const slug of ['calisma-masasi', 'kitaplik', 'masa-lambasi', 'gardirop']) expect(placedOf(input, result, slug)).toHaveLength(1);
    expect(placedOf(input, result, 'perde')).toHaveLength(0);
    expect(result.search.noLossRetry?.kept).toBe('relaxed');
    expect(result.validation.ok).toBe(true);
    expect(result.unreachableOpeningIds).toEqual([]);
    expect(byId(solveLayout(reversed(input)))).toBe(byId(result));
  });

  it('decision 3 / Q2 (b10|home-office|2, e9c0): non-essential `beside` nightstands may drift to place an essential wardrobe; essential ones veto', () => {
    // 3.4 x 3.1 m: bed with a nightstand `beside` each side, a 2.29 m wardrobe on the east wall. E8 placed the wardrobe by
    // putting a nightstand 2.3 m off its point; E9 keeps the nightstands and leaves the wardrobe out.
    const input = load('e10b-b10');
    const nightstands = input.requests.filter((r) => input.products.get(r.productId)?.categorySlug === 'komodin').map((r) => r.itemId);
    const wardrobe = input.requests.find((r) => input.products.get(r.productId)?.categorySlug === 'gardirop')!.itemId;
    // As the brief marks them (nightstands and wardrobe must-have): the only layouts with the wardrobe move an essential
    // nightstand more than 2 m off its point, so the displacement retry runs and is rejected.
    const strict = solveTwice(input);
    expect(strict.placed.some((i) => i.id === wardrobe)).toBe(false);
    expect(strict.search.displaceRetry).toBe('rejected');
    for (const id of nightstands) expect(strict.placed.some((i) => i.id === id)).toBe(true);
    // Why it is rejected (review finding 6b): the displaced solve keeps every essential and adds the wardrobe, and only the
    // essential drift veto stands in its way.
    const { displacement } = traced(input);
    const essential = (id: string) => input.requests.find((r) => r.itemId === id)?.essential === true;
    const { winner, displaced } = displacement!;
    expect(displaced.placed.some((i) => i.id === wardrobe)).toBe(true);
    expect(winner.placed.filter((i) => essential(i.id)).every((i) => displaced.placed.some((d) => d.id === i.id))).toBe(true);
    expect(pinnedDrift(input, displaced, winner, true, essential)).toBe(true);
    expect(keepWithImportance(input, winner, displaced)).toBe(false);
    expect(byId(solveLayout(reversed(input)))).toBe(byId(strict));
    // Non-essential nightstands: the promoted retry places the wardrobe and is kept although a nightstand drifts.
    const loose = marked(input, (r, slug) => ({ priority: r.priority!, essential: slug === 'komodin' ? false : r.essential! }));
    const result = solveTwice(loose);
    expect(result.placed.some((i) => i.id === wardrobe)).toBe(true);
    expect(result.search.noLossRetry?.kept).toBe('retry');
    expect(pinnedDrift(loose, result, strict, true)).toBe(true);
    expect(result.validation.ok).toBe(true);
    expect(byId(solveLayout(reversed(loose)))).toBe(byId(result));
  });

  it('displacement (b16|home-office|3, e9c0): an optional wardrobe gives way to the essential chair and wall-hugging bookcase', () => {
    // 3.4 x 3.1 m study bedroom. The p3 wardrobe (not must-have, the largest root) takes the room the must-have desk chair and
    // the bookcase `against` the window wall need. Promoting them alone is not enough; with the placed optional FLOOR items last
    // the essentials fit, the wardrobe does not.
    const input = load('e10b-b16');
    const result = solveTwice(input);
    expect(result.search.displaceRetry).toBe('kept');
    expect(placedOf(input, result, 'kitaplik')).toHaveLength(1);
    expect(placedOf(input, result, 'calisma-koltugu')).toHaveLength(1);
    expect(placedOf(input, result, 'gardirop')).toHaveLength(0);
    expect(result.validation.ok).toBe(true);
    expect(result.unreachableOpeningIds).toEqual([]);
    expect(result.search.cost).toBeLessThanOrEqual(LAYOUT_LIMITS.cost);
    expect(byId(solveLayout(reversed(input)))).toBe(byId(result));
    // The E9 arm (no fields) keeps the wardrobe and leaves the chair and the bookcase out; no displacement field.
    const plain = solveTwice(stripped(input));
    expect(plain.search.displaceRetry).toBeUndefined();
    expect(placedOf(input, plain, 'gardirop')).toHaveLength(1);
    expect(placedOf(input, plain, 'kitaplik')).toHaveLength(0);
    // The wardrobe is the one placed optional FLOOR item, so it is deferred; solved last, it finds no room.
    const { displacement } = traced(input);
    expect([...displacement!.defer]).toEqual(placedOf(input, plain, 'gardirop'));
    expect(displacement!.displaced.unplaced.map((u) => u.itemId)).toContain([...displacement!.defer][0]);
  });

  describe('defer set (spec 4.4.3, review finding 4)', () => {
    const room = RoomDocumentSchema.parse({
      schemaVersion: 1,
      source: 'TEMPLATE',
      originClass: 'C',
      floorPolygon: [
        [0, 0],
        [6, 0],
        [6, 5],
        [0, 5],
      ],
      ceilingHeight: 2.8,
      openings: [],
    });
    const products = [
      { productId: 'table', categorySlug: 'yemek-masasi', width: 1.6, depth: 0.9, height: 0.75 },
      { productId: 'chair', categorySlug: 'sandalye', width: 0.5, depth: 0.5, height: 0.9 },
      { productId: 'sofa', categorySlug: 'kanepe', width: 2, depth: 0.9, height: 0.8 },
      { productId: 'coffee', categorySlug: 'sehpa', width: 1, depth: 0.6, height: 0.45 },
      { productId: 'wardrobe', categorySlug: 'gardirop', width: 1.5, depth: 0.6, height: 2 },
    ].map((p) => ({ ...p, anchorType: 'FLOOR' as const }));
    const req = (id: string, productId: string, essential: boolean): LayoutRequest => ({
      itemId: id,
      productId,
      variantId: null,
      assetVersion: 1,
      anchor: 'FLOOR',
      priority: 3,
      essential,
    });
    // Dining table + two seats and sofa + coffee table are E9c groups (code defaults); only chair-1 and the wardrobe are essential.
    const input: LayoutInput = {
      room,
      scene: emptyScene('e10b-defer'),
      products: new Map(products.map((p) => [p.productId, p])),
      fixtures: new Map(),
      requests: [
        req('table', 'table', false),
        req('chair-1', 'chair', true),
        req('chair-2', 'chair', false),
        req('sofa', 'sofa', false),
        req('coffee', 'coffee', false),
        req('wardrobe', 'wardrobe', true),
      ],
      relations: { items: ['table', 'chair-1', 'chair-2', 'sofa', 'coffee', 'wardrobe'].map((item) => ({ item })) },
    };

    it('defers every placed non-essential FLOOR item, the sofa anchor with its coffee table', () => {
      const result = solveTwice(input);
      expect(result.status).toBe('COMPLETE');
      expect([...deferredFor(input, result, new Set(['wardrobe']), GROUP_OPTIONS)]).toEqual(['chair-2', 'coffee', 'sofa', 'table']);
    });

    it('full solve (2.6 x 2.6 m): the chairs still follow their deferred table after wardrobe promotion', () => {
      // With dining slots, the first solve leaves the essential wardrobe out. Deferring the table and its optional chair
      // lets the promoted wardrobe and the sofa go first, then all items fit.
      const small = {
        ...input,
        room: { ...room, floorPolygon: [[0, 0], [2.6, 0], [2.6, 2.6], [0, 2.6]] as LayoutInput['room']['floorPolygon'] },
      };
      const { result, displacement } = traced(small);
      expect(result.search.displaceRetry).toBe('kept');
      // D3 (owner decision 2026-12-01): the chairs tuck 8 cm (centre 0.17 m outside the edge, was 0.10 m). The end chair then stands 7 cm
      // further out and the optional coffee table no longer fits this 2.6 x 2.6 m room (before, it only fitted with that chair's back
      // under the coffee table top). Every essential item and the dining group still follow the promoted wardrobe.
      expect(result.placed.map((i) => i.id).sort()).toEqual(['chair-1', 'chair-2', 'sofa', 'table', 'wardrobe']);
      expect(result.unplaced.map((u) => u.itemId)).toEqual(['coffee']);
      expect([...displacement!.defer]).toEqual(['chair-2', 'coffee', 'table']);
      expect(displacement!.displaced.scene.items.map((i) => i.id)).toEqual(['wardrobe', 'sofa', 'table', 'chair-1', 'chair-2']);
      expect(byId(solveLayout(reversed(small)))).toBe(byId(result));
      expect(JSON.stringify(solveLayout(structuredClone(small)))).toBe(JSON.stringify(result));
    });

    it('never defers the anchor of a promoted essential member (an essential chair in a non-essential dining group)', () => {
      const result = solveLayout(input);
      const defer = deferredFor(input, result, new Set(['chair-1']), GROUP_OPTIONS);
      expect(defer.has('table')).toBe(false);
      // Its non-essential sibling still goes last, on its own.
      expect([...defer]).toEqual(['chair-2', 'coffee', 'sofa']);
    });
  });

  it('c34|3 style: the reseat fallback is kept and the displacement retry then runs on its variant (finding 3)', { timeout: perfBudget(30_000) }, () => {
    // The dining group, bed and wardrobe essential; the sofa too, which no layout of this narrow studio fits besides them. The
    // fallback (re-seating off) is kept for the sofa trigger, and the displacement retry runs with re-seating still off: the
    // chairs keep the fallback's row and no essential the fallback places is lost.
    const base = load('e9e-c34');
    const essentials = new Set(['yemek-masasi', 'sandalye', 'yatak', 'gardirop', 'kanepe']);
    const input = marked(base, (_r, slug) => ({ priority: 3, essential: essentials.has(slug) }));
    const result = solveTwice(input);
    expect(result.search.reseatFallback).toBe('kept');
    expect(result.search.displaceRetry).toBe('rejected');
    // Review finding 6a: the displacement really used the fallback's variant (re-seating off, no relaxed walls).
    const { displacement } = traced(input);
    expect(displacement!.groupOptions.reseatBesideChains).toBe(false);
    expect(displacement!.relax.size).toBe(0);
    expect([...displacement!.promote].map((id) => input.products.get(input.requests.find((r) => r.itemId === id)!.productId)?.categorySlug)).toEqual(['kanepe']);
    for (const slug of ['yemek-masasi', 'yatak', 'gardirop']) expect(placedOf(input, result, slug)).toHaveLength(1);
    expect(placedOf(input, result, 'sandalye')).toHaveLength(2);
    expect(result.validation.ok).toBe(true);
    expect(byId(solveLayout(reversed(input)))).toBe(byId(result));
    // Without fields: exactly the E9 fallback result.
    const plain = solveTwice(base);
    expect(plain.search.reseatFallback).toBe('kept');
    expect(plain.search.displaceRetry).toBeUndefined();
  });

  it('budget exhaustion reports the displacement retry as skipped, on the early return and after the fallback', () => {
    const base = load('e9e-c34');
    const essentials = new Set(['yemek-masasi', 'sandalye', 'yatak', 'gardirop', 'kanepe']);
    const input = marked(base, (_r, slug) => ({ priority: 3, essential: essentials.has(slug) }));
    const solve = (i: LayoutInput, total: number) =>
      solveLayoutWith(i, USE_ZONE_OPTIONS, COMFORT_OPTIONS, { cost: LAYOUT_LIMITS.cost, total });
    // Validation budgets chosen by scanning this input (review finding 8): the unlimited solve uses 1489 validations, of
    // which the preference solve about 500 and the retries and fallback the rest. EARLY ends inside the preference solve,
    // LATE inside the fallback; if the search cost changes, re-scan and the guards below say so.
    const EARLY = 400,
      LATE = 1150;
    const unlimited = solveLayout(input).search.total;
    expect(unlimited).toBeGreaterThan(LATE);
    const early = solve(input, EARLY);
    expect(early.search.noLossRetry?.kept).toBe('skipped');
    expect(early.search.displaceRetry).toBe('skipped');
    expect(early.unplaced.some((u) => u.reason === 'WALKWAY_BLOCKED')).toBe(true);
    const late = solve(input, LATE);
    expect(late.search.noLossRetry?.kept).toBe('first');
    expect(late.search.displaceRetry).toBe('skipped');
    expect(JSON.stringify(solve(structuredClone(input), LATE))).toBe(JSON.stringify(late));
    // Without fields the field is absent on both paths.
    expect(solve(base, EARLY).search.displaceRetry).toBeUndefined();
    expect(solve(base, LATE).search.displaceRetry).toBeUndefined();
  });

  it('without fields no input carries a displacement field (byte identity: the replay gate, spec 4.8)', () => {
    for (const key of ['nl-c31', 'nl-b09', 'nl-b10', 'nl-b23', 'e9e-c34']) {
      const result = solveLayout(load(key));
      expect(result.search.displaceRetry).toBeUndefined();
    }
    for (const key of ['e10b-b16', 'e10b-b10']) {
      const plain = stripped(load(key));
      expect(solveLayout(plain).search.displaceRetry).toBeUndefined();
    }
  });
});
