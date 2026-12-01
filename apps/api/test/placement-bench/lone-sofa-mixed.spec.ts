import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import { footprintCorners, footprintOf, polygonDistance, type ProductDims } from '@keyif/scene-engine';
import { FakeAi, FakeUsage, uuid, World, type WorldProduct } from '../../src/ai/propose/__fixtures__/world';
import { inlineLayoutRunner, ProposalPipeline, type PipelineInput } from '../../src/ai/propose/pipeline';
import type { ProposalTrace } from '../../src/ai/propose/proposal-trace';
import { DEFAULT_OPTIONS } from '../../src/ai/propose/stage-runner';
import type { SeatingRecord } from '../../src/ai/propose/seating-group';

/*
 * Owner capture e7b3b1a5d66e0ff8 (2026-11-30), inlined: chat "arrange the items in this room sensibly" (PLACE_ONLY, allowMoveManual,
 * no pins) in a 5.0 x 6.5 m room with a dining table + 4 chairs and ONE sofa (no TV, no coffee table, no armchair). The seating plan
 * floated the sofa 1.2 m off the window wall, facing the window, its back 0.45 m from the dining chairs. Expected (designer): the sofa
 * stands back to a wall facing into the room, never facing a wall closer than 1.5 m, and keeps >= 0.9 m to the dining furniture.
 */
const table = 'cfbf7148-10e7-50e7-bc21-e0a2cad0066d';
const chair = 'abe569a9-e6d8-52df-a1b7-bf02b2b6636a';
const sofa = '528aa500-a5ae-5827-8c99-ad80acddbd26';
const spot = '9b0a658e-f766-579a-9ce0-09fc8bfebf02';

const product = (id: string, category: string, dims: [number, number, number], extra: Partial<WorldProduct> = {}): WorldProduct =>
  ({ id, category, dims, name: category, price: 10_000, kind: 'OBJECT', anchor: 'FLOOR', allowed: ['FLOOR'], assetVersion: 1, ...extra });
const products = [
  product(table, 'yemek-masasi', [1.300002217292786, 0.9000473128911449, 0.7500791015392747]),
  product(chair, 'sandalye', [0.5004116697358261, 0.619797785295887, 0.9296399354934692]),
  product(sofa, 'kanepe', [1.9869836568832397, 0.9562286839012362, 0.8465919624545094]),
  product(spot, 'spot', [0.10000000149011612, 0.10000000149011612, 0.03500000014901161], { anchor: 'CEILING', allowed: ['CEILING'], fixtureType: 'SPOT' }),
];

const room = RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: [[0, 0], [5, 0], [5, 6.5], [0, 6.5]], ceilingHeight: 2.7,
  openings: [
    { id: uuid(10), wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 0.9, swing: 'INWARD_LEFT' },
    { id: uuid(11), wallIndex: 2, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 2, swing: 'NONE' },
  ],
  walls: [12, 13, 14, 15].map((n) => ({ id: uuid(n) })),
});

const floor = (id: string, productId: string, x: number, z: number, rotationY: number): PlacedItem =>
  ({ id, productId, variantId: null, assetVersion: 1, anchor: 'FLOOR', origin: 'AI', position: { x, y: 0, z }, rotationY });
const spots: PlacedItem[] = [4.6, 3.2, 1.8, 0.4].flatMap((x) => [0.4, 1.825, 3.25, 4.675, 6.1].map((z, n) => ({
  id: `spot-${x}-${n}`, productId: spot, variantId: null, assetVersion: 1, anchor: 'CEILING' as const, origin: 'AI' as const,
  position: { x, y: 2.6649999998509886, z: x === 1.8 && n === 0 ? 0.6 : z }, rotationY: 0 })));
/** The captured start layout: sofa against the window wall, dining group in the middle (2 + 2 chairs). */
const captured: PlacedItem[] = [
  floor('ai-3977a4e543-p1', table, 2.5, 3.25, 0),
  floor('ai-b185af9287-p1', chair, 2.8, 3.8000236564455725, -Math.PI),
  floor('ai-b185af9287-p2', chair, 2.8, 2.6999763435544275, 0),
  floor('ai-b185af9287-p3', chair, 2.2, 3.8000236564455725, -Math.PI),
  floor('ai-b185af9287-p4', chair, 2.2, 2.6999763435544275, 0),
  floor('ai-0e06343f75-p1', sofa, 3.2, 6.021385658049382, -Math.PI),
];

/** The captured relations answer (a21 table centred in z-ne, chairs beside it, the sofa centred on the window), mapped by category. */
function relations(items: { alias: string; category: string }[]) {
  const tableAlias = items.find((i) => i.category === 'yemek-masasi')?.alias;
  const chairs = items.filter((i) => i.category === 'sandalye').map((i) => i.alias);
  const window = 'o2';
  return items.map(({ alias, category }) => {
    if (category === 'yemek-masasi') return { item: alias, centeredOn: { type: 'zone', zoneId: 'z-ne' }, zone: 'z-ne' };
    if (category === 'sandalye') {
      const n = chairs.indexOf(alias);
      const host = n < 2 ? tableAlias : chairs[n - 2];
      return { item: alias, beside: { itemId: host, side: n % 2 ? 'right' : 'left', gapM: 0.1 }, zone: 'z-ne' };
    }
    if (category === 'kanepe') return { item: alias, centeredOn: { type: 'opening', openingId: window }, zone: 'z-bottom' };
    return { item: alias };
  });
}

async function rearrange(start: PlacedItem[]) {
  const world = new World(room);
  world.products.splice(0, world.products.length, ...products);
  world.byId.clear();
  for (const p of products) world.byId.set(p.id, p);
  const catalogFor = world.catalog.catalogForProductIds;
  world.catalog.catalogForProductIds = async (ids) => {
    const catalog = await catalogFor(ids);
    const dims = catalog.dims.get(table);
    if (dims) dims.carriesItems = true;
    return catalog;
  };
  const working = { ...emptyScene(uuid(1)), items: [...spots, ...start] };
  const usage = new FakeUsage();
  const ai = new FakeAi(usage, {
    relations: (request) => {
      const block = request.messages[0]!.content[0]!;
      if (block.type !== 'text') throw new Error('Expected relations JSON');
      return { relations: relations((JSON.parse(block.text) as { items: { alias: string; category: string }[] }).items) };
    },
    'layout-repair': () => ({ relations: [] }),
  });
  const events: ProposalTrace[] = [];
  const pipeline = new ProposalPipeline({
    ai, usage, model: usage.model, products: world.productsPort as never, candidates: world.candidates, catalog: world.catalog,
    layout: inlineLayoutRunner, observe: { proposal: (event) => events.push(event) },
  }, { ...DEFAULT_OPTIONS, existingSuggestions: false });
  const roomContext: PipelineInput['roomContext'] = { openings: room.openings.map(({ id }) => ({ id, leadsTo: 'unknown' })), servingSources: [] };
  const core = await pipeline.run({
    roomId: uuid(1), designId: uuid(2), userId: 'u', baseVersion: 1, operationId: 'prop-e7b3b1a5d6',
    mode: 'PLACE_ONLY', allowMoveManual: true, room, working, stored: working, priceBand: null, brief: 'arrange the items in this room sensibly',
    startedAt: Date.now(), pinned: [], lease: ai.lease, maxNewItems: null, styles: ['modern'], existingSuggestions: false, roomContext,
  });
  const catalog = await world.catalog.catalogForProductIds(products.map((p) => p.id));
  return { core, events, dims: catalog.dims };
}

const seatRecord = (events: ProposalTrace[]) => events.find((e) => e.phase === 'seating')?.seating as SeatingRecord | undefined;
const hardCheck = (events: ProposalTrace[]) => events.find((e) => e.phase === 'hard-check');

/** Designer acceptance of the sofa pose against the room and the dining furniture. */
function sofaMeasures(items: PlacedItem[], dims: ReadonlyMap<string, ProductDims>) {
  const s = items.find((i) => i.productId === sofa)!;
  const d = dims.get(sofa)!;
  const shape = (i: PlacedItem) => footprintCorners(footprintOf(i, dims.get(i.productId)!, room.floorPolygon));
  const f = [Math.sin(s.rotationY), Math.cos(s.rotationY)] as const;
  const back = [s.position.x - f[0] * d.depth / 2, s.position.z - f[1] * d.depth / 2] as const;
  const front = [s.position.x + f[0] * d.depth / 2, s.position.z + f[1] * d.depth / 2] as const;
  // Axis-aligned room 5 x 6.5: distance along the facing to the wall behind / in front.
  const ray = (p: readonly [number, number], dir: readonly [number, number]) => Math.min(
    dir[0] > 1e-9 ? (5 - p[0]) / dir[0] : dir[0] < -1e-9 ? -p[0] / dir[0] : Infinity,
    dir[1] > 1e-9 ? (6.5 - p[1]) / dir[1] : dir[1] < -1e-9 ? -p[1] / dir[1] : Infinity);
  const dining = items.filter((i) => i.productId === table || i.productId === chair);
  return {
    pose: [s.position.x, s.position.z, s.rotationY],
    backGap: ray(back, [-f[0], -f[1]]),
    frontFree: ray(front, f),
    axisAligned: Math.abs(Math.sin(2 * s.rotationY)) < 1e-6,
    toDining: Math.min(...dining.map((i) => polygonDistance(shape(s), shape(i)))),
  };
}

beforeEach(() => {
  vi.stubEnv('AI_SEATING_GROUPS', 'true');
  vi.stubEnv('AI_DESIGN_RULES', 'active');
  vi.stubEnv('AI_SEATING_GENERATOR', '1');
  vi.stubEnv('AI_PLACE_VIA_GENERATOR', '');
  vi.stubEnv('AI_PLACE_MIXED_DINING', '');
});
afterEach(() => vi.unstubAllEnvs());

describe('rearrange: a lone sofa next to a dining group (capture e7b3b1a5d66e0ff8)', () => {
  it('puts the sofa back to a wall, facing into the room, clear of the dining group', async () => {
    const { core, events, dims } = await rearrange(captured);
    const items = core.scene.items;
    const m = sofaMeasures(items, dims);
    expect(core.unplaced).toEqual([]);
    expect(items).toHaveLength(spots.length + captured.length);
    expect(items.map((i) => i.id).sort()).toEqual([...spots, ...captured].map((i) => i.id).sort());
    expect(m.axisAligned).toBe(true);
    expect(m.backGap).toBeLessThanOrEqual(0.05 + 1e-6);
    expect(m.frontFree).toBeGreaterThanOrEqual(1.5);
    expect(m.toDining).toBeGreaterThanOrEqual(0.9 - 1e-6);
    // Before the fix: (2.40, 4.82, 0), back 4.34 m off the door wall, 1.20 m in front of the window wall, 0.44 m from a dining chair.
    expect(m.pose).toEqual([3, expect.closeTo(0.498114, 5), 0]);
    expect(seatRecord(events)).toMatchObject({ outcome: 'COMMITTED', group: 'mixed', notes: expect.arrayContaining(['COMMITTED:seating:rank1']) });
    // The input sofa stands flush on the window wall but covers the window front (windowBlock >= 3, unchanged owner rule): not kept.
    const gate = seatRecord(events)!.groups!.seating!.gate!;
    expect(gate.evaluations.find((e) => e.label === 'input')).toMatchObject({ valid: true, costs: { loneWall: 0, loneFront: 0, zoneClear: 0, windowBlock: expect.any(Number) } });
    expect(gate.evaluations.find((e) => e.label === 'input')!.costs.windowBlock).toBeGreaterThanOrEqual(3);
    // No TV in the room: no TV-related term is charged on any judged layout.
    for (const e of gate.evaluations) for (const key of ['tvDistance', 'tvAngle', 'tvGap', 'focalWall', 'balance']) expect(e.costs[key] ?? 0, `${e.label}.${key}`).toBe(0);
    // Mandatory validation unchanged: the final scene passes the hard check, no BLOCK issue, every opening reachable (0.60 m).
    expect(hardCheck(events)!.hardCheck).toMatchObject({ passed: true, validation: { ok: true }, unreachableOpeningIds: [] });
  });

  it('keeps a layout that already satisfies the designer rules', async () => {
    // The sofa back to the door wall, facing into the room; the dining group as the fixed run commits it (table across, 2 + 2 chairs).
    const good: PlacedItem[] = [
      floor('ai-3977a4e543-p1', table, 2.450023656445573, 3.250001108646394, Math.PI / 2),
      floor('ai-b185af9287-p1', chair, 1.6301011073520568, 3.57500166296959, Math.PI / 2),
      floor('ai-b185af9287-p2', chair, 1.6301011073520568, 2.9250005543231974, Math.PI / 2),
      floor('ai-b185af9287-p3', chair, 3.269946205539089, 3.57500166296959, -Math.PI / 2),
      floor('ai-b185af9287-p4', chair, 3.269946205539089, 2.9250005543231974, -Math.PI / 2),
      floor('ai-0e06343f75-p1', sofa, 3.2, 0.48, 0),
    ];
    const { core, events, dims } = await rearrange(good);
    const pose = (i: PlacedItem) => [i.id, i.position.x, i.position.z, i.rotationY];
    expect(core.unplaced).toEqual([]);
    expect(core.scene.items.filter((i) => i.anchor === 'FLOOR').map(pose).sort()).toEqual(good.map(pose).sort());
    const record = seatRecord(events)!;
    expect(record).toMatchObject({ group: 'mixed', groups: { seating: { outcome: 'INPUT_KEPT' }, dining: { outcome: 'INPUT_KEPT' } } });
    const m = sofaMeasures(core.scene.items, dims);
    expect(m.backGap).toBeLessThanOrEqual(0.05);
    expect(m.toDining).toBeGreaterThanOrEqual(0.9);
    expect(hardCheck(events)!.hardCheck).toMatchObject({ passed: true, validation: { ok: true }, unreachableOpeningIds: [] });
  });
});
