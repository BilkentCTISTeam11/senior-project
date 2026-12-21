import { validateScene } from '@keyif/scene-engine';
import { emptyScene, RoomDocumentSchema, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LayoutScoreTrace } from './candidate-pool';
import { FakeAi, FakeUsage, World, uuid, type Responder, type WorldProduct } from './__fixtures__/world';
import { ProposalPipeline, inlineLayoutRunner, type LayoutRunner, type PipelineInput } from './pipeline';
import type { ProposalTrace } from './proposal-trace';
import { ProposalResponseSchema, UNPLACED_CODES } from './propose.types';
import { DEFAULT_OPTIONS } from './stage-runner';
import { UNPLACED_WORDS } from './stages/notes';

/**
 * Regression suite for the OPEN BUG from proposal-5c0d1fb3421959ef (run9-furnished):
 * a FULL_ROOM proposal on a furnished living room returned 6 of 7 slots with status UNPLACED
 * while `unplaced[]` was empty.
 *
 * Root cause: when AI_GLOBAL_LAYOUT_SCORE=experimental (or AI_HIERARCHICAL_LAYOUT=experimental)
 * selected `baseline` over `full-room:today` (because every brief slot was optional and the 2
 * placed `puf` items breached the `seating.coffee` floor), `CandidatePool.baselineEntry()` only
 * copied `legacy.result.unplaced` (which was empty since legacy placed all 9 items), dropping
 * every new item without an unplaced entry. `ProposalPipeline.respond()` then marked all 6 object
 * slots UNPLACED without ensuring they had entries in `unplaced[]`.
 */

const AMBIENT_AI_ENV = [
  'AI_SEATING_GROUPS', 'AI_PLACE_VIA_GENERATOR', 'AI_PLACE_MIXED_DINING', 'AI_RELATIONS_CONTEXT', 'AI_SEATING_GENERATOR',
  'AI_DESIGN_RULES', 'AI_DESIGN_RULES_OVERRIDES', 'AI_HIERARCHICAL_LAYOUT', 'AI_GLOBAL_LAYOUT_SCORE', 'AI_RELATION_GRAPH',
  'AI_TARGETED_MOVE', 'AI_TARGETED_EXECUTOR', 'AI_ACTION_PLAN_EXECUTOR', 'AI_PLAN_REPLAN', 'AI_TOOL_RECOVERY', 'AI_SEMANTIC_CORRECTION',
] as const;

beforeEach(() => { for (const key of AMBIENT_AI_ENV) vi.stubEnv(key, ''); });
afterEach(() => { vi.unstubAllEnvs(); });
afterAll(() => { vi.restoreAllMocks(); });

const PI = Math.PI;
const roomId = uuid(1);
const lease = { subject: 'user:u1', renew: async () => undefined, release: async () => undefined };

/** Exact L-shaped living room geometry from proposal-5c0d1fb3421959ef. */
const furnishedLRoom = () => RoomDocumentSchema.parse({
  schemaVersion: 1,
  source: 'TEMPLATE',
  originClass: 'C',
  floorPolygon: [[0, 0], [7, 0], [7, 2.6], [4.6, 2.6], [4.6, 5.4], [2.4, 5.4], [2.4, 2.6], [0, 2.6]],
  ceilingHeight: 2.7,
  openings: [
    { id: 'door', wallIndex: 4, type: 'DOOR', width: 0.9, height: 2.05, sillHeight: 0, offset: 0.65, swing: 'INWARD_LEFT' },
    { id: 'window', wallIndex: 0, type: 'WINDOW', width: 1.4, height: 1.2, sillHeight: 0.9, offset: 2.9, swing: 'NONE' },
  ],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  zones: [],
});

const extraProducts = (): WorldProduct[] => [
  { id: uuid(9101), name: 'Berjer', category: 'berjer', kind: 'OBJECT', price: 12_000, dims: [0.78, 0.91, 0.92], anchor: 'FLOOR', allowed: ['FLOOR'], assetVersion: 1, tags: { style: ['japandi'], colour: ['bej'], material: ['kumaş'] } },
  { id: uuid(9102), name: 'Plafonyer', category: 'plafonyer', kind: 'OBJECT', price: 850, dims: [0.39, 0.39, 0.23], anchor: 'CEILING', allowed: ['CEILING'], assetVersion: 1, fixtureType: 'PENDANT', tags: { style: ['japandi'], colour: ['beyaz'], material: ['kumaş'] } },
  { id: uuid(9103), name: 'Puf Bej', category: 'puf', kind: 'OBJECT', price: 5_800, dims: [0.99, 0.48, 0.48], anchor: 'FLOOR', allowed: ['FLOOR'], assetVersion: 1, tags: { style: ['japandi'], colour: ['bej'], material: ['kumaş', 'ahşap'] } },
  { id: uuid(9104), name: 'Duvar Rafı', category: 'duvar-rafi', kind: 'OBJECT', price: 1_450, dims: [0.95, 0.18, 0.92], anchor: 'WALL', allowed: ['WALL'], assetVersion: 1, tags: { style: ['japandi'], colour: ['ahşap'], material: ['ahşap'] } },
  { id: uuid(9105), name: 'Saksı Bitki', category: 'bitki', kind: 'OBJECT', price: 700, dims: [0.25, 0.25, 0.24], anchor: 'FLOOR', allowed: ['FLOOR', 'SURFACE'], assetVersion: 1, tags: { style: ['japandi'], colour: ['beyaz'], material: ['seramik'] } },
  { id: uuid(9106), name: 'Vazo Seti', category: 'vazo-obje', kind: 'OBJECT', price: 1_000, dims: [0.19, 0.09, 0.13], anchor: 'SURFACE', allowed: ['FLOOR', 'WALL', 'SURFACE'], assetVersion: 1, tags: { style: ['japandi'], colour: ['bej'], material: ['seramik'] } },
  { id: uuid(9107), name: 'Tablo', category: 'tablo', kind: 'OBJECT', price: 3_500, dims: [1.22, 0.04, 0.91], anchor: 'WALL', allowed: ['WALL'], assetVersion: 1, tags: { style: ['japandi'], colour: ['bej'], material: ['kumaş'] } },
];

function makeFurnishedWorld(): { world: World; working: SceneDocument; catalogueCategories: string[] } {
  const world = new World(furnishedLRoom());
  for (const p of extraProducts()) {
    world.products.push(p);
    world.byId.set(p.id, p);
  }
  // Allow coffee table & TV unit to host SURFACE decor items, matching proposal-5c0d1fb3421959ef.
  const origCatalog = world.catalog.catalogForProductIds.bind(world.catalog);
  const origEval = world.catalog.evaluate.bind(world.catalog);
  const carries = new Set(['sehpa', 'tv-unitesi']);
  const patchDims = <T extends { dims: Map<string, { categorySlug?: string; carriesItems?: boolean }> }>(snap: T): T => {
    for (const d of snap.dims.values()) if (carries.has(d.categorySlug ?? '')) d.carriesItems = true;
    return snap;
  };
  world.catalog.catalogForProductIds = async (ids) => patchDims(await origCatalog(ids));
  world.catalog.evaluate = async (rid, sc, st) => patchDims(await origEval(rid, sc, st));

  const item = (id: string, cat: string, x: number, z: number, rotationY: number): PlacedItem => ({
    id, productId: world.product(cat).id, variantId: null, assetVersion: world.product(cat).assetVersion ?? 1,
    position: { x, y: 0, z }, rotationY, anchor: 'FLOOR', origin: 'MANUAL',
  });
  const working: SceneDocument = {
    ...emptyScene(roomId),
    floor: { key: 'floor/oak-light' },
    defaultWall: { key: 'wall/paint-white' },
    items: [
      item('arm-a', 'berjer', 3.075, 2.7, PI / 2),
      item('coffee', 'sehpa', 3.075, 1.35, PI / 2),
      item('lamp-a', 'lambader', 4.375, 2.625, 0),
      item('lamp-b', 'lambader', 4.375, 3.125, 0),
      item('rug', 'hali', 1.875, 1.35, PI / 2),
      item('sofa', 'kanepe', 1.875, 1.35, PI / 2),
      item('tv', 'tv-unitesi', 5.18, 1.35, -PI / 2),
    ],
  };
  // Omit `perde` from live categories to mirror `droppedUnavailable: 1` in proposal-5c0d1fb3421959ef.
  const catalogueCategories = [...new Set(world.products.map((p) => p.category))].filter((c) => c !== 'perde');
  return { world, working, catalogueCategories };
}

const pickFirst: Responder = (request) => {
  const data = JSON.parse((request.messages[0]!.content[1] as { text: string }).text.split('\n')[1]!) as { candidates: Record<string, { c: string }[]> };
  return { picks: Object.entries(data.candidates).map(([slotId, rows]) => ({ slotId, choice: rows[0]!.c, variant: 'base', reason: 'STYLE_MATCH', note: '' })) };
};

const inputOf = (world: World, working: SceneDocument, over: Partial<PipelineInput> = {}): PipelineInput => ({
  roomId, userId: 'u1', designId: uuid(2), baseVersion: 1, operationId: 'prop-5c0d1fb3421959ef', lease, startedAt: Date.now(),
  mode: 'FULL_ROOM', brief: 'Salonu japandi tarzında yeniden tasarla ama TV ünitesi ekleme, zemine dokunma',
  priceBand: null, allowMoveManual: false, pinned: [], room: world.room, working, stored: working, maxNewItems: 15,
  styles: ['japandi'], finalChecks: async () => undefined, ...over,
}) as PipelineInput;

describe('UNPLACED slots <-> unplaced[] invariant (proposal-5c0d1fb3421959ef regression)', () => {
  it('reproduces the furnished living-room baseline-win shape: every UNPLACED slot carries honest unplaced[] entries with a UI-displayable reason', async () => {
    vi.stubEnv('AI_GLOBAL_LAYOUT_SCORE', 'experimental');
    vi.stubEnv('AI_SEATING_GROUPS', 'true');
    const { world, working, catalogueCategories } = makeFurnishedWorld();
    const usage = new FakeUsage();
    const traces: ProposalTrace[] = [];

    const ai = new FakeAi(usage, {
      brief: () => ({
        onTopic: true, roomType: 'LIVING', style: ['japandi'], palette: { tone: 'LIGHT', warmth: 'NEUTRAL', accents: ['bej'] },
        lighting: 'WARM_EVENING', baseboard: true,
        budgetShare: { floor: 0.02, wall: 0.12, ceiling: 0.03, openings: 0.02, lighting: 0.13, furniture: 0.4, appliance: 0, textile: 0.28 },
        slots: [
          { category: 'boya', surfaceTarget: 'WALL', count: 1, priority: 4, mustHave: false, named: false, colours: ['bej'] },
          { category: 'plafonyer', surfaceTarget: 'NONE', count: 1, priority: 3, mustHave: false, named: false, colours: [] },
          { category: 'puf', surfaceTarget: 'NONE', count: 2, priority: 3, mustHave: false, named: false, colours: [] },
          { category: 'duvar-rafi', surfaceTarget: 'NONE', count: 1, priority: 2, mustHave: false, named: false, colours: [] },
          { category: 'bitki', surfaceTarget: 'NONE', count: 2, priority: 3, mustHave: false, named: false, colours: [] },
          { category: 'vazo-obje', surfaceTarget: 'NONE', count: 2, priority: 2, mustHave: false, named: false, colours: [] },
          { category: 'tablo', surfaceTarget: 'NONE', count: 1, priority: 2, mustHave: false, named: false, colours: [] },
          { category: 'perde', surfaceTarget: 'NONE', count: 1, priority: 3, mustHave: false, named: false, colours: [] },
        ],
        summary: 'Japandi tarzında sakin bir salon.', unmet: [],
      }),
      selection: pickFirst,
      relations: (request) => {
        const t = JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as {
          items: { alias: string; category: string }[]; fixed?: { alias: string; category: string }[];
        };
        const coffee = (t.fixed ?? []).find((f) => f.category === 'sehpa')?.alias;
        const tv = (t.fixed ?? []).find((f) => f.category === 'tv-unitesi')?.alias;
        const pufs = t.items.filter((i) => i.category === 'puf');
        return {
          relations: t.items.map((i) => {
            if (i.category === 'plafonyer') return { item: i.alias };
            if (i === pufs[0]) return { item: i.alias, zone: 'z-ne' };
            if (i === pufs[1]) return { item: i.alias, beside: { itemId: pufs[0]!.alias, side: 'right', gapM: 0.1 } };
            if (i.category === 'duvar-rafi') return { item: i.alias, against: { wallIndex: 1 } };
            if (i.category === 'bitki' && coffee) return { item: i.alias, onSurface: coffee };
            if (i.category === 'vazo-obje' && tv) return { item: i.alias, onSurface: tv };
            if (i.category === 'tablo') return { item: i.alias, against: { wallIndex: 7 }, centeredOn: { type: 'wall', wallIndex: 7 } };
            return { item: i.alias };
          }),
        };
      },
      'layout-repair': () => ({ relations: [] }),
    });

    const pipeline = new ProposalPipeline({
      ai, usage, candidates: world.candidates, products: world.productsPort as never,
      layout: inlineLayoutRunner, model: usage.model, catalog: world.catalog,
      observe: { proposal: (e: ProposalTrace) => traces.push(e) },
    } as never, { ...DEFAULT_OPTIONS, notes: false, existingSuggestions: false });

    const out = await pipeline.run(inputOf(world, working, { roomCompleteness: true, catalogueCategories }));

    // Verify we reproduced the exact candidate-pool baseline-win path from proposal-5c0d1fb3421959ef.
    const hardCheck = traces.find((e) => e.phase === 'hard-check') as { layoutScore?: LayoutScoreTrace } | undefined;
    expect(hardCheck?.layoutScore?.changed).toBe(true);
    expect(hardCheck?.layoutScore?.decidedBy).toBe('floor');
    const winnerCand = hardCheck?.layoutScore?.candidates.find((c) => c.id === hardCheck.layoutScore!.winner);
    expect(winnerCand?.baseline).toBe(true);

    // Wall paint is FINISH; all 6 object slots are UNPLACED.
    expect(out.slots.filter((s) => s.status === 'FINISH').map((s) => s.category)).toEqual(['boya']);
    const unplacedSlots = out.slots.filter((s) => s.status === 'UNPLACED');
    expect(unplacedSlots).toHaveLength(6);

    // Every UNPLACED slot must be represented in `unplaced[]` with a valid UI-displayable reason (no empty `unplaced[]`).
    expect(ProposalResponseSchema.shape.unplaced.safeParse(out.unplaced).success).toBe(true);
    expect(out.unplaced).toHaveLength(9); // 1+2+1+2+2+1 = 9 unplaced instances across the 6 slots
    const expectedCountByCategory: Record<string, number> = { plafonyer: 1, puf: 2, 'duvar-rafi': 1, bitki: 2, 'vazo-obje': 2, tablo: 1 };
    for (const slot of unplacedSlots) {
      const entries = out.unplaced.filter((u) => u.slotId === slot.slotId);
      expect(entries).toHaveLength(expectedCountByCategory[slot.category]!);
      for (const entry of entries) {
        expect(UNPLACED_CODES).toContain(entry.reason);
        expect(UNPLACED_WORDS[entry.reason]).toBeTruthy();
        expect(entry.itemId).toBeTruthy();
        expect(entry.explanation?.tr).toBeTruthy();
      }
    }
    // No duplicate itemIds in `unplaced[]`.
    const itemIds = out.unplaced.map((u) => u.itemId);
    expect(new Set(itemIds).size).toBe(itemIds.length);
  });

  it('respond() invariant: even with layout score off, a layout result omitting picked items with empty unplaced[] still populates unplaced[] for every UNPLACED slot without duplicates', async () => {
    const { world, working, catalogueCategories } = makeFurnishedWorld();
    const usage = new FakeUsage();
    const ai = new FakeAi(usage, {
      brief: () => ({
        onTopic: true, roomType: 'LIVING', style: ['japandi'], palette: { tone: 'LIGHT', warmth: 'NEUTRAL', accents: ['bej'] },
        lighting: 'WARM_EVENING', baseboard: true,
        budgetShare: { floor: 0.1, wall: 0.15, ceiling: 0.05, openings: 0.05, lighting: 0.15, furniture: 0.35, appliance: 0, textile: 0.15 },
        slots: [
          { category: 'boya', surfaceTarget: 'WALL', count: 1, priority: 4, mustHave: false, named: false, colours: [] },
          { category: 'plafonyer', surfaceTarget: 'NONE', count: 1, priority: 3, mustHave: false, named: false, colours: [] },
          { category: 'tablo', surfaceTarget: 'NONE', count: 1, priority: 2, mustHave: false, named: false, colours: [] },
        ],
        summary: 'Sakin salon.', unmet: [],
      }),
      selection: pickFirst,
      relations: (request) => {
        const t = JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as { items: { alias: string }[] };
        return { relations: t.items.map((i) => ({ item: i.alias })) };
      },
      'layout-repair': () => ({ relations: [] }),
    });

    // A misbehaving layout runner that drops all new items yet returns `unplaced: []`.
    const silentDropLayout: LayoutRunner = {
      run: async (req) => ({
        status: 'COMPLETE',
        scene: req.scene,
        placed: [],
        unplaced: [],
        validation: validateScene(req.room, req.scene, req.products),
        unreachableOpeningIds: [],
        relationErrors: [],
        litFixtureItemIds: [],
        unlitFixtureItemIds: [],
        search: { cost: 0, total: 0 },
      }),
    };

    const pipeline = new ProposalPipeline({
      ai, usage, candidates: world.candidates, products: world.productsPort as never,
      layout: silentDropLayout, model: usage.model, catalog: world.catalog,
    } as never, { ...DEFAULT_OPTIONS, notes: false, existingSuggestions: false });

    const out = await pipeline.run(inputOf(world, working, { roomCompleteness: true, catalogueCategories }));
    const unplacedSlots = out.slots.filter((s) => s.status === 'UNPLACED');
    expect(unplacedSlots.map((s) => s.category).sort()).toEqual(['plafonyer', 'tablo']);
    for (const slot of unplacedSlots) {
      const entries = out.unplaced.filter((u) => u.slotId === slot.slotId);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ slotId: slot.slotId, category: slot.category, reason: 'NO_FIT' });
      expect(UNPLACED_WORDS[entries[0]!.reason]).toBeTruthy();
    }
    expect(ProposalResponseSchema.shape.unplaced.safeParse(out.unplaced).success).toBe(true);
  });

  it('RD-4 dropHardCheckOffenders looks up instances by requestId (not alias) and records dropped offenders in unplaced[]', async () => {
    const { world, working, catalogueCategories } = makeFurnishedWorld();
    const usage = new FakeUsage();
    const ai = new FakeAi(usage, {
      brief: () => ({
        onTopic: true, roomType: 'LIVING', style: ['japandi'], palette: { tone: 'LIGHT', warmth: 'NEUTRAL', accents: ['bej'] },
        lighting: 'WARM_EVENING', baseboard: true,
        budgetShare: { floor: 0.1, wall: 0.15, ceiling: 0.05, openings: 0.05, lighting: 0.15, furniture: 0.35, appliance: 0, textile: 0.15 },
        slots: [
          { category: 'boya', surfaceTarget: 'WALL', count: 1, priority: 4, mustHave: false, named: false, colours: [] },
          { category: 'puf', surfaceTarget: 'NONE', count: 1, priority: 3, mustHave: false, named: false, colours: [] },
        ],
        summary: 'Sakin salon.', unmet: [],
      }),
      selection: pickFirst,
      relations: (request) => {
        const t = JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as { items: { alias: string }[] };
        return { relations: t.items.map((i) => ({ item: i.alias })) };
      },
      'layout-repair': () => ({ relations: [] }),
    });

    // Place the new puf outside the room polygon so finalSaveGate emits a BLOCK issue (hard-check offender).
    const overlappingLayout: LayoutRunner = {
      run: async (req) => {
        const r = req.requests[0]!;
        const bad: PlacedItem = {
          id: r.itemId, productId: r.productId, variantId: r.variantId, assetVersion: r.assetVersion,
          anchor: 'FLOOR', origin: 'AI', position: { x: 10, y: 0, z: 10 }, rotationY: 0,
        };
        const scene: SceneDocument = { ...req.scene, items: [...req.scene.items, bad] };
        return {
          status: 'COMPLETE',
          scene,
          placed: [bad],
          unplaced: [],
          validation: { ok: true, issues: [], clearances: [] },
          unreachableOpeningIds: [],
          relationErrors: [],
          litFixtureItemIds: [],
          unlitFixtureItemIds: [],
          search: { cost: 0, total: 0 },
        };
      },
    };

    const pipeline = new ProposalPipeline({
      ai, usage, candidates: world.candidates, products: world.productsPort as never,
      layout: overlappingLayout, model: usage.model, catalog: world.catalog,
    } as never, { ...DEFAULT_OPTIONS, notes: false, existingSuggestions: false });

    const out = await pipeline.run(inputOf(world, working, { roomCompleteness: true, catalogueCategories }));
    const pufSlot = out.slots.find((s) => s.category === 'puf')!;
    expect(pufSlot.status).toBe('UNPLACED');
    const entries = out.unplaced.filter((u) => u.slotId === pufSlot.slotId);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ slotId: pufSlot.slotId, category: 'puf', reason: 'NO_FIT' });
    expect(entries[0]!.issueCodes.length).toBeGreaterThan(0);
    expect(ProposalResponseSchema.shape.unplaced.safeParse(out.unplaced).success).toBe(true);
  });
});
