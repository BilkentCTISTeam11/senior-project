import { describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import { solveLayout } from './solve';
import type { LayoutInput, LayoutRequest } from './types';
import type { ProductDims } from '../validation';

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
): LayoutInput {
  const products = new Map<string, ProductDims>();
  const requests: LayoutRequest[] = [];
  const items: unknown[] = [];
  for (let k = 0; k < count; k++) {
    const id = `item-${String(k).padStart(2, '0')}`;
    products.set(id, { productId: id, ...size, height: 0.8, anchorType: 'FLOOR' });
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

describe('layout solver runtime and coverage (benchmark-style budgets)', () => {
  it('places 40 small floor items in a 10x8 m room well within budget', { timeout: 20_000 }, () => {
    const { result, ms } = timed(crowd(40, { width: 0.5, depth: 0.5 }, rectangle(10, 8)));
    console.info(`[perf] 40 small / 10x8: placed ${result.placed.length}, ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(10_000);
    // The old 512-sample square around the centre placed 14 of 40 here; 40 x 0.25 m2 is 12% of the floor.
    expect(result.placed.length).toBe(40);
    expect(result.status).toBe('COMPLETE');
    expect(result.validation.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    expect(result.validation.issues.filter((i) => i.code === 'ITEM_OVERLAP')).toEqual([]);
    expect(result.unreachableOpeningIds).toEqual([]);
  });

  it('places 40 large floor items in a 12x10 m room within budget', { timeout: 30_000 }, () => {
    const { result, ms } = timed(crowd(40, { width: 1.6, depth: 0.9 }, rectangle(12, 10)));
    console.info(`[perf] 40 large / 12x10: placed ${result.placed.length}, ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(15_000);
    expect(result.placed.length).toBeGreaterThanOrEqual(30);
    expect(result.validation.issues.filter((i) => i.code === 'ITEM_OVERLAP')).toEqual([]);
    expect(result.validation.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    expect(result.unreachableOpeningIds).toEqual([]);
  });

  it('mixes wall-relation and free items in 10x8 m within budget', { timeout: 20_000 }, () => {
    const { result, ms } = timed(crowd(40, { width: 0.5, depth: 0.5 }, rectangle(10, 8), true));
    console.info(
      `[perf] 40 small half-against / 10x8: placed ${result.placed.length}, ${ms.toFixed(0)} ms`,
    );
    expect(ms).toBeLessThan(10_000);
    expect(result.placed.length).toBeGreaterThanOrEqual(34);
    expect(result.unreachableOpeningIds).toEqual([]);
  });

  it('rejects 64 items that cannot fit without searching for minutes', { timeout: 30_000 }, () => {
    // Worst case for the cheap pre-filter: every request enumerates the whole floor and fails.
    const { result, ms } = timed(crowd(64, { width: 9, depth: 7 }, rectangle(12, 10)));
    console.info(`[perf] 64 oversize / 12x10: placed ${result.placed.length}, ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(15_000);
    expect(result.placed.length).toBeLessThanOrEqual(1);
    expect(result.unplaced.length + result.placed.length).toBe(64);
  });

  it('reports NO_FIT, not SEARCH_LIMIT, when the floor is simply full', { timeout: 20_000 }, () => {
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
