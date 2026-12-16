import { describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import { PERF_BUDGET_SCALE } from '../testing/perfBudget';
import { solveLayout } from './solve';
import { LAYOUT_LIMITS, type LayoutInput, type LayoutRequest } from './types';
import type { ProductDims } from '../validation';

/** A shared CI runner measured 1.1x to 3x slower than a laptop on these solves (16.9 s against a 15 s bound), so CI gets 3x the time, or `PERF_BUDGET_SCALE` when that is larger. */
const SLOW = Math.max(process.env.CI ? 3 : 1, PERF_BUDGET_SCALE);

/**
 * Benchmark-style regression tests. The time budgets are deliberately generous (several times the
 * measured cost on a developer laptop) so they only fail on an algorithmic regression, never on a
 * loaded CI runner. Each test sets an explicit timeout above its budget for the same reason.
 */
const rectangle = (width: number, depth: number) =>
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
    openings: [
      {
        id: 'door',
        type: 'DOOR',
        wallIndex: 0,
        offset: 0.5,
        width: 0.9,
        height: 2.05,
        sillHeight: 0,
        swing: 'NONE',
      },
      {
        id: 'window',
        type: 'WINDOW',
        wallIndex: 1,
        offset: 1,
        width: 1.4,
        height: 1.2,
        sillHeight: 0.9,
        swing: 'NONE',
      },
    ],
  });

function crowd(
  count: number,
  size: { width: number; depth: number },
  room: ReturnType<typeof rectangle>,
  withWalls = false,
  categorySlug?: string,
): LayoutInput {
  const products = new Map<string, ProductDims>();
  const requests: LayoutRequest[] = [];
  const items: unknown[] = [];
  for (let k = 0; k < count; k++) {
    const id = `item-${String(k).padStart(2, '0')}`;
    products.set(id, {
      productId: id,
      ...size,
      height: 0.8,
      anchorType: 'FLOOR',
      ...(categorySlug ? { categorySlug } : {}),
    });
    requests.push({ itemId: id, productId: id, variantId: null, assetVersion: 1, anchor: 'FLOOR' });
    items.push(
      withWalls && k % 2 === 0
        ? { item: id, against: { wallIndex: (k / 2) % room.floorPolygon.length } }
        : { item: id },
    );
  }
  return {
    room,
    scene: emptyScene('perf'),
    products,
    fixtures: new Map(),
    requests,
    relations: { items },
  };
}

function timed(input: LayoutInput) {
  const started = performance.now();
  const result = solveLayout(input);
  return { result, ms: performance.now() - started };
}

/**
 * AI-07 E9c (spec 7): a salon of 25 bare items in three functional groups (seating with coffee table, rug, armchairs and a
 * pendant; dining with eight chairs and a pendant; a reading corner sofa) plus storage, 8 x 6 m.
 */
function salon(): LayoutInput {
  const products = new Map<string, ProductDims>();
  const requests: LayoutRequest[] = [];
  const items: unknown[] = [];
  const add = (
    id: string,
    categorySlug: string,
    width: number,
    depth: number,
    height: number,
    anchor: LayoutRequest['anchor'] = 'FLOOR',
  ) => {
    products.set(id, { productId: id, categorySlug, width, depth, height, anchorType: anchor });
    requests.push({ itemId: id, productId: id, variantId: null, assetVersion: 1, anchor });
    items.push({ item: id });
  };
  add('sofa', 'kanepe', 2.2, 0.95, 0.8);
  add('coffee', 'sehpa', 1.1, 0.6, 0.45);
  add('rug', 'hali', 2.3, 1.6, 0.01);
  add('arm-1', 'berjer', 0.75, 0.8, 0.8);
  add('arm-2', 'koltuk', 0.8, 0.85, 0.8);
  add('pouf', 'puf', 0.5, 0.5, 0.45);
  add('pendant-1', 'avize-sarkit', 0.5, 0.5, 0.6, 'CEILING');
  add('table', 'yemek-masasi', 2.0, 0.95, 0.75);
  for (let k = 1; k <= 8; k++) add(`chair-${k}`, 'sandalye', 0.45, 0.5, 0.9);
  add('pendant-2', 'avize-sarkit', 0.6, 0.6, 0.6, 'CEILING');
  add('sofa-2', 'kanepe', 1.6, 0.85, 0.8);
  add('tv', 'tv-unitesi', 1.8, 0.45, 0.5);
  add('shelf-1', 'kitaplik', 0.9, 0.35, 1.9);
  add('shelf-2', 'kitaplik', 0.9, 0.35, 1.9);
  add('console', 'konsol-dresuar', 1.2, 0.4, 0.8);
  add('cabinet', 'vitrin', 1.0, 0.45, 1.8);
  add('plant', 'bitki', 0.4, 0.4, 1.2);
  add('side', 'yan-sehpa', 0.45, 0.45, 0.55);
  return {
    room: rectangle(8, 6),
    scene: emptyScene('perf'),
    products,
    fixtures: new Map(),
    requests,
    relations: { items },
  };
}

/**
 * Microseconds per unit of `search.cost` on this machine, from the 25-item salon (best of two after a warm-up solve). The E9d
 * crowds below spend the whole cost budget, so their run time is the machine's speed times a fixed amount of work: a fixed
 * second bound only measured the machine (16-19 s in a 4-core container against 15 s, the same on the commit that added it).
 * Comparing their time per cost unit with this reference, measured in the same process, catches what the bound was for (work
 * the cost meter does not count, or a crowd-specific slowdown) on any machine. Measured: E9d / salon 0.7-1.4.
 */
let referenceUsPerUnit: number | undefined;
function usPerCostUnit(): number {
  if (referenceUsPerUnit === undefined) {
    solveLayout(salon());
    const runs = [timed(salon()), timed(salon())];
    referenceUsPerUnit = Math.min(...runs.map(({ result, ms }) => (ms * 1000) / result.search.cost));
  }
  return referenceUsPerUnit;
}
/** How many times the reference time per cost unit an E9d crowd may take: about 2-4x the measured ratio. */
const COST_UNIT_RATIO_LIMIT = 3;

describe('E9d use zones (benchmark-style budget, review R2)', () => {
  it.each([
    ['64 wardrobes in 8x6 m', 'gardirop', 8, 6],
    ['64 dining tables in 10x8 m', 'yemek-masasi', 10, 8],
  ] as const)(
    '%s stays within one solve budget, second solve included',
    { timeout: 60_000 * SLOW },
    (_label, slug, width, depth) => {
      const reference = usPerCostUnit();
      const room = rectangle(width, depth);
      // A second door makes the walkway (and the comfort tier) non-trivial on two sides.
      const input = crowd(
        64,
        { width: 1.6, depth: 0.9 },
        {
          ...room,
          openings: [
            ...room.openings,
            { ...room.openings[0]!, id: 'door-2', wallIndex: 2, offset: 1 },
          ],
        },
        false,
        slug,
      );
      const { result, ms } = timed(input);
      const ratio = (ms * 1000) / result.search.cost / reference;
      console.info(
        `[perf] E9d ${slug} 64 / ${width}x${depth}: placed ${result.placed.length}, ${ms.toFixed(0)} ms, cost ${result.search.cost}, ${ratio.toFixed(2)}x the salon's time per cost unit (${reference.toFixed(2)} us), second solve ${result.search.preferenceResolve?.kept ?? '-'}, no-loss retry ${result.search.noLossRetry?.kept ?? '-'}`,
      );
      expect(result.search.cost).toBeLessThanOrEqual(LAYOUT_LIMITS.cost + 10_000);
      expect(result.search.total).toBeLessThanOrEqual(LAYOUT_LIMITS.total + 64);
      expect(ratio).toBeLessThan(COST_UNIT_RATIO_LIMIT);
      expect(result.validation.ok).toBe(true);
    },
  );
});

describe('E9c functional groups (benchmark-style budget)', () => {
  it('solves a 25-item salon with three groups in 8x6 m in under 3 s', { timeout: 20_000 * SLOW }, () => {
    const input = salon();
    expect(input.requests).toHaveLength(25);
    const { result, ms } = timed(input);
    console.info(
      `[perf] E9c salon 25 / 8x6: placed ${result.placed.length}, ${ms.toFixed(0)} ms, cost ${result.search.cost}`,
    );
    expect(ms).toBeLessThan(3_000 * SLOW);
    expect(result.placed.length).toBeGreaterThanOrEqual(20);
    expect(result.validation.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    expect(result.unreachableOpeningIds).toEqual([]);
    expect(result.unplaced.filter((u) => u.reason === 'SEARCH_LIMIT')).toEqual([]);
  });
});

describe('layout solver runtime and coverage (benchmark-style budgets)', () => {
  it('places 40 small floor items in a 10x8 m room well within budget', { timeout: 20_000 * SLOW }, () => {
    const { result, ms } = timed(crowd(40, { width: 0.5, depth: 0.5 }, rectangle(10, 8)));
    console.info(`[perf] 40 small / 10x8: placed ${result.placed.length}, ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(10_000 * SLOW);
    // The old 512-sample square around the centre placed 14 of 40 here; 40 x 0.25 m2 is 12% of the floor.
    expect(result.placed.length).toBe(40);
    expect(result.status).toBe('COMPLETE');
    expect(result.validation.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    expect(result.validation.issues.filter((i) => i.code === 'ITEM_OVERLAP')).toEqual([]);
    expect(result.unreachableOpeningIds).toEqual([]);
  });

  it('places 40 large floor items in a 12x10 m room within budget', { timeout: 30_000 * SLOW }, () => {
    const { result, ms } = timed(crowd(40, { width: 1.6, depth: 0.9 }, rectangle(12, 10)));
    console.info(`[perf] 40 large / 12x10: placed ${result.placed.length}, ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(15_000 * SLOW);
    expect(result.placed.length).toBeGreaterThanOrEqual(30);
    expect(result.validation.issues.filter((i) => i.code === 'ITEM_OVERLAP')).toEqual([]);
    expect(result.validation.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    expect(result.unreachableOpeningIds).toEqual([]);
  });

  it('mixes wall-relation and free items in 10x8 m within budget', { timeout: 20_000 * SLOW }, () => {
    const { result, ms } = timed(crowd(40, { width: 0.5, depth: 0.5 }, rectangle(10, 8), true));
    console.info(
      `[perf] 40 small half-against / 10x8: placed ${result.placed.length}, ${ms.toFixed(0)} ms`,
    );
    expect(ms).toBeLessThan(10_000 * SLOW);
    expect(result.placed.length).toBeGreaterThanOrEqual(34);
    expect(result.unreachableOpeningIds).toEqual([]);
  });

  it('rejects 64 items that cannot fit without searching for minutes', { timeout: 30_000 * SLOW }, () => {
    // Worst case for the cheap pre-filter: every request enumerates the whole floor and fails.
    const { result, ms } = timed(crowd(64, { width: 9, depth: 7 }, rectangle(12, 10)));
    console.info(`[perf] 64 oversize / 12x10: placed ${result.placed.length}, ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(15_000 * SLOW);
    expect(result.placed.length).toBeLessThanOrEqual(1);
    expect(result.unplaced.length + result.placed.length).toBe(64);
  });

  it('reports NO_FIT, not SEARCH_LIMIT, when the floor is simply full', { timeout: 20_000 * SLOW }, () => {
    // 3x3 m room, 1.4 m cubes: only a few fit; the rest have no space, they were not "unsearched".
    const { result } = timed(crowd(8, { width: 1.4, depth: 1.4 }, rectangle(3, 3)));
    expect(result.placed.length).toBeGreaterThan(0);
    expect(result.placed.length).toBeLessThan(8);
    expect(new Set(result.unplaced.map((u) => u.reason))).toEqual(new Set(['NO_FIT']));
  });

  it('reports SEARCH_LIMIT only when the validation budget cuts a productive search', () => {
    // Every candidate fails full validation (taller than the ceiling) but passes the cheap geometry
    // pre-filter. A big room has more candidates than the 512-validation budget; a tiny one does not.
    const tall = (width: number) => {
      const value = crowd(1, { width: 0.4, depth: 0.4 }, rectangle(width, width));
      value.products.set('item-00', {
        productId: 'item-00',
        width: 0.4,
        depth: 0.4,
        height: 5,
        anchorType: 'FLOOR',
      });
      return value;
    };
    const big = solveLayout({ ...tall(20), room: { ...tall(20).room, openings: [] } });
    expect(big.unplaced).toEqual([
      expect.objectContaining({ itemId: 'item-00', reason: 'SEARCH_LIMIT' }),
    ]);
    const small = solveLayout({ ...tall(2), room: { ...tall(2).room, openings: [] } });
    expect(small.unplaced).toEqual([
      expect.objectContaining({ itemId: 'item-00', reason: 'BLOCKED' }),
    ]);
  });

  it('finds the only feasible spot even when it is more than 3 m from the room centre', () => {
    // A 6.5 m wide fixed slab fills the middle of a 14x4 m room; the sole free floor is at the ends.
    const room = RoomDocumentSchema.parse({
      schemaVersion: 1,
      source: 'TEMPLATE',
      originClass: 'C',
      floorPolygon: [
        [0, 0],
        [14, 0],
        [14, 4],
        [0, 4],
      ],
      ceilingHeight: 3,
    });
    const slab: PlacedItem = {
      id: 'slab',
      productId: 'slab',
      variantId: null,
      assetVersion: 1,
      anchor: 'FLOOR',
      position: { x: 7, y: 0, z: 2 },
      rotationY: 0,
      origin: 'MANUAL',
    };
    const value = crowd(1, { width: 0.5, depth: 0.5 }, room);
    value.products.set('slab', {
      productId: 'slab',
      width: 6.5,
      depth: 3.8,
      height: 1,
      anchorType: 'FLOOR',
    });
    value.scene = { ...emptyScene('far'), items: [slab] };
    const result = solveLayout(value);
    expect(result.status).toBe('COMPLETE');
    const x = result.placed[0]!.position.x;
    expect(Math.abs(x - 7)).toBeGreaterThan(3);
    expect(result.validation.issues.filter((i) => i.code === 'ITEM_OVERLAP')).toEqual([]);
  });

  it('searches a zone around the zone, not around the room centre', () => {
    const room = rectangle(10, 8);
    const value = crowd(1, { width: 0.6, depth: 0.6 }, { ...room, openings: [] });
    value.products.set('blocker', {
      productId: 'blocker',
      width: 1.2,
      depth: 1.2,
      height: 1,
      anchorType: 'FLOOR',
    });
    value.scene = {
      ...emptyScene('zone'),
      items: [
        {
          id: 'blocker',
          productId: 'blocker',
          variantId: null,
          assetVersion: 1,
          anchor: 'FLOOR',
          position: { x: 8, y: 0, z: 6.5 },
          rotationY: 0,
          origin: 'MANUAL',
        },
      ],
    };
    // The zone's own centre is blocked; the nearest free zone cells are around the blocker.
    value.relations = {
      zones: [
        {
          id: 'corner',
          polygon: [
            [6.5, 5],
            [9.5, 5],
            [9.5, 7.5],
            [6.5, 7.5],
          ],
        },
      ],
      items: [{ item: 'item-00', zone: 'corner' }],
    };
    const result = solveLayout(value);
    expect(result.status).toBe('COMPLETE');
    const { x, z } = result.placed[0]!.position;
    expect(x).toBeGreaterThan(6.5);
    expect(x).toBeLessThan(9.5);
    expect(z).toBeGreaterThan(5);
    expect(z).toBeLessThan(7.5);
  });
});
