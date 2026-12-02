import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import { footprintCorners, footprintOf, polygonDistance, seatingArchetypesWithReasons, type LayoutInput, type ProductDims } from '@keyif/scene-engine';
import { FakeAi, FakeUsage, uuid, World, type WorldProduct } from '../../src/ai/propose/__fixtures__/world';
import { inlineLayoutRunner, ProposalPipeline, type PipelineInput } from '../../src/ai/propose/pipeline';
import type { ProposalTrace } from '../../src/ai/propose/proposal-trace';
import { DEFAULT_OPTIONS } from '../../src/ai/propose/stage-runner';
import { designRuleOptions, type SeatingRecord } from '../../src/ai/propose/seating-group';

/*
 * Owner capture 013a8fe84f86bf93 (2026-11-30), inlined: chat "arrange this room sensibly" (PLACE_ONLY, allowMoveManual, no pins) in a
 * 5.0 x 6.5 m room with a dining table + 4 chairs in the middle and a TV living set (sofa on the west wall, coffee table, rug, TV unit +
 * TV on the east wall facing it). The seating plan found NO_FEASIBLE_CANDIDATE and the plain re-solve put the sofa on the window wall and
 * the TV on the door wall, 5.8 m away with the dining table in the line of sight. Then (living guard) the input was kept as is
 * (FALLBACK_INPUT_KEPT). Now (owner decision A, 2026-11-30, joint zoning): no living group fits beside the dining group where it stands,
 * so both groups are planned together, the dining group at the entrance end and the living group at the window end.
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
/** The captured start layout: dining group in the middle, sofa on the west wall facing the TV unit on the east wall. */
const captured: PlacedItem[] = [
  floor('ai-3977a4e543-p1', table, 3.0500236564455734, 3.0500011086463936, H),
  floor('ai-b185af9287-p1', chair, 2.2301011073520574, 3.37500166296959, H),
  floor('ai-b185af9287-p2', chair, 2.2301011073520574, 2.725000554323197, H),
  floor('ai-b185af9287-p3', chair, 3.8699462055390894, 3.37500166296959, -H),
  floor('ai-b185af9287-p4', chair, 3.8699462055390894, 2.725000554323197, -H),
  floor('ai-0e06343f75-p1', sofa, 0.47861434195061814, 4.875, H),
  floor('ai-c4b2ce1e5b-p1', unit, 4.7994743655359, 4.875, -H),
  floor('ai-c4b2ce1e5b-p3', coffee, 1.6480391847128237, 4.875, -H),
  { ...floor('ai-c4b2ce1e5b-p2', tv, 4.7994743655359, 4.875, -H), anchor: 'SURFACE', position: { x: 4.7994743655359, y: 0.58, z: 4.875 }, parentItemId: 'ai-c4b2ce1e5b-p1' },
  floor('ai-c4b2ce1e5b-p4', rug, 1.078269630264966, 4.875, H),
];

/**
 * The captured relations answers, mapped by category. First call (whole room): dining in z-ne, TV unit against wall 3. Later calls (the
 * rest-solve of the living items after the dining group was committed): sofa against the window wall, TV unit against the door wall.
 */
function relations(items: { alias: string; category: string }[], call: number) {
  const of = (c: string) => items.find((i) => i.category === c)?.alias;
  const tableAlias = of('yemek-masasi');
  const chairs = items.filter((i) => i.category === 'sandalye').map((i) => i.alias);
  const sofaA = of('kanepe'), unitA = of('tv-unitesi'), coffeeA = of('sehpa');
  return items.map(({ alias, category }) => {
    if (category === 'yemek-masasi') return { item: alias, zone: 'z-ne' };
    if (category === 'sandalye') {
      const n = chairs.indexOf(alias);
      return n < 2 && tableAlias ? { item: alias, beside: { itemId: tableAlias, side: n ? 'right' : 'left', gapM: 0.1 }, zone: 'z-ne' } : { item: alias, zone: 'z-ne' };
    }
    if (call === 0) {
      if (category === 'kanepe') return { item: alias, facing: unitA, zone: 'z-centre' };
      if (category === 'tv-unitesi') return { item: alias, against: { wallIndex: 3 }, facing: sofaA };
      if (category === 'sehpa') return { item: alias, zone: 'z-centre' };
      if (category === 'televizyon') return { item: alias, onSurface: unitA };
      if (category === 'hali') return { item: alias, under: [sofaA] };
    }
    if (category === 'kanepe') return { item: alias, against: { wallIndex: 2 }, centeredOn: { type: 'zone', zoneId: 'z-sw' }, facing: unitA };
    if (category === 'tv-unitesi') return { item: alias, against: { wallIndex: 0 }, centeredOn: { type: 'zone', zoneId: 'z-nw' }, facing: sofaA };
    if (category === 'sehpa') return { item: alias, centeredOn: { type: 'zone', zoneId: 'z-sw' }, zone: 'z-sw' };
    if (category === 'televizyon') return { item: alias, onSurface: unitA };
    if (category === 'hali') return { item: alias, under: [sofaA, coffeeA].filter((a): a is string => !!a), zone: 'z-sw' };
    return { item: alias };
  });
}

async function rearrange(start: PlacedItem[], seatingIntent?: 'auto' | 'tv' | 'conversation') {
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
    roomId: uuid(1), designId: uuid(2), userId: 'u', baseVersion: 1, operationId: 'prop-013a8fe84f',
    mode: 'PLACE_ONLY', allowMoveManual: true, room, working, stored: working, priceBand: null, brief: 'arrange this room sensibly',
    startedAt: Date.now(), pinned: [], lease: ai.lease, maxNewItems: null, styles: ['modern'], existingSuggestions: false, roomContext,
    ...(seatingIntent ? { seatingIntent } : {}),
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

/** The captured layout mirrored about x = 2.5 (sofa on the east wall, TV on the west wall); the door and window are unchanged. */
const mirrored: PlacedItem[] = captured.map((i) => ({ ...i, position: { ...i.position, x: 5 - i.position.x }, rotationY: -i.rotationY }));

/** The generator alone on the captured room: the living requests move, the dining group stands fixed at its input poses. */
async function generate(extra: Record<string, unknown>) {
  const world = new World(room);
  world.products.splice(0, world.products.length, ...products);
  world.byId.clear();
  for (const p of products) world.byId.set(p.id, p);
  const catalog = await world.catalog.catalogForProductIds(products.map((p) => p.id));
  for (const id of [table, coffee, unit]) catalog.dims.get(id)!.carriesItems = true;
  const living = captured.filter((i) => ![table, chair].includes(i.productId));
  const input = {
    room, scene: { ...emptyScene(uuid(1)), items: [...spots, ...captured] }, products: catalog.dims, fixtures: catalog.fixtures,
    requests: living.map((i) => ({ itemId: i.id, productId: i.productId, variantId: null, assetVersion: 1, anchor: i.anchor, priority: 5, essential: true })),
    relations: { zones: [], items: [] }, allowMoveManual: true, deviceTier: 'touch' as const,
  } as unknown as LayoutInput;
  return { generation: seatingArchetypesWithReasons(input, { intent: 'auto', ...designRuleOptions().seating, ...extra }), dims: catalog.dims };
}

describe('rearrange: a TV living set next to a dining group (capture 013a8fe84f86bf93)', () => {
  /** Every designer check of a joint plan (owner decision A): numbers in the comments are the reference room's measured values. */
  function expectJointPlan(items: PlacedItem[], dims: ReadonlyMap<string, ProductDims>, events: ProposalTrace[], guardResult = 0) {
    const m = livingMeasures(items, dims);
    const by = (id: string) => items.filter((i) => i.productId === id);
    const shape = (i: PlacedItem) => footprintCorners(footprintOf(i, dims.get(i.productId)!, room.floorPolygon));
    // Sofa front edge to the TV unit front 1.8-3.5 m (2.68), facing the TV straight on, coffee table 0.35-0.50 m (0.35) centred on the sofa axis.
    const sofaFrontToUnit = m.sofaTv - dims.get(sofa)!.depth / 2 - dims.get(unit)!.depth / 2;
    expect(sofaFrontToUnit).toBeGreaterThanOrEqual(1.8);
    expect(sofaFrontToUnit).toBeLessThanOrEqual(3.5);
    expect(m.facing).toBeCloseTo(1, 6);
    expect(m.coffeeGap).toBeGreaterThanOrEqual(0.35 - 1e-6);
    expect(m.coffeeGap).toBeLessThanOrEqual(0.5 + 1e-6);
    expect(m.coffeeLateral).toBeLessThanOrEqual(0.05);
    // TV unit back against the opposite wall (east or west, 3 cm), sofa back either at a wall or floating with a walkway (>= 0.9 m) behind it.
    const s = by(sofa)[0]!, u = by(unit)[0]!, sd = dims.get(sofa)!;
    expect(Math.min(u.position.x, 5 - u.position.x) - dims.get(unit)!.depth / 2).toBeLessThanOrEqual(0.05);
    const back = Math.min(s.position.x, 5 - s.position.x) - sd.depth / 2;
    expect(back <= 0.05 || back >= 0.9 - 1e-6).toBe(true);
    // Rug centred on the sofa axis and under both front legs (0.1 m in from the front edge, +-0.35 x width), at most 0.35 m onto the seat.
    const r = by(rug)[0]!, rd = dims.get(rug)!;
    const f = [Math.sin(s.rotationY), Math.cos(s.rotationY)] as const;
    const rel = [r.position.x - s.position.x, r.position.z - s.position.z] as const;
    expect(Math.abs(rel[0] * f[1] - rel[1] * f[0])).toBeLessThan(1e-6);
    const rugAlong = Math.abs(Math.cos(r.rotationY - s.rotationY)) > 0.5 ? rd.depth : rd.width;
    const along = rel[0] * f[0] + rel[1] * f[1];
    expect(along - rugAlong / 2).toBeLessThanOrEqual(sd.depth / 2 - 0.1 + 1e-6);
    expect(along - rugAlong / 2).toBeGreaterThanOrEqual(sd.depth / 2 - 0.35 - 1e-6);
    // >= 0.9 m between the living zone (rug included) and the dining group (1.55 m), nothing dining in the sofa-to-TV line.
    const dining = items.filter((i) => i.productId === table || i.productId === chair);
    const living = items.filter((i) => [sofa, coffee, unit, rug].includes(i.productId));
    expect(Math.min(...living.flatMap((a) => dining.map((b) => polygonDistance(shape(a), shape(b)))))).toBeGreaterThanOrEqual(0.9 - 1e-6);
    expect(m.sightBlocked).toBe(false);
    // The dining group moved to the entrance end (table centre z 1.45, all of it within z < 2.6) and every chair faces the table (within
    // 30 deg of its centre, the living guard's chairFacing limit; two chairs a side sit 22 deg off the centre).
    const t = by(table)[0]!;
    expect(dining.every((i) => shape(i).every(([, z]) => z <= 2.6 + 1e-6))).toBe(true);
    for (const c of by(chair)) {
      const to = [t.position.x - c.position.x, t.position.z - c.position.z] as const;
      expect((to[0] * Math.sin(c.rotationY) + to[1] * Math.cos(c.rotationY)) / Math.hypot(to[0], to[1])).toBeGreaterThan(Math.cos(Math.PI / 6));
    }
    const record = seatRecord(events)!;
    expect(record).toMatchObject({ outcome: 'COMMITTED', group: 'mixed', groups: { dining: { outcome: 'GENERATED' }, seating: { outcome: 'GENERATED' } },
      // D4 (owner decision 2026-12-01): the guard's preferred distance follows the 41" TV (1.56-2.60 m, was 1.8-3.5 m). The captured
      // input's joint plan (unchanged) has its sofa 2.68 m from the TV, 8 cm past 2.60 m: 0.158 (was 0); the mirrored plan stays 0.
      jointZoning: { split: 'z-min:0.4', keptDiningReason: 'NO_FEASIBLE_CANDIDATE', guard: { result: guardResult } } });
    expect(record.jointZoning!.guard.input).toBeGreaterThan(record.jointZoning!.guard.result);
    expect(record.notes).toContain('JOINT_ZONING:z-min:0.4');
    // The free re-solve with the dining group kept was tried first and rejected by the never-worse guard; the first joint pair then committed.
    expect(record.attempts![0]).toEqual({ rank: 0, reason: 'LIVING_WORSE_THAN_INPUT' });
    expect(record.attempts!.at(-1)!.reason).toBeUndefined();
    expect(hardCheck(events)!.hardCheck).toMatchObject({ passed: true, validation: { ok: true, issues: [] }, unreachableOpeningIds: [] });
    return m;
  }

  it('joint zoning: no living group fits beside the kept dining group, so both move (dining at the entrance end, living at the window end)', async () => {
    const { core, events, dims } = await rearrange(captured);
    const items = core.scene.items;
    expect(core.unplaced).toEqual([]);
    expect(items.map((i) => i.id).sort()).toEqual([...spots, ...captured].map((i) => i.id).sort());
    // Before (FALLBACK_INPUT_KEPT): sofa on the west wall 3.64 m front to front from the TV, the dining group in the middle 0.09 m from the rug.
    // After: table (2.65, 1.45) with its chairs at the door end, sofa (1.41, 4.875) floating 0.93 m off the west wall, TV unit on the east wall.
    expectJointPlan(items, dims, events, 0.158);
    expect(items.filter((i) => i.anchor !== 'CEILING')).toHaveLength(10);
  });

  it('joint zoning works for the mirrored input as well (sofa east, TV west)', async () => {
    const { core, events, dims } = await rearrange(mirrored);
    expect(core.unplaced).toEqual([]);
    expect(core.scene.items.map((i) => i.id).sort()).toEqual([...spots, ...mirrored].map((i) => i.id).sort());
    expectJointPlan(core.scene.items, dims, events);
  });

  it('a room that is already zoned stays unchanged (the joint result as input: the kept-dining plan keeps it)', async () => {
    const first = await rearrange(captured);
    const zoned = first.core.scene.items.filter((i) => i.anchor !== 'CEILING');
    const { core, events } = await rearrange(zoned);
    const pose = (i: PlacedItem) => [i.id, i.position.x, i.position.y, i.position.z, i.rotationY];
    expect(core.unplaced).toEqual([]);
    expect(core.scene.items.filter((i) => i.anchor !== 'CEILING').map(pose).sort()).toEqual(zoned.map(pose).sort());
    const record = seatRecord(events)!;
    expect(record.jointZoning).toBeUndefined();
    expect(record.notes ?? []).not.toContainEqual(expect.stringMatching(/^JOINT_ZONING/));
    expect(hardCheck(events)!.hardCheck).toMatchObject({ passed: true, validation: { ok: true }, unreachableOpeningIds: [] });
  });

  it('rug limit (RUG_PAST_GROUP_M 0.5 m a side): the 2.44 x 1.53 m rug now fits one 1.99 m sofa strictly (no rugRule, no soft pass)', async () => {
    const { generation, dims } = await generate({});
    // Under the old group + 0.3 m limit every proposal died on the rug and only the soft pass produced candidates (rugRule 3).
    expect(generation.candidates.length).toBeGreaterThan(0);
    const best = generation.candidates[0]!;
    expect(best.costs.rugRule).toBe(0);
    // Centred on the sofa axis, under both front legs, at most 0.35 m onto the seat.
    const by = (id: string) => best.items.find((i) => i.productId === id)!;
    const s = by(sofa), r = by(rug), sd = dims.get(sofa)!;
    const f = [Math.sin(s.rotationY), Math.cos(s.rotationY)] as const;
    const rel = [r.position.x - s.position.x, r.position.z - s.position.z] as const;
    expect(Math.abs(rel[0] * f[1] - rel[1] * f[0])).toBeLessThan(1e-6);
    const rugAlong = Math.abs(Math.cos(r.rotationY - s.rotationY)) > 0.5 ? dims.get(rug)!.depth : dims.get(rug)!.width;
    const along = rel[0] * f[0] + rel[1] * f[1];
    expect(along - rugAlong / 2).toBeLessThanOrEqual(sd.depth / 2 - 0.1 + 1e-6);
    expect(along - rugAlong / 2).toBeGreaterThanOrEqual(sd.depth / 2 - 0.35 - 1e-6);
  });

  it('with the dining zone option every candidate keeps 0.9 m to the dining group and nothing fits this room', async () => {
    const { generation } = await generate({ diningZone: { clearanceM: 0.9 } });
    expect(generation.reasons).toEqual(['NO_FEASIBLE_CANDIDATE']);
    expect(generation.rejected.diningZoneClear).toBeGreaterThan(0);
    // Without the clearance (0 m) the sight-line rule still applies: no accepted candidate watches TV across a dining table or chair.
    const loose = await generate({ diningZone: { clearanceM: 0 } });
    expect(loose.generation.candidates.length).toBeGreaterThan(0);
    for (const c of loose.generation.candidates) {
      const items = [...captured.filter((i) => [table, chair].includes(i.productId)), ...c.items];
      expect(livingMeasures(items, loose.dims).sightBlocked).toBe(false);
    }
  });
  it('AI-29 seatingIntent from the request reaches the seating plan: absent = auto (resolved to tv with a TV unit), conversation is recorded as asked and resolved', async () => {
    const auto = seatRecord((await rearrange(captured)).events);
    expect(auto).toMatchObject({ requested: 'auto', intent: 'tv' });
    const asked = seatRecord((await rearrange(captured, 'conversation')).events);
    expect(asked).toMatchObject({ requested: 'conversation', intent: 'conversation' });
  });
});
