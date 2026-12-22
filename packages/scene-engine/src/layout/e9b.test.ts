import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  emptyScene,
  RoomDocumentSchema,
  type PlacedItem,
  type RoomDocument,
  type RoomOpening,
} from '@keyif/scene-schema';
import { convexPolygonsOverlap, footprintCorners, polygonDistance } from '../geometry';
import { footprintOf, validateScene, type ProductDims } from '../validation';
import { wallsOf } from '../polygon';
import { reprojectWallItems } from '../wallReproject';
import { effectiveRelations } from './effective';
import { layoutQuality } from './quality';
import { LayoutRelationsSchema } from './relations';
import {
  backToSomeWall,
  candidateScore,
  EXPLICIT_VIOLATION_WEIGHT,
  wallFit,
  windowFrontArea,
} from './scoring';
import { solveLayout } from './solve';
import type { LayoutInput, LayoutRequest, LayoutResult } from './types';

/** AI-07 E9b: orientation, anchoring and distance rules (spec 5 E9b, tests in spec 7). */

const roomOf = (width: number, depth: number, openings: RoomOpening[] = []): RoomDocument =>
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
    openings,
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
const placedItem = (id: string, extra: Partial<PlacedItem> = {}): PlacedItem => ({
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
const windowOn = (wallIndex: number, offset: number, width: number): RoomOpening => ({
  id: `win-${wallIndex}`,
  type: 'WINDOW',
  wallIndex,
  offset,
  width,
  height: 1.4,
  sillHeight: 0.9,
  swing: 'NONE',
});
const doorOn = (wallIndex: number, offset: number): RoomOpening => ({
  id: `door-${wallIndex}`,
  type: 'DOOR',
  wallIndex,
  offset,
  width: 0.9,
  height: 2.1,
  sillHeight: 0,
  swing: 'NONE',
});

/** Solve twice and require byte-identical results (spec 7 determinism). */
function solveTwice(input: LayoutInput): LayoutResult {
  const first = solveLayout(input);
  expect(JSON.stringify(solveLayout(structuredClone(input)))).toBe(JSON.stringify(first));
  return first;
}
const at = (result: LayoutResult, id: string) => result.placed.find((i) => i.id === id)!;
const normalAngle = (room: RoomDocument, index: number) => {
  const wall = wallsOf(room.floorPolygon)[index]!;
  return Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]);
};
const angleOff = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
const gapBetween = (
  result: LayoutResult,
  products: Map<string, ProductDims>,
  room: RoomDocument,
  a: string,
  b: string,
) =>
  polygonDistance(
    footprintCorners(footprintOf(at(result, a), products.get(a)!, room.floorPolygon)),
    footprintCorners(footprintOf(at(result, b), products.get(b)!, room.floorPolygon)),
  );

describe('E9b.1: against means back to the wall', () => {
  it('a back-to-wall pose beats a side-on one even when the side-on pose has more clearance', () => {
    const room = roomOf(4, 4);
    const products = new Map([
      ['shelf', dims('shelf', { width: 1.2, depth: 0.4, height: 1.8, categorySlug: 'kitaplik' })],
    ]);
    const input: LayoutInput = {
      room,
      scene: emptyScene('e9b'),
      products,
      fixtures: new Map(),
      requests: [request('shelf')],
      relations: { items: [{ item: 'shelf', against: { wallIndex: 1 } }] },
    };
    const relations = LayoutRelationsSchema.parse(input.relations);
    const relation = effectiveRelations(input, relations).get('shelf')!;
    const back = placedItem('shelf', {
      position: { x: 4 - 0.2, y: 0, z: 2 },
      rotationY: -Math.PI / 2,
      origin: 'AI',
    });
    const side = placedItem('shelf', {
      position: { x: 4 - 0.6, y: 0, z: 2 },
      rotationY: 0,
      origin: 'AI',
    });
    const score = (item: PlacedItem, nearest: number) =>
      candidateScore(
        input,
        { ...emptyScene('e9b'), items: [item] },
        item,
        relation,
        relations,
        {
          ok: true,
          issues: [],
          clearances: [{ itemId: 'shelf', neighbours: [{ itemId: 'x', distance: nearest }] }],
        } as never,
        0,
      );
    // Side-on is flush too (gap 0), but its front is 90 degrees off the wall normal: one violation.
    expect(
      wallFit(side, products.get('shelf')!, wallsOf(room.floorPolygon)[1]!, room.floorPolygon).gap,
    ).toBeCloseTo(0, 6);
    const backScore = score(back, 0);
    const sideScore = score(side, 0.15);
    expect(backScore[1]).toBe(0);
    expect(sideScore[1]).toBe(EXPLICIT_VIOLATION_WEIGHT);
    expect(backScore.length).toBe(9);
    const result = solveTwice(input);
    expect(result.status).toBe('COMPLETE');
    expect(angleOff(at(result, 'shelf').rotationY, normalAngle(room, 1))).toBeLessThan(1e-6);
  });

  it('a named wall with no back-to-wall pose still falls back to another angle (never NO_FIT for orientation alone)', () => {
    // Wall 1 is 1.8 m long: a 2.0 m wide bed cannot stand back to it, side-on (1.6 m along the wall) it fits.
    const room = RoomDocumentSchema.parse({
      schemaVersion: 1,
      source: 'TEMPLATE',
      originClass: 'C',
      floorPolygon: [
        [0, 0],
        [5, 0],
        [5, 1.8],
        [3, 1.8],
        [3, 5],
        [0, 5],
      ],
      ceilingHeight: 2.8,
    });
    const products = new Map([
      ['bed', dims('bed', { width: 2.0, depth: 1.6, height: 0.5, categorySlug: 'yatak' })],
    ]);
    const result = solveTwice({
      room,
      scene: emptyScene('e9b'),
      products,
      fixtures: new Map(),
      requests: [request('bed')],
      relations: { items: [{ item: 'bed', against: { wallIndex: 1 } }] },
    });
    expect(result.status).toBe('COMPLETE');
    expect(angleOff(at(result, 'bed').rotationY, normalAngle(room, 1))).toBeCloseTo(Math.PI / 2, 6);
  });
});

describe('E9b.2: the facing post-pass never rotates a wall item or a beside target', () => {
  const room = roomOf(5, 5);
  const products = new Map([
    ['sofa', dims('sofa', { width: 2.0, depth: 0.9, height: 0.8, categorySlug: 'kanepe' })],
    ['tv', dims('tv', { width: 1.6, depth: 0.45, height: 0.5, categorySlug: 'tv-unitesi' })],
    ['lamp', dims('lamp', { width: 0.4, depth: 0.4, height: 1.6, categorySlug: 'lambader' })],
  ]);
  it('a sofa against wall 3 facing a TV on wall 0 keeps its back to wall 3', () => {
    const result = solveTwice({
      room,
      scene: emptyScene('e9b'),
      products,
      fixtures: new Map(),
      requests: [request('sofa'), request('tv')],
      relations: {
        items: [
          { item: 'sofa', against: { wallIndex: 3 }, facing: 'tv' },
          { item: 'tv', against: { wallIndex: 0 } },
        ],
      },
    });
    expect(result.status).toBe('COMPLETE');
    expect(angleOff(at(result, 'sofa').rotationY, normalAngle(room, 3))).toBeLessThan(1e-6);
  });

  it('a free-standing sofa that is a beside target is not turned after its lamp was aligned', () => {
    const result = solveTwice({
      room,
      scene: {
        ...emptyScene('e9b'),
        items: [placedItem('tv', { position: { x: 4.6, y: 0, z: 1 }, rotationY: -Math.PI / 2 })],
      },
      products,
      fixtures: new Map(),
      requests: [request('sofa'), request('lamp')],
      relations: {
        items: [
          { item: 'sofa', facing: 'tv', zone: 'z' },
          { item: 'lamp', beside: { itemId: 'sofa', side: 'left', gapM: 0.1 } },
        ],
        zones: [
          {
            id: 'z',
            polygon: [
              [1, 2],
              [4, 2],
              [4, 4],
              [1, 4],
            ],
          },
        ],
      },
    });
    expect(result.status).toBe('COMPLETE');
    const sofa = at(result, 'sofa'),
      lamp = at(result, 'lamp');
    // Placed with the facing angle, never rotated afterwards: the lamp still sits on the sofa's own width axis.
    const right: [number, number] = [Math.cos(sofa.rotationY), -Math.sin(sofa.rotationY)];
    const front: [number, number] = [Math.sin(sofa.rotationY), Math.cos(sofa.rotationY)];
    const dx = lamp.position.x - sofa.position.x,
      dz = lamp.position.z - sofa.position.z;
    expect(dx * right[0] + dz * right[1]).toBeCloseTo(-(1.0 + 0.2 + 0.1), 6);
    expect(dx * front[0] + dz * front[1]).toBeCloseTo(-(0.9 - 0.4) / 2, 6);
  });
});

describe('E9b.3: wall-hugging default', () => {
  const wardrobe = dims('wardrobe', {
    width: 1.2,
    depth: 0.6,
    height: 2.0,
    categorySlug: 'gardirop',
  });
  it('a bare wardrobe goes back to a wall (a default, never a model field)', () => {
    const room = roomOf(4, 4);
    const input: LayoutInput = {
      room,
      scene: emptyScene('e9b'),
      products: new Map([['wardrobe', wardrobe]]),
      fixtures: new Map(),
      requests: [request('wardrobe')],
      relations: { items: [{ item: 'wardrobe' }] },
    };
    const snapshot = structuredClone(input.relations);
    const result = solveTwice(input);
    expect(input.relations).toEqual(snapshot);
    expect(result.status).toBe('COMPLETE');
    expect(backToSomeWall(at(result, 'wardrobe'), wardrobe, room.floorPolygon)).toBe(true);
    const effective = effectiveRelations(input, LayoutRelationsSchema.parse(input.relations)).get(
      'wardrobe',
    )!;
    expect(effective).toMatchObject({ wallDefault: true, source: 'default' });
    expect(effective.against).toBeUndefined();
  });

  it('falls back to the free floor when no wall can take it', () => {
    // A 2.5 m wardrobe in a 2.4 x 6 m room: the short walls are too short, and blocks leave no 2.5 m stretch on the long walls.
    const room = roomOf(2.4, 6);
    const tall = dims('wardrobe', {
      width: 2.5,
      depth: 0.6,
      height: 2.0,
      categorySlug: 'gardirop',
    });
    const block = dims('block', { width: 0.4, depth: 0.4, height: 1.0 });
    const scene = {
      ...emptyScene('e9b'),
      items: [
        ...[1.2, 3.0, 4.8].flatMap((z, k) => [
          placedItem(`w${k}`, { productId: 'block', position: { x: 0.2, y: 0, z } }),
          placedItem(`e${k}`, { productId: 'block', position: { x: 2.2, y: 0, z } }),
        ]),
      ],
    };
    const result = solveTwice({
      room,
      scene,
      products: new Map([
        ['wardrobe', tall],
        ['block', block],
      ]),
      fixtures: new Map(),
      requests: [request('wardrobe')],
      relations: { items: [{ item: 'wardrobe' }] },
    });
    expect(result.status).toBe('COMPLETE');
    expect(backToSomeWall(at(result, 'wardrobe'), tall, room.floorPolygon)).toBe(false);
  });

  it('avoids a window span when another wall is free, and the curtain on that window still hangs', () => {
    // Window centred on wall 0 (z = 0); the room centre is nearest to every wall alike, so wall 0 would be first.
    const room = roomOf(4, 4, [windowOn(0, 1, 2)]);
    const products = new Map([
      ['wardrobe', wardrobe],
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
    ]);
    const result = solveTwice({
      room,
      scene: emptyScene('e9b'),
      products,
      fixtures: new Map(),
      requests: [request('wardrobe'), request('curtain', { anchor: 'WALL' })],
      relations: { items: [{ item: 'wardrobe' }, { item: 'curtain', onWindow: 'win-0' }] },
    });
    expect(result.status).toBe('COMPLETE');
    const placed = at(result, 'wardrobe');
    expect(backToSomeWall(placed, wardrobe, room.floorPolygon)).toBe(true);
    expect(windowFrontArea({ room } as LayoutInput, placed, wardrobe)).toBe(0);
  });

  it('measures windowFront only for items that reach the sill', () => {
    const room = roomOf(4, 4, [windowOn(0, 1, 2)]);
    const low = dims('low', { width: 1, depth: 0.4, height: 0.5 });
    const tall = dims('tall', { width: 1, depth: 0.4, height: 1.5 });
    const item = placedItem('x', { position: { x: 2, y: 0, z: 0.2 } });
    expect(windowFrontArea({ room } as LayoutInput, { ...item, productId: 'low' }, low)).toBe(0);
    expect(
      windowFrontArea({ room } as LayoutInput, { ...item, productId: 'tall' }, tall),
    ).toBeCloseTo(0.4, 6);
  });
});

describe('E9b.4: facing pulls (kind pairs, order-only edges)', () => {
  const desk = dims('desk', {
    width: 1.2,
    depth: 0.6,
    height: 0.75,
    categorySlug: 'calisma-masasi',
  });
  it('a desk chair (solid) keeps a positive gap in front of the desk, a dining chair tucks', () => {
    const room = roomOf(4, 4);
    const products = new Map([
      ['desk', desk],
      [
        'seat',
        dims('seat', { width: 0.6, depth: 0.6, height: 1.1, categorySlug: 'calisma-koltugu' }),
      ],
      [
        'table',
        dims('table', { width: 1.6, depth: 0.9, height: 0.75, categorySlug: 'yemek-masasi' }),
      ],
      ['chair', dims('chair', { width: 0.45, depth: 0.5, height: 0.9, categorySlug: 'sandalye' })],
    ]);
    const result = solveTwice({
      room,
      scene: emptyScene('e9b'),
      products,
      fixtures: new Map(),
      requests: [request('desk'), request('seat'), request('table'), request('chair')],
      relations: {
        items: [
          { item: 'desk', against: { wallIndex: 0 } },
          { item: 'seat', facing: 'desk' },
          { item: 'table', centeredOn: { type: 'wall', wallIndex: 2 }, against: { wallIndex: 2 } },
          { item: 'chair', facing: 'table' },
        ],
      },
    });
    expect(result.status).toBe('COMPLETE');
    const gap = gapBetween(result, products, room, 'seat', 'desk');
    expect(gap).toBeGreaterThan(0.01);
    expect(gap).toBeCloseTo(0.05, 2);
    expect(result.validation.issues.filter((i) => i.code === 'ITEM_OVERLAP')).toEqual([]);
    // The seat stands on the desk's axis, in front of it.
    expect(at(result, 'seat').position.x).toBeCloseTo(at(result, 'desk').position.x, 6);
    // The dining chair tucks (D3, owner decision 2026-12-01): its front 8 cm under the table top, the centre 0.25 - 0.08 = 0.17 m outside the edge.
    const chair = at(result, 'chair'),
      table = at(result, 'table');
    const overlap = convexPolygonsOverlap(
      footprintCorners(footprintOf(chair, products.get('chair')!, room.floorPolygon)),
      footprintCorners(footprintOf(table, products.get('table')!, room.floorPolygon)),
    );
    expect(overlap).toBe(true);
    expect(Math.abs(chair.position.z - table.position.z)).toBeCloseTo(0.45 + 0.17, 6);
    expect(validateScene(room, result.scene, products).ok).toBe(true);
  });

  it('a sofa facing a TV unit (sofa larger) ends 1.5-3.5 m from it, on the sofa axis (R1)', () => {
    const room = roomOf(4, 5);
    const products = new Map([
      ['sofa', dims('sofa', { width: 2.0, depth: 0.9, height: 0.8, categorySlug: 'kanepe' })],
      ['tv', dims('tv', { width: 1.4, depth: 0.45, height: 0.5, categorySlug: 'tv-unitesi' })],
    ]);
    const result = solveTwice({
      room,
      scene: emptyScene('e9b'),
      products,
      fixtures: new Map(),
      requests: [request('tv'), request('sofa')],
      relations: { items: [{ item: 'tv' }, { item: 'sofa', facing: 'tv' }] },
    });
    expect(result.status).toBe('COMPLETE');
    const gap = gapBetween(result, products, room, 'sofa', 'tv');
    expect(gap).toBeGreaterThanOrEqual(1.5);
    expect(gap).toBeLessThanOrEqual(3.5);
    const sofa = at(result, 'sofa'),
      tv = at(result, 'tv');
    // The TV stands on the sofa's axis and the sofa faces it.
    const right: [number, number] = [Math.cos(sofa.rotationY), -Math.sin(sofa.rotationY)];
    expect(
      (tv.position.x - sofa.position.x) * right[0] + (tv.position.z - sofa.position.z) * right[1],
    ).toBeCloseTo(0, 6);
    expect(backToSomeWall(tv, products.get('tv')!, room.floorPolygon)).toBe(true);
  });

  it('a coffee table without a position stands 0.45 m in front of the sofa it faces', () => {
    const room = roomOf(5, 5);
    const products = new Map([
      ['sofa', dims('sofa', { width: 2.0, depth: 0.9, height: 0.8, categorySlug: 'kanepe' })],
      ['coffee', dims('coffee', { width: 1.0, depth: 0.55, height: 0.4, categorySlug: 'sehpa' })],
    ]);
    const result = solveTwice({
      room,
      scene: emptyScene('e9b'),
      products,
      fixtures: new Map(),
      requests: [request('coffee'), request('sofa')],
      relations: {
        items: [
          { item: 'coffee', facing: 'sofa' },
          { item: 'sofa', against: { wallIndex: 3 } },
        ],
      },
    });
    expect(result.status).toBe('COMPLETE');
    expect(gapBetween(result, products, room, 'coffee', 'sofa')).toBeCloseTo(0.45, 2);
  });

  it('order edges never create DEPENDENCY_* reasons, and a mutual pair resolves deterministically', () => {
    const room = roomOf(5, 5);
    const products = new Map([
      ['coffee', dims('coffee', { width: 1.0, depth: 0.55, height: 0.4, categorySlug: 'sehpa' })],
      ['arm', dims('arm', { width: 0.8, depth: 0.8, height: 0.8, categorySlug: 'berjer' })],
    ]);
    const input: LayoutInput = {
      room,
      scene: emptyScene('e9b'),
      products,
      fixtures: new Map(),
      requests: [request('arm'), request('coffee')],
      relations: {
        items: [
          { item: 'arm', facing: 'coffee' },
          { item: 'coffee', facing: 'arm' },
        ],
      },
    };
    const effective = effectiveRelations(input, LayoutRelationsSchema.parse(input.relations));
    // The coffee-table row comes before the armchair row: the coffee table waits, the armchair goes first.
    expect(effective.get('coffee')!.after).toBe('arm');
    expect(effective.get('arm')!.after).toBeUndefined();
    const result = solveTwice(input);
    expect(result.status).toBe('COMPLETE');
    const reversed = solveLayout({ ...input, requests: [...input.requests].reverse() });
    const byId = (r: LayoutResult) =>
      JSON.stringify([...r.placed].sort((a, b) => (a.id < b.id ? -1 : 1)));
    expect(byId(reversed)).toBe(byId(result));
    expect(gapBetween(result, products, room, 'coffee', 'arm')).toBeCloseTo(0.45, 2);
  });

  it('an order edge against a hard dependency is ignored instead of failing anything', () => {
    // The lamp stands beside the seat (hard) while the seat waits for... nothing placeable first: the seat faces the lamp.
    const room = roomOf(4, 4);
    const products = new Map([
      ['seat', dims('seat', { width: 0.5, depth: 0.5, height: 0.9 })],
      ['lamp', dims('lamp', { width: 0.6, depth: 0.6, height: 1.6 })],
    ]);
    const input: LayoutInput = {
      room,
      scene: emptyScene('e9b'),
      products,
      fixtures: new Map(),
      requests: [request('seat'), request('lamp')],
      relations: {
        items: [
          { item: 'seat', facing: 'lamp' },
          { item: 'lamp', beside: { itemId: 'seat', side: 'left', gapM: 0.1 } },
        ],
      },
    };
    expect(
      effectiveRelations(input, LayoutRelationsSchema.parse(input.relations)).get('seat')!.after,
    ).toBe('lamp');
    const result = solveTwice(input);
    expect(result.status).toBe('COMPLETE');
    expect(result.unplaced).toEqual([]);
  });
});

describe('E9b.5: beside aligns backs', () => {
  // Bed 1.6 x 2.0 at (3, 3); nightstand 0.5 x 0.4. Back shift (2.0 - 0.4) / 2 = 0.8 along the bed's local -Z.
  it.each([0, Math.PI / 2, Math.PI, -Math.PI / 2])(
    'rotation %f: the nightstand back is on the bed head line',
    (rotationY) => {
      const room = roomOf(6, 6);
      const products = new Map([
        ['bed', dims('bed', { width: 1.6, depth: 2.0, height: 0.5 })],
        ['stand', dims('stand', { width: 0.5, depth: 0.4, height: 0.5 })],
      ]);
      const result = solveTwice({
        room,
        scene: {
          ...emptyScene('e9b'),
          items: [placedItem('bed', { position: { x: 3, y: 0, z: 3 }, rotationY })],
        },
        products,
        fixtures: new Map(),
        requests: [request('stand')],
        relations: {
          items: [{ item: 'stand', beside: { itemId: 'bed', side: 'right', gapM: 0.1 } }],
        },
      });
      expect(result.status).toBe('COMPLETE');
      const stand = at(result, 'stand');
      const right: [number, number] = [Math.cos(rotationY), -Math.sin(rotationY)];
      const front: [number, number] = [Math.sin(rotationY), Math.cos(rotationY)];
      const dx = stand.position.x - 3,
        dz = stand.position.z - 3;
      expect(dx * right[0] + dz * right[1]).toBeCloseTo(0.8 + 0.25 + 0.1, 6);
      expect(dx * front[0] + dz * front[1]).toBeCloseTo(-0.8, 6);
    },
  );
});

describe('E9b editor parity (R9)', () => {
  it('a default back-to-wall wardrobe follows a wall move in reprojectWallItems', () => {
    const small = roomOf(4, 3, [doorOn(0, 0.2)]);
    const big = roomOf(5, 3, [doorOn(0, 0.2)]);
    const wardrobe = dims('wardrobe', {
      width: 1.2,
      depth: 0.6,
      height: 2.0,
      categorySlug: 'gardirop',
    });
    const products = new Map([['wardrobe', wardrobe]]);
    const result = solveTwice({
      room: small,
      scene: emptyScene('e9b'),
      products,
      fixtures: new Map(),
      requests: [request('wardrobe')],
      relations: {
        items: [{ item: 'wardrobe', zone: 'east' }],
        zones: [
          {
            id: 'east',
            polygon: [
              [3, 0.5],
              [4, 0.5],
              [4, 2.5],
              [3, 2.5],
            ],
          },
        ],
      },
    });
    const before = at(result, 'wardrobe');
    expect(backToSomeWall(before, wardrobe, small.floorPolygon)).toBe(true);
    // Wall 1 (x = 4) moves to x = 5: the wardrobe's back is on it, so it is carried.
    expect(before.position.x).toBeCloseTo(4 - 0.3, 2);
    const moved = reprojectWallItems(small, big, result.scene, products).items.find(
      (i) => i.id === 'wardrobe',
    )!;
    expect(moved.position.x).toBeCloseTo(before.position.x + 1, 2);
    expect(backToSomeWall(moved, wardrobe, big.floorPolygon)).toBe(true);
  });
});

describe('E9b on anonymised corpus inputs (spec 7 fixtures: c16, c35, c19, c01, c15 hard-suite analogues)', () => {
  // Geometry and dims only, ids replaced; captured with the E8 solver (`e9c0-hs`, repeat 1). Bounds pin the E9b result.
  const load = (key: string): LayoutInput => {
    const raw = JSON.parse(readFileSync(join(__dirname, '__fixtures__', `e9-${key}.json`), 'utf8'));
    return { ...raw, products: new Map(raw.products), fixtures: new Map(raw.fixtures) };
  };
  it.each([
    // key, placed at least, floating at most, orientation errors at most (c19: a side-on fallback where no back-to-wall pose fits)
    ['c16', 7, 0, 0],
    ['c35', 10, 0, 0],
    ['c19', 8, 0, 1],
    ['c01', 14, 1, 0],
    ['c15', 9, 0, 0],
  ] as const)(
    '%s solves deterministically, valid and reachable, within its quality bounds',
    (key, placed, floating, orientation) => {
      const input = load(key);
      const result = solveTwice(input);
      expect(result.validation.ok).toBe(true);
      expect(result.unreachableOpeningIds).toEqual([]);
      expect(result.placed.length).toBeGreaterThanOrEqual(placed);
      const quality = layoutQuality(input, result);
      expect(quality.floating).toBeLessThanOrEqual(floating);
      expect(quality.orientationErrors).toBeLessThanOrEqual(orientation);
    },
  );
});

describe('E9b review fixes', () => {
  const sofaDims = dims('sofa', { width: 2.0, depth: 0.9, height: 0.8, categorySlug: 'kanepe' });
  const armDims = dims('arm', { width: 0.7, depth: 0.85, height: 0.8, categorySlug: 'berjer' });
  const tvDims = dims('tv', { width: 1.6, depth: 0.45, height: 0.5, categorySlug: 'tv-unitesi' });

  it('finding 1: with two seats facing one free TV unit, the larger seat wins in every relation order', () => {
    const room = roomOf(5, 6);
    const products = new Map([
      ['sofa', sofaDims],
      ['arm', armDims],
      ['tv', tvDims],
    ]);
    const items = [
      { item: 'sofa', against: { wallIndex: 3 }, facing: 'tv' },
      { item: 'arm', against: { wallIndex: 0 }, facing: 'tv' },
      { item: 'tv' },
    ];
    const orders = [
      [0, 1, 2],
      [1, 0, 2],
      [2, 1, 0],
      [1, 2, 0],
    ];
    const results = orders.map((order) => {
      const input: LayoutInput = {
        room,
        scene: emptyScene('e9b'),
        products,
        fixtures: new Map(),
        requests: [request('sofa'), request('arm'), request('tv')],
        relations: { items: order.map((k) => items[k]!) },
      };
      expect(
        effectiveRelations(input, LayoutRelationsSchema.parse(input.relations)).get('tv')!.pair,
      ).toMatchObject({
        rule: 'focal',
        target: 'sofa',
      });
      return solveTwice(input);
    });
    const tv = (r: LayoutResult) => JSON.stringify(at(r, 'tv'));
    for (const r of results) expect(tv(r)).toBe(tv(results[0]!));
    // The TV stands on the wall the sofa (back to wall 3, x = 0) faces: wall 1, x = 5.
    expect(at(results[0]!, 'tv').position.x).toBeCloseTo(5 - 0.225, 2);
  });

  it('finding 2: an armchair facing a TV unit the model put on a wall sits 1.5-3.5 m from it', () => {
    const room = roomOf(5, 5);
    const products = new Map([
      ['arm', armDims],
      ['tv', tvDims],
    ]);
    const result = solveTwice({
      room,
      scene: emptyScene('e9b'),
      products,
      fixtures: new Map(),
      requests: [request('tv'), request('arm')],
      relations: {
        items: [
          { item: 'tv', against: { wallIndex: 1 } },
          { item: 'arm', facing: 'tv' },
        ],
      },
    });
    expect(result.status).toBe('COMPLETE');
    const gap = gapBetween(result, products, room, 'arm', 'tv');
    expect(gap).toBeGreaterThanOrEqual(1.5);
    expect(gap).toBeLessThanOrEqual(3.5);
  });

  it('finding 3: a broken model zone outweighs a missed wall default', () => {
    // A bare wardrobe whose model zone is the middle of the room: the free-floor pose inside the zone (default missed) must beat
    // any back-to-wall pose outside it (zone broken).
    const room = roomOf(6, 6);
    const wardrobe = dims('wardrobe', {
      width: 1.2,
      depth: 0.6,
      height: 2.0,
      categorySlug: 'gardirop',
    });
    const result = solveTwice({
      room,
      scene: emptyScene('e9b'),
      products: new Map([['wardrobe', wardrobe]]),
      fixtures: new Map(),
      requests: [request('wardrobe')],
      relations: {
        items: [{ item: 'wardrobe', zone: 'mid' }],
        zones: [
          {
            id: 'mid',
            polygon: [
              [2, 2],
              [4, 2],
              [4, 4],
              [2, 4],
            ],
          },
        ],
      },
    });
    const placed = at(result, 'wardrobe');
    expect(placed.position.x).toBeGreaterThan(2);
    expect(placed.position.x).toBeLessThan(4);
    expect(placed.position.z).toBeGreaterThan(2);
    expect(placed.position.z).toBeLessThan(4);
    expect(backToSomeWall(placed, wardrobe, room.floorPolygon)).toBe(false);
  });

  it('gate amendment: orientation errors are split into named-wall fallbacks and default-wall items', () => {
    const room = roomOf(4, 4);
    const shelf = dims('shelf', { width: 1.2, depth: 0.4, height: 1.8, categorySlug: 'kitaplik' });
    const side = placedItem('shelf', {
      position: { x: 4 - 0.6, y: 0, z: 2 },
      rotationY: 0,
      origin: 'AI',
    });
    const named = layoutQuality(
      {
        room,
        products: new Map([['shelf', shelf]]),
        relations: { items: [{ item: 'shelf', against: { wallIndex: 1 } }] },
      },
      { scene: { ...emptyScene('e9b'), items: [side] }, placed: [side] },
    );
    expect(named).toMatchObject({
      orientationErrors: 1,
      orientationErrorsNamed: 1,
      orientationErrorsDefault: 0,
    });
    const bare = layoutQuality(
      { room, products: new Map([['shelf', shelf]]), relations: { items: [{ item: 'shelf' }] } },
      { scene: { ...emptyScene('e9b'), items: [side] }, placed: [side] },
    );
    expect(bare).toMatchObject({
      orientationErrors: 1,
      orientationErrorsNamed: 0,
      orientationErrorsDefault: 1,
    });
  });
});
