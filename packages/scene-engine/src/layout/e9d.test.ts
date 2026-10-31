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
import { pointInPolygon } from '../polygon';
import type { ProductDims } from '../validation';
import { layoutKinds, useZoneSpec } from './kinds';
import { layoutQuality } from './quality';
import { LayoutRelationsSchema } from './relations';
import { compareScores, pointRelationDistance, transactionScore } from './scoring';
import { solveLayout, solveLayoutWith } from './solve';
import type { LayoutInput, LayoutRequest, LayoutResult } from './types';
import {
  COMFORT_OPTIONS,
  USE_ZONE_OPTIONS,
  useZoneBlockedArea,
  useZoneExemptions,
  useZoneOverlap,
  useZoneShape,
} from './useZones';

/** AI-07 E9d: use zones and the 0.8 m comfort walkway (spec 5 E9d, tests in spec 7). */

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
const opening = (
  type: 'DOOR' | 'WINDOW',
  wallIndex: number,
  offset: number,
  width: number,
): RoomOpening => ({
  id: `${type.toLowerCase()}-${wallIndex}`,
  type,
  wallIndex,
  offset,
  width,
  height: type === 'DOOR' ? 2.1 : 1.2,
  sillHeight: type === 'DOOR' ? 0 : 0.9,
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
function inputOf(
  room: RoomDocument,
  products: ProductDims[],
  relations: Array<Record<string, unknown>>,
  zones?: unknown[],
): LayoutInput {
  return {
    room,
    scene: emptyScene('e9d'),
    products: new Map(products.map((p) => [p.productId, p])),
    fixtures: new Map(),
    requests: products.map((p) => request(p.productId, p.anchorType)),
    relations: { items: relations, ...(zones ? { zones } : {}) },
  };
}
function solveTwice(input: LayoutInput): LayoutResult {
  const first = solveLayout(input);
  expect(JSON.stringify(solveLayout(structuredClone(input)))).toBe(JSON.stringify(first));
  return first;
}
const at = (result: LayoutResult, id: string) => result.placed.find((i) => i.id === id)!;
const placedAt = (id: string, x: number, z: number, rotationY = 0): PlacedItem => ({
  id,
  productId: id,
  variantId: null,
  assetVersion: 1,
  anchor: 'FLOOR',
  origin: 'AI',
  position: { x, y: 0, z },
  rotationY,
});

const WARDROBE = product('wardrobe', 'gardirop', 2.0, 0.6, 2.1);
const ARM = product('arm', 'berjer', 0.7, 0.7, 0.8);
const BED = product('bed', 'yatak', 1.6, 2.0, 1.0);
const DESK = product('desk', 'calisma-masasi', 1.2, 0.6, 0.75);

describe('E9d.1: use-zone table', () => {
  it('gives the spec zones by slug and the bed kind, nothing to seats, lamps, rugs or off the floor', () => {
    expect(useZoneSpec(WARDROBE, 'FLOOR')).toEqual({ front: 0.7 });
    expect(useZoneSpec(product('v', 'vitrin', 1, 0.4, 1.8), 'FLOOR')).toEqual({ front: 0.7 });
    for (const slug of ['sifonyer', 'komodin', 'dolap', 'konsol-dresuar', 'tv-unitesi'])
      expect(useZoneSpec(product('x', slug, 1, 0.4, 0.8), 'FLOOR')).toEqual({ front: 0.5 });
    expect(useZoneSpec(DESK, 'FLOOR')).toEqual({ front: 0.8 });
    for (const slug of ['kanepe', 'moduler-kanepe', 'koltuk', 'berjer'])
      expect(useZoneSpec(product('x', slug, 1, 0.8, 0.8), 'FLOOR')).toEqual({ front: 0.45 });
    for (const slug of ['yemek-masasi', 'toplanti-masasi'])
      expect(useZoneSpec(product('x', slug, 1.6, 0.9, 0.75), 'FLOOR')).toEqual({
        front: 0.6,
        back: 0.6,
        sides: 0.6,
      });
    for (const slug of ['yatak', 'ranza', 'cocuk-karyolasi', 'besik']) {
      const d = product('x', slug, 1, 2, 1);
      expect(layoutKinds(d, 'FLOOR')).toContain('bed');
      expect(useZoneSpec(d, 'FLOOR')).toEqual({ front: 0.5, sides: 0.6 });
    }
    for (const slug of ['sandalye', 'calisma-koltugu', 'lambader', 'hali', 'bitki', 'puf', 'sehpa'])
      expect(useZoneSpec(product('x', slug, 0.5, 0.5, 0.9), 'FLOOR')).toBeUndefined();
    expect(useZoneSpec(WARDROBE, 'WALL')).toBeUndefined();
  });
});

describe('E9d.2: intrusion geometry', () => {
  const room = roomOf(5, 4);
  const polygon = room.floorPolygon;

  it('measures one footprint in the other zone, both ways, and nothing for zone-less pairs', () => {
    // Wardrobe back to wall 0 (front +Z): its zone is x 1.5..3.5, z 0.6..1.3.
    const wardrobe = useZoneShape(placedAt('wardrobe', 2.5, 0.3), WARDROBE, polygon)!;
    const chair = product('chair', 'sandalye', 0.5, 0.5, 0.9);
    // A chair (no zone) at x 2.25..2.75, z 0.9..1.4: 0.5 x 0.4 m inside the zone.
    const inZone = useZoneShape(placedAt('chair', 2.5, 1.15), chair, polygon)!;
    expect(inZone.zones).toEqual([]);
    expect(useZoneOverlap(inZone, wardrobe)).toBeCloseTo(0.2, 6);
    expect(useZoneOverlap(wardrobe, inZone)).toBeCloseTo(0.2, 6);
    expect(useZoneOverlap(useZoneShape(placedAt('chair', 2.5, 2), chair, polygon)!, wardrobe)).toBe(
      0,
    );
    // An armchair facing the wardrobe from 1.0 m: its 0.45 m front strip reaches the wardrobe too, both terms add up.
    const arm = useZoneShape(placedAt('arm', 2.5, 1.25, Math.PI), ARM, polygon)!;
    // Armchair footprint z 0.9..1.6 in the wardrobe zone: 0.7 x 0.4; its own zone z 0.45..0.9 over the wardrobe (z <= 0.6): 0.7 x 0.15.
    expect(useZoneOverlap(arm, wardrobe)).toBeCloseTo(0.28 + 0.105, 6);
    // Rugs and non-floor items have no shape.
    expect(
      useZoneShape(placedAt('rug', 2, 2), product('rug', 'hali', 2, 1.5, 0.01), polygon),
    ).toBeUndefined();
  });

  it('counts a single front behind a wall or in a structure as blocked, never a bed side or a dining table', () => {
    // Desk with its back to wall 0: front free. The same desk turned to face wall 0: its whole 0.8 m strip is behind the wall.
    expect(
      useZoneBlockedArea(useZoneShape(placedAt('desk', 2, 0.3), DESK, polygon)!, polygon, []),
    ).toBe(0);
    expect(
      useZoneBlockedArea(
        useZoneShape(placedAt('desk', 2, 0.3, Math.PI), DESK, polygon)!,
        polygon,
        [],
      ),
    ).toBeCloseTo(1.2 * 0.8, 6);
    // A column 0.4 m in front of the desk takes 0.4 x 0.4 of its strip.
    const column = [
      [1.8, 0.9],
      [2.2, 0.9],
      [2.2, 1.3],
      [1.8, 1.3],
    ] as [number, number][];
    expect(
      useZoneBlockedArea(useZoneShape(placedAt('desk', 2, 0.3), DESK, polygon)!, polygon, [column]),
    ).toBeCloseTo(0.16, 6);
    // A bed in a corner: its side against the wall is not "blocked" (only a single front is).
    expect(
      useZoneBlockedArea(useZoneShape(placedAt('bed', 0.8, 1), BED, polygon)!, polygon, []),
    ).toBe(0);
  });

  it('exempts members of one group and items joined by a model relation', () => {
    const products = new Map(
      [
        BED,
        product('stand', 'komodin', 0.45, 0.4, 0.55),
        DESK,
        product('seat', 'calisma-koltugu', 0.6, 0.6, 1),
        WARDROBE,
        ARM,
      ].map((p) => [p.productId, p]),
    );
    const exempt = useZoneExemptions(
      [...products.keys()].map((id) => ({ id, productId: id, anchor: 'FLOOR' as const })),
      products,
      LayoutRelationsSchema.parse({ items: [{ item: 'arm', facing: 'wardrobe' }] }).items,
    );
    expect(exempt('bed', 'stand')).toBe(true);
    expect(exempt('seat', 'desk')).toBe(true);
    expect(exempt('arm', 'wardrobe')).toBe(true);
    expect(exempt('wardrobe', 'arm')).toBe(true);
    expect(exempt('wardrobe', 'bed')).toBe(false);
    expect(exempt('stand', 'desk')).toBe(false);
  });
});

describe('E9d.2: intrusion in the solver', () => {
  it('keeps the wardrobe front free when the room allows it', () => {
    // A bare armchair in a 3 x 3 m room searches centre-out; the centre lies in the wardrobe's 0.7 m front zone.
    const room = roomOf(3, 3);
    const input = inputOf(
      room,
      [WARDROBE, ARM],
      [
        { item: 'wardrobe', against: { wallIndex: 0 }, centeredOn: { type: 'wall', wallIndex: 0 } },
        { item: 'arm' },
      ],
    );
    const result = solveTwice(input);
    expect(result.status).toBe('COMPLETE');
    const q = layoutQuality(input, result);
    expect(q.useZoneIntrusions).toBe(0);
    expect(q.useZoneIntrusionM2).toBeLessThan(0.01);
  });

  it('never moves an item out of its named zone to avoid an intrusion (R8)', () => {
    // The armchair's zone lies entirely in front of the wardrobe: it stays inside and intrudes.
    const room = roomOf(3, 3);
    const zone = {
      id: 'z',
      polygon: [
        [0.9, 0.6],
        [2.1, 0.6],
        [2.1, 1.4],
        [0.9, 1.4],
      ],
    };
    const input = inputOf(
      room,
      [WARDROBE, ARM],
      [
        { item: 'wardrobe', against: { wallIndex: 0 }, centeredOn: { type: 'wall', wallIndex: 0 } },
        { item: 'arm', zone: 'z' },
      ],
      [zone],
    );
    const result = solveTwice(input);
    const arm = at(result, 'arm');
    expect(
      pointInPolygon([arm.position.x, arm.position.z], zone.polygon as [number, number][]),
    ).toBe(true);
    expect(layoutQuality(input, result).useZoneIntrusions).toBe(1);
  });

  it('a model point relation outranks the use zones: a nightstand beside the bed keeps its side', () => {
    // A chest of drawers on the left wall (its 0.5 m front zone covers the bed's left head side) is placed before the
    // nightstands; the left nightstand stays on the left (pinPointRelations), the residual only lets it slide.
    // (A corpus hard-suite room, ids and dims anonymised.)
    const room = roomOf(4, 3.5, [
      { ...opening('DOOR', 1, 1.3, 0.9), swing: 'INWARD_LEFT' },
      opening('WINDOW', 3, 1.15, 1.2),
    ]);
    const products = [
      product('bed', 'yatak', 1.6, 2.02, 0.95),
      product('left', 'komodin', 0.47, 0.42, 0.51),
      product('right', 'komodin', 0.47, 0.42, 0.51),
      product('chest', 'sifonyer', 0.8, 0.4, 1.22),
      product('wardrobe', 'gardirop', 2.24, 0.68, 2.17),
    ];
    const zones = [
      {
        id: 'bottom',
        polygon: [
          [0, 1.75],
          [4, 1.75],
          [4, 3.5],
          [0, 3.5],
        ],
      },
      {
        id: 'nw',
        polygon: [
          [0, 0],
          [2, 0],
          [2, 1.75],
          [0, 1.75],
        ],
      },
    ];
    const relations = [
      { item: 'bed', against: { wallIndex: 0 }, centeredOn: { type: 'wall', wallIndex: 0 } },
      {
        item: 'left',
        against: { wallIndex: 0 },
        beside: { itemId: 'bed', side: 'left', gapM: 0.1 },
      },
      {
        item: 'right',
        against: { wallIndex: 0 },
        beside: { itemId: 'bed', side: 'right', gapM: 0.1 },
      },
      {
        item: 'wardrobe',
        against: { wallIndex: 2 },
        centeredOn: { type: 'wall', wallIndex: 2 },
        zone: 'bottom',
      },
      { item: 'chest', against: { wallIndex: 3 }, zone: 'nw' },
    ];
    const input = inputOf(room, products, relations, zones);
    const result = solveTwice(input);
    expect(result.status).toBe('COMPLETE');
    // Bed centred on wall 0 (x = 2), front +Z: its left is -X.
    expect(at(result, 'left').position.x).toBeLessThan(at(result, 'bed').position.x);
    expect(at(result, 'right').position.x).toBeGreaterThan(at(result, 'bed').position.x);
    // Off: spec 3.3 literally (intrusion before every residual) moves the left nightstand to the right of the bed.
    const literal = solveLayoutWith(
      structuredClone(input),
      { ...USE_ZONE_OPTIONS, pinPointRelations: false },
      COMFORT_OPTIONS,
    );
    expect(at(literal, 'left').position.x).toBeGreaterThan(at(literal, 'bed').position.x);
  });

  it('a desk does not turn to face a wall to keep its front clear', () => {
    const room = roomOf(3, 3);
    const input = inputOf(
      room,
      [DESK, WARDROBE],
      [
        { item: 'wardrobe', against: { wallIndex: 1 } },
        { item: 'desk', against: { wallIndex: 0 } },
      ],
    );
    const result = solveTwice(input);
    expect(layoutQuality(input, result).useZoneWallBlocked).toBe(0);
    expect(layoutQuality(input, result).orientationErrors).toBe(0);
  });

  it("in a group transaction a soft member that can only stand in another item's use zone is placed, not shed", () => {
    // 2.2 x 3.2 m: a wardrobe on wall 0 (front zone z 0.9-1.6), a sofa named on wall 2; the sofa's envelope (0.45 m + a 1.0 m
    // deep coffee table) does not fit, so the transaction runs, and every coffee-table pose intrudes on the wardrobe zone.
    const room = roomOf(2.2, 3.2);
    const input = inputOf(
      room,
      [
        product('wardrobe', 'gardirop', 2.1, 0.9, 2.1),
        product('sofa', 'kanepe', 2.0, 0.9, 0.8),
        product('coffee', 'sehpa', 1.2, 1.0, 0.45),
      ],
      [
        { item: 'wardrobe', against: { wallIndex: 0 } },
        { item: 'sofa', against: { wallIndex: 2 } },
        { item: 'coffee' },
      ],
    );
    const result = solveTwice(input);
    expect(result.search.transactions).toBe(1);
    expect(result.status).toBe('COMPLETE');
    expect(layoutQuality(input, result).useZoneIntrusions).toBeGreaterThanOrEqual(1);
  });

  it('architect re-read 4 with E9d: an intruding soft member is kept, not shed; comfort counts once', () => {
    const anchor = [0, 0, 0.3, 0, 1, 0.1, 0, 0, 3];
    const intruding = [0, 0, 0.4, 0, 1, 0.05, 0, 0, 0];
    const kept = transactionScore(anchor, [intruding], 0);
    expect(kept.slice(0, 7)).toEqual([0, 0, 0, 0.7, 0, 1, 0.15000000000000002]);
    expect(compareScores(kept, transactionScore(anchor, [], 1))).toBeLessThan(0);
  });
});

describe('E9d.3: comfort walkway (0.8 m, soft)', () => {
  // A 2.4 x 3 m room, door at the bottom, window at the top, one bare dining table: the solve without the comfort tier (E9c)
  // leaves a 0.7 m walkway; any pose that keeps 0.8 m is preferred now.
  const room = roomOf(2.4, 3, [opening('DOOR', 0, 0.6, 0.9), opening('WINDOW', 2, 0.5, 1.2)]);
  const table = [product('table', 'yemek-masasi', 1.2, 0.8, 0.75)];

  it('prefers a pose that keeps the 0.8 m walkway', () => {
    const input = inputOf(room, table, [{ item: 'table' }]);
    const result = solveTwice(input);
    expect(result.status).toBe('COMPLETE');
    expect(layoutQuality(input, result).walkwayWidthM).toBeGreaterThanOrEqual(0.8);
  });

  it('the hard switch admits no candidate below 0.8 m where the soft key keeps a named zone; the validator gate stays 0.6 m', () => {
    // A 1.6 x 1.0 m table whose named zone only allows centres x 1.15..1.25: in the zone every pose leaves 0.6-0.8 m. The soft
    // key ranks after `violation`, so the table stays in its zone; the hard gate rejects those poses and leaves the zone.
    const zone = {
      id: 'mid',
      polygon: [
        [1.15, 1],
        [1.25, 1],
        [1.25, 2],
        [1.15, 2],
      ],
    };
    const input = inputOf(
      room,
      [product('table', 'yemek-masasi', 1.6, 1.0, 0.75)],
      [{ item: 'table', zone: 'mid' }],
      [zone],
    );
    const soft = solveTwice(input);
    const softTable = at(soft, 'table');
    expect(
      pointInPolygon(
        [softTable.position.x, softTable.position.z],
        zone.polygon as [number, number][],
      ),
    ).toBe(true);
    const softWidth = layoutQuality(input, soft).walkwayWidthM;
    expect(softWidth).toBeGreaterThanOrEqual(0.6);
    expect(softWidth).toBeLessThan(0.8);
    const hard = solveLayoutWith(input, USE_ZONE_OPTIONS, { ...COMFORT_OPTIONS, hard: true });
    expect(hard.validation.ok).toBe(true);
    const hardTable = hard.placed.find((i) => i.id === 'table');
    if (hardTable) {
      expect(
        pointInPolygon(
          [hardTable.position.x, hardTable.position.z],
          zone.polygon as [number, number][],
        ),
      ).toBe(false);
      expect(layoutQuality(input, hard).walkwayWidthM).toBeGreaterThanOrEqual(0.8);
    } else expect(hard.unplaced[0]!.reason).toBe('WALKWAY_BLOCKED');
  });
});

describe('E9d: preferences never cost an item', () => {
  const load = (key: string): LayoutInput => {
    const raw = JSON.parse(readFileSync(join(__dirname, '__fixtures__', `e9-${key}.json`), 'utf8'));
    return { ...raw, products: new Map(raw.products), fixtures: new Map(raw.fixtures) };
  };

  it('a corpus room where the use zones alone lose two items keeps every item (the plain solve wins)', () => {
    // Corpus cell (dining-room template, bed + desk + wardrobe + bookcase + nightstand + curtain + rug + lamp + headboard): the
    // preference solve turns the desk onto the window wall and loses the curtain and the headboard; the plain solve places all.
    const input = load('d-fallback');
    const result = solveTwice(input);
    expect(result.placed.length).toBe(input.requests.length);
    expect(result.status).toBe('COMPLETE');
  });

  it('review R1: neither key moves a model point-relation item off its point (corpus cell e5eba6431705)', () => {
    // A bed `against` wall 3 with two nightstands `beside` it. Before the fix the comfort key (and the bed the use zones moved)
    // pushed the right nightstand 2.96 m off its point; it stays within 0.1 m of it, as in E9c.
    const input = load('d-pinned');
    const result = solveTwice(input);
    const relations = LayoutRelationsSchema.parse(input.relations);
    for (const id of ['ai-621d6c8e99-s3-1', 'ai-621d6c8e99-s3-2']) {
      const r = relations.items.find((x) => x.item === id)!;
      expect(r.beside).toBeDefined();
      expect(pointRelationDistance(input, result.scene, at(result, id), r, relations)).toBeLessThan(
        0.1,
      );
    }
  });

  // c01 (owner decision 5, 2026-10-31: `reseatBesideChains` on): its six chairs, which the model chained `beside` the table in two
  // rows, are seated on both long sides of the table now; the dining group then keeps a 0.7 m walkway (the hard gate is 0.6 m,
  // the 0.8 m comfort tier is soft) instead of the 0.8 m of the two rows.
  it.each([
    ['c16', 0.8],
    ['c35', 0.8],
    ['c19', 0.8],
    ['c01', 0.7],
    ['c15', 0.8],
  ] as const)(
    '%s: no use-zone intrusion, a %s m walkway or better, and order-independent',
    (key, walkway) => {
      const input = load(key);
      const result = solveTwice(input);
      const q = layoutQuality(input, result);
      expect(q.useZoneIntrusions).toBe(0);
      expect(q.walkwayWidthM).toBeGreaterThanOrEqual(walkway);
      const shuffled: LayoutInput = {
        ...input,
        requests: [...input.requests].reverse(),
        relations: {
          ...(input.relations as object),
          items: [...((input.relations as { items: unknown[] }).items ?? [])].reverse(),
        },
      };
      const canonical = (r: LayoutResult) =>
        JSON.stringify(
          [...r.placed]
            .sort((a, b) => (a.id < b.id ? -1 : 1))
            .map((i) => [i.id, i.position, i.rotationY]),
        );
      expect(canonical(solveLayout(shuffled))).toBe(canonical(result));
    },
  );
});
