import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import { footprintCorners, footprintOf, polygonDistance, type ProductDims } from '@keyif/scene-engine';
import { FakeAi, FakeUsage, uuid, World, type WorldProduct } from '../../src/ai/propose/__fixtures__/world';
import { livingFloorCheck } from '../../src/ai/propose/living-guard';
import { inlineLayoutRunner, ProposalPipeline, type PipelineInput } from '../../src/ai/propose/pipeline';
import type { ProposalTrace } from '../../src/ai/propose/proposal-trace';
import { DEFAULT_OPTIONS } from '../../src/ai/propose/stage-runner';
import type { SeatingRecord } from '../../src/ai/propose/seating-group';

/*
 * Owner run 0a300935adf86212 (2026-11-30), inlined: chat "arrange the items in this room sensibly" (PLACE_ONLY, allowMoveManual, no pins, no
 * move targets) in the 5.0 x 6.5 m room of tv-dining-rearrange.spec.ts, from a BAD start: dining group in the middle, sofa on the window wall
 * facing north, TV unit + TV on the door wall 5.8 m away with the dining table in the sight line. The dining gate kept the dining group at
 * its input, the living plan found NO_FEASIBLE_CANDIDATE and the rest-solve (the model's answers below) put the sofa facing the window wall,
 * the coffee table behind it and the TV unit on the east wall at 90 deg. The never-worse guard let it through: the bad input scored worse
 * still (8.685). Now the absolute floor (living-guard.ts `livingFloorCheck`) rejects it (LIVING_BELOW_FLOOR) and joint zoning moves both groups.
 * As in every whole-room rearrange, each item (dining table and chairs included) is a moved request; the model only answers relations.
 */
const table = 'cfbf7148-10e7-50e7-bc21-e0a2cad0066d';
const chair = 'abe569a9-e6d8-52df-a1b7-bf02b2b6636a';
const sofa = '528aa500-a5ae-5827-8c99-ad80acddbd26';
const coffee = '22a935b2-c540-5c40-b01a-ac5e0174abb8';
const rug = '3d317a00-f14d-5161-9737-393049785950';
const unit = '40010032-59f5-52fc-8332-738652d9c773';
const tv = '7800c1ca-b7a3-5145-ac29-f1c03575ee89';
const spot = '9b0a658e-f766-579a-9ce0-09fc8bfebf02';

const product = (id: string, category: string, dims: [number, number, number], extra: Partial<WorldProduct> = {}): WorldProduct =>
  ({ id, category, dims, name: category, price: 10_000, kind: 'OBJECT', anchor: 'FLOOR', allowed: ['FLOOR'], assetVersion: 1, ...extra });
const products = [
  product(table, 'yemek-masasi', [1.300002217292786, 0.9000473128911449, 0.7500791015392747]),
  product(chair, 'sandalye', [0.5004116697358261, 0.619797785295887, 0.9296399354934692]),
  product(sofa, 'kanepe', [1.9869836568832397, 0.9562286839012362, 0.8465919624545094]),
  product(coffee, 'sehpa', [1.016000151634216, 0.48262100162317495, 0.4571954172138589]),
  product(rug, 'hali', [2.4438955783843994, 1.5314191579818726, 0.023011300712823868]),
  product(unit, 'tv-unitesi', [1.759999990463256, 0.40005126892820003, 0.5799346872472846]),
  product(tv, 'televizyon', [0.906097084236145, 0.2977926158845425, 0.553895943403244], { anchor: 'SURFACE', allowed: ['WALL', 'SURFACE'] }),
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

const H = Math.PI / 2;
const floor = (id: string, productId: string, x: number, z: number, rotationY: number): PlacedItem =>
  ({ id, productId, variantId: null, assetVersion: 1, anchor: 'FLOOR', origin: 'AI', position: { x, y: 0, z }, rotationY });
const spots: PlacedItem[] = [4.6, 3.2, 1.8, 0.4].flatMap((x) => [0.4, 1.825, 3.25, 4.675, 6.1].map((z, n) => ({
  id: `spot-${x}-${n}`, productId: spot, variantId: null, assetVersion: 1, anchor: 'CEILING' as const, origin: 'AI' as const,
  position: { x, y: 2.6649999998509886, z: x === 1.8 && n === 0 ? 0.6 : z }, rotationY: 0 })));
/** The run's start layout (start.json): dining group in the middle, sofa on the window wall, TV unit + TV on the door wall. */
const badStart: PlacedItem[] = [
  floor('ai-3977a4e543-p1', table, 3.0500236564455734, 3.0500011086463936, H),
  floor('ai-b185af9287-p1', chair, 2.2301011073520574, 3.37500166296959, H),
  floor('ai-b185af9287-p2', chair, 2.2301011073520574, 2.725000554323197, H),
  floor('ai-b185af9287-p3', chair, 3.8699462055390894, 3.37500166296959, -H),
  floor('ai-b185af9287-p4', chair, 3.8699462055390894, 2.725000554323197, -H),
  floor('ai-0e06343f75-p1', sofa, 1.25, 6.021385658049382, -Math.PI),
  floor('ai-c4b2ce1e5b-p1', unit, 2.7, 0.20052563446410002, 0),
  floor('ai-c4b2ce1e5b-p3', coffee, 1.2499999999999998, 4.8519608152871765, 0),
  { ...floor('ai-c4b2ce1e5b-p2', tv, 2.7, 0.20052563446410002, 0), anchor: 'SURFACE', position: { x: 2.7, y: 0.58, z: 0.20052563446410002 }, parentItemId: 'ai-c4b2ce1e5b-p1' },
  floor('ai-c4b2ce1e5b-p4', rug, 1.25, 5.555075157237795, -Math.PI),
];
/** The living group the run committed (finish.json): sofa facing the window wall, coffee table behind it, TV unit on the east wall. */
const runResult: PlacedItem[] = [
  ...badStart.filter((i) => i.productId === table || i.productId === chair),
  floor('ai-0e06343f75-p1', sofa, 1.375, 4.375, 0),
  floor('ai-c4b2ce1e5b-p1', unit, 4.7994743655359, 5.25, -H),
  floor('ai-c4b2ce1e5b-p3', coffee, 1.375, 5.544424842762206, Math.PI),
  { ...floor('ai-c4b2ce1e5b-p2', tv, 4.7994743655359, 5.25, -H), anchor: 'SURFACE', position: { x: 4.7994743655359, y: 0.58, z: 5.25 }, parentItemId: 'ai-c4b2ce1e5b-p1' },
  floor('ai-c4b2ce1e5b-p4', rug, 1.375, 4.841310500811588, 0),
];

/**
 * The run's relations answers (stage-0001/0002-relations.json, after the parser's repair and duplicate drop), mapped by category. First call
 * (whole room): table in z-sw with the chairs chained beside it, sofa in z-nw facing the TV unit, TV unit against wall 1 in z-ne. Later calls
 * (rest-solves): sofa in z-left (its duplicate `facing` entry was dropped), TV unit against and centred on wall 1, coffee centred on the sofa.
 */
function relations(items: { alias: string; category: string }[], call: number) {
  const of = (c: string) => items.find((i) => i.category === c)?.alias;
  const chairs = items.filter((i) => i.category === 'sandalye').map((i) => i.alias);
  const tableA = of('yemek-masasi'), sofaA = of('kanepe'), unitA = of('tv-unitesi'), coffeeA = of('sehpa');
  const under = [sofaA, coffeeA].filter((a): a is string => !!a);
  return items.map(({ alias, category }) => {
    if (category === 'yemek-masasi') return { item: alias, zone: 'z-sw' };
    if (category === 'sandalye') {
      const n = chairs.indexOf(alias);
      const host = n < 2 ? tableA : chairs[n - 2];
      return host ? { item: alias, beside: { itemId: host, side: n % 2 ? 'right' : 'left', gapM: 0.1 } } : { item: alias };
    }
    if (category === 'televizyon') return { item: alias, onSurface: unitA };
    if (category === 'hali') return { item: alias, under };
    if (call === 0) {
      if (category === 'kanepe') return { item: alias, zone: 'z-nw', facing: unitA };
      if (category === 'tv-unitesi') return { item: alias, against: { wallIndex: 1 }, zone: 'z-ne' };
      if (category === 'sehpa') return { item: alias, zone: 'z-nw' };
    }
    if (category === 'kanepe') return { item: alias, zone: 'z-left' };
    if (category === 'tv-unitesi') return { item: alias, against: { wallIndex: 1 }, centeredOn: { type: 'wall', wallIndex: 1 }, zone: 'z-right' };
    if (category === 'sehpa') return { item: alias, centeredOn: { type: 'item', itemId: sofaA }, zone: 'z-left' };
    return { item: alias };
  });
}

async function rearrange(start: PlacedItem[], moveItemIds?: string[]) {
  const world = new World(room);
  world.products.splice(0, world.products.length, ...products);
  world.byId.clear();
  for (const p of products) world.byId.set(p.id, p);
  const catalogFor = world.catalog.catalogForProductIds;
  world.catalog.catalogForProductIds = async (ids) => {
    const catalog = await catalogFor(ids);
    for (const id of [table, coffee, unit]) {
      const dims = catalog.dims.get(id);
      if (dims) dims.carriesItems = true;
    }
    return catalog;
  };
  const working = { ...emptyScene(uuid(1)), items: [...spots, ...start] };
  const usage = new FakeUsage();
  let calls = 0;
  const ai = new FakeAi(usage, {
    relations: (request) => {
      const block = request.messages[0]!.content[0]!;
      if (block.type !== 'text') throw new Error('Expected relations JSON');
      return { relations: relations((JSON.parse(block.text) as { items: { alias: string; category: string }[] }).items, calls++) };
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
    roomId: uuid(1), designId: uuid(2), userId: 'u', baseVersion: 1, operationId: 'prop-0a300935ad',
    mode: 'PLACE_ONLY', allowMoveManual: true, room, working, stored: working, priceBand: null, brief: 'arrange the items in this room sensibly',
    startedAt: Date.now(), pinned: [], lease: ai.lease, maxNewItems: null, styles: ['modern'], existingSuggestions: false, roomContext,
    ...(moveItemIds ? { moveItemIds } : {}),
  });
  const catalog = await world.catalog.catalogForProductIds(products.map((p) => p.id));
  return { core, events, dims: catalog.dims };
}

const seatRecord = (events: ProposalTrace[]) => events.find((e) => e.phase === 'seating')?.seating as SeatingRecord | undefined;
const hardCheck = (events: ProposalTrace[]) => events.find((e) => e.phase === 'hard-check');
/** Segment p-q crosses (or touches) the convex polygon `poly` (2D). */
function segmentHitsPolygon(p: readonly [number, number], q: readonly [number, number], poly: readonly (readonly [number, number])[]): boolean {
  // Liang-Barsky style clip against every edge's inward half-plane (poly winding detected from its signed area).
  let area = 0;
  for (let i = 0; i < poly.length; i++) { const a = poly[i]!, b = poly[(i + 1) % poly.length]!; area += a[0] * b[1] - b[0] * a[1]; }
  const sign = area >= 0 ? 1 : -1;
  let t0 = 0, t1 = 1;
  const d = [q[0] - p[0], q[1] - p[1]] as const;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    const n = [-(b[1] - a[1]) * sign, (b[0] - a[0]) * sign] as const; // inward normal
    const num = n[0] * (p[0] - a[0]) + n[1] * (p[1] - a[1]);
    const den = n[0] * d[0] + n[1] * d[1];
    if (Math.abs(den) < 1e-12) { if (num < 0) return false; continue; }
    const t = -num / den;
    if (den > 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
    if (t0 > t1) return false;
  }
  return true;
}

/** Designer measures of the living group against the room and the dining furniture. */
function livingMeasures(items: PlacedItem[], dims: ReadonlyMap<string, ProductDims>) {
  const by = (id: string) => items.find((i) => i.productId === id)!;
  const shape = (i: PlacedItem) => footprintCorners(footprintOf(i, dims.get(i.productId)!, room.floorPolygon));
  const s = by(sofa), u = by(unit), c = by(coffee), r = by(rug);
  const sd = dims.get(sofa)!, cd = dims.get(coffee)!, ud = dims.get(unit)!;
  const f = [Math.sin(s.rotationY), Math.cos(s.rotationY)] as const;
  const toUnit = [u.position.x - s.position.x, u.position.z - s.position.z] as const;
  const dist = Math.hypot(toUnit[0], toUnit[1]);
  const front = [s.position.x + f[0] * sd.depth / 2, s.position.z + f[1] * sd.depth / 2] as const;
  const unitFront = [u.position.x + Math.sin(u.rotationY) * ud.depth / 2, u.position.z + Math.cos(u.rotationY) * ud.depth / 2] as const;
  // Coffee gap: sofa front edge to coffee near edge along the sofa facing; lateral offset of the coffee centre from the sofa axis.
  const rel = [c.position.x - s.position.x, c.position.z - s.position.z] as const;
  const along = rel[0] * f[0] + rel[1] * f[1];
  const lateral = rel[0] * f[1] - rel[1] * f[0];
  const coffeeDepthAlong = Math.abs(Math.cos(c.rotationY - s.rotationY)) > 0.5 ? cd.depth : cd.width;
  const dining = items.filter((i) => i.productId === table || i.productId === chair);
  const living = [s, u, c];
  const sight = dining.some((i) => segmentHitsPolygon(front, unitFront, shape(i)));
  return {
    sofa: [s.position.x, s.position.z, s.rotationY], unit: [u.position.x, u.position.z, u.rotationY],
    coffee: [c.position.x, c.position.z, c.rotationY], rug: [r.position.x, r.position.z, r.rotationY],
    sofaTv: dist,
    facing: (toUnit[0] * f[0] + toUnit[1] * f[1]) / dist,
    coffeeGap: along - sd.depth / 2 - coffeeDepthAlong / 2,
    coffeeLateral: Math.abs(lateral),
    toDining: Math.min(...living.flatMap((a) => dining.map((b) => polygonDistance(shape(a), shape(b))))),
    sightBlocked: sight,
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

const pose = (i: PlacedItem) => [i.id, i.position.x, i.position.y, i.position.z, i.rotationY];

describe('rearrange from a bad start: the absolute living floor (owner run 0a300935adf86212)', () => {
  it('the run\'s committed living group fails the floor; the bad start fails it too', async () => {
    const { dims } = await rearrange(badStart, ['ai-c4b2ce1e5b-p3']);
    const before = livingFloorCheck(runResult, dims, room.floorPolygon)!;
    expect(before.pass).toBe(false);
    // Sofa 83 deg off the TV, coffee table in front of the sofa but past the TV's line (0.69 m along vs the screen at 0.40 m).
    expect(before.failures).toEqual(['facing', 'coffee']);
    expect(livingFloorCheck(badStart, dims, room.floorPolygon)!.pass).toBe(false);
  });

  it('bad start, model answers as in the run: the kept-dining result is rejected (LIVING_BELOW_FLOOR) and joint zoning commits a floor-passing plan', async () => {
    const { core, events, dims } = await rearrange(badStart);
    const items = core.scene.items;
    const record = seatRecord(events)!;
    const m = livingMeasures(items, dims);
    const floorCheck = livingFloorCheck(items, dims, room.floorPolygon)!;
    expect(core.unplaced).toEqual([]);
    expect(items.map((i) => i.id).sort()).toEqual([...spots, ...badStart].map((i) => i.id).sort());
    // The first commit (dining kept at its input, living re-solved) was the run's result: rejected by the floor, not by the relative guard.
    // Without the floor this replay commits exactly the run's poses (sofa (1.375, 4.375, 0), TV unit (4.799, 5.25, -pi/2), coffee z 5.544).
    expect(record.attempts).toEqual([{ rank: 0, reason: 'LIVING_BELOW_FLOOR' }, { rank: 1 }]);
    expect(record.notes).toEqual(['COMMITTED:dining:rank1', 'COMMITTED:seating:rank1', 'LIVING_BELOW_FLOOR', 'JOINT_ZONING:z-max:0.4']);
    expect(record).toMatchObject({ outcome: 'COMMITTED', group: 'mixed', groups: { dining: { outcome: 'GENERATED' }, seating: { outcome: 'GENERATED' } },
      // D4 (owner decision 2026-12-01): the guard's preferred distance follows the 41" TV (1.56-2.60 m, was 1.8-3.5 m), so the bad input
      // scores 10.479 (was 8.686); the committed joint plan is unchanged and still scores 0.
      jointZoning: { split: 'z-max:0.4', keptDiningReason: 'NO_FEASIBLE_CANDIDATE', guard: { input: 10.479, result: 0 } } });
    // Absolute checks: sofa faces the TV, 1.5-3.5 m sofa front to TV front, sight line clear, coffee 0.30-0.55 m in front of the sofa.
    expect(floorCheck).toMatchObject({ pass: true, failures: [] });
    expect(floorCheck.metrics.sofaTvM).toBeGreaterThanOrEqual(1.5);
    expect(floorCheck.metrics.sofaTvM).toBeLessThanOrEqual(3.5);
    expect(floorCheck.metrics.sofaTvOffDeg).toBeLessThanOrEqual(30);
    expect(m.facing).toBeGreaterThan(Math.cos(Math.PI / 6));
    expect(m.sightBlocked).toBe(false);
    expect(m.coffeeGap).toBeGreaterThanOrEqual(0.3 - 1e-6);
    expect(m.coffeeGap).toBeLessThanOrEqual(0.55 + 1e-6);
    expect(m.toDining).toBeGreaterThanOrEqual(0.9 - 1e-6);
    expect(hardCheck(events)!.hardCheck).toMatchObject({ passed: true, validation: { ok: true }, unreachableOpeningIds: [] });
  });

  it('a targeted move (moveItemIds: the coffee table) never pulls the dining group in', async () => {
    const { core, events } = await rearrange(badStart, ['ai-c4b2ce1e5b-p3']);
    const dining = (items: PlacedItem[]) => items.filter((i) => i.productId === table || i.productId === chair).map(pose).sort();
    expect(dining(core.scene.items)).toEqual(dining(badStart));
    const record = seatRecord(events);
    expect(record?.jointZoning).toBeUndefined();
    expect(record?.notes ?? []).not.toContainEqual(expect.stringMatching(/^JOINT_ZONING/));
    // Only the named item may move: every other living item stays where it stood.
    const others = (items: PlacedItem[]) => items.filter((i) => i.anchor !== 'CEILING' && i.id !== 'ai-c4b2ce1e5b-p3').map(pose).sort();
    expect(others(core.scene.items)).toEqual(others(badStart));
  });
});
