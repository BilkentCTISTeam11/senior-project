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
import { effectiveRelations, GROUP_OPTIONS } from './effective';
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
    expect(effective.get('c1')!.pair).toMatchObject({
      rule: 'seat',
      target: 'table',
      offsetM: 0.1,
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
