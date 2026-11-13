import { describe, expect, it } from 'vitest';
import {
  emptyScene,
  RoomDocumentSchema,
  SceneDocumentSchema,
  type PlacedItem,
} from '@keyif/scene-schema';
import {
  convexPolygonsOverlap as convexOverlap,
  footprintCorners,
  footprintInsidePolygon,
} from '../geometry';
import { lightBudget, resolveFixtureLights, type FixtureDims } from '../lighting';
import { footprintOf, validateScene, type ProductDims } from '../validation';
import { ceilingElevationAt } from '../ceilingAreas';
import { floorElevationAt } from '../raisedAreas';
import { LayoutRelationsSchema } from './relations';
import { solveLayout } from './solve';
import type { LayoutInput, LayoutRequest } from './types';

const room = () =>
  RoomDocumentSchema.parse({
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
  });
const dims = (productId: string, extra: Partial<ProductDims> = {}): ProductDims => ({
  productId,
  width: 0.4,
  depth: 0.4,
  height: 0.6,
  anchorType: 'FLOOR',
  ...extra,
});
const request = (itemId: string, extra: Partial<LayoutRequest> = {}): LayoutRequest => ({
  itemId,
  productId: itemId,
  variantId: null,
  assetVersion: 1,
  anchor: 'FLOOR',
  ...extra,
});
const placed = (id: string, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id,
  productId: id,
  variantId: null,
  assetVersion: 1,
  anchor: 'FLOOR',
  position: { x: 1, y: 0, z: 1 },
  rotationY: 0,
  origin: 'MANUAL',
  ...extra,
});
const input = (overrides: Partial<LayoutInput> = {}): LayoutInput => ({
  room: room(),
  scene: emptyScene('solver'),
  products: new Map([['box', dims('box')]]),
  fixtures: new Map(),
  requests: [request('box')],
  relations: { items: [{ item: 'box' }] },
  ...overrides,
});
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    if (value instanceof Map) for (const entry of value.values()) freeze(entry);
    for (const entry of Object.values(value)) freeze(entry);
    Object.freeze(value);
  }
  return value;
}
function assertSafe(result: ReturnType<typeof solveLayout>) {
  expect(result.validation.issues.filter((issue) => issue.severity === 'BLOCK')).toEqual([]);
  expect(result.unreachableOpeningIds).toEqual([]);
  expect(SceneDocumentSchema.safeParse(result.scene).success).toBe(true);
}

describe('deterministic bounded layout solver', () => {
  it('is pure, deterministic, preserves finishes and emits AI origins', () => {
    const value = input();
    value.scene.floor = { key: 'floor/custom' };
    value.scene.ceiling = { key: 'ceiling/custom' };
    const snapshot = structuredClone(value);
    freeze(value);
    const result = solveLayout(value);
    expect(result.status).toBe('COMPLETE');
    expect(result.placed).toHaveLength(1);
    expect(result.placed[0]!.origin).toBe('AI');
    expect(result.scene.floor).toEqual(snapshot.scene.floor);
    expect(result.scene.ceiling).toEqual(snapshot.scene.ceiling);
    expect(value).toEqual(snapshot);
    expect(solveLayout(value)).toEqual(result);
    assertSafe(result);
  });

  it('orders independent ready requests by area, volume, then stable lexical id', () => {
    const products = new Map([
      ['small', dims('small')],
      ['large', dims('large', { width: 1 })],
      ['tall', dims('tall', { height: 1 })],
    ]);
    const value = input({
      products,
      requests: [
        request('z', { productId: 'small' }),
        request('b', { productId: 'tall' }),
        request('a', { productId: 'tall' }),
        request('large'),
      ],
      relations: { items: [{ item: 'z' }, { item: 'b' }, { item: 'a' }, { item: 'large' }] },
    });
    const result = solveLayout(value);
    expect(result.status).toBe('COMPLETE');
    const reordered = solveLayout({ ...value, requests: [...value.requests].reverse() });
    const byId = (items: PlacedItem[]) => [...items].sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(byId(result.placed)).toEqual(byId(reordered.placed));
    assertSafe(result);
  });

  it('reports hard cycles and their dependants while placing independent items', () => {
    const value = input({
      products: new Map(['a', 'b', 'c', 'box'].map((id) => [id, dims(id)])),
      requests: ['a', 'b', 'c', 'box'].map((id) => request(id)),
      relations: {
        items: [
          { item: 'a', beside: { itemId: 'b', side: 'left' } },
          { item: 'b', beside: { itemId: 'a', side: 'left' } },
          { item: 'c', beside: { itemId: 'a', side: 'right' } },
          { item: 'box' },
        ],
      },
    });
    const result = solveLayout(value);
    expect(result.status).toBe('PARTIAL');
    expect(result.placed.map((i) => i.id)).toEqual(['box']);
    expect(result.unplaced).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ itemId: 'a', reason: 'DEPENDENCY_CYCLE' }),
        expect.objectContaining({ itemId: 'b', reason: 'DEPENDENCY_CYCLE' }),
        expect.objectContaining({ itemId: 'c', reason: 'DEPENDENCY_UNPLACED' }),
      ]),
    );
  });

  it('mutual facing remains a soft preference, without a dependency cycle', () => {
    const value = input({
      products: new Map([
        ['a', dims('a')],
        ['b', dims('b')],
      ]),
      requests: [request('a'), request('b')],
      relations: {
        items: [
          { item: 'a', facing: 'b' },
          { item: 'b', facing: 'a' },
        ],
      },
    });
    const result = solveLayout(value);
    expect(result.status).toBe('COMPLETE');
    assertSafe(result);
  });

  it('returns explicit unplaced results for unknown products and does not satisfy their dependants', () => {
    const value = input({
      requests: [request('missing'), request('box')],
      relations: {
        items: [{ item: 'missing' }, { item: 'box', beside: { itemId: 'missing', side: 'left' } }],
      },
    });
    const result = solveLayout(value);
    expect(result.unplaced).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ itemId: 'missing', reason: 'UNKNOWN_PRODUCT' }),
        expect.objectContaining({ itemId: 'box', reason: 'DEPENDENCY_UNPLACED' }),
      ]),
    );
    expect(result.placed).toEqual([]);
  });

  it('does not coerce a disallowed anchor', () => {
    const result = solveLayout(input({ requests: [request('box', { anchor: 'WALL' })] }));
    expect(result.unplaced).toContainEqual(
      expect.objectContaining({ itemId: 'box', reason: 'ANCHOR_NOT_ALLOWED' }),
    );
    expect(result.placed).toEqual([]);
  });

  it.each([
    { requests: [request('box'), request('box')] },
    { requests: [request('box', { assetVersion: 0 })] },
    { requests: Array.from({ length: 65 }, (_, i) => request(`i${i}`)) },
    { products: new Map([['box', dims('box', { width: Infinity })]]) },
    { products: new Map([['box', dims('box', { depth: -1 })]]) },
    { relations: { items: [{ item: 'box', facing: 'unknown' }] } },
    { relations: { items: [{ item: 'box', facing: 'box' }] } },
    {
      room: {
        ...room(),
        floorPolygon: [
          [0, 0],
          [0, 4],
          [4, 4],
          [4, 0],
        ],
      },
    },
    {
      room: {
        ...room(),
        floorPolygon: [
          [0, 0],
          [4, 4],
          [0, 4],
          [4, 0],
        ],
      },
    },
    {
      room: {
        ...room(),
        floorPolygon: [
          [0, 0],
          [1e9, 0],
          [1e9, 1e9],
          [0, 1e9],
        ],
      },
    },
  ] as Array<Partial<LayoutInput>>)('rejects malformed/unbounded inputs %#', (overrides) => {
    expect(solveLayout(input(overrides)).status).toBe('INVALID_INPUT');
  });

  it('finishes deterministically with oversized and crowded impossible requests', () => {
    const value = input({
      products: new Map([
        ['big', dims('big', { width: 20, depth: 20 })],
        ['box', dims('box')],
      ]),
      requests: [request('big'), request('box')],
      relations: { items: [{ item: 'big' }, { item: 'box' }] },
    });
    const result = solveLayout(value);
    expect(result.status).toBe('PARTIAL');
    expect(result.unplaced).toContainEqual(expect.objectContaining({ itemId: 'big' }));
    expect(result.placed.map((i) => i.id)).toEqual(['box']);
    expect(solveLayout(value)).toEqual(result);
    assertSafe(result);
  });
});

describe('saved items and atomic relocation', () => {
  it('keeps manual obstacles unchanged and requires consent for explicit relocation', () => {
    const original = placed('box');
    const value = input({ scene: { ...emptyScene('solver'), items: [original] } });
    const result = solveLayout(value);
    expect(result.unplaced).toContainEqual(
      expect.objectContaining({ itemId: 'box', reason: 'FIXED_ITEM' }),
    );
    expect(result.scene.items).toEqual([original]);
    const withConsent = solveLayout({ ...value, allowMoveManual: true });
    expect(withConsent.status).toBe('COMPLETE');
    expect(withConsent.placed[0]!.origin).toBe('AI');
  });

  it('consent moves only explicit requests, never other manual items', () => {
    const fixed = placed('fixed', { position: { x: 0.5, y: 0, z: 0.5 } });
    const movable = placed('box');
    const value = input({
      allowMoveManual: true,
      products: new Map([
        ['box', dims('box')],
        ['fixed', dims('fixed')],
      ]),
      scene: { ...emptyScene('solver'), items: [fixed, movable] },
    });
    const result = solveLayout(value);
    expect(result.status).toBe('COMPLETE');
    expect(result.scene.items.find((i) => i.id === 'fixed')).toEqual(fixed);
    expect(result.placed.map((i) => i.id)).toEqual(['box']);
  });

  it('preserves the original placement after a failed relocation', () => {
    const original = placed('box');
    const value = input({
      scene: { ...emptyScene('solver'), items: [original] },
      allowMoveManual: true,
      products: new Map([
        ['box', dims('box')],
        ['oversize', dims('oversize', { width: 10, depth: 10 })],
      ]),
      requests: [request('box', { productId: 'oversize' })],
    });
    const result = solveLayout(value);
    expect(result.status).toBe('PARTIAL');
    expect(result.scene.items).toEqual([original]);
    expect(result.placed).toEqual([]);
  });

  it('fixes a host with an unrequested guest even when manual movement is allowed', () => {
    const host = placed('host');
    const guest = placed('guest', {
      anchor: 'SURFACE',
      parentItemId: 'host',
      position: { x: 1, y: 1, z: 1 },
    });
    const value = input({
      scene: { ...emptyScene('solver'), items: [host, guest] },
      allowMoveManual: true,
      products: new Map([
        ['host', dims('host', { width: 1.2, depth: 1.2, height: 1, carriesItems: true })],
        ['guest', dims('guest', { width: 0.2, depth: 0.2, anchorType: 'SURFACE' })],
      ]),
      requests: [request('host')],
      relations: { items: [{ item: 'host' }] },
    });
    const result = solveLayout(value);
    expect(result.unplaced).toContainEqual(
      expect.objectContaining({ itemId: 'host', reason: 'FIXED_ITEM' }),
    );
    expect(result.scene.items).toEqual([host, guest]);
  });

  it('restores the entire host/guest group when a requested guest cannot fit', () => {
    const host = placed('host');
    const guest = placed('guest', {
      anchor: 'SURFACE',
      parentItemId: 'host',
      position: { x: 1, y: 1, z: 1 },
    });
    const value = input({
      scene: { ...emptyScene('solver'), items: [host, guest] },
      allowMoveManual: true,
      products: new Map([
        ['host', dims('host', { width: 1.2, depth: 1.2, height: 1, carriesItems: true })],
        ['guest', dims('guest', { width: 0.2, depth: 0.2, anchorType: 'SURFACE' })],
        ['huge', dims('huge', { width: 5, depth: 5, anchorType: 'SURFACE' })],
      ]),
      requests: [request('host'), request('guest', { productId: 'huge', anchor: 'SURFACE' })],
      relations: { items: [{ item: 'host' }, { item: 'guest', onSurface: 'host' }] },
    });
    const result = solveLayout(value);
    expect(result.status).toBe('PARTIAL');
    expect(result.scene.items).toEqual([host, guest]);
    expect(result.placed).toEqual([]);
  });

  it('tries another host position when its guest would hit a lowered ceiling', () => {
    const host = placed('host', { position: { x: 0.75, y: 0, z: 0.75 } });
    const guest = placed('guest', {
      anchor: 'SURFACE',
      parentItemId: 'host',
      position: { x: 0.75, y: 1, z: 0.75 },
    });
    const value = input({
      room: {
        ...room(),
        ceilingAreas: [{ id: 'drop', x: 1.5, z: 1.5, width: 1, depth: 1, elevation: 1.8 }],
      },
      scene: { ...emptyScene('solver'), items: [host, guest] },
      allowMoveManual: true,
      products: new Map([
        ['host', dims('host', { width: 1, depth: 1, height: 1, carriesItems: true })],
        ['guest', dims('guest', { width: 0.2, depth: 0.2, anchorType: 'SURFACE' })],
      ]),
      requests: [request('host'), request('guest', { anchor: 'SURFACE' })],
      relations: { items: [{ item: 'host' }, { item: 'guest', onSurface: 'host' }] },
    });
    const result = solveLayout(value);
    expect(result.status).toBe('COMPLETE');
    expect(result.placed.map((i) => i.id).sort()).toEqual(['guest', 'host']);
    expect(result.placed.every((i) => i.origin === 'AI')).toBe(true);
    assertSafe(result);
  });

  it('keeps saved narrowed anchors compatible without granting exemptions to new ids', () => {
    const value = input({
      products: new Map([['box', dims('box', { allowedAnchors: ['WALL'] })]]),
      scene: { ...emptyScene('solver'), items: [placed('box')] },
      requests: [request('new', { productId: 'box' })],
      relations: { items: [{ item: 'new' }] },
    });
    const result = solveLayout(value);
    expect(result.status).toBe('PARTIAL');
    expect(result.validation.issues).toContainEqual(
      expect.objectContaining({ code: 'ANCHOR_NO_LONGER_ALLOWED', severity: 'WARNING' }),
    );
    expect(result.unplaced).toContainEqual(
      expect.objectContaining({ itemId: 'new', reason: 'ANCHOR_NOT_ALLOWED' }),
    );
    expect(result.scene.items).toEqual(value.scene.items);
  });

  it('returns a blocked baseline unchanged rather than removing an obstacle', () => {
    const value = input({
      scene: {
        ...emptyScene('solver'),
        items: [placed('box', { position: { x: -2, y: 0, z: 1 } })],
      },
    });
    const result = solveLayout(value);
    expect(result.status).toBe('BASELINE_BLOCKED');
    expect(result.validation.ok).toBe(false);
    expect(result.scene).toEqual(value.scene);
  });
});

describe('support, windows, elevations and geometry', () => {
  it('schedules a supporting host before its guest and finds space around an occupied centre', () => {
    const host = placed('host', { position: { x: 2, y: 0, z: 2 } });
    const occupied = placed('occupied', {
      anchor: 'SURFACE',
      parentItemId: 'host',
      position: { x: 2, y: 1, z: 2 },
    });
    const value = input({
      products: new Map([
        [
          'host',
          dims('host', {
            width: 1.5,
            depth: 1.5,
            height: 1,
            carriesItems: true,
            heightMap: { n: 2, min: [1, 1, 1, 1], max: [1, 1, 1, 1] },
          }),
        ],
        ['occupied', dims('occupied', { anchorType: 'SURFACE' })],
        ['guest', dims('guest', { anchorType: 'SURFACE' })],
      ]),
      scene: { ...emptyScene('solver'), items: [host, occupied] },
      requests: [request('guest', { anchor: 'SURFACE' })],
      relations: { items: [{ item: 'guest', onSurface: 'host' }] },
    });
    const result = solveLayout(value);
    expect(result.status).toBe('COMPLETE');
    expect(result.placed[0]!.parentItemId).toBe('host');
    expect(result.placed[0]!.position).not.toEqual(occupied.position);
    expect(result.validation.issues.filter((i) => i.code === 'ITEM_OVERLAP')).toEqual([]);
    assertSafe(result);
  });

  it('reports missing support without silently changing the guest anchor', () => {
    const result = solveLayout(
      input({
        products: new Map([['box', dims('box', { anchorType: 'SURFACE' })]]),
        requests: [request('box', { anchor: 'SURFACE' })],
      }),
    );
    expect(result.status).toBe('INVALID_INPUT');
    expect(result.unplaced).toContainEqual(expect.objectContaining({ reason: 'NO_SUPPORT' }));
  });

  it('adds a curtain rail only on success and reuses it on a retry', () => {
    const withWindow = {
      ...room(),
      openings: [
        {
          id: 'win',
          type: 'WINDOW' as const,
          wallIndex: 2,
          offset: 1,
          width: 2,
          height: 1.3,
          sillHeight: 0.9,
          swing: 'NONE' as const,
        },
      ],
    };
    const value = input({
      room: withWindow,
      products: new Map([
        [
          'curtain',
          dims('curtain', {
            anchorType: 'WALL',
            width: 2.2,
            depth: 0.1,
            height: 2.2,
            categorySlug: 'perde',
          }),
        ],
      ]),
      requests: [request('curtain', { anchor: 'WALL' })],
      relations: { items: [{ item: 'curtain', onWindow: 'win' }] },
    });
    const result = solveLayout(value);
    expect(result.status).toBe('COMPLETE');
    expect(result.scene.curtainRails).toHaveLength(1);
    const repeated = solveLayout({ ...value, scene: result.scene });
    expect(repeated.status).toBe('COMPLETE');
    expect(repeated.scene.curtainRails).toEqual(result.scene.curtainRails);
    const impossible = solveLayout({
      ...value,
      products: new Map([['curtain', { ...value.products.get('curtain')!, width: 20 }]]),
    });
    expect(impossible.placed).toEqual([]);
    expect(impossible.scene.curtainRails ?? []).toEqual([]);
  });

  describe('AI-07 E6c: curtain alignment on the rail and spots above one host', () => {
    const windowRoom = (width: number) => ({
      ...room(),
      openings: [
        {
          id: 'win',
          type: 'WINDOW' as const,
          wallIndex: 2,
          offset: (4 - width) / 2,
          width,
          height: 1.3,
          sillHeight: 0.9,
          swing: 'NONE' as const,
        },
      ],
    });
    const curtain = (width: number) =>
      dims('curtain', { anchorType: 'WALL', width, depth: 0.1, height: 2.2, categorySlug: 'perde' });
    const pair = (windowWidth: number, curtainWidth: number) =>
      input({
        room: windowRoom(windowWidth),
        products: new Map([['curtain', curtain(curtainWidth)]]),
        requests: [
          request('left', { productId: 'curtain', anchor: 'WALL' }),
          request('right', { productId: 'curtain', anchor: 'WALL' }),
        ],
        relations: {
          items: [
            { item: 'left', onWindow: 'win', onWindowAlign: 'start' as const },
            { item: 'right', onWindow: 'win', onWindowAlign: 'end' as const },
          ],
        },
      });

    it('two 1.4 m curtains aligned start/end on a 2.8 m window (rail 3.1 m) both hang, on one rail, without overlap', () => {
      const result = solveLayout(pair(2.8, 1.4));
      expect(result.status).toBe('COMPLETE');
      expect(result.placed.map((i) => i.id).sort()).toEqual(['left', 'right']);
      expect(result.scene.curtainRails).toHaveLength(1);
      const rail = result.scene.curtainRails![0]!;
      expect(rail.length).toBeCloseTo(3.1, 6);
      expect(result.validation.issues.filter((i) => i.code === 'ITEM_OVERLAP')).toEqual([]);
      expect(result.validation.issues.filter((i) => i.code === 'WALL_ITEM_DETACHED')).toEqual([]);
      // Wall 2 runs from x 4 to x 0: `start` is the rail end nearer x 4.
      const left = result.placed.find((i) => i.id === 'left')!;
      const right = result.placed.find((i) => i.id === 'right')!;
      expect(left.position.x).toBeCloseTo(4 - rail.offset - 0.7, 6);
      expect(right.position.x).toBeCloseTo(4 - rail.offset - rail.length + 0.7, 6);
      assertSafe(result);
      expect(solveLayout(pair(2.8, 1.4))).toEqual(result);
    });

    it('two 1.43 m curtains on a 1.4 m window (rail 1.7 m) cannot both hang: the second stays unplaced on the overlap', () => {
      // The pipeline never sends this pair (capacity 1); the solver is honest about it (its only candidate overlaps the first).
      const result = solveLayout(pair(1.4, 1.43));
      expect(result.placed.map((i) => i.id)).toEqual(['left']);
      expect(result.unplaced).toEqual([
        { itemId: 'right', reason: 'NO_FIT', issueCodes: ['ITEM_OVERLAP'] },
      ]);
      assertSafe(result);
    });

    it('a pair on a longer rail is sized and aligned to the window span, not the rail ends (review F2)', () => {
      const value = pair(1.2, 0.7);
      value.scene = { ...value.scene, curtainRails: [{ id: 'user-rail', wallIndex: 2, offset: 0, length: 4, height: 2.5 }] };
      const result = solveLayout(value);
      expect(result.status).toBe('COMPLETE');
      expect(result.scene.curtainRails).toEqual(value.scene.curtainRails);
      // Window 1.4 .. 2.6 along wall 2, span 1.25 .. 2.75: start 1.25 + 0.35, end 2.75 - 0.35 (x = 4 - along).
      const x = (id: string) => result.placed.find((i) => i.id === id)!.position.x;
      expect(x('left')).toBeCloseTo(4 - 1.6, 6);
      expect(x('right')).toBeCloseTo(4 - 2.4, 6);
      assertSafe(result);
    });

    it('rejects onWindowAlign without onWindow', () => {
      expect(
        LayoutRelationsSchema.safeParse({ items: [{ item: 'x', onWindowAlign: 'start' }] }).success,
      ).toBe(false);
      expect(
        LayoutRelationsSchema.safeParse({ items: [{ item: 'x', onWindow: 'win', onWindowAlign: 'end' }] })
          .success,
      ).toBe(true);
    });

    it('three spots above one table all hang, pairwise apart, deterministically', () => {
      const value = input({
        products: new Map([
          ['table', dims('table', { width: 1.2, depth: 0.8, height: 0.75 })],
          ['spot', dims('spot', { width: 0.1, depth: 0.1, height: 0.1, anchorType: 'CEILING' })],
        ]),
        requests: [
          request('table'),
          ...['s1', 's2', 's3'].map((id) => request(id, { productId: 'spot', anchor: 'CEILING' })),
        ],
        relations: {
          items: [{ item: 'table' }, ...['s1', 's2', 's3'].map((id) => ({ item: id, above: 'table' }))],
        },
      });
      const result = solveLayout(value);
      expect(result.status).toBe('COMPLETE');
      const spots = result.placed.filter((i) => i.productId === 'spot');
      expect(spots).toHaveLength(3);
      for (let a = 0; a < spots.length; a++)
        for (let b = a + 1; b < spots.length; b++)
          expect(
            Math.hypot(
              spots[a]!.position.x - spots[b]!.position.x,
              spots[a]!.position.z - spots[b]!.position.z,
            ),
          ).toBeGreaterThanOrEqual(0.3 - 1e-6);
      expect(result.validation.issues.filter((i) => i.code === 'ITEM_OVERLAP')).toEqual([]);
      assertSafe(result);
      expect(solveLayout(value)).toEqual(result);
    });
  });

  it('rejects a nonexistent window', () => {
    const result = solveLayout(
      input({
        products: new Map([['box', dims('box', { anchorType: 'WALL', categorySlug: 'perde' })]]),
        requests: [request('box', { anchor: 'WALL' })],
        relations: { items: [{ item: 'box', onWindow: 'missing' }] },
      }),
    );
    expect(result.status).toBe('INVALID_INPUT');
    expect(result.unplaced).toContainEqual(expect.objectContaining({ reason: 'NO_WINDOW' }));
  });

  it('uses the actual lowered ceiling height for a pendant above a host', () => {
    const value = input({
      room: {
        ...room(),
        ceilingAreas: [{ id: 'drop', x: 0, z: 0, width: 4, depth: 4, elevation: 0.4 }],
      },
      products: new Map([
        ['host', dims('host')],
        ['pendant', dims('pendant', { height: 0.3, anchorType: 'CEILING' })],
      ]),
      requests: [request('pendant', { anchor: 'CEILING' }), request('host')],
      relations: { items: [{ item: 'pendant', above: 'host' }, { item: 'host' }] },
    });
    const result = solveLayout(value);
    expect(result.status).toBe('COMPLETE');
    expect(result.placed.map((i) => i.id).sort()).toEqual(['host', 'pendant']);
    const pendant = result.placed.find((i) => i.id === 'pendant')!;
    const host = result.placed.find((i) => i.id === 'host')!;
    expect(pendant.position.x).toBeCloseTo(host.position.x, 4);
    expect(pendant.position.z).toBeCloseTo(host.position.z, 4);
    expect(pendant.position.y).toBeCloseTo(
      ceilingElevationAt(value.room, pendant.position.x, pendant.position.z) - 0.3,
    );
    assertSafe(result);
  });

  it('rejects vertical solid overlap between a tall wardrobe and pendant (AI-07 E6c: the pendant moves beside it)', () => {
    const value = input({
      products: new Map([
        ['wardrobe', dims('wardrobe', { width: 1, depth: 1, height: 2.8 })],
        ['pendant', dims('pendant', { height: 0.6, anchorType: 'CEILING' })],
      ]),
      requests: [request('wardrobe'), request('pendant', { anchor: 'CEILING' })],
      relations: { items: [{ item: 'wardrobe' }, { item: 'pendant', above: 'wardrobe' }] },
    });
    const result = solveLayout(value);
    // The host centre overlaps the wardrobe vertically; a ring point clear of its footprint is taken instead.
    expect(result.status).toBe('COMPLETE');
    const wardrobe = result.placed.find((i) => i.id === 'wardrobe')!;
    const pendant = result.placed.find((i) => i.id === 'pendant')!;
    expect(
      Math.max(
        Math.abs(pendant.position.x - wardrobe.position.x),
        Math.abs(pendant.position.z - wardrobe.position.z),
      ),
    ).toBeGreaterThanOrEqual(0.7 - 1e-6);
    expect(result.validation.issues.filter((i) => i.code === 'ITEM_OVERLAP')).toEqual([]);
    assertSafe(result);
  });

  it('avoids inward door swings and protruding window sills during wall sampling', () => {
    const value = input({
      room: RoomDocumentSchema.parse({
        ...room(),
        openings: [
          {
            id: 'door',
            type: 'DOOR',
            wallIndex: 0,
            offset: 1.5,
            width: 1,
            height: 2.1,
            sillHeight: 0,
            swing: 'INWARD_LEFT',
          },
          {
            id: 'window',
            type: 'WINDOW',
            wallIndex: 2,
            offset: 1.5,
            width: 1,
            height: 1.3,
            sillHeight: 0.8,
          },
        ],
      }),
      products: new Map([
        ['wardrobe', dims('wardrobe', { width: 0.6, depth: 0.4, height: 1.8 })],
        ['box', dims('box')],
      ]),
      requests: [request('wardrobe'), request('box')],
      relations: {
        items: [
          { item: 'wardrobe', against: { wallIndex: 2 } },
          { item: 'box', against: { wallIndex: 0 } },
        ],
      },
    });
    const result = solveLayout(value);
    expect(result.status).toBe('COMPLETE');
    expect(
      result.validation.issues.filter((i) =>
        ['DOOR_SWING', 'DOOR_CLEARANCE', 'OPENING_FRAME_COLLISION'].includes(i.code),
      ),
    ).toEqual([]);
    assertSafe(result);
  });

  it('supports rugs under solids while rejecting new solid overlaps', () => {
    const value = input({
      products: new Map([
        ['host', dims('host', { width: 1, depth: 1 })],
        ['rug', dims('rug', { width: 1.5, depth: 1.5, height: 0.02, categorySlug: 'hali' })],
        ['box', dims('box')],
      ]),
      requests: [request('rug'), request('box'), request('host')],
      relations: {
        items: [
          { item: 'rug', under: ['host'] },
          { item: 'box', centeredOn: { type: 'item', itemId: 'host' } },
          { item: 'host' },
        ],
      },
    });
    const result = solveLayout(value);
    expect(result.status).toBe('COMPLETE');
    expect(result.validation.issues.filter((i) => i.code === 'ITEM_OVERLAP')).toEqual([]);
    assertSafe(result);
  });

  it('keeps furniture within rotated concave rooms and clear of columns/interior walls', () => {
    const polygon = [
      [0, 0],
      [4, 0],
      [4, 2],
      [2, 2],
      [2, 4],
      [0, 4],
    ].map(([x, z]) => [
      x! * Math.cos(0.4) + z! * Math.sin(0.4) + 2,
      -x! * Math.sin(0.4) + z! * Math.cos(0.4) + 2,
    ]);
    const value = input({
      room: RoomDocumentSchema.parse({
        ...room(),
        floorPolygon: polygon,
        structures: [
          {
            id: 'column',
            kind: 'COLUMN',
            shape: 'RECT',
            x: 3,
            z: 3,
            width: 0.4,
            depth: 0.4,
            rotationY: 0,
          },
          {
            id: 'wall',
            kind: 'WALL',
            shape: 'RECT',
            x: 3.5,
            z: 2.4,
            width: 0.8,
            depth: 0.1,
            rotationY: 0,
          },
        ],
      }),
    });
    const result = solveLayout(value);
    expect(result.status).toBe('COMPLETE');
    for (const item of result.placed)
      expect(
        footprintInsidePolygon(
          footprintCorners(
            footprintOf(item, value.products.get(item.productId)!, value.room.floorPolygon),
          ),
          value.room.floorPolygon,
        ),
      ).toBe(true);
    assertSafe(result);
  });

  it('uses local floor elevation and avoids straddling a raised floor edge', () => {
    const value = input({
      room: {
        ...room(),
        raisedAreas: [{ id: 'platform', x: 0, z: 0, width: 2, depth: 4, elevation: 0.3 }],
      },
    });
    const result = solveLayout(value);
    expect(result.status).toBe('COMPLETE');
    for (const item of result.placed)
      expect(item.position.y).toBe(floorElevationAt(value.room, item.position.x, item.position.z));
    expect(result.validation.issues.some((i) => i.code === 'STEP_STRADDLE')).toBe(false);
    assertSafe(result);
  });
});

describe('walkway and fixture diagnostics', () => {
  const corridor = () =>
    RoomDocumentSchema.parse({
      ...room(),
      floorPolygon: [
        [0, 0],
        [2, 0],
        [2, 4],
        [0, 4],
      ],
      openings: [
        {
          id: 'door',
          type: 'DOOR',
          wallIndex: 0,
          offset: 0.5,
          width: 1,
          height: 2.1,
          sillHeight: 0,
          swing: 'OUTWARD_LEFT',
        },
        {
          id: 'win',
          type: 'WINDOW',
          wallIndex: 2,
          offset: 0.5,
          width: 1,
          height: 1,
          sillHeight: 1,
        },
      ],
    });

  it('treats pre-existing WARNING-only walkway failure as BASELINE_BLOCKED', () => {
    const value = input({
      room: corridor(),
      products: new Map([
        ['barrier', dims('barrier', { width: 1.5, depth: 0.4 })],
        ['box', dims('box')],
      ]),
      scene: {
        ...emptyScene('solver'),
        items: [placed('barrier', { position: { x: 1, y: 0, z: 2 } })],
      },
    });
    const baseline = validateScene(value.room, value.scene, value.products);
    expect(baseline.ok).toBe(true);
    expect(baseline.issues.some((i) => i.code === 'WALKWAY_CLEARANCE')).toBe(true);
    const result = solveLayout(value);
    expect(result.status).toBe('BASELINE_BLOCKED');
    expect(result.scene).toEqual(value.scene);
    expect(result.unreachableOpeningIds).toContain('win');
  });

  it('rejects a BLOCK-free candidate that would seal the walkway', () => {
    const value = input({
      room: corridor(),
      products: new Map([['barrier', dims('barrier', { width: 1.5, depth: 0.4 })]]),
      requests: [request('barrier')],
      relations: { items: [{ item: 'barrier' }] },
    });
    const result = solveLayout(value);
    // A rotated candidate is acceptable; an accepted scene must always retain access.
    assertSafe(result);
    expect(result.validation.issues.some((i) => i.code === 'WALKWAY_CLEARANCE')).toBe(false);
  });

  it('preserves effective captured furniture and never adds overlap with it', () => {
    const value = input({
      room: RoomDocumentSchema.parse({
        ...room(),
        source: 'CAPTURE',
        originClass: 'A',
        capturedObjects: [
          {
            id: 'owned',
            category: 'seating.sofa',
            width: 1,
            depth: 1,
            height: 1,
            position: { x: 2, y: 0, z: 2 },
            rotationY: 0,
          },
        ],
      }),
    });
    const original = structuredClone(value.room.capturedObjects);
    const result = solveLayout(value);
    expect(result.status).toBe('COMPLETE');
    expect(value.room.capturedObjects).toEqual(original);
    expect(result.validation.issues.filter((i) => i.code === 'CAPTURED_OVERLAP')).toEqual([]);
    assertSafe(result);
  });

  it('honours existing captured hide edits without modifying captured source geometry', () => {
    const value = input({
      room: RoomDocumentSchema.parse({
        ...room(),
        source: 'CAPTURE',
        originClass: 'A',
        capturedObjects: [
          {
            id: 'owned',
            category: 'seating.sofa',
            width: 3,
            depth: 3,
            height: 1,
            position: { x: 2, y: 0, z: 2 },
            rotationY: 0,
          },
        ],
      }),
      products: new Map([['box', dims('box', { width: 1.4, depth: 1.4 })]]),
    });
    const visible = solveLayout(value);
    expect(visible.status).toBe('PARTIAL');
    expect(visible.placed).toEqual([]);
    const hidden = solveLayout({
      ...value,
      scene: { ...value.scene, capturedEdits: [{ capturedId: 'owned', hidden: true }] },
    });
    expect(hidden.status).toBe('COMPLETE');
    expect(hidden.scene.capturedEdits).toEqual([{ capturedId: 'owned', hidden: true }]);
    expect(value.room.capturedObjects[0]!.position).toEqual({ x: 2, y: 0, z: 2 });
    assertSafe(hidden);
  });

  it('litFixtureItemIds lists item ids only, never cap:<objectId> of a scanned lamp', () => {
    const base = input({
      deviceTier: 'desktop',
      products: new Map([['lamp', dims('lamp', { width: 0.2, depth: 0.2, height: 0.2, anchorType: 'CEILING' })]]),
      fixtures: new Map([['lamp', { productId: 'lamp', width: 0.2, depth: 0.2, height: 0.2, anchorType: 'CEILING', fixtureType: 'PENDANT' }]]),
      requests: [request('lamp-0', { productId: 'lamp', anchor: 'CEILING' })],
      relations: { items: [{ item: 'lamp-0' }] },
    });
    const withLamp = {
      ...base,
      room: {
        ...base.room,
        capturedObjects: [
          ...base.room.capturedObjects,
          { id: 'scan-c', category: 'lighting.chandelier', width: 0.6, depth: 0.6, height: 0.6, position: { x: 0.8, y: 1.5, z: 0.8 }, rotationY: 0, visible: true, userCorrected: false },
        ],
      },
    };
    const result = solveLayout(withLamp);
    expect(result.litFixtureItemIds).toEqual(['lamp-0']);
    expect(result.litFixtureItemIds.some((id) => id.startsWith('cap:'))).toBe(false);
  });

  it.each(['touch', 'desktop'] as const)(
    'reports %s light slots without deleting excess fixtures',
    (deviceTier) => {
      const fixtureDims: FixtureDims = {
        productId: 'lamp',
        width: 0.2,
        depth: 0.2,
        height: 0.2,
        anchorType: 'CEILING',
        fixtureType: 'PENDANT',
      };
      const value = input({
        deviceTier,
        products: new Map([
          ['lamp', dims('lamp', { width: 0.2, depth: 0.2, height: 0.2, anchorType: 'CEILING' })],
        ]),
        fixtures: new Map([['lamp', fixtureDims]]),
        requests: Array.from({ length: 8 }, (_, i) =>
          request(`lamp-${i}`, { productId: 'lamp', anchor: 'CEILING' }),
        ),
        relations: { items: Array.from({ length: 8 }, (_, i) => ({ item: `lamp-${i}` })) },
      });
      const result = solveLayout(value);
      expect(result.status).toBe('COMPLETE');
      expect(result.scene.items).toHaveLength(8);
      const lights = resolveFixtureLights({
        room: value.room,
        scene: result.scene,
        fixtures: value.fixtures,
        budget: lightBudget(deviceTier),
      });
      expect(result.litFixtureItemIds).toEqual(lights.map((light) => light.itemId));
      expect(result.litFixtureItemIds).toHaveLength(6);
      expect(result.unlitFixtureItemIds).toHaveLength(2);
      assertSafe(result);
    },
  );
});

const roomOf = (width: number, depth: number, ceilingHeight = 3) =>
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
    ceilingHeight,
  });
const overlapping = (
  a: PlacedItem,
  b: PlacedItem,
  products: Map<string, ProductDims>,
  r = room(),
) =>
  convexOverlap(
    footprintCorners(footprintOf(a, products.get(a.productId)!, r.floorPolygon)),
    footprintCorners(footprintOf(b, products.get(b.productId)!, r.floorPolygon)),
  );

describe('baseline warnings and moved items (M2)', () => {
  it('never lets a moved item land on a fixed item because that pair already overlapped', () => {
    // Regression for the review reproduction (moved A landed on B's centre and returned COMPLETE).
    const r = roomOf(5, 4);
    const products = new Map([['box', dims('box')]]);
    const fixed = placed('fixed', { productId: 'box', position: { x: 2.5, y: 0, z: 0.25 } });
    const moving = placed('moving', {
      productId: 'box',
      origin: 'AI',
      position: { x: 2.7, y: 0, z: 0.25 },
    });
    const scene = { ...emptyScene('m2'), items: [fixed, moving] };
    // Premise: the pair overlaps before the request, as a tolerated WARNING.
    expect(validateScene(r, scene, products).issues.some((i) => i.code === 'ITEM_OVERLAP')).toBe(
      true,
    );
    const result = solveLayout({
      room: r,
      scene,
      products,
      fixtures: new Map(),
      requests: [request('moving', { productId: 'box' })],
      // Centred on wall 0 is exactly where the fixed item sits: the old exemption accepted it.
      relations: {
        items: [
          { item: 'moving', against: { wallIndex: 0 }, centeredOn: { type: 'wall', wallIndex: 0 } },
        ],
      },
    });
    const moved = result.scene.items.find((i) => i.id === 'moving')!;
    expect(result.scene.items.find((i) => i.id === 'fixed')).toBe(result.scene.items[0]);
    expect(overlapping(moved, result.scene.items[0]!, products, r)).toBe(false);
    expect(result.validation.issues.filter((i) => i.code === 'ITEM_OVERLAP')).toEqual([]);
    expect(result.status).toBe('COMPLETE');
    expect(Math.abs(moved.position.x - 2.5)).toBeGreaterThanOrEqual(0.4 - 1e-6);
  });

  it('does not carry a door-clearance warning over to the moved item either', () => {
    // The cheap geometry pre-filter does not know door strips, so this one is decided by the
    // baseline-warning exemption itself: the same single-item DOOR_CLEARANCE key must not be reused.
    const r = RoomDocumentSchema.parse({
      ...roomOf(5, 4),
      openings: [
        {
          id: 'door',
          type: 'DOOR',
          wallIndex: 0,
          offset: 2,
          width: 1,
          height: 2.05,
          sillHeight: 0,
        },
      ],
    });
    const products = new Map([['box', dims('box')]]);
    const scene = {
      ...emptyScene('m2d'),
      items: [
        placed('moving', { productId: 'box', origin: 'AI', position: { x: 2.4, y: 0, z: 0.3 } }),
      ],
    };
    expect(validateScene(r, scene, products).issues.some((i) => i.code === 'DOOR_CLEARANCE')).toBe(
      true,
    );
    const result = solveLayout({
      room: r,
      scene,
      products,
      fixtures: new Map(),
      requests: [request('moving', { productId: 'box' })],
      relations: {
        items: [
          { item: 'moving', against: { wallIndex: 0 }, centeredOn: { type: 'wall', wallIndex: 0 } },
        ],
      },
    });
    expect(result.status).toBe('COMPLETE');
    expect(result.validation.issues.filter((i) => i.code === 'DOOR_CLEARANCE')).toEqual([]);
    const x = result.placed[0]!.position.x;
    expect(x < 1.8 + 1e-6 || x > 3.2 - 1e-6).toBe(true);
  });

  it('leaves a requested item in its tolerated overlap, unplaced, when no clean spot exists', () => {
    // 0.4 m wide room strip: the only spots overlap the fixed item, so the item must stay put.
    const r = roomOf(0.8, 0.4);
    const products = new Map([['box', dims('box')]]);
    const fixed = placed('fixed', { productId: 'box', position: { x: 0.2, y: 0, z: 0.2 } });
    const moving = placed('moving', {
      productId: 'box',
      origin: 'AI',
      position: { x: 0.3, y: 0, z: 0.2 },
    });
    const scene = { ...emptyScene('m2b'), items: [fixed, moving] };
    const result = solveLayout({
      room: r,
      scene,
      products,
      fixtures: new Map(),
      requests: [request('moving', { productId: 'box' })],
      relations: { items: [{ item: 'moving' }] },
    });
    // Either a clean spot at the free end or, failing that, the untouched original: never a worse overlap.
    const moved = result.scene.items.find((i) => i.id === 'moving')!;
    if (result.status === 'COMPLETE') expect(overlapping(moved, fixed, products, r)).toBe(false);
    else expect(moved).toBe(result.scene.items[1]);
  });

  it('still tolerates a baseline warning between items nobody asked to move', () => {
    const r = roomOf(5, 4);
    const products = new Map([['box', dims('box')]]);
    const scene = {
      ...emptyScene('m2c'),
      items: [
        placed('a', { productId: 'box', position: { x: 1, y: 0, z: 1 } }),
        placed('b', { productId: 'box', position: { x: 1.2, y: 0, z: 1 } }),
      ],
    };
    const result = solveLayout({
      room: r,
      scene,
      products,
      fixtures: new Map(),
      requests: [request('new', { productId: 'box' })],
      relations: { items: [{ item: 'new' }] },
    });
    expect(result.status).toBe('COMPLETE');
    // The pre-existing a/b overlap is reported, not repaired and not blamed on the new item.
    expect(result.validation.issues.filter((i) => i.code === 'ITEM_OVERLAP')).toHaveLength(1);
  });
});

describe('wall items choose among all walls (S1)', () => {
  it('places a TV on a free wall when the nearest walls are blocked', () => {
    const r = roomOf(5, 4);
    const products = new Map<string, ProductDims>([
      ['tall', dims('tall', { width: 4.8, depth: 0.6, height: 2.5 })],
      [
        'tv',
        dims('tv', {
          width: 0.8,
          depth: 0.1,
          height: 0.5,
          anchorType: 'WALL',
          categorySlug: 'televizyon',
        }),
      ],
    ]);
    const scene = {
      ...emptyScene('s1'),
      items: [
        placed('south', { productId: 'tall', position: { x: 2.5, y: 0, z: 0.31 } }),
        placed('north', { productId: 'tall', position: { x: 2.5, y: 0, z: 3.69 } }),
      ],
    };
    const result = solveLayout({
      room: r,
      scene,
      products,
      fixtures: new Map(),
      requests: [request('tv', { productId: 'tv', anchor: 'WALL' })],
      relations: { items: [{ item: 'tv' }] },
    });
    expect(result.status).toBe('COMPLETE');
    expect([1, 3]).toContain(result.placed[0]!.wallIndex);
    assertSafe(result);
  });
});

describe('beside left/right convention (S3)', () => {
  // Viewer in front of the target, looking at it: right is the viewer's right hand.
  // Hand-computed: gap 0.1 + half widths (1.0 / 2 + 0.5 / 2) = 0.85 m from the target centre (2, 2).
  const run = (side: 'left' | 'right', rotationY: number) => {
    const products = new Map<string, ProductDims>([
      ['anchor', dims('anchor', { width: 1, depth: 0.5, height: 0.6 })],
      ['side', dims('side', { width: 0.5, depth: 0.5, height: 0.6 })],
    ]);
    const scene = {
      ...emptyScene('s3'),
      items: [placed('anchor', { position: { x: 2, y: 0, z: 2 }, rotationY })],
    };
    return solveLayout({
      room: roomOf(6, 6),
      scene,
      products,
      fixtures: new Map(),
      requests: [request('side')],
      relations: { items: [{ item: 'side', beside: { itemId: 'anchor', side, gapM: 0.1 } }] },
    });
  };
  it.each([
    // Front +Z (rotationY 0): the viewer stands at +Z looking towards -Z, so their right is world +X.
    ['right', 0, 2.85, 2],
    ['left', 0, 1.15, 2],
    // Front +X (rotationY PI/2): the viewer stands at +X looking towards -X, so their right is world -Z.
    ['right', Math.PI / 2, 2, 1.15],
    ['left', Math.PI / 2, 2, 2.85],
    // Front -Z (rotationY PI): the viewer looks towards +Z, so their right is world -X.
    ['right', Math.PI, 1.15, 2],
    ['left', Math.PI, 2.85, 2],
  ] as const)('%s of a target at rotationY %f is at (%f, %f)', (side, rotationY, x, z) => {
    const result = run(side, rotationY);
    expect(result.status).toBe('COMPLETE');
    expect(result.placed[0]!.position.x).toBeCloseTo(x, 6);
    expect(result.placed[0]!.position.z).toBeCloseTo(z, 6);
  });
});

describe('relation errors are attributable (S2)', () => {
  it('names the offending request and leaves healthy requests with a distinct reason', () => {
    const products = new Map([
      ['box', dims('box')],
      ['lamp', dims('lamp', { anchorType: 'SURFACE' })],
    ]);
    const result = solveLayout({
      room: roomOf(5, 4),
      scene: emptyScene('s2'),
      products,
      fixtures: new Map(),
      requests: [
        request('a', { productId: 'box' }),
        request('lamp', { anchor: 'SURFACE' }),
        request('c', { productId: 'box' }),
      ],
      // The lamp has no host: only it may be blamed (NO_SUPPORT), not a and c.
      relations: { items: [{ item: 'a' }, { item: 'lamp' }, { item: 'c' }] },
    });
    expect(result.status).toBe('INVALID_INPUT');
    expect(result.relationErrors).toEqual([
      { code: 'NO_SUPPORT', itemId: 'lamp', requestIndex: 1, relationIndex: 1 },
    ]);
    expect(result.unplaced).toEqual([
      { itemId: 'a', reason: 'INVALID_RELATION', issueCodes: ['RELATION_NOT_EVALUATED'] },
      { itemId: 'lamp', reason: 'NO_SUPPORT', issueCodes: ['NO_SUPPORT'] },
      { itemId: 'c', reason: 'INVALID_RELATION', issueCodes: ['RELATION_NOT_EVALUATED'] },
    ]);
  });

  it('fails every request for a document-level relation problem', () => {
    const result = solveLayout(input({ relations: { items: [] } }));
    expect(result.status).toBe('INVALID_INPUT');
    expect(result.relationErrors).toEqual([
      { code: 'RELATION_COUNT', itemId: null, requestIndex: null, relationIndex: null },
    ]);
    expect(result.unplaced).toEqual([
      { itemId: 'box', reason: 'INVALID_RELATION', issueCodes: ['RELATION_COUNT'] },
    ]);
  });
});

describe('untrusted input shape', () => {
  it('returns INVALID_INPUT for a non-cloneable scene and oversized relation JSON without throwing', () => {
    const scene = emptyScene('shape');
    const bad = {
      ...scene,
      items: [{ ...placed('x'), position: { x: 1, y: 0, z: 1, f: () => 1 } }],
    };
    expect(solveLayout(input({ scene: bad as never })).status).toBe('INVALID_INPUT');
    const items = Array.from({ length: 5000 }, (_, i) => ({ item: `i-${i}` }));
    const result = solveLayout(input({ relations: { items } }));
    expect(result.status).toBe('INVALID_INPUT');
    expect(result.unplaced).toEqual([
      { itemId: 'box', reason: 'INVALID_RELATION', issueCodes: ['INVALID_RELATION'] },
    ]);
  });
});
