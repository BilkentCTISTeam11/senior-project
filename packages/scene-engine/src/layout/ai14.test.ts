import { describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema, type RoomDocument } from '@keyif/scene-schema';
import type { ProductDims } from '../validation';
import { wallsOf } from '../polygon';
import { aimAlong, effectiveRelations, pairGeometry, PAIR_OFFSETS, VIEWING_BAND } from './effective';
import { DESIGN_STANDARDS } from './designStandards';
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

  it('review nit: a seat positioned relative to the TV itself gets no aim edge back (no order cycle, no faceWall)', () => {
    const input = inputOf(ARM, TV, [
      { item: 'arm', centeredOn: { type: 'item', itemId: 'tv' } },
      { item: 'tv', against: { wallIndex: 2 }, facing: 'arm' },
    ]);
    const effective = effectiveRelations(input, input.relations);
    expect(effective.get('tv')?.aim).toBeUndefined();
    expect(effective.get('arm')?.faceWall).toBeUndefined();
    const result = solveTwice(input);
    expect(result.unplaced).toEqual([]);
    // The same seat against its own wall is still an aim target.
    const own = inputOf(ARM, TV, [
      { item: 'arm', against: { wallIndex: 0 }, facing: 'tv' },
      { item: 'tv', against: { wallIndex: 2 }, facing: 'arm' },
    ]);
    expect(effectiveRelations(own, own.relations).get('tv')?.aim).toBe('arm');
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

describe('AI-14 follow-up 1: a seat placed before its TV turns towards the TV\'s named wall (h4 geometry)', () => {
  const h4 = RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'CONFIGURATOR_POLYGON', originClass: 'C', ceilingHeight: 2.8,
    floorPolygon: [[3.09, 0], [9.73, 0], [9.73, 5.7], [0, 5.7], [0, 2.58], [1.22, 2.46], [1.22, 1.01], [2.94, 1.01]],
    openings: [
      { id: 'o1', type: 'WINDOW', swing: 'NONE', width: 1.45, height: 1.5, offset: 0.94, wallIndex: 1, sillHeight: 0.9 },
      { id: 'o2', type: 'DOOR', swing: 'INWARD_LEFT', width: 1.2, height: 2.2, offset: 3.15, wallIndex: 1, sillHeight: 0 },
      { id: 'o3', type: 'WINDOW', swing: 'NONE', width: 1.2, height: 1.5, offset: 0.9, wallIndex: 3, sillHeight: 0.6 },
      { id: 'o4', type: 'DOOR', swing: 'INWARD_LEFT', width: 0.95, height: 2.1, offset: 0.05, wallIndex: 6, sillHeight: 0 },
      { id: 'o5', type: 'OPENING', swing: 'NONE', width: 0.7, height: 2.1, offset: 0.27, wallIndex: 5, sillHeight: 0 },
    ],
  });
  /** The live h4 run (ai14-h): an armchair-sized `koltuk` centred on z-left facing the TV, the TV against wall 2 (south). */
  const SEAT = product('seat', 'koltuk', 0.84, 0.94, 0.85);
  const TV_UNIT = product('tv', 'tv-unitesi', 1.77, 0.47, 0.55);
  const ZONE = { id: 'z-left', polygon: [[1.22, 1.01], [4.86, 1.01], [4.86, 5.7], [1.22, 5.7]] as [number, number][] };
  const h4Input = (): LayoutInput => ({
    room: h4,
    scene: emptyScene('ai14-h4'),
    products: new Map([[SEAT.productId, SEAT], [TV_UNIT.productId, TV_UNIT]]),
    fixtures: new Map(),
    requests: [request('seat'), request('tv')],
    relations: {
      items: [
        { item: 'seat', centeredOn: { type: 'zone', zoneId: 'z-left' }, facing: 'tv' },
        { item: 'tv', against: { wallIndex: 2 }, facing: 'seat' },
      ],
      zones: [ZONE],
    },
  });

  it('the seat gets faceWall 2; it faces south and the TV lands on its axis, inside its view', () => {
    const input = h4Input();
    expect(effectiveRelations(input, input.relations).get('seat')?.faceWall).toBe(2);
    const result = solveTwice(input);
    expect(result.status).toBe('COMPLETE');
    const seat = at(result, 'seat'),
      tv = at(result, 'tv');
    // Before follow-up 1 the live run had the seat at rotationY pi/2 (facing east) and the TV beside its view.
    const front: [number, number] = [Math.sin(seat.rotationY), Math.cos(seat.rotationY)];
    expect(front[1]).toBeGreaterThan(0.95); // +z = south, towards wall 2
    expect(Math.abs(tv.position.x - seat.position.x)).toBeLessThan(0.5);
    expect(tv.position.z).toBeGreaterThan(5.2);
    const dx = tv.position.x - seat.position.x,
      dz = tv.position.z - seat.position.z;
    expect((front[0] * dx + front[1] * dz) / Math.hypot(dx, dz)).toBeGreaterThan(Math.cos(Math.PI / 6));
  });

  it('a seat with no aimed TV (TV centredOn a wall) keeps no faceWall', () => {
    const input = h4Input();
    (input.relations as LayoutRelations).items[1] = { item: 'tv', centeredOn: { type: 'wall', wallIndex: 2 }, facing: 'seat' };
    expect(effectiveRelations(input, input.relations).get('seat')?.faceWall).toBeUndefined();
  });
});

describe('AI-14 follow-up 1: the full live h4 layout (ai14-h capture: seating group + dining group)', () => {
  const h4 = RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'CONFIGURATOR_POLYGON', originClass: 'C', ceilingHeight: 2.8,
    floorPolygon: [[3.09, 0], [9.73, 0], [9.73, 5.7], [0, 5.7], [0, 2.58], [1.22, 2.46], [1.22, 1.01], [2.94, 1.01]],
    openings: [
      { id: 'o1', type: 'WINDOW', swing: 'NONE', width: 1.45, height: 1.5, offset: 0.94, wallIndex: 1, sillHeight: 0.9 },
      { id: 'o2', type: 'DOOR', swing: 'INWARD_LEFT', width: 1.2, height: 2.2, offset: 3.15, wallIndex: 1, sillHeight: 0 },
      { id: 'o3', type: 'WINDOW', swing: 'NONE', width: 1.2, height: 1.5, offset: 0.9, wallIndex: 3, sillHeight: 0.6 },
      { id: 'o4', type: 'DOOR', swing: 'INWARD_LEFT', width: 0.95, height: 2.1, offset: 0.05, wallIndex: 6, sillHeight: 0 },
      { id: 'o5', type: 'OPENING', swing: 'NONE', width: 0.7, height: 2.1, offset: 0.27, wallIndex: 5, sillHeight: 0 },
    ],
  });
  const items: [string, string, number, number, number, 'FLOOR' | 'CEILING', number][] = [
    ['s2', 'koltuk', 0.84, 0.94, 0.85, 'FLOOR', 5], ['s3', 'berjer', 0.85, 0.8, 0.89, 'FLOOR', 3], ['s4', 'sehpa', 0.92, 0.62, 0.38, 'FLOOR', 4],
    ['s5', 'hali', 2.07, 1.56, 0.02, 'FLOOR', 3], ['s6', 'tv-unitesi', 1.77, 0.47, 0.55, 'FLOOR', 4], ['s7', 'yemek-masasi', 1.99, 0.91, 0.73, 'FLOOR', 5],
    ['s8', 'sandalye', 0.47, 0.47, 0.79, 'FLOOR', 5], ['s9', 'tabure', 0.39, 0.41, 0.6, 'FLOOR', 3], ['s16', 'avize-sarkit', 0.67, 0.61, 0.61, 'CEILING', 4],
  ];
  const input = (): LayoutInput => ({
    room: h4,
    scene: emptyScene('ai14-h4-full'),
    products: new Map(items.map(([id, slug, w, d, h, a]) => [id, { ...product(id, slug, w, d, h), anchorType: a }])),
    fixtures: new Map(),
    requests: items.map(([id, , , , , a, priority]) => request(id, { anchor: a, priority, essential: true })),
    relations: {
      items: [
        { item: 's2', centeredOn: { type: 'zone', zoneId: 'z-left' }, facing: 's6' },
        { item: 's3', beside: { itemId: 's2', side: 'right', gapM: 0.1 }, zone: 'z-left' },
        { item: 's4', centeredOn: { type: 'item', itemId: 's2' } },
        { item: 's5', under: ['s2', 's3', 's4'] },
        { item: 's6', against: { wallIndex: 2 }, facing: 's2' },
        { item: 's7', centeredOn: { type: 'zone', zoneId: 'z-centre' } },
        { item: 's8', beside: { itemId: 's7', side: 'left', gapM: 0.2 } },
        { item: 's9', beside: { itemId: 's8', side: 'left', gapM: 0.1 } },
        { item: 's16', above: 's7' },
      ],
      zones: [
        { id: 'z-left', polygon: [[1.22, 1.01], [4.86, 1.01], [4.86, 5.7], [1.22, 5.7]] },
        { id: 'z-centre', polygon: [[3.24, 1.9], [6.49, 1.9], [6.49, 3.8], [3.24, 3.8]] },
      ],
    },
  });

  it('everything places; the seat faces the TV wall (south) and the TV stands on its axis, inside its view (live: seat faced east)', () => {
    const result = solveTwice(input());
    expect(result.unplaced).toEqual([]);
    const seat = at(result, 's2'),
      tv = at(result, 's6');
    const front: [number, number] = [Math.sin(seat.rotationY), Math.cos(seat.rotationY)];
    expect(front[1]).toBeGreaterThan(0.95);
    expect(Math.abs(tv.position.x - seat.position.x)).toBeLessThan(0.5);
    const dx = tv.position.x - seat.position.x,
      dz = tv.position.z - seat.position.z;
    expect((front[0] * dx + front[1] * dz) / Math.hypot(dx, dz)).toBeGreaterThan(Math.cos(Math.PI / 6));
    // The table keeps the middle of the room (z-centre).
    expect(at(result, 's7').position).toMatchObject({ x: expect.closeTo(4.87, 1), z: expect.closeTo(2.85, 1) });
  });
});

describe('AI-16 B: the viewing band in focal and aimAlong', () => {
  const placedSeat = (x: number, z: number, rotationY: number, dims: ProductDims = SOFA) => ({
    ...emptyScene('ai16b'),
    items: [{ id: dims.productId, productId: dims.productId, variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY, anchor: 'FLOOR' as const, origin: 'AI' as const }],
  });
  const walls = wallsOf(room.floorPolygon);

  it('the band is the legacy fixed solver band (owner decision 2026-12-01, D4: cohesion and the gates use the screen-size-aware band)', () => {
    expect([VIEWING_BAND.minM, VIEWING_BAND.maxM]).toEqual([...DESIGN_STANDARDS.tvViewing.solverBandM.floor]);
  });

  it('aimAlong: an opposite wall in the band aims; a wall beside the seat or beyond the band does not', () => {
    const input = inputOf(SOFA, TV, []);
    // Sofa back to the top wall (z 0.45) facing +z; the bottom wall (2) is 4.05 m ahead: edge gap 4.05 - 0.45 - 0.45 = 3.15 m.
    const scene = placedSeat(2, 0.45, 0);
    expect(aimAlong(input, scene, 'sofa', walls[2]!, TV.depth)).toBeCloseTo(7 - 2, 6);
    // Walls 1 (right) and 3 (left) are beside the seat: never an aim (the TV is not pulled beside the seat).
    expect(aimAlong(input, scene, 'sofa', walls[1]!, TV.depth)).toBeUndefined();
    expect(aimAlong(input, scene, 'sofa', walls[3]!, TV.depth)).toBeUndefined();
    // The same seat looking along the 7 m axis: the far wall is 6.0 m ahead, edge gap 4.55 m > 3.6.
    const along = placedSeat(0.45, 2, Math.PI / 2);
    expect(aimAlong(input, along, 'sofa', walls[1]!, TV.depth)).toBeUndefined();
  });

  it('focal: the wall the seat faces when in the band, else a free point at the viewGap edge gap in front of the seat', () => {
    const near = inputOf(SOFA, TV, []);
    const inBand = pairGeometry(near, placedSeat(2, 0.45, 0), { rule: 'focal', target: 'sofa', offsetM: 0 }, TV)!;
    expect(inBand.points[0]![0]).toBeCloseTo(2, 6);
    expect(inBand.points[0]![1]).toBeCloseTo(4.5 - TV.depth / 2, 6);
    const far = pairGeometry(near, placedSeat(0.45, 2, Math.PI / 2), { rule: 'focal', target: 'sofa', offsetM: 0 }, TV)!;
    // Front edge at x 0.9; TV centre at 0.9 + 2.0 + 0.225.
    expect(far.points[0]![0]).toBeCloseTo(0.45 + SOFA.depth / 2 + PAIR_OFFSETS.viewGap + TV.depth / 2, 6);
    expect(far.points[0]![1]).toBeCloseTo(2, 6);
  });
});

