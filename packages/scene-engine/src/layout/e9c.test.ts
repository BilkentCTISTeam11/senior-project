import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  emptyScene,
  RoomDocumentSchema,
  type PlacedItem,
  type RoomDocument,
  type RoomOpening,
  type Vec2,
} from '@keyif/scene-schema';
import { footprintCorners, polygonDistance } from '../geometry';
import { footprintOf, validateScene, type ProductDims } from '../validation';
import { convexIntersectionArea, groupCohesion } from './cohesion';
import { diningSeatPair, effectiveRelations, GROUP_OPTIONS, pairDistance, pairGeometry } from './effective';
import { detectGroups } from './groups';
import { layoutQuality } from './quality';
import { dependenciesOf, layoutRelationErrors, LayoutRelationsSchema } from './relations';
import { compareScores, transactionScore } from './scoring';
import { solveLayout } from './solve';
import type { LayoutInput, LayoutRequest, LayoutResult } from './types';

/** AI-07 E9c: functional groups (spec 5 E9c, tests in spec 7). */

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
const product = (
  productId: string,
  categorySlug: string,
  width: number,
  depth: number,
  height: number,
  anchorType: ProductDims['anchorType'] = 'FLOOR',
): ProductDims => ({ productId, categorySlug, width, depth, height, anchorType });
const request = (itemId: string, anchor: LayoutRequest['anchor'] = 'FLOOR'): LayoutRequest => ({
  itemId,
  productId: itemId,
  variantId: null,
  assetVersion: 1,
  anchor,
});

const SOFA = product('sofa', 'kanepe', 2.0, 0.9, 0.8);
const COFFEE = product('coffee', 'sehpa', 1.0, 0.6, 0.45);
const RUG = product('rug', 'hali', 2.3, 1.6, 0.01);
const ARM = product('arm', 'berjer', 0.75, 0.8, 0.8);
const BED = product('bed', 'yatak', 1.6, 2.1, 1.0);
const STAND = (id: string) => product(id, 'komodin', 0.45, 0.4, 0.55);
const TABLE = product('table', 'yemek-masasi', 1.8, 0.9, 0.75);
const CHAIR = (id: string) => product(id, 'sandalye', 0.45, 0.5, 0.9);
const PENDANT = product('pendant', 'avize-sarkit', 0.5, 0.5, 0.6, 'CEILING');

function inputOf(
  room: RoomDocument,
  products: ProductDims[],
  relations: Array<Record<string, unknown>>,
  extra: { zones?: unknown[]; anchors?: Record<string, LayoutRequest['anchor']> } = {},
): LayoutInput {
  return {
    room,
    scene: emptyScene('e9c'),
    products: new Map(products.map((p) => [p.productId, p])),
    fixtures: new Map(),
    requests: products.map((p) =>
      request(p.productId, extra.anchors?.[p.productId] ?? p.anchorType),
    ),
    relations: { items: relations, ...(extra.zones ? { zones: extra.zones } : {}) },
  };
}
const bare = (...ids: string[]) => ids.map((item) => ({ item }));

/** Solve twice and require byte-identical results (spec 7 determinism). */
function solveTwice(input: LayoutInput): LayoutResult {
  const first = solveLayout(input);
  expect(JSON.stringify(solveLayout(structuredClone(input)))).toBe(JSON.stringify(first));
  return first;
}
const at = (result: LayoutResult, id: string) => result.placed.find((i) => i.id === id)!;
const shape = (input: LayoutInput, item: PlacedItem) =>
  footprintCorners(footprintOf(item, input.products.get(item.productId)!, input.room.floorPolygon));
const gap = (input: LayoutInput, result: LayoutResult, a: string, b: string) =>
  polygonDistance(shape(input, at(result, a)), shape(input, at(result, b)));
/** Same placements whatever the order of requests and relations (per-id comparison). */
const canonical = (r: LayoutResult) =>
  JSON.stringify(
    [...r.placed]
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((i) => [i.id, i.position, i.rotationY]),
  );

describe('E9c.1: group detection', () => {
  const entities = (ids: Array<[string, LayoutRequest['anchor']]>) =>
    ids.map(([id, anchor]) => ({ id, productId: id, anchor }));

  it('joins members by relation edges first, then by the kind tables, one group per item', () => {
    const products = new Map(
      [SOFA, COFFEE, RUG, ARM, BED, STAND('s1'), STAND('s2'), STAND('s3'), PENDANT].map((p) => [
        p.productId,
        p,
      ]),
    );
    const groups = detectGroups(
      entities([
        ['sofa', 'FLOOR'],
        ['coffee', 'FLOOR'],
        ['rug', 'FLOOR'],
        ['arm', 'FLOOR'],
        ['bed', 'FLOOR'],
        ['s1', 'FLOOR'],
        ['s2', 'FLOOR'],
        ['s3', 'FLOOR'],
        ['pendant', 'CEILING'],
      ]),
      products,
      // The rug names the sofa: an edge beats the kind table (which would give it to the larger bed).
      LayoutRelationsSchema.parse({ items: [{ item: 'rug', under: ['sofa'] }] }).items,
    );
    const bed = groups.find((g) => g.anchor === 'bed')!;
    const sofa = groups.find((g) => g.anchor === 'sofa')!;
    expect(sofa.members).toEqual([
      { id: 'coffee', role: 'coffee', viaEdge: false },
      { id: 'arm', role: 'armchair', viaEdge: false },
      { id: 'rug', role: 'rug', viaEdge: true },
      { id: 'pendant', role: 'pendant', viaEdge: false },
    ]);
    // Two nightstands by the kind table; the third needs an edge.
    expect(bed.members.map((m) => m.id)).toEqual(['s1', 's2']);
  });

  it('a bedroom armchair does not steal the bed rug (largest anchor wins), whatever the input order', () => {
    const products = new Map([BED, ARM, RUG].map((p) => [p.productId, p]));
    const list = entities([
      ['arm', 'FLOOR'],
      ['rug', 'FLOOR'],
      ['bed', 'FLOOR'],
    ]);
    const groups = detectGroups(list, products, []);
    expect(groups.find((g) => g.anchor === 'bed')!.members).toEqual([
      { id: 'rug', role: 'rug', viaEdge: false },
    ]);
    expect(JSON.stringify(detectGroups([...list].reverse(), products, []))).toBe(
      JSON.stringify(groups),
    );
  });

  it('a desk chair prefers the desk; dining chairs go to the larger dining table', () => {
    const desk = product('desk', 'calisma-masasi', 1.2, 0.6, 0.75);
    const seat = product('seat', 'calisma-koltugu', 0.6, 0.6, 1.1);
    const products = new Map([TABLE, desk, seat, CHAIR('c1')].map((p) => [p.productId, p]));
    const groups = detectGroups(
      entities([
        ['table', 'FLOOR'],
        ['desk', 'FLOOR'],
        ['seat', 'FLOOR'],
        ['c1', 'FLOOR'],
      ]),
      products,
      [],
    );
    expect(groups.find((g) => g.anchor === 'desk')!.members.map((m) => m.id)).toEqual(['seat']);
    expect(groups.find((g) => g.anchor === 'table')!.members.map((m) => m.id)).toEqual(['c1']);
  });
});

describe('E9c.2: group defaults are effective relations only', () => {
  const room = roomOf(6, 5);
  const products = [
    SOFA,
    COFFEE,
    RUG,
    ARM,
    BED,
    STAND('s1'),
    STAND('s2'),
    TABLE,
    CHAIR('c1'),
    PENDANT,
  ];

  it('fill absent fields only, add no dependency and never fail the relation checks', () => {
    const relations = [
      { item: 'sofa', against: { wallIndex: 0 } },
      { item: 'coffee', facing: 'sofa' },
      // Model fields stay: the rug keeps its own `under`, the nightstand its side.
      { item: 'rug', under: ['coffee'] },
      { item: 's1', beside: { itemId: 'bed', side: 'right', gapM: 0.1 } },
      ...bare('arm', 'bed', 's2', 'table', 'c1', 'pendant'),
    ];
    const input = inputOf(room, products, relations);
    const parsed = LayoutRelationsSchema.parse(input.relations);
    const before = JSON.stringify(parsed);
    const effective = effectiveRelations(input, parsed);
    expect(JSON.stringify(parsed)).toBe(before);
    expect(layoutRelationErrors(input, parsed)).toEqual([]);
    expect(effective.get('rug')!.under).toEqual(['coffee']);
    expect(effective.get('s1')!.beside).toEqual({ itemId: 'bed', side: 'right', gapM: 0.1 });
    // The second nightstand takes the free side.
    expect(effective.get('s2')!.beside).toMatchObject({ itemId: 'bed', side: 'left' });
    expect(effective.get('arm')!.pair).toMatchObject({ rule: 'ring', target: 'coffee' });
    // D3: the chair's centre depth / 2 - 0.08 outside the table edge (partially tucked), with the pulled-out alternative.
    expect(effective.get('c1')!.pair).toMatchObject({
      rule: 'seat',
      target: 'table',
      offsetM: expect.closeTo(0.17, 9),
      tuck: { pulledOffsetM: expect.closeTo(0.31, 9) },
    });
    expect(effective.get('c1')!.facing).toBe('table');
    expect(effective.get('pendant')!.above).toBe('table');
    // Dependencies come from the model relations only: no default can close a cycle or cause DEPENDENCY_*.
    const result = solveTwice(input);
    expect(result.unplaced.filter((u) => u.reason.startsWith('DEPENDENCY'))).toEqual([]);
  });

  it('a default beside never becomes a dependency: a bare nightstand of a failed bed is still placed', () => {
    const input = inputOf(roomOf(4, 4), [BED, STAND('s1')], bare('bed', 's1'));
    const parsed = LayoutRelationsSchema.parse(input.relations);
    expect(effectiveRelations(input, parsed).get('s1')!.beside).toMatchObject({ itemId: 'bed' });
    expect(parsed.items.flatMap((r) => dependenciesOf(r))).toEqual([]);
    const noBed: LayoutInput = {
      ...input,
      products: new Map([...input.products].filter(([id]) => id !== 'bed')),
    };
    const result = solveTwice(noBed);
    expect(result.unplaced.map((u) => [u.itemId, u.reason])).toEqual([['bed', 'UNKNOWN_PRODUCT']]);
    expect(at(result, 's1')).toBeDefined();
  });

  it('an armchair anchor facing its coffee table: mutual order edges resolve deterministically, both placed', () => {
    const input = inputOf(
      roomOf(4, 4),
      [ARM, COFFEE],
      [{ item: 'arm', facing: 'coffee' }, ...bare('coffee')],
    );
    const effective = effectiveRelations(input, LayoutRelationsSchema.parse(input.relations));
    // The coffee table's group default waits for the armchair anchor; the armchair's E9b ring rule waited for the table.
    expect(effective.get('coffee')!.pair).toMatchObject({ rule: 'front', target: 'arm' });
    expect(
      [effective.get('arm')!.after, effective.get('coffee')!.after].filter(Boolean),
    ).toHaveLength(1);
    const result = solveTwice(input);
    expect(result.status).toBe('COMPLETE');
    const shuffled: LayoutInput = {
      ...input,
      requests: [...input.requests].reverse(),
      relations: { items: [...(input.relations as { items: unknown[] }).items].reverse() },
    };
    expect(canonical(solveLayout(shuffled))).toBe(canonical(result));
  });

  it('a pre-failed member never fails its anchor and a failed anchor releases its members', () => {
    const input = inputOf(room, [SOFA, COFFEE, RUG], bare('sofa', 'coffee', 'rug'));
    const missing: LayoutInput = {
      ...input,
      products: new Map([...input.products].filter(([id]) => id !== 'coffee')),
    };
    const result = solveTwice(missing);
    expect(result.unplaced).toEqual([
      { itemId: 'coffee', reason: 'UNKNOWN_PRODUCT', issueCodes: [] },
    ]);
    expect(at(result, 'sofa')).toBeDefined();
    expect(at(result, 'rug')).toBeDefined();
    const noSofa: LayoutInput = {
      ...input,
      products: new Map([...input.products].filter(([id]) => id !== 'sofa')),
    };
    const released = solveTwice(noSofa);
    expect(released.unplaced.map((u) => [u.itemId, u.reason])).toEqual([
      ['sofa', 'UNKNOWN_PRODUCT'],
    ]);
  });

  it('reseatBesideChains (owner decision 5, on since 2026-10-31) re-seats a beside chain; off keeps the chain', () => {
    const input = inputOf(
      room,
      [TABLE, CHAIR('c1'), CHAIR('c2')],
      [
        { item: 'table', against: { wallIndex: 0 } },
        { item: 'c1', beside: { itemId: 'table', side: 'left', gapM: 0.1 } },
        { item: 'c2', beside: { itemId: 'c1', side: 'left', gapM: 0.1 } },
      ],
    );
    const parsed = LayoutRelationsSchema.parse(input.relations);
    expect(GROUP_OPTIONS.reseatBesideChains).toBe(true);
    const off = effectiveRelations(input, parsed, { ...GROUP_OPTIONS, reseatBesideChains: false });
    expect(off.get('c2')!.beside).toMatchObject({ itemId: 'c1' });
    expect(off.get('c2')!.pair).toBeUndefined();
    const on = effectiveRelations(input, parsed);
    expect(on.get('c2')!.beside).toBeUndefined();
    expect(on.get('c2')!.pair).toMatchObject({ rule: 'seat', target: 'table' });
  });

  it('reseatBesideChains is narrow: bar stools and chains that do not reach the table stay in their row', () => {
    const counter = product('counter', 'konsol-dresuar', 1.6, 0.45, 0.9);
    const stool = (id: string) => product(id, 'tabure', 0.4, 0.4, 0.75);
    const input = inputOf(
      room,
      [TABLE, counter, CHAIR('c1'), CHAIR('c2'), CHAIR('c3'), stool('t1'), stool('t2')],
      [
        { item: 'table', against: { wallIndex: 0 } },
        { item: 'counter', against: { wallIndex: 2 } },
        // c1 -> c2 -> table reaches the table; c3 hangs off the counter (a row the model meant).
        { item: 'c1', beside: { itemId: 'c2', side: 'left', gapM: 0.1 } },
        { item: 'c2', beside: { itemId: 'table', side: 'left', gapM: 0.1 } },
        { item: 'c3', beside: { itemId: 'counter', side: 'left', gapM: 0.1 } },
        // Stools chained to the table stay a row.
        { item: 't1', beside: { itemId: 'table', side: 'right', gapM: 0.1 } },
        { item: 't2', beside: { itemId: 't1', side: 'right', gapM: 0.1 } },
      ],
    );
    const on = effectiveRelations(input, LayoutRelationsSchema.parse(input.relations), {
      ...GROUP_OPTIONS,
      reseatBesideChains: true,
    });
    expect(on.get('c1')!.pair).toMatchObject({ rule: 'seat', target: 'table' });
    expect(on.get('c2')!.pair).toMatchObject({ rule: 'seat', target: 'table' });
    expect(on.get('c3')!.beside).toMatchObject({ itemId: 'counter' });
    expect(on.get('t1')!.beside).toMatchObject({ itemId: 'table' });
    expect(on.get('t2')!.beside).toMatchObject({ itemId: 't1' });
  });

  it.each([
    ['centeredOn', { centeredOn: { type: 'zone', zoneId: 'B' } }],
    ['zone only', { zone: 'B' }],
  ] as const)(
    'review finding 1 (%s): a member whose zone is not its anchor zone stays in its zone',
    (_label, coffee) => {
      const zones = [
        {
          id: 'A',
          polygon: [
            [0, 0],
            [2.5, 0],
            [2.5, 4],
            [0, 4],
          ] as Vec2[],
        },
        {
          id: 'B',
          polygon: [
            [2.5, 0],
            [6, 0],
            [6, 4],
            [2.5, 4],
          ] as Vec2[],
        },
      ];
      const input = inputOf(
        roomOf(6, 4),
        [SOFA, COFFEE],
        [
          { item: 'sofa', against: { wallIndex: 3 }, zone: 'A' },
          { item: 'coffee', ...coffee },
        ],
        { zones },
      );
      const effective = effectiveRelations(input, LayoutRelationsSchema.parse(input.relations));
      expect(effective.get('coffee')!.groupDefault).toBeUndefined();
      const result = solveTwice(input);
      expect(at(result, 'coffee').position.x).toBeGreaterThan(2.5);
    },
  );

  it('review finding 1: a group member with a zone and an anchor without one is searched until it is in its zone', () => {
    const zones = [
      {
        id: 'B',
        polygon: [
          [3.5, 0],
          [6, 0],
          [6, 4],
          [3.5, 4],
        ] as Vec2[],
      },
    ];
    const input = inputOf(
      roomOf(6, 4),
      [SOFA, COFFEE],
      [
        { item: 'sofa', against: { wallIndex: 3 } },
        { item: 'coffee', zone: 'B' },
      ],
      { zones },
    );
    expect(
      effectiveRelations(input, LayoutRelationsSchema.parse(input.relations)).get('coffee')!
        .groupDefault,
    ).toBe(true);
    const result = solveTwice(input);
    expect(at(result, 'coffee').position.x).toBeGreaterThan(3.5);
  });

  it('zoneCentreYields: a coffee table centred on a zone keeps the zone but sits in front of the sofa', () => {
    const zone = {
      id: 'living',
      polygon: [
        [0, 0],
        [6, 0],
        [6, 3.5],
        [0, 3.5],
      ] as Vec2[],
    };
    const input = inputOf(
      room,
      [SOFA, COFFEE],
      [
        { item: 'sofa', against: { wallIndex: 0 }, zone: 'living' },
        { item: 'coffee', centeredOn: { type: 'zone', zoneId: 'living' } },
      ],
      { zones: [zone] },
    );
    const effective = effectiveRelations(input, LayoutRelationsSchema.parse(input.relations));
    expect(effective.get('coffee')).toMatchObject({
      zone: 'living',
      relaxedZone: true,
      groupDefault: true,
    });
    expect(effective.get('coffee')!.centeredOn).toBeUndefined();
    const result = solveTwice(input);
    const d = gap(input, result, 'sofa', 'coffee');
    expect(d).toBeGreaterThanOrEqual(0.3);
    expect(d).toBeLessThanOrEqual(0.6);
    const off = effectiveRelations(input, LayoutRelationsSchema.parse(input.relations), {
      ...GROUP_OPTIONS,
      zoneCentreYields: false,
    });
    expect(off.get('coffee')!.centeredOn).toEqual({ type: 'zone', zoneId: 'living' });
  });
});

describe('E9c: armchairBesideYields', () => {
  const room = roomOf(6, 4);
  const model = [
    { item: 'sofa', against: { wallIndex: 0 } },
    { item: 'coffee' },
    { item: 'arm', beside: { itemId: 'sofa', side: 'right' as const, gapM: 0.1 } },
  ];

  it('an armchair the model put beside the sofa sits around the coffee table, facing it', () => {
    const input = inputOf(room, [SOFA, COFFEE, ARM], model);
    const effective = effectiveRelations(input, LayoutRelationsSchema.parse(input.relations));
    expect(effective.get('arm')).toMatchObject({ groupDefault: true, facing: 'coffee' });
    expect(effective.get('arm')!.beside).toBeUndefined();
    const result = solveTwice(input);
    expect(gap(input, result, 'arm', 'coffee')).toBeLessThanOrEqual(0.6);
    expect(layoutQuality(input, result).groupCohesion).toBe(1);
  });

  it('off, the literal beside stays', () => {
    const input = inputOf(room, [SOFA, COFFEE, ARM], model);
    const off = effectiveRelations(input, LayoutRelationsSchema.parse(input.relations), {
      ...GROUP_OPTIONS,
      armchairBesideYields: false,
    });
    expect(off.get('arm')!.beside).toMatchObject({ itemId: 'sofa', side: 'right' });
  });

  it('an armchair beside something other than the sofa keeps its beside', () => {
    const input = inputOf(
      room,
      [SOFA, COFFEE, ARM, STAND('stand')],
      [
        ...model.slice(0, 2),
        { item: 'stand', against: { wallIndex: 0 } },
        { item: 'arm', beside: { itemId: 'stand', side: 'right' as const, gapM: 0.1 } },
      ],
    );
    const effective = effectiveRelations(input, LayoutRelationsSchema.parse(input.relations));
    expect(effective.get('arm')!.beside).toMatchObject({ itemId: 'stand' });
  });

  it('an armchair centred on a zone keeps its zone when the group supplies its position', () => {
    const zone = { id: 'living', polygon: room.floorPolygon };
    const input = inputOf(room, [SOFA, COFFEE, ARM], [
      ...model.slice(0, 2),
      { item: 'arm', centeredOn: { type: 'zone', zoneId: zone.id } },
    ], { zones: [zone] });
    const parsed = LayoutRelationsSchema.parse(input.relations);
    const arm = effectiveRelations(input, parsed).get('arm')!;
    expect(arm).toMatchObject({ zone: zone.id, relaxedZone: true, pair: { rule: 'ring', target: 'coffee' } });
    expect(arm.centeredOn).toBeUndefined();
    const off = effectiveRelations(input, parsed, { ...GROUP_OPTIONS, seatZoneYields: false }).get('arm');
    expect(arm).toEqual(off);
    expect(solveLayout(input).unplaced).toEqual([]);
  });
});

describe('dining chair slots', () => {
  const room = roomOf(4.5, 3.8);
  const ids = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'];
  const zones = [
    { id: 'z-left', polygon: [[0, 0], [2.25, 0], [2.25, 3.8], [0, 3.8]] },
    { id: 'z-right', polygon: [[2.25, 0], [4.5, 0], [4.5, 3.8], [2.25, 3.8]] },
    { id: 'z-top', polygon: [[0, 0], [4.5, 0], [4.5, 1.9], [0, 1.9]] },
    { id: 'z-bottom', polygon: [[0, 1.9], [4.5, 1.9], [4.5, 3.8], [0, 3.8]] },
  ];
  const model = [
    { item: 'a1', beside: { itemId: 'e12', side: 'left', gapM: 0.1 }, zone: 'z-left' },
    { item: 'a2', beside: { itemId: 'e12', side: 'right', gapM: 0.1 }, zone: 'z-right' },
    { item: 'a3', facing: 'e12', zone: 'z-top' },
    { item: 'a4', facing: 'e12', zone: 'z-bottom' },
  ];
  function fixedTable(count: number, relations = bare(...ids.slice(0, count)), z = 2.1): LayoutInput {
    const chairs = ids.slice(0, count);
    const input = inputOf(room, [product('e12', 'yemek-masasi', 1.3, 0.9, 0.75), ...chairs.map(CHAIR)], relations, { zones });
    input.requests = input.requests.filter(({ itemId }) => itemId !== 'e12');
    input.scene.items = [{
      id: 'e12', productId: 'e12', variantId: null, assetVersion: 1, anchor: 'FLOOR',
      origin: 'MANUAL', position: { x: 1.35, y: 0, z }, rotationY: 0,
    }];
    input.allowMoveManual = false;
    return input;
  }

  // D3 (owner decision 2026-12-01): a row of 0.45 x 0.5 chairs at the 1.3 m table tucks 8 cm (centre 0.25 - 0.08 = 0.17 m outside the
  // edge) when every chair's width stays 0.05 m inside the side's ends (|x| + 0.225 <= 0.6), else the whole row stands pulled out
  // (front 6 cm out: centre 0.31 m outside the edge).
  const rowOut = (offsets: readonly number[]) => (offsets.every((x) => Math.abs(x) + 0.225 <= 0.6 + 1e-9) ? 0.17 : 0.31);
  function expectRows(chairs: PlacedItem[], table: PlacedItem, front: number[], back = front) {
    expect(chairs).toHaveLength(front.length + back.length);
    for (const side of [1, -1]) {
      const row = chairs
        .filter(({ position }) => Math.sign(position.z - table.position.z) === side)
        .sort((a, b) => a.position.x - b.position.x);
      const offsets = side > 0 ? front : back;
      expect(row).toHaveLength(offsets.length);
      row.forEach(({ position, rotationY }, i) => {
        expect(position.x - table.position.x).toBeCloseTo(offsets[i]!, 6);
        expect(Math.abs(position.z - table.position.z) - 0.45).toBeCloseTo(rowOut(offsets), 6);
        expect(Math.cos(rotationY)).toBeCloseTo(-side, 6);
      });
    }
  }

  it('D3 residual band: a tucked offset is on target only where the chair may tuck; the pulled-out offset along the whole side', () => {
    const input = fixedTable(1);
    const table = product('e12', 'yemek-masasi', 1.3, 0.9, 0.75);
    const pair = diningSeatPair(CHAIR('a1'), table, 'e12');
    expect(pair.tuck).toBeDefined();
    const geometry = pairGeometry(input, input.scene, pair, CHAIR('a1'))!;
    expect(geometry.segments).toHaveLength(12);
    // Front side (long, half 0.65): default (tucked) segment 0, pulled out 4, deepest tuck 8.
    const mid = ([a, b]: [Vec2, Vec2]): Vec2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const [pa, pb] = geometry.segments[4]!;
    const len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
    expect(len).toBeCloseTo(1.3, 9);
    const dir: Vec2 = [(pb[0] - pa[0]) / len, (pb[1] - pa[1]) / len];
    const along = (o: Vec2, x: number): Vec2 => [o[0] + dir[0] * x, o[1] + dir[1] * x];
    const tuckedMid = mid(geometry.segments[0]!), pulledMid = mid(geometry.segments[4]!), deepMid = mid(geometry.segments[8]!);
    // Tucked and deepest-tuck segments span |x| <= 0.65 - 0.225 - 0.05 = 0.375.
    for (const k of [0, 8]) {
      const [a, b] = geometry.segments[k]!;
      expect(Math.hypot(b[0] - a[0], b[1] - a[1])).toBeCloseTo(0.75, 6);
    }
    expect(pairDistance(along(tuckedMid, 0.375), geometry)).toBeCloseTo(0, 6);
    expect(pairDistance(along(deepMid, -0.3), geometry)).toBeCloseTo(0, 6);
    expect(pairDistance(along(pulledMid, 0.6), geometry)).toBeCloseTo(0, 6);
    // A pulled-out end slot (x = 0.6) is off target at the tucked offset: 0.14 m from the pulled-out segment.
    expect(pairDistance(along(tuckedMid, 0.6), geometry)).toBeCloseTo(0.14, 6);
    expect(pairDistance(along(deepMid, 0.6), geometry)).toBeGreaterThan(0.1);
  });

  it('Phase 3 decision 4: every tucked solver slot keeps its pulled-out alternative, appended after the tucked and deep slots', () => {
    const input = fixedTable(4);
    const table = product('e12', 'yemek-masasi', 1.3, 0.9, 0.75);
    const pair = { ...diningSeatPair(CHAIR('a1'), table, 'e12'), diningSeats: { count: 4, pitchM: 0.6 } };
    const geometry = pairGeometry(input, input.scene, pair, CHAIR('a1'))!;
    const t = input.scene.items[0]!.position;
    // Centre distance outside the nearest table edge (table 1.3 x 0.9 at (1.35, z), turn 0).
    const outside = (p: Vec2) => Math.max(Math.abs(p[1] - t.z) - 0.45, Math.abs(p[0] - t.x) - 0.65);
    const kinds = geometry.points.map((p) => (Math.abs(outside(p) - 0.31) < 1e-6 ? 'pulled' : outside(p) < 0.31 - 1e-6 ? 'tucked' : 'other'));
    expect(kinds[0]).toBe('tucked');
    const firstPulledOnly = kinds.findIndex((k, i) => k === 'pulled' && kinds.slice(i).every((x) => x === 'pulled'));
    expect(firstPulledOnly).toBeGreaterThan(0);
    // Every tucked slot (default and deep) has the same slot pulled out among the appended alternatives.
    const tail = geometry.points.slice(firstPulledOnly);
    for (const p of geometry.points.filter((_, i) => kinds[i] === 'tucked')) {
      const sideZ = Math.abs(p[1] - t.z) > Math.abs(p[0] - t.x) - 0.2;
      const twin = tail.find((q) => sideZ ? Math.abs(q[0] - p[0]) < 1e-6 && Math.sign(q[1] - t.z) === Math.sign(p[1] - t.z)
        : Math.abs(q[1] - p[1]) < 1e-6 && Math.sign(q[0] - t.x) === Math.sign(p[0] - t.x));
      expect(twin, JSON.stringify(p)).toBeDefined();
    }
    // The default (tucked) result is unchanged: the solver still seats a tucked neat row.
    const result = solveLayout(input);
    expect(result.unplaced).toEqual([]);
    expectRows(result.placed, input.scene.items[0]!, [-0.3, 0.3]);
  });

  it('Phase 3 decision 4: when every tucked slot is blocked, the solver seats the chairs pulled out (before: NO_FIT, ITEM_OVERLAP)', () => {
    // Thin fixed strips 0.5-4.5 cm outside every table edge block every tucked chair (front 8 cm under the top) but not a pulled-out
    // one (front 6 cm out); 0.3 m blocks stand on the pulled-out end slots of the long sides (x = +-0.6, where D3 already pulled out).
    const tx = 1.35, tz = 2.1;
    const input = fixedTable(2, [{ item: 'a1', facing: 'e12' }, { item: 'a2', facing: 'e12' }], tz);
    const fixed = (id: string, w: number, d: number, x: number, z: number, rotationY = 0): PlacedItem => ({
      id, productId: id, variantId: null, assetVersion: 1, anchor: 'FLOOR', origin: 'MANUAL', position: { x, y: 0, z }, rotationY });
    const extra: [ProductDims, PlacedItem][] = [
      [product('sN', 'bitki', 1.3, 0.04, 0.3), fixed('sN', 1.3, 0.04, tx, tz - 0.475)], [product('sS', 'bitki', 1.3, 0.04, 0.3), fixed('sS', 1.3, 0.04, tx, tz + 0.475)],
      [product('sW', 'bitki', 0.9, 0.04, 0.3), fixed('sW', 0.9, 0.04, tx - 0.675, tz, Math.PI / 2)], [product('sE', 'bitki', 0.9, 0.04, 0.3), fixed('sE', 0.9, 0.04, tx + 0.675, tz, Math.PI / 2)],
      ...[[1, 1], [-1, 1], [1, -1], [-1, -1]].map(([sx, sz], i): [ProductDims, PlacedItem] => [product(`b${i}`, 'bitki', 0.3, 0.3, 0.5), fixed(`b${i}`, 0.3, 0.3, tx + sx! * 0.6, tz + sz! * 0.76)]),
    ];
    for (const [p, it] of extra) { (input.products as Map<string, ProductDims>).set(p.productId, p); input.scene.items.push(it); }
    const result = solveLayout(input);
    expect(result.unplaced).toEqual([]);
    expect(result.placed.map((c) => c.id).sort()).toEqual(['a1', 'a2']);
    for (const c of result.placed) {
      // Centre 0.31 m outside the long edge (front 6 cm out = dining.chairFrontOffsetM.pulledOutTarget), on the centre slot.
      expect(Math.abs(c.position.z - tz) - 0.45).toBeCloseTo(0.31, 6);
      expect(c.position.x).toBeCloseTo(tx, 6);
    }
  });

  it('seats the captured beside and facing relations symmetrically even when their zones miss the slots', () => {
    const input = fixedTable(4, model);
    const parsed = LayoutRelationsSchema.parse(input.relations);
    const effective = effectiveRelations(input, parsed);
    for (const { item } of model) {
      expect(effective.get(item)).toMatchObject({ relaxedZone: true, facing: 'e12' });
      expect(effective.get(item)!.zone).toBeUndefined();
      expect(effective.get(item)!.beside).toBeUndefined();
    }
    const off = effectiveRelations(input, parsed, { ...GROUP_OPTIONS, seatZoneYields: false });
    expect(off.get('a2')!.zone).toBe('z-right');
    const result = solveLayout(input);
    expect(result.unplaced).toEqual([]);
    expect(result.scene.items.find(({ id }) => id === 'e12')).toEqual(input.scene.items[0]);
    expectRows(result.placed, input.scene.items[0]!, [-0.3, 0.3]);
  });

  it.each([
    [4, [-0.3, 0.3], [-0.3, 0.3]],
    [5, [-0.6, 0, 0.6], [-0.3, 0.3]],
    [6, [-0.6, 0, 0.6], [-0.6, 0, 0.6]],
  ] as const)('centres the two rows for %i bare chairs', (count, front, back) => {
    const input = fixedTable(count);
    const result = solveLayout(input);
    expect(result.unplaced).toEqual([]);
    expectRows(result.placed, input.scene.items[0]!, [...front], [...back]);
  });

  it('drops a zone centre and a beside link to another chair in the same table group', () => {
    const input = fixedTable(4, [
      { item: 'a1', centeredOn: { type: 'zone', zoneId: 'z-right' } },
      { item: 'a2', beside: { itemId: 'a1', side: 'right', gapM: 0.1 } },
      ...bare('a3', 'a4'),
    ]);
    const effective = effectiveRelations(input, LayoutRelationsSchema.parse(input.relations));
    expect(effective.get('a1')!.relaxedZone).toBe(true);
    expect(effective.get('a1')!.centeredOn).toBeUndefined();
    expect(effective.get('a2')!.beside).toBeUndefined();
    const result = solveLayout(input);
    expect(result.unplaced).toEqual([]);
    expectRows(result.placed, input.scene.items[0]!, [-0.3, 0.3]);
  });

  it('skips the long side 0.30 m from the wall and fills the reachable side and ends', () => {
    const input = fixedTable(4, bare(...ids.slice(0, 4)), 0.75);
    const table = input.scene.items[0]!;
    const result = solveLayout(input);
    expect(result.unplaced).toEqual([]);
    expect(result.validation.issues).toEqual([]);
    const row = result.placed.filter(({ position }) => position.z > table.position.z);
    expectRows(row, table, [-0.3, 0.3], []);
    const ends = result.placed.filter(({ position }) => Math.abs(position.z - table.position.z) < 1e-6)
      .sort((a, b) => a.position.x - b.position.x);
    expect(ends).toHaveLength(2);
    ends.forEach(({ position, rotationY }, i) => {
      expect(Math.abs(position.x - table.position.x) - 0.65).toBeCloseTo(0.17, 6);
      expect(Math.sin(rotationY)).toBeCloseTo(i === 0 ? 1 : -1, 6);
    });
  });

  it('does not fall back to a stray beside pose when an essential chair has no slot', () => {
    const input = fixedTable(6, ids.map((item) => ({
      item, beside: { itemId: 'e12', side: 'right', gapM: 0.7 },
    })), 0.75);
    input.requests = input.requests.map((r) => ({ ...r, essential: true }));
    const result = solveLayout(input);
    expect(result.unplaced).toHaveLength(1);
    expect(result.placed).toHaveLength(5);
    expect(result.search.reseatFallback).toBeUndefined();
    expect(result.validation.ok).toBe(true);
  });
});

describe('E9c.3: envelope path', () => {
  it('places sofa, coffee table and rug as a group (bare items), whatever the input order', () => {
    const room = roomOf(5, 4, [doorOn(0, 0.3)]);
    const input = inputOf(
      room,
      [SOFA, COFFEE, RUG, ARM],
      [{ item: 'sofa', against: { wallIndex: 2 } }, ...bare('coffee', 'rug', 'arm')],
    );
    const result = solveTwice(input);
    expect(result.status).toBe('COMPLETE');
    const d = gap(input, result, 'sofa', 'coffee');
    expect(d).toBeGreaterThanOrEqual(0.3);
    expect(d).toBeLessThanOrEqual(0.6);
    const rug = shape(input, at(result, 'rug'));
    const coffee = shape(input, at(result, 'coffee'));
    expect(convexIntersectionArea(coffee, rug) / (COFFEE.width * COFFEE.depth)).toBeGreaterThan(
      0.8,
    );
    expect(gap(input, result, 'arm', 'coffee')).toBeLessThanOrEqual(0.6);
    const quality = layoutQuality(input, result);
    expect(quality.groupCohesion).toBe(1);
    expect(quality.floating).toBe(0);
    const shuffled: LayoutInput = {
      ...input,
      requests: [...input.requests].reverse(),
      relations: { items: [...(input.relations as { items: unknown[] }).items].reverse() },
    };
    expect(canonical(solveLayout(shuffled))).toBe(canonical(result));
  });

  it('bare nightstands stand beside the bed head, left and right, and a bare rug under its lower part', () => {
    const room = roomOf(4.5, 4, [doorOn(0, 3.2)]);
    const input = inputOf(
      room,
      [BED, STAND('s1'), STAND('s2'), RUG],
      [{ item: 'bed', against: { wallIndex: 2 } }, ...bare('s1', 's2', 'rug')],
    );
    const result = solveTwice(input);
    expect(result.status).toBe('COMPLETE');
    const quality = layoutQuality(input, result);
    expect(quality.groupCohesion).toBe(1);
    const bed = at(result, 'bed');
    for (const id of ['s1', 's2']) {
      expect(gap(input, result, 'bed', id)).toBeLessThanOrEqual(0.15);
      // Back to the same wall as the bed head.
      expect(at(result, id).position.z).toBeCloseTo(4 - 0.2, 2);
    }
    expect(at(result, 's1').position.x).not.toBeCloseTo(at(result, 's2').position.x, 1);
    // Rug centre a third of the bed's half length towards the foot (the bed faces -z).
    expect(at(result, 'rug').position.z).toBeLessThan(bed.position.z);
  });

  it('six bare chairs on a 1.8 m table fill both long sides, facing the table', () => {
    const room = roomOf(5, 4.5);
    const chairs = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'];
    const input = inputOf(
      room,
      [TABLE, ...chairs.map(CHAIR), PENDANT],
      [...bare('table', 'pendant'), ...bare(...chairs)],
    );
    const result = solveTwice(input);
    expect(result.status).toBe('COMPLETE');
    const table = at(result, 'table');
    const sides = chairs.map((id) => Math.sign(at(result, id).position.z - table.position.z));
    expect(sides.filter((s) => s > 0)).toHaveLength(3);
    expect(sides.filter((s) => s < 0)).toHaveLength(3);
    for (const side of [1, -1]) {
      const offsets = chairs.map((id) => at(result, id).position)
        .filter(({ z }) => Math.sign(z - table.position.z) === side)
        .map(({ x }) => x - table.position.x)
        .sort((a, b) => a - b);
      expect(offsets[0]).toBeCloseTo(-0.6, 6);
      expect(offsets[1]).toBeCloseTo(0, 6);
      expect(offsets[2]).toBeCloseTo(0.6, 6);
    }
    const quality = layoutQuality(input, result);
    expect(quality.groupCohesion).toBe(1);
    expect(at(result, 'pendant').position.x).toBeCloseTo(table.position.x, 6);
  });
});

describe('E9c.4: transaction fallback', () => {
  it('runs when the envelope admits no anchor pose, keeps the anchor and places what fits, within its budget', () => {
    // 2.2 x 2.2 m: the sofa (0.9 deep) plus 0.45 m and a 0.9 m deep coffee table needs 2.25 m in every orientation.
    const room = roomOf(2.2, 2.2);
    const big = product('coffee', 'sehpa', 1.2, 0.9, 0.45);
    const input = inputOf(
      room,
      [SOFA, big],
      [{ item: 'sofa', against: { wallIndex: 2 } }, ...bare('coffee')],
    );
    const result = solveTwice(input);
    expect(result.search.transactions).toBe(1);
    expect(result.search.transactionCost).toBeGreaterThan(0);
    expect(result.search.transactionCost!).toBeLessThanOrEqual(0.25 * 3_000_000);
    expect(at(result, 'sofa')).toBeDefined();
    expect(result.validation.ok).toBe(true);
    expect(result.unreachableOpeningIds).toEqual([]);
  });

  it('releases a soft member that fits in no pose of the anchor: it fails alone, never the anchor', () => {
    const room = roomOf(2.2, 2.2);
    const huge = product('coffee', 'sehpa', 2.1, 1.6, 0.45);
    const input = inputOf(
      room,
      [SOFA, huge],
      [{ item: 'sofa', against: { wallIndex: 2 } }, ...bare('coffee')],
    );
    const result = solveTwice(input);
    // One transaction per solve; E9d solves a PARTIAL input once more without its keys and sums both (review finding 4), and
    // the no-loss retry solves it a third time with the coffee table first (it still fits nowhere: the first result is kept).
    expect(result.search.preferenceResolve).toBeDefined();
    expect(result.search.noLossRetry).toEqual({ kept: 'first', promoted: 1 });
    expect(result.search.transactions).toBe(3);
    expect(at(result, 'sofa')).toBeDefined();
    expect(result.unplaced.map((u) => u.itemId)).toEqual(['coffee']);
    expect(result.unplaced[0]!.reason).not.toMatch(/^DEPENDENCY/);
  });

  it('never runs when the envelope fits', () => {
    const room = roomOf(5, 4);
    const input = inputOf(
      room,
      [SOFA, COFFEE],
      [{ item: 'sofa', against: { wallIndex: 2 } }, ...bare('coffee')],
    );
    expect(solveTwice(input).search.transactions).toBeUndefined();
  });

  it('a bound surface guest stays indivisible inside a group anchor', () => {
    const room = roomOf(4, 4);
    const desk = product('desk', 'calisma-masasi', 1.2, 0.6, 0.75);
    const lamp = product('lamp', 'masa-lambasi', 0.2, 0.2, 0.4, 'SURFACE');
    const seat = product('seat', 'calisma-koltugu', 0.6, 0.6, 1.1);
    const input = inputOf(
      room,
      [{ ...desk, carriesItems: true }, lamp, seat],
      [
        { item: 'desk', against: { wallIndex: 1 } },
        { item: 'lamp', onSurface: 'desk' },
        ...bare('seat'),
      ],
    );
    const result = solveTwice(input);
    expect(result.status).toBe('COMPLETE');
    expect(at(result, 'lamp').parentItemId).toBe('desk');
    const quality = layoutQuality(input, result);
    expect(quality.groupCohesion).toBe(1);
  });

  it('a crowded salon keeps budget for the items after the groups', () => {
    const room = roomOf(4.2, 3.4, [doorOn(0, 0.2)]);
    const extra = [1, 2, 3].map((k) => product(`shelf${k}`, 'kitaplik', 0.8, 0.35, 1.8));
    const input = inputOf(
      room,
      [SOFA, COFFEE, RUG, ARM, ...extra],
      [
        { item: 'sofa', against: { wallIndex: 2 } },
        ...bare('coffee', 'rug', 'arm', 'shelf1', 'shelf2', 'shelf3'),
      ],
    );
    const result = solveTwice(input);
    expect(result.unplaced.filter((u) => u.reason === 'SEARCH_LIMIT')).toEqual([]);
    expect(result.search.cost).toBeLessThan(3_000_000 * 0.5);
  });
});

describe('E9c groupCohesion metric', () => {
  it('convexIntersectionArea of overlapping, nested and disjoint squares', () => {
    const square = (x: number, z: number, s: number): Vec2[] => [
      [x, z],
      [x + s, z],
      [x + s, z + s],
      [x, z + s],
    ];
    expect(convexIntersectionArea(square(0, 0, 2), square(1, 1, 2))).toBeCloseTo(1, 9);
    expect(convexIntersectionArea(square(0, 0, 1), square(-1, -1, 4))).toBeCloseTo(1, 9);
    expect(convexIntersectionArea(square(0, 0, 1), square(3, 3, 1))).toBe(0);
    expect(convexIntersectionArea([...square(0, 0, 2)].reverse(), square(1, 1, 2))).toBeCloseTo(
      1,
      9,
    );
  });

  it('judges each predicate of a hand-built seating group', () => {
    const room = roomOf(5, 5);
    const products = new Map([SOFA, COFFEE, RUG].map((p) => [p.productId, p]));
    const item = (id: string, x: number, z: number, rotationY = 0): PlacedItem => ({
      id,
      productId: id,
      variantId: null,
      assetVersion: 1,
      anchor: 'FLOOR',
      origin: 'AI',
      position: { x, y: 0, z },
      rotationY,
    });
    // Sofa against the south wall facing +z; coffee table 0.45 m in front; rug under both.
    const good = {
      ...emptyScene('e9c'),
      items: [
        item('sofa', 2.5, 0.45),
        item('coffee', 2.5, 0.9 + 0.45 + 0.3),
        item('rug', 2.5, 1.3),
      ],
    };
    expect(groupCohesion({ room, products }, good, [])).toEqual({
      groups: 1,
      predicates: 2,
      satisfied: 2,
      meanShare: 1,
    });
    const apart = {
      ...emptyScene('e9c'),
      items: [item('sofa', 2.5, 0.45), item('coffee', 2.5, 3.5), item('rug', 1.2, 4.0)],
    };
    expect(groupCohesion({ room, products }, apart, [])).toEqual({
      groups: 1,
      predicates: 2,
      satisfied: 0,
      meanShare: 0,
    });
  });
});

describe('E9c on anonymised corpus inputs (spec 7 fixtures)', () => {
  const load = (key: string): LayoutInput => {
    const raw = JSON.parse(readFileSync(join(__dirname, '__fixtures__', `e9-${key}.json`), 'utf8'));
    return { ...raw, products: new Map(raw.products), fixtures: new Map(raw.fixtures) };
  };
  it.each([
    // key, satisfied group predicates at least (E9b: c16 1, c35 3, c19 2, c01 1, c15 0), placed at least
    ['c16', 1, 7],
    ['c35', 3, 10],
    ['c19', 2, 8],
    ['c01', 3, 15],
    ['c15', 3, 9],
  ] as const)(
    '%s keeps or improves its group cohesion, deterministically and order-independently',
    (key, satisfied, placed) => {
      const input = load(key);
      const result = solveTwice(input);
      expect(result.validation.ok).toBe(true);
      expect(result.unreachableOpeningIds).toEqual([]);
      expect(result.placed.length).toBeGreaterThanOrEqual(placed);
      expect(layoutQuality(input, result).groupSatisfied).toBeGreaterThanOrEqual(satisfied);
      const shuffled: LayoutInput = {
        ...input,
        requests: [...input.requests].reverse(),
        relations: {
          ...(input.relations as object),
          items: [...(input.relations as { items: unknown[] }).items].reverse(),
        },
      };
      expect(canonical(solveLayout(shuffled))).toBe(canonical(result));
    },
  );
});

describe('E9c review fixes: detection details, transaction vector, metrics', () => {
  const entities = (ids: Array<[string, LayoutRequest['anchor']]>) =>
    ids.map(([id, anchor]) => ({ id, productId: id, anchor }));

  it('finding 2: only a hali takes the rug slot by the kind tables; a doormat needs an edge', () => {
    const mat = product('a-mat', 'paspas', 0.8, 0.5, 0.01);
    const products = new Map([SOFA, COFFEE, RUG, mat].map((p) => [p.productId, p]));
    const groups = detectGroups(
      entities([
        ['sofa', 'FLOOR'],
        ['coffee', 'FLOOR'],
        ['rug', 'FLOOR'],
        ['a-mat', 'FLOOR'],
      ]),
      products,
      [],
    );
    expect(groups[0]!.members.filter((m) => m.role === 'rug').map((m) => m.id)).toEqual(['rug']);
  });

  it('finding 3: a rug under a coffee table that joined by the kind tables follows it into the seating group', () => {
    const products = new Map([BED, SOFA, COFFEE, RUG].map((p) => [p.productId, p]));
    const groups = detectGroups(
      entities([
        ['bed', 'FLOOR'],
        ['sofa', 'FLOOR'],
        ['coffee', 'FLOOR'],
        ['rug', 'FLOOR'],
      ]),
      products,
      LayoutRelationsSchema.parse({ items: [{ item: 'rug', under: ['coffee'] }] }).items,
    );
    expect(groups.find((g) => g.anchor === 'sofa')!.members.map((m) => m.id)).toEqual([
      'coffee',
      'rug',
    ]);
    expect(groups.find((g) => g.anchor === 'bed')!.members).toEqual([]);
  });

  it('architect 4: a placed member with a soft cost beats a missed member; scene-level keys count once', () => {
    const anchor = [0, 0, 0, 0, 1, 0.1, 0, 0, 3];
    const member = [0, 0, 0, 0.2, 1, 0.05, 0, 0, 0];
    const kept = transactionScore(anchor, [member], 0);
    const shed = transactionScore(anchor, [], 1);
    expect(kept).toEqual([0, 0, 0, 0, 0.2, 1, 0.15000000000000002, 0, 0, 3]);
    expect(compareScores(kept, shed)).toBeLessThan(0);
    // A broken model relation still outranks a missed member.
    expect(
      compareScores(shed, transactionScore(anchor, [[0, 2, 0, 0, 1, 0, 0, 0, 0]], 0)),
    ).toBeLessThan(0);
  });

  it('architect 5: relatedExcessGapM and relatedFarShare measure how far related items float apart', () => {
    const room = roomOf(6, 4);
    const input = inputOf(
      room,
      [SOFA, COFFEE],
      [
        { item: 'sofa', against: { wallIndex: 0 } },
        { item: 'coffee', facing: 'sofa' },
      ],
    );
    const item = (id: string, x: number, z: number): PlacedItem => ({
      id,
      productId: id,
      variantId: null,
      assetVersion: 1,
      anchor: 'FLOOR',
      origin: 'AI',
      position: { x, y: 0, z },
      rotationY: 0,
    });
    const scene = { ...emptyScene('e9c'), items: [item('sofa', 3, 0.45), item('coffee', 3, 2.9)] };
    const q = layoutQuality(input, { scene, placed: scene.items });
    // Edge gap 2.9 - 0.3 - 0.9 = 1.7 m for both items: 1.1 m beyond 0.6 m, both far.
    expect(q.relatedExcessGapM).toBeCloseTo(1.1, 4);
    expect(q.relatedFarShare).toBe(1);
  });
});

describe('dining chairs clear the table legs', () => {
  // Without the table's model the validator assumes a leg in each corner; no solver output may put a chair on one, and a
  // chair per seat that fits stays at the table (within `NEAR` of its edge, tucked or pulled up to it).
  const NEAR = 0.31;
  it.each([
    [0.8, 0.6, 2, 2],
    [0.9, 0.9, 6, 6],
    [1.2, 0.9, 4, 4],
    [1.4, 0.9, 8, 8],
    [1.6, 0.9, 7, 7],
    [1.8, 0.9, 8, 8],
    [2.4, 0.9, 8, 8],
  ])('%s x %s m table, %s chairs: %s stay at it, none on a leg', (width, depth, count, near) => {
    const chairs = Array.from({ length: count }, (_, i) => `c${i + 1}`);
    const products = [product('table', 'yemek-masasi', width, depth, 0.75), ...chairs.map(CHAIR)];
    const input = inputOf(roomOf(6, 5), products, [...bare('table'), ...bare(...chairs)]);
    const result = solveLayout(input);
    const legs = validateScene(input.room, result.scene, input.products).issues.filter(
      (issue) => issue.details?.kind === 'chair-table-leg',
    );
    expect(legs).toEqual([]);
    const table = at(result, 'table');
    const c = Math.cos(table.rotationY),
      s = Math.sin(table.rotationY);
    const seated = chairs.filter((id) => {
      const item = result.scene.items.find((i) => i.id === id);
      if (!item) return false;
      const dx = item.position.x - table.position.x,
        dz = item.position.z - table.position.z;
      const u = Math.abs(dx * c - dz * s),
        v = Math.abs(dx * s + dz * c);
      return Math.hypot(Math.max(0, u - width / 2), Math.max(0, v - depth / 2)) <= NEAR;
    });
    expect(seated).toHaveLength(near);
  });
});
