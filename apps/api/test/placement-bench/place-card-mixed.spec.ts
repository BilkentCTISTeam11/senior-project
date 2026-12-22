import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import { footprintCorners, footprintOf, polygonDistance, type LayoutResult, chairAtTable, tableFrameOf } from '@keyif/scene-engine';
import { FakeAi, FakeUsage, toCandidate, uuid, World, type WorldProduct } from '../../src/ai/propose/__fixtures__/world';
import { inlineLayoutRunner, ProposalPipeline, type PipelineInput } from '../../src/ai/propose/pipeline';
import type { ProposalTrace } from '../../src/ai/propose/proposal-trace';
import { DEFAULT_OPTIONS } from '../../src/ai/propose/stage-runner';
import type { SeatingRecord } from '../../src/ai/propose/seating-group';

const table = 'cfbf7148-10e7-50e7-bc21-e0a2cad0066d';
const chair = '2a85cd44-9b44-591c-b5e3-b59d6e57e18d';
const tv = '7800c1ca-b7a3-5145-ac29-f1c03575ee89';
const unit = '1128af36-e820-571a-94fe-4160d4a509a4';
const rug = '3d317a00-f14d-5161-9737-393049785950';
const sofa = '528aa500-a5ae-5827-8c99-ad80acddbd26';
const spot = '9b0a658e-f766-579a-9ce0-09fc8bfebf02';

function product(id: string, category: string, dims: [number, number, number], extra: Partial<WorldProduct> = {}): WorldProduct {
  return { id, category, dims, name: category, price: 10_000, kind: 'OBJECT', anchor: 'FLOOR', allowed: ['FLOOR'], assetVersion: 1, ...extra };
}

const products = [
  product(table, 'yemek-masasi', [1.300002217292786, 0.9000473128911449, 0.7500791015392747]),
  product(chair, 'sandalye', [0.5332866907119751, 0.49971844255924225, 0.7355949878692627]),
  product(tv, 'televizyon', [0.906097084236145, 0.2977926158845425, 0.553895943403244], { anchor: 'SURFACE', allowed: ['WALL', 'SURFACE'] }),
  product(unit, 'tv-unitesi', [1.079753994941712, 0.43988268924457274, 0.5499769333651898]),
  product(rug, 'hali', [2.4438955783843994, 1.5314191579818726, 0.023011300712823868]),
  product(sofa, 'kanepe', [1.9869836568832397, 0.9562286839012362, 0.8465919624545094]),
  product(spot, 'spot', [0.10000000149011612, 0.10000000149011612, 0.03500000014901161], { anchor: 'CEILING', allowed: ['CEILING'], fixtureType: 'SPOT' }),
];

const diningPins = [table, chair, chair, chair, chair];
const livingPins = [tv, unit, rug, sofa];
const mixedPins = [...diningPins, ...livingPins];
const room = RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: [[0, 0], [5.4, 0], [5.4, 4.2], [0, 4.2]], ceilingHeight: 2.85,
  openings: [
    { id: uuid(10), wallIndex: 0, type: 'DOOR', width: 1, height: 2.1, sillHeight: 0, offset: 0.4, swing: 'INWARD_LEFT' },
    { id: uuid(11), wallIndex: 2, type: 'WINDOW', width: 2.4, height: 1.35, sillHeight: 0.9, offset: 1.5, swing: 'NONE' },
  ],
  walls: [12, 13, 14, 15].map((n) => ({ id: uuid(n) })),
});

const fixedSpots: PlacedItem[] = [0.6, 2.1, 3.6].flatMap((z) => [0.6, 2, 3.4, 4.8]
  .filter((x) => x !== 0.6 || z !== 0.6)
  .map((x) => ({ id: `spot-${x}-${z}`, productId: spot, variantId: null, assetVersion: 1, anchor: 'CEILING', origin: 'MANUAL',
    position: { x, y: 2.8149999998509885, z }, rotationY: 0 })));

const diningRelations = [
  { centeredOn: { type: 'zone', zoneId: 'z-ne' }, zone: 'z-ne' },
  { beside: { itemId: 'a1', side: 'left', gapM: 0.1 }, zone: 'z-ne' },
  { beside: { itemId: 'a1', side: 'right', gapM: 0.1 }, zone: 'z-ne' },
  { beside: { itemId: 'a2', side: 'left', gapM: 0.1 }, zone: 'z-ne' },
  { beside: { itemId: 'a3', side: 'right', gapM: 0.1 }, zone: 'z-ne' },
];

function livingRelations(start: number) {
  const [, host, , seat] = [start, start + 1, start + 2, start + 3].map((n) => `a${n}`);
  return [
    { onSurface: host },
    { against: { wallIndex: 3 }, centeredOn: { type: 'wall', wallIndex: 3 }, facing: seat },
    { under: [seat] },
    { facing: host, zone: 'z-se' },
  ];
}

interface ReplayOptions {
  enabled?: boolean;
  pins?: string[];
  fixed?: PlacedItem[];
  room?: RoomDocument;
  extraProducts?: WorldProduct[];
  relations?: object[];
}

async function replay({
  enabled = false, pins = mixedPins, fixed = fixedSpots, room: replayRoom = room,
  relations = [...diningRelations, ...livingRelations(6)], extraProducts = [],
}: ReplayOptions = {}) {
  vi.stubEnv('AI_PLACE_MIXED_DINING', enabled ? '1' : '');
  const world = new World(replayRoom);
  const catalogue = [...products, ...extraProducts];
  world.products.splice(0, world.products.length, ...catalogue);
  world.byId.clear();
  for (const p of catalogue) world.byId.set(p.id, p);
  const catalogFor = world.catalog.catalogForProductIds;
  world.catalog.catalogForProductIds = async (ids) => {
    const catalog = await catalogFor(ids);
    for (const id of [unit, table]) {
      const dims = catalog.dims.get(id);
      if (dims) dims.carriesItems = true;
    }
    return catalog;
  };
  const working = { ...emptyScene(uuid(1)), items: fixed };
  const usage = new FakeUsage();
  const ai = new FakeAi(usage, {
    relations: (request) => {
      const block = request.messages[0]!.content[0]!;
      if (block.type !== 'text') throw new Error('Expected relations JSON');
      const { items } = JSON.parse(block.text) as { items: { alias: string }[] };
      return { relations: items.map(({ alias }) => ({ item: alias, ...relations[Number(alias.slice(1)) - 1] })) };
    },
    'layout-repair': () => ({ relations: [] }),
  });
  const events: ProposalTrace[] = [];
  const solves: LayoutResult[] = [];
  const pipeline = new ProposalPipeline({
    ai, usage, model: usage.model, products: world.productsPort as never, candidates: world.candidates, catalog: world.catalog,
    layout: { run: async (request) => {
      const result = await inlineLayoutRunner.run(request);
      solves.push(result);
      return result;
    } },
    observe: { proposal: (event) => events.push(event) },
  }, { ...DEFAULT_OPTIONS, existingSuggestions: false });
  const roomContext: PipelineInput['roomContext'] = {
    openings: replayRoom.openings.map(({ id }) => ({ id, leadsTo: 'unknown' })),
    servingSources: [],
  };
  const core = await pipeline.run({
    roomId: uuid(1), designId: uuid(2), userId: 'u', baseVersion: 1, operationId: 'prop-2bc1514cdc',
    mode: 'PLACE_ONLY', allowMoveManual: false, room: replayRoom, working, stored: working, priceBand: null, brief: 'place', startedAt: Date.now(),
    pinned: pins.map((id) => ({ id, categorySlug: world.byId.get(id)!.category, candidate: toCandidate(world.byId.get(id)!) })),
    lease: ai.lease, maxNewItems: null, styles: ['modern'], existingSuggestions: false, roomContext,
  });
  const catalog = await world.catalog.catalogForProductIds(catalogue.map((p) => p.id));
  return { core, events, catalog, solves };
}

beforeEach(() => {
  vi.stubEnv('AI_SEATING_GROUPS', 'true');
  vi.stubEnv('AI_DESIGN_RULES', 'active');
  vi.stubEnv('AI_PLACE_VIA_GENERATOR', '');
  vi.stubEnv('AI_SEATING_GENERATOR', '1');
});
afterEach(() => vi.unstubAllEnvs());


const seatRecord = ({ events }: Awaited<ReturnType<typeof replay>>) =>
  events.find((event) => event.phase === 'seating')?.seating as SeatingRecord | undefined;
const clearance = ({ events }: Awaited<ReturnType<typeof replay>>) =>
  events.find((event) => event.phase === 'hard-check')!.rules!.find((rule) => rule.id === 'dining.tableClearance')!;
const newFurniture = (items: PlacedItem[]) => items.filter((item) => item.origin === 'AI');
const byProduct = (items: PlacedItem[], productId: string) => items.find((item) => item.productId === productId)!;

describe('chat PLACE_ONLY with living and dining furniture', () => {
  it('replays the capture and leaves usable space between the groups', async () => {
    const plain = await replay();
    const mixed = await replay({ enabled: true });
    const before = newFurniture(plain.core.scene.items);
    const after = newFurniture(mixed.core.scene.items);
    const shape = (item: PlacedItem) => footprintCorners(footprintOf(item, mixed.catalog.dims.get(item.productId)!, room.floorPolygon));
    const gap = (items: PlacedItem[], a: string, b: string) => polygonDistance(shape(byProduct(items, a)), shape(byProduct(items, b)));
    expect(gap(before, table, sofa)).toBeCloseTo(0.003388, 5);
    expect(gap(before, table, rug)).toBe(0);
    // D3 (owner decision 2026-12-01): the plain solver's chairs tuck 8 cm (were about 15 cm under the top), so a pinched empty side of the
    // plain (reference) arm loses 0.1 m of lane: tableClearance 6.1 (was 5.9). The mixed arm below is what this spec judges.
    expect(clearance(plain).cost).toBe(6.1);
    const nearestChair = (items: PlacedItem[], productId: string) => Math.min(...items
      .filter((item) => item.productId === chair)
      .map((item) => polygonDistance(shape(item), shape(byProduct(items, productId)))));
    expect(nearestChair(before, sofa)).toBeCloseTo(0.086745, 5);
    expect(nearestChair(after, sofa)).toBeCloseTo(0.731744, 5);
    expect(nearestChair(before, rug)).toBe(0);
    expect(nearestChair(after, rug)).toBeCloseTo(0.508358, 5);

    expect(gap(after, table, sofa)).toBeGreaterThanOrEqual(0.45);
    expect(gap(after, table, rug)).toBeGreaterThanOrEqual(0.45);
    expect(clearance(mixed)).toMatchObject({ cost: 1, metrics: { pinchedSides: 0, minLaneM: 0.6 } });
    expect(mixed.core.unplaced).toEqual([]);
    expect(mixed.core.scene.items).toHaveLength(20);
    expect(mixed.core.scene.items.map((i) => i.id).sort()).toEqual(plain.core.scene.items.map((i) => i.id).sort());
    for (const id of [tv, unit, sofa]) expect(byProduct(after, id)).toEqual(byProduct(before, id));
    expect(seatRecord(mixed)).toMatchObject({ outcome: 'COMMITTED', group: 'mixed', notes: expect.arrayContaining(['LIVING_RUG_SHIFTED']) });

    const diningTable = byProduct(after, table);
    const diningShape = shape(diningTable);
    const chairs = after.filter((item) => item.productId === chair);
    expect(diningTable.rotationY).toBe(0);
    for (const side of [-1, 1]) {
      const pair = chairs.filter((item) => Math.sign(item.position.z - diningTable.position.z) === side);
      expect(pair).toHaveLength(2);
      for (const item of pair) {
        expect(Math.cos(item.rotationY)).toBe(-side);
        // D3 (owner decision 2026-12-01): the generated chairs tuck 8 cm under the top (were 6 cm out), measured as `chairFrontOffsetM`.
        const dims = (id: string) => mixed.catalog.dims.get(id)!;
        expect(chairAtTable(item, dims(chair), tableFrameOf(diningTable, dims(table), room.floorPolygon), dims(table), room.floorPolygon).offsetM).toBeCloseTo(-0.08, 4);
        expect(polygonDistance(diningShape, shape(item))).toBe(0);
      }
    }
  });

  it.each([
    { name: 'pure seating', pins: livingPins, relations: livingRelations(1) },
    { name: 'pure dining', pins: diningPins, relations: diningRelations },
  ])('keeps $name card poses', async ({ pins, relations }) => {
    const plain = await replay({ pins, relations });
    const mixed = await replay({ enabled: true, pins, relations });
    expect(plain.core.scene.items).toHaveLength(fixedSpots.length + pins.length);
    expect(mixed.core.scene).toEqual(plain.core.scene);
    expect(mixed.core.unplaced).toEqual(plain.core.unplaced);
    expect(seatRecord(mixed)).toEqual(seatRecord(plain));
  });

  it('keeps a saved sofa group fixed while placing a new dining group', async () => {
    const savedSofaGroup = (await replay()).core.scene.items
      .filter((i) => livingPins.includes(i.productId) && i.productId !== rug)
      .map((i): PlacedItem => ({ ...i, id: 'saved-' + i.id, origin: 'MANUAL', ...(i.parentItemId ? { parentItemId: 'saved-' + i.parentItemId } : {}) }));
    const options = { pins: diningPins, relations: diningRelations, fixed: [...fixedSpots, ...savedSofaGroup] };
    const plain = await replay(options);
    const mixed = await replay({ ...options, enabled: true });
    expect(mixed.core.scene.items.filter((i) => i.id.startsWith('saved-'))).toEqual(savedSofaGroup);
    expect(seatRecord(mixed)).toMatchObject({ group: 'mixed', outcome: 'COMMITTED' });
    expect(clearance(mixed).cost).toBeLessThan(clearance(plain).cost);
    expect(mixed.core.unplaced).toEqual(plain.core.unplaced);
  });

  it('keeps saved dining furniture fixed while placing a new sofa group', async () => {
    const savedDiningGroup = (await replay()).core.scene.items
      .filter((i) => diningPins.includes(i.productId))
      .map((i): PlacedItem => ({ ...i, id: 'saved-' + i.id, origin: 'MANUAL', position: { ...i.position, x: i.position.x + 0.4 } }));
    const options = { pins: [tv, unit, sofa], relations: [
      { onSurface: 'a2' }, { against: { wallIndex: 3 }, centeredOn: { type: 'wall', wallIndex: 3 }, facing: 'a3' }, { facing: 'a2', zone: 'z-se' },
    ], fixed: [...fixedSpots, ...savedDiningGroup] };
    const plain = await replay(options);
    const mixed = await replay({ ...options, enabled: true });
    expect(mixed.core.scene.items.filter((i) => i.id.startsWith('saved-'))).toEqual(savedDiningGroup);
    expect(seatRecord(mixed)).toMatchObject({ group: 'mixed', outcome: 'COMMITTED' });
    expect(clearance(mixed).cost).toBeLessThan(clearance(plain).cost);
    expect(mixed.core.unplaced).toEqual(plain.core.unplaced);
  });
  it('keeps a mixed layout whose dining rules already pass', async () => {
    const wide = RoomDocumentSchema.parse({ ...room, floorPolygon: [[0, 0], [7, 0], [7, 6.8], [0, 6.8]] });
    const savedSofa: PlacedItem = { id: 'saved-sofa', productId: sofa, origin: 'MANUAL', variantId: null, assetVersion: 1,
      anchor: 'FLOOR', rotationY: 0, position: { x: 1.4, y: 0, z: 4.4 } };
    const options = { pins: diningPins, relations: diningRelations, room: wide, fixed: [savedSofa] };
    const plain = await replay(options);
    const mixed = await replay({ ...options, enabled: true });
    expect(clearance(plain).cost).toBe(0);
    expect(seatRecord(mixed)).toMatchObject({ outcome: 'ALREADY_GOOD', group: 'mixed' });
    expect(mixed.core.scene).toEqual(plain.core.scene);
    expect(mixed.solves).toHaveLength(plain.solves.length);
  });

  it('retains every baseline placement if the adjusted layout leaves a wall item unplaced in a tight room', async () => {
    // The tall shelf only fits on the right wall. The dining candidate uses the same wall span.
    const shelf = product(uuid(20), 'duvar-rafi', [2.8, 0.4, 2.4], { anchor: 'WALL', allowed: ['WALL'] });
    const tightRoom = RoomDocumentSchema.parse({ ...room, floorPolygon: [[0, 0], [5.4, 0], [5.4, 3.65], [0, 3.65]] });
    const options = {
      room: tightRoom, extraProducts: [shelf], pins: [...mixedPins, shelf.id],
      relations: [...diningRelations, ...livingRelations(6), { against: { wallIndex: 1 } }],
    };
    const plain = await replay(options);
    const mixed = await replay({ ...options, enabled: true });
    const baselineShelf = byProduct(plain.core.scene.items, shelf.id);
    expect(baselineShelf).toBeDefined();
    expect(plain.core.unplaced).toEqual([]);
    expect(mixed.solves.flatMap((result) => result.unplaced)).toEqual(expect.arrayContaining([
      expect.objectContaining({ itemId: baselineShelf.id, reason: 'NO_FIT' }),
    ]));
    expect(seatRecord(mixed)).toMatchObject({ outcome: 'FALLBACK', fallbackReason: 'REST_ITEM_UNPLACED' });
    expect(mixed.core.scene).toEqual(plain.core.scene);
    expect(mixed.core.unplaced).toEqual(plain.core.unplaced);
  });
});
