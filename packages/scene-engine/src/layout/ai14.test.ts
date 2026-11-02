import { describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema, type RoomDocument } from '@keyif/scene-schema';
import type { ProductDims } from '../validation';
import { wallsOf } from '../polygon';
import { effectiveRelations } from './effective';
import type { LayoutRelations } from './relations';
import { aimEdge, solveLayout } from './solve';
import { curtainStripArea, curtainStrips } from './scoring';
import { LayoutRelationsSchema } from './relations';
import type { LayoutInput, LayoutRequest, LayoutResult } from './types';

/** AI-14 F9b: a TV unit against a named wall stands where its positioned seat looks (R1b extended). */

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
const product = (productId: string, categorySlug: string, width: number, depth: number, height: number): ProductDims => ({
  productId,
  categorySlug,
  width,
  depth,
  height,
  anchorType: 'FLOOR',
});
const request = (itemId: string, extra: Partial<LayoutRequest> = {}): LayoutRequest => ({
  itemId,
  productId: itemId,
  variantId: null,
  assetVersion: 1,
  anchor: 'FLOOR',
  ...extra,
});

const SOFA = product('sofa', 'kanepe', 2.0, 0.9, 0.8);
const ARM = product('arm', 'berjer', 0.85, 0.8, 0.9);
const TV = product('tv', 'tv-unitesi', 1.6, 0.45, 0.5);
const WIDE_TV = product('tv', 'tv-unitesi', 2.4, 0.5, 0.5);
const room = roomOf(7, 4.5);
/** The left third of the room: the sofa is off the wall's midpoint (x 3.5), so a midpoint TV would not face it. */
const LEFT = { id: 'z-left', polygon: [[0, 0], [2.8, 0], [2.8, 4.5], [0, 4.5]] as [number, number][] };

function inputOf(seat: ProductDims, tv: ProductDims, items: LayoutRelations['items']): LayoutInput {
  return {
    room,
    scene: emptyScene('ai14'),
    products: new Map([[seat.productId, seat], [tv.productId, tv]]),
    fixtures: new Map(),
    requests: [request(seat.productId), request(tv.productId)],
    relations: { items, zones: [LEFT] },
  };
}
const at = (r: LayoutResult, id: string) => r.placed.find((i) => i.id === id)!;
const solveTwice = (input: LayoutInput) => {
  const a = solveLayout(input);
  expect(JSON.stringify(solveLayout(structuredClone(input)))).toBe(JSON.stringify(a));
  return a;
};

describe('AI-14 F9b: TV unit aimed at its positioned seat', () => {
  it('sofa against the top wall in the left zone, TV against the bottom wall: the TV stands across from the sofa, not at mid-wall', () => {
    const items = [
      { item: 'sofa', against: { wallIndex: 0 }, zone: 'z-left', facing: 'tv' },
      { item: 'tv', against: { wallIndex: 2 }, facing: 'sofa' },
    ];
    const result = solveTwice(inputOf(SOFA, TV, items));
    expect(result.status).toBe('COMPLETE');
    const sofa = at(result, 'sofa'),
      tv = at(result, 'tv');
    expect(sofa.position.x).toBeLessThan(2.8);
    expect(Math.abs(tv.position.x - sofa.position.x)).toBeLessThan(0.5);
    expect(tv.position.z).toBeGreaterThan(4);
    // Without any facing there is no aim: the TV keeps the wall-midpoint order (the pre-AI-14 behaviour).
    const plain = solveTwice(inputOf(SOFA, TV, [items[0]!, { item: 'tv', against: { wallIndex: 2 } }].map((r) => ({ ...r, facing: undefined }))));
    expect(at(plain, 'tv').position.x).toBeCloseTo(3.5, 6);
  });

  it('only the seat\'s facing is enough (the model gave the TV none); the TV centredOn a wall is never re-aimed', () => {
    const one = solveTwice(inputOf(SOFA, TV, [
      { item: 'sofa', against: { wallIndex: 0 }, zone: 'z-left', facing: 'tv' },
      { item: 'tv', against: { wallIndex: 2 } },
    ]));
    expect(Math.abs(at(one, 'tv').position.x - at(one, 'sofa').position.x)).toBeLessThan(0.5);
    const centred = inputOf(SOFA, TV, [
      { item: 'sofa', against: { wallIndex: 0 }, zone: 'z-left', facing: 'tv' },
      { item: 'tv', centeredOn: { type: 'wall', wallIndex: 2 }, facing: 'sofa' },
    ]);
    expect(effectiveRelations(centred, centred.relations).get('tv')?.aim).toBeUndefined();
    expect(at(solveTwice(centred), 'tv').position.x).toBeCloseTo(3.5, 6);
  });

  it('a TV larger than its seat waits for the seat (order edge) and still lands across from it', () => {
    const input = inputOf(ARM, WIDE_TV, [
      { item: 'arm', against: { wallIndex: 0 }, zone: 'z-left', facing: 'tv' },
      { item: 'tv', against: { wallIndex: 2 }, facing: 'arm' },
    ]);
    expect(effectiveRelations(input, input.relations).get('tv')?.aim).toBe('arm');
    const result = solveTwice(input);
    expect(result.scene.items.map((i) => i.id)).toEqual(['arm', 'tv']);
    const tv = at(result, 'tv');
    // Clamped to the wall: the 2.4 m unit cannot centre closer to the corner than 1.2 m.
    expect(Math.abs(tv.position.x - Math.max(1.2, at(result, 'arm').position.x))).toBeLessThan(0.5);
  });

  it('a free seat (no positional field) is not an aim target: the existing front pair positions the seat instead', () => {
    const input = inputOf(SOFA, TV, [
      { item: 'sofa', facing: 'tv' },
      { item: 'tv', against: { wallIndex: 2 } },
    ]);
    const effective = effectiveRelations(input, input.relations);
    expect(effective.get('tv')?.aim).toBeUndefined();
    expect(effective.get('sofa')?.pair?.rule).toBe('front');
  });

  it('the TV still places when its seat ends unplaced (the edge is released, no aim point)', () => {
    // A 7 m sofa cannot fit the 7 m wall with its against + zone; the TV goes on regardless.
    const huge = product('sofa', 'kanepe', 7.5, 0.9, 0.8);
    const result = solveTwice(inputOf(huge, TV, [
      { item: 'sofa', against: { wallIndex: 0 }, zone: 'z-left', facing: 'tv' },
      { item: 'tv', against: { wallIndex: 2 }, facing: 'sofa' },
    ]));
    expect(result.unplaced.map((u) => u.itemId)).toEqual(['sofa']);
    expect(at(result, 'tv').position.x).toBeCloseTo(3.5, 6);
  });

  it('a deferred seat (E10b displacement) drops the order edge, so it never pushes the TV to the end', () => {
    expect(aimEdge({ aim: 'sofa' }, new Set())).toEqual(['sofa']);
    expect(aimEdge({ aim: 'sofa' }, new Set(['sofa']))).toEqual([]);
    expect(aimEdge({}, new Set())).toEqual([]);
  });

  it('relaxWallPose is untouched by the aim (no retry flag is set by it)', () => {
    const input = inputOf(SOFA, TV, [
      { item: 'sofa', against: { wallIndex: 0 }, zone: 'z-left', facing: 'tv' },
      { item: 'tv', against: { wallIndex: 2 }, facing: 'sofa' },
    ]);
    const effective = effectiveRelations(input, input.relations);
    expect(effective.get('tv')).toMatchObject({ aim: 'sofa', against: { wallIndex: 2 } });
    expect(effective.get('tv')?.relaxWallPose).toBeUndefined();
    expect(wallsOf(room.floorPolygon)).toHaveLength(4);
  });
});

describe('AI-14 F10c: large furniture leaves a curtain\'s span free', () => {
  // 6 x 4 m; a window on the bottom wall (wall 2 runs x 6 -> 0) at along 3.6..5.0, i.e. x 1.0..2.4. The sofa (0.8 m) is below the
  // 0.9 m sill, so the window-front rule never moved it; centred on the wall (x 2..4) it covered the curtain's span.
  const windowed = RoomDocumentSchema.parse({
    ...roomOf(6, 4),
    openings: [{ id: 'w', type: 'WINDOW', wallIndex: 2, offset: 3.6, width: 1.4, height: 1.4, sillHeight: 0.9, swing: 'NONE' }],
  });
  const CURTAIN: ProductDims = { productId: 'curtain', categorySlug: 'perde', width: 1.7, depth: 0.07, height: 2.2, anchorType: 'WALL' };
  const input = (withCurtain: boolean, seat: ProductDims = SOFA): LayoutInput => ({
    room: windowed,
    scene: emptyScene('ai14-c'),
    products: new Map([[seat.productId, seat], [CURTAIN.productId, CURTAIN]]),
    fixtures: new Map(),
    requests: [request(seat.productId), ...(withCurtain ? [request('curtain', { anchor: 'WALL' })] : [])],
    relations: {
      items: [
        { item: seat.productId, against: { wallIndex: 2 } },
        ...(withCurtain ? [{ item: 'curtain', onWindow: 'w', onWindowAlign: 'centre' as const }] : []),
      ],
      zones: [],
    },
  });

  it('the strip is the rail span widened to the centred curtain, as deep as the curtain reaches; only windows with onWindow', () => {
    const on = input(true);
    expect(curtainStrips(on, LayoutRelationsSchema.parse(on.relations))).toEqual([
      { wallIndex: 2, start: expect.closeTo(3.45, 6), end: expect.closeTo(5.15, 6), reach: expect.closeTo(0.255, 6) },
    ]);
    const off = input(false);
    expect(curtainStrips(off, LayoutRelationsSchema.parse(off.relations))).toEqual([]);
  });

  it('a sofa against the window wall moves clear of the curtain span and the curtain hangs', () => {
    const result = solveTwice(input(true));
    expect(result.status).toBe('COMPLETE');
    const sofa = at(result, 'sofa');
    const on = input(true);
    expect(curtainStripArea(on, sofa, SOFA, LayoutRelationsSchema.parse(on.relations))).toBe(0);
    expect(at(result, 'curtain')).toBeDefined();
  });

  it('without a curtain on that window the sofa keeps the wall midpoint (no penalty for a window without onWindow)', () => {
    const result = solveTwice(input(false));
    expect(at(result, 'sofa').position.x).toBeCloseTo(3, 6);
  });

  it('a small item (armchair, < 1 m²) is not ranked by the strip: it only weighs it in the residual', () => {
    const on = input(true, ARM);
    const result = solveTwice(on);
    expect(result.status).toBe('COMPLETE');
    expect(at(result, 'curtain')).toBeDefined();
  });
});
