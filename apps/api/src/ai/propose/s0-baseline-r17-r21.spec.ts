import { summarizeCost, type PricedProduct } from '@keyif/scene-engine';
import { emptyScene, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { FakeAi, FakeUsage, World, uuid, type Responder } from './__fixtures__/world';
import { guardFloorLamps } from './lamp-guard';
import { ProposalPipeline, inlineLayoutRunner, type PipelineInput } from './pipeline';
import { DEFAULT_OPTIONS } from './stage-runner';

/**
 * RD S0 baseline, cases R17-R21 of Renoda-AI/04-cases.csv, on the RD-04 snapshot (517d5d941). Provider-free: every AI stage output is
 * scripted (FakeAi); the catalogue is the in-memory `World`. Oracles read the request bodies (what the brief stage and the pipeline were
 * sent) and the final scene / proposal; never the pipeline's own success flags.
 *
 * Passing behaviour is a normal test. A reproduced gap is `it.fails(...)` with the case id and the measured value in the comment (the
 * suite stays green while the gap exists; the test flips red the day the gap is fixed, which is the signal to turn it into a normal test).
 * Four questions are asserted by separate tests: room produced / every requested item present / usable at destination / authorised to apply.
 */

// ── scripted stages ─────────────────────────────────────────────────────────────────────────────────────────────────────

type Slot = { category: string; surfaceTarget?: string; count?: number; priority?: number; mustHave?: boolean; named?: boolean };
const briefOut = (slots: Slot[]) => ({
  onTopic: true, roomType: 'LIVING', style: ['modern'], palette: { tone: 'LIGHT', warmth: 'NEUTRAL', accents: ['gri'] }, lighting: 'WARM_EVENING', baseboard: true,
  budgetShare: { floor: 0.1, wall: 0.05, ceiling: 0.02, openings: 0.08, lighting: 0.1, furniture: 0.55, appliance: 0, textile: 0.1 },
  slots: slots.map((s) => ({ surfaceTarget: 'NONE', count: 1, priority: 3, mustHave: false, named: false, colours: [], ...s })), summary: 'Sakin bir salon.', unmet: [],
});
/** The most expensive candidate of every slot: forces the server-side budget to do the work. */
const pickDearest: Responder = (request) => {
  const data = JSON.parse((request.messages[0]!.content[1] as { text: string }).text.split('\n')[1]!) as { candidates: Record<string, { c: string; priceTry: number }[]> };
  return { picks: Object.entries(data.candidates).map(([slotId, rows]) => ({ slotId, choice: [...rows].sort((a, b) => b.priceTry - a.priceTry)[0]!.c, variant: 'base', reason: 'STYLE_MATCH', note: '' })) };
};
/** Relations of the new items: wall furniture on free walls, rug under the first existing sofa, everything else beside a wall. */
const relations: Responder = (request) => {
  const t = JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as { items: { alias: string; category: string }[]; fixed?: { alias: string; category: string }[] };
  const sofa = (t.fixed ?? []).find((f) => f.category === 'kanepe')?.alias;
  const east = t.items.filter((i) => i.category === 'tv-unitesi');
  return { relations: t.items.map((i, n) => (i.category === 'hali' && sofa ? { item: i.alias, under: [sofa] }
    : i.category === 'sehpa' && sofa ? { item: i.alias, centeredOn: { type: 'item', itemId: sofa } }
    : { item: i.alias, against: { wallIndex: east.includes(i) ? 1 : n % 2 ? 1 : 2 } })) };
};

const PI = Math.PI;
const pose = (i: PlacedItem) => ({ x: i.position.x, y: i.position.y, z: i.position.z, rotationY: i.rotationY, anchor: i.anchor, wallIndex: i.wallIndex, parentItemId: i.parentItemId ?? null });

interface Rig { world: World; ai: FakeAi; pipeline: ProposalPipeline }
function rig(slots: Slot[], world = new World()): Rig {
  const usage = new FakeUsage();
  const ai = new FakeAi(usage, { brief: () => briefOut(slots), selection: pickDearest, relations, 'layout-repair': () => ({ relations: [] }) });
  const pipeline = new ProposalPipeline({ ai, usage, candidates: world.candidates, products: world.productsPort as never, layout: inlineLayoutRunner, model: usage.model, catalog: world.catalog } as never,
    { ...DEFAULT_OPTIONS, notes: false, existingSuggestions: false });
  return { world, ai, pipeline };
}

const roomId = uuid(1);
const lease = { subject: 'user:u1', renew: async () => undefined, release: async () => undefined };
const inputOf = (world: World, working: SceneDocument, over: Partial<PipelineInput>): PipelineInput => ({
  roomId, userId: 'u1', designId: uuid(2), baseVersion: 3, operationId: 'prop-0123456789ab', lease, startedAt: Date.now(), mode: 'FULL_ROOM', brief: 'salon',
  priceBand: null, allowMoveManual: false, pinned: [], room: world.room, working, stored: working, maxNewItems: 15, styles: ['modern'],
  finalChecks: async () => undefined, ...over,
}) as PipelineInput;
/** RD-4 env AI_ROOM_COMPLETENESS=on, as `AiProposeService` sets it for FULL_ROOM. */
const completeness = (world: World): Partial<PipelineInput> => ({ roomCompleteness: true, catalogueCategories: [...new Set(world.products.map((p) => p.category))] });

const item = (id: string, productId: string, x: number, z: number, rotationY: number, origin: 'AI' | 'MANUAL', extra: Partial<PlacedItem> = {}): PlacedItem =>
  ({ id, productId, variantId: null, assetVersion: 2, position: { x, y: 0, z }, rotationY, anchor: 'FLOOR', origin, ...extra }) as PlacedItem;

/**
 * A furnished living room (5.4 x 4.2 m template, door north wall, window south wall): a manual sofa on the west wall, a manual lamp and a
 * lamp left by an earlier AI run, both stranded far from seating and walls, plus existing floor and wall finishes.
 */
function furnished(world: World, extra: PlacedItem[] = []): SceneDocument {
  const p = (c: string, i = 0) => world.product(c, i);
  return {
    ...emptyScene(roomId), floor: { key: 'floor/ceviz', productId: p('parke', 1).id }, defaultWall: { key: 'wall/gri', productId: p('boya', 1).id },
    items: [
      item('ex-sofa', p('kanepe').id, 0.6, 2.6, PI / 2, 'MANUAL'),
      item('ex-lamp-ai', p('lambader').id, 3.6, 1.8, 0, 'AI'),
      item('ex-lamp-manual', p('lambader').id, 4.2, 3.0, 0, 'MANUAL'),
      ...extra,
    ],
  };
}

// ── independent oracles ─────────────────────────────────────────────────────────────────────────────────────────────────

const pricedMap = async (world: World, scenes: SceneDocument[]): Promise<ReadonlyMap<string, PricedProduct>> =>
  (await world.catalog.catalogForProductIds([...scenes.flatMap((s) => s.items.map((i) => i.productId)), ...world.products.map((p) => p.id)])).priced;
const unitPrice = (w: World, productId: string, variantId: string | null): number => {
  const p = w.byId.get(productId)!;
  return p.price + (variantId ? (p.variants ?? []).find((v) => v.id === variantId)?.delta ?? 0 : 0);
};
const finishKey = (r: SceneDocument['floor'] | undefined) => (r ? `${r.productId ?? ''}|${r.variantId ?? ''}|${r.key}` : '');
/** The finishes of `after` that differ from `before`, as a scene `summarizeCost` can price (surfaces only). */
const changedFinishes = (before: SceneDocument, after: SceneDocument): SceneDocument => ({
  ...emptyScene(roomId),
  ...(finishKey(after.floor) !== finishKey(before.floor) ? { floor: after.floor } : {}),
  ...(finishKey(after.defaultWall) !== finishKey(before.defaultWall) ? { defaultWall: after.defaultWall } : {}),
  ...(after.ceiling && finishKey(after.ceiling) !== finishKey(before.ceiling) ? { ceiling: after.ceiling } : {}),
});
/** Gross charge of everything `after` adds over `before`: new items x (price + variant), new opening products, changed finishes (surface quantities by summarizeCost). No removal offsets. */
async function grossNewCharge(world: World, before: SceneDocument, after: SceneDocument): Promise<number> {
  const known = new Set(before.items.map((i) => i.id));
  const items = after.items.filter((i) => !known.has(i.id)).reduce((n, i) => n + unitPrice(world, i.productId, i.variantId), 0);
  const beforeOpenings = new Set(before.openings.map((o) => `${o.openingId}|${o.productId}|${o.variantId ?? ''}`));
  const openings = after.openings.filter((o) => !beforeOpenings.has(`${o.openingId}|${o.productId}|${o.variantId ?? ''}`)).reduce((n, o) => n + unitPrice(world, o.productId ?? '', o.variantId ?? null), 0);
  const finishes = summarizeCost(changedFinishes(before, after), await pricedMap(world, [after]), world.room).total;
  return Math.round((items + openings + finishes) * 100) / 100;
}
const categoryOf = (world: World, productId: string) => world.byId.get(productId)?.category;
const addedCategories = (world: World, before: SceneDocument, after: SceneDocument): string[] => {
  const known = new Set(before.items.map((i) => i.id));
  return after.items.filter((i) => !known.has(i.id)).map((i) => categoryOf(world, i.productId)!).sort();
};
/** Existing items that vanished or whose pose / support link differs after the run. */
const disturbed = (before: SceneDocument, after: SceneDocument): { id: string; from?: ReturnType<typeof pose>; to?: ReturnType<typeof pose> }[] => before.items.flatMap((b) => {
  const a = after.items.find((i) => i.id === b.id);
  if (!a) return [{ id: b.id, from: pose(b) }];
  return JSON.stringify(pose(a)) === JSON.stringify(pose(b)) ? [] : [{ id: b.id, from: pose(b), to: pose(a) }];
});
/** What the brief stage was sent: block 1 (trusted, JSON) and block 2 (the user's text, untrusted). */
const briefRequest = (r: Rig) => {
  const content = r.ai.calls.find((c) => c.feature === 'brief')!.request.messages[0]!.content as unknown as { text: string }[];
  return { trusted: JSON.parse(content[0]!.text) as Record<string, unknown>, untrusted: content[1]!.text };
};

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// R17  "Sadece yeni alacaklarım en fazla 90.000 TL olsun. Zemini koru."   cap 90 000 on NEW purchases; floor identical
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
describe('R17 cap on new purchases only, floor kept (furnished room, selected products and a wall finish near the cap)', () => {
  const CAP = 90_000;
  const BRIEF = 'Sadece yeni alacaklarım en fazla 90.000 TL olsun. Zemini koru.';
  // The model honours "Zemini koru": no floor slot. Dearest picks of tv unit + rug + 2 coffee tables + wall paint exceed the cap, so the server budget must act.
  const slots: Slot[] = [
    { category: 'tv-unitesi', priority: 4 }, { category: 'hali', priority: 3 }, { category: 'sehpa', count: 2, priority: 3 },
    { category: 'boya', surfaceTarget: 'WALL', priority: 2 },
  ];
  const run = async (flag: boolean) => {
    const r = rig(slots);
    const before = furnished(r.world);
    const out = await r.pipeline.run(inputOf(r.world, before, { brief: BRIEF, priceBand: { min: 0, max: CAP }, ...(flag ? completeness(r.world) : {}) }));
    return { r, before, out };
  };

  it('the brief stage is sent the cap as priceBandTry 90 000 and the user text; nothing else carries the cap', async () => {
    const { r } = await run(false);
    const { trusted, untrusted } = briefRequest(r);
    expect(trusted.priceBandTry).toEqual({ min: 0, max: CAP });
    expect(untrusted).toContain('Sadece yeni alacaklarım');
    // No scope field: the pipeline input has {min, max} only, so "new purchases only" is not distinguishable from "whole room" on the wire.
    expect(Object.keys(trusted.priceBandTry as object).sort()).toEqual(['max', 'min']);
  });

  it('flag off (control): gross new charge incl. quantities and the wall finish stays at or below the cap; reported subtotal equals the independent sum', async () => {
    const { r, before, out } = await run(false);
    const gross = await grossNewCharge(r.world, before, out.scene);
    const cats = addedCategories(r.world, before, out.scene);
    expect(cats.filter((c) => c === 'sehpa').length).toBeGreaterThanOrEqual(1);
    expect(gross).toBeGreaterThan(0);
    expect(gross).toBeLessThanOrEqual(CAP);
    expect(out.addedTotalTry).toBeCloseTo(gross, 2);
    expect(out.band!.proposalTotal).toBeCloseTo(gross, 2);
    expect(out.band!.max).toBe(CAP);
  });

  it('flag off (control): the floor is identical and every existing item keeps its pose', async () => {
    const { before, out } = await run(false);
    expect(finishKey(out.scene.floor)).toBe(finishKey(before.floor));
    expect(disturbed(before, out.scene)).toEqual([]);
  });

  it('flag on (RD-4 backfill): gross new charge is still at or below the cap', async () => {
    const { r, before, out } = await run(true);
    expect(await grossNewCharge(r.world, before, out.scene)).toBeLessThanOrEqual(CAP);
  });

  // R17 reproduced gap (RD-4 snapshot, flag on): `backfillCore` sees no floor slot in the brief and the existing floor finish is not an input,
  // so it appends a parke FLOOR slot. Measured below in the baseline doc: the floor product changes and its price enters the subtotal.
  it.fails('R17 gap: flag on keeps the floor identical ("Zemini koru")', async () => {
    const { before, out } = await run(true);
    expect(finishKey(out.scene.floor)).toBe(finishKey(before.floor));
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// R18  "Mevcutlar dahil salon toplamı 90.000 TL'yi geçmesin."   whole-room basis incl. existing; unpriced variant -> unknown
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
describe('R18 cap on the whole room including retained furniture (one existing item with an unpriced variant)', () => {
  const CAP = 90_000;
  const slots: Slot[] = [{ category: 'sehpa', priority: 3 }, { category: 'hali', priority: 3 }];
  /** Existing: sofa 58 900 whose variant id is not in the catalogue (unpriced variant), TV unit 14 900. */
  const scene = (world: World) => ({ ...furnished(world), items: [
    item('ex-sofa', world.product('kanepe').id, 0.6, 2.6, PI / 2, 'MANUAL', { variantId: uuid(9999) }),
    item('ex-tv', world.product('tv-unitesi').id, 3.2, 0.3, 0, 'MANUAL'),
  ] }) as SceneDocument;
  const run = async () => {
    const r = rig(slots);
    const before = scene(r.world);
    // What a client can send for this request: the same {min, max} as any cap. There is no field for the basis.
    const out = await r.pipeline.run(inputOf(r.world, before, { brief: "Mevcutlar dahil salon toplamı 90.000 TL'yi geçmesin.", priceBand: { min: 0, max: CAP } }));
    return { r, before, out };
  };
  /** Whole-room value by hand: existing items at list price (+ known variant delta) + new items + both finishes by summarizeCost. */
  const roomTotal = async (r: Rig, s: SceneDocument) => {
    const items = s.items.reduce((n, i) => n + unitPrice(r.world, i.productId, i.variantId), 0);
    const finishes = summarizeCost({ ...emptyScene(roomId), floor: s.floor, defaultWall: s.defaultWall, ceiling: s.ceiling }, await pricedMap(r.world, [s]), r.world.room).total;
    return Math.round((items + finishes) * 100) / 100;
  };

  it('control: new purchases and whole-room cost are reported separately (not conflated) and the response cost covers the complete room', async () => {
    const { r, before, out } = await run();
    const gross = await grossNewCharge(r.world, before, out.scene);
    const room = await roomTotal(r, out.scene);
    expect(out.addedTotalTry).toBeCloseTo(gross, 2);
    expect(out.cost.total).toBeCloseTo(room, 0);
    expect(out.cost.total).toBeGreaterThan(out.addedTotalTry!);
  });

  // R18 reproduced gaps. Measured values are in the baseline doc.
  it.fails('R18 gap: a capped proposal never has a whole-room total above the cap (measured: room total > 90 000 while band.withinMax is the literal true)', async () => {
    const { r, out } = await run();
    expect(await roomTotal(r, out.scene)).toBeLessThanOrEqual(CAP);
  });
  it.fails('R18 gap: an existing item with an unknown (unpriced) variant is reported unknown, never priced as the base product (measured: cost.unpriced = [])', async () => {
    const { out } = await run();
    expect(out.cost.unpriced).toContain('ex-sofa');
  });
  it.fails('R18 gap: a priced-less existing item (product absent from the price list) under a whole-room cap: the response must block capped approval, not report withinMax true (measured: unpriced lists it, band.withinMax stays the literal true, no other signal)', async () => {
    const r = rig(slots);
    const base = scene(r.world);
    const before = { ...base, items: [...base.items, item('ex-unknown', r.world.product('lambader').id, 4.2, 3.0, 0, 'MANUAL')] } as SceneDocument;
    // The catalogue port stops knowing the product: its price is unknown, as for a delisted or vendor-hidden product.
    const original = r.world.catalog.catalogForProductIds;
    r.world.catalog.catalogForProductIds = async (ids) => { const c = await original(ids); c.priced.delete(r.world.product('lambader').id); return c; };
    const out = await r.pipeline.run(inputOf(r.world, before, { brief: "Mevcutlar dahil salon toplamı 90.000 TL'yi geçmesin.", priceBand: { min: 0, max: CAP } }));
    expect(out.cost.unpriced).toContain('ex-unknown');
    // the oracle: unknown required price + a cap => no approvable verdict. The response has band.withinMax === true (literal type) whatever the unknown set is.
    expect((out.band as unknown as { withinMax: unknown }).withinMax).not.toBe(true);
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// R20  "TV ünitesi ve perde ekleme, duvara ve zemine dokunma."   exclusions survive backfill
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
describe('R20 exclusions: no TV unit, no curtain, walls and floor untouched (furnished LIVING with a window and finishes)', () => {
  const BRIEF = 'TV ünitesi ve perde ekleme, duvara ve zemine dokunma.';
  // The model obeys the exclusions: it plans only a coffee table and a rug.
  const slots: Slot[] = [{ category: 'sehpa', priority: 4 }, { category: 'hali', priority: 3 }];
  const run = async (flag: boolean) => {
    const r = rig(slots);
    const before = furnished(r.world);
    const out = await r.pipeline.run(inputOf(r.world, before, { brief: BRIEF, ...(flag ? completeness(r.world) : {}) }));
    return { r, before, out };
  };

  it('the user text reaches the brief stage verbatim; no stage receives a typed exclusion (there is no field for it)', async () => {
    const { r } = await run(true);
    const { trusted, untrusted } = briefRequest(r);
    expect(untrusted).toContain('TV ünitesi ve perde ekleme');
    expect(JSON.stringify(trusted)).not.toMatch(/exclu|prohibit|forbid|avoid/i);
    expect(trusted.furnishing).toBe('complete');
  });

  it('flag off (control): room produced, requested coffee table and rug present, no TV unit / curtain, finishes identical, existing items kept', async () => {
    const { r, before, out } = await run(false);
    const cats = addedCategories(r.world, before, out.scene);
    expect(cats).toEqual(['hali', 'sehpa']);
    expect(finishKey(out.scene.floor)).toBe(finishKey(before.floor));
    expect(finishKey(out.scene.defaultWall)).toBe(finishKey(before.defaultWall));
    expect(disturbed(before, out.scene)).toEqual([]);
  });

  it('flag on: room produced and the requested items are present (the exclusion gap is in what else was added, asserted separately)', async () => {
    const { r, before, out } = await run(true);
    const cats = addedCategories(r.world, before, out.scene);
    expect(cats).toEqual(expect.arrayContaining(['hali']));
    expect(out.scene.items.length).toBeGreaterThan(before.items.length);
  });

  // R20 reproduced gaps on the RD-04 snapshot (flag on). Measured: see the baseline doc.
  it.fails('R20 gap: flag on adds no TV unit and no curtain (measured: tv-unitesi placed; perde planned, unplaced NO_FIT in this catalogue)', async () => {
    const { r, before, out } = await run(true);
    const cats = addedCategories(r.world, before, out.scene);
    expect(cats.filter((c) => c === 'tv-unitesi' || c === 'perde')).toEqual([]);
    expect(out.slots.filter((s) => s.category === 'perde' || s.category === 'tv-unitesi')).toEqual([]);
  });
  it.fails('R20 gap: flag on leaves walls and floor untouched ("duvara ve zemine dokunma"; measured: boya + parke FINISH slots, floor/wall products replaced)', async () => {
    const { before, out } = await run(true);
    expect(finishKey(out.scene.floor)).toBe(finishKey(before.floor));
    expect(finishKey(out.scene.defaultWall)).toBe(finishKey(before.defaultWall));
  });
  it('flag on: existing items keep their pose (the exclusion gap does not move furniture other than the AI lamp, see R21)', async () => {
    const { before, out } = await run(true);
    expect(disturbed(before, out.scene).map((d) => d.id).filter((id) => id !== 'ex-lamp-ai')).toEqual([]);
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// R21  "Mevcut eşyalarımı taşıma, sadece bir halı öner."   existing poses fixed through the final post-pass
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
describe('R21 authority: existing AI-origin lamp + manual lamp stay put; only a rug is asked for', () => {
  const BRIEF = 'Mevcut eşyalarımı taşıma, sadece bir halı öner.';
  const slots: Slot[] = [{ category: 'hali', priority: 3 }];
  const run = async (flag: boolean) => {
    const r = rig(slots);
    const before = furnished(r.world);
    const out = await r.pipeline.run(inputOf(r.world, before, { brief: BRIEF, ...(flag ? completeness(r.world) : {}) }));
    return { r, before, out };
  };

  it('flag off (control): rug added, every existing pose and support link identical (AI-origin lamp included)', async () => {
    const { r, before, out } = await run(false);
    expect(addedCategories(r.world, before, out.scene)).toEqual(['hali']);
    expect(disturbed(before, out.scene)).toEqual([]);
  });
  it('flag on (control): the locked manual lamp and the manual sofa keep their pose', async () => {
    const { before, out } = await run(true);
    expect(disturbed(before, out.scene).filter((d) => d.id !== 'ex-lamp-ai')).toEqual([]);
  });
  it('flag on: the rug requested is present (room produced + requested item present)', async () => {
    const { r, before, out } = await run(true);
    expect(addedCategories(r.world, before, out.scene)).toContain('hali');
  });

  // R21 reproduced (RD-04 `guardFloorLamps` selects `origin === 'AI'` without excluding items that existed before the run).
  it.fails('R21 gap: flag on does not move the pre-existing AI-origin lamp (measured: (3.6, 1.8, rot 0) -> (0.33, 1.2, rot 1.57))', async () => {
    const { before, out } = await run(true);
    expect(disturbed(before, out.scene)).toEqual([]);
  });
  it.fails('R21 gap: flag on adds only the rug ("sadece bir halı"; measured: backfill adds tv-unitesi, avize-sarkit, boya and parke finishes)', async () => {
    const { r, before, out } = await run(true);
    expect(addedCategories(r.world, before, out.scene)).toEqual(['hali']);
  });

  // The post-pass in isolation: same pose oracle on `guardFloorLamps` alone (RD-4 lamp-guard.ts).
  describe('guardFloorLamps on its own', () => {
    const world = new World();
    const dims = new Map([...world.products].filter((p) => p.dims).map((p) => [p.id, { productId: p.id, width: p.dims![0], depth: p.dims![1], height: p.dims![2], anchorType: p.anchor!, allowedAnchors: p.allowed!, categorySlug: p.category, fixtureType: p.fixtureType ?? 'NONE' } as never]));
    const before = furnished(world);
    it('control: never touches a MANUAL lamp', () => {
      const manualOnly = { ...before, items: before.items.filter((i) => i.id !== 'ex-lamp-ai') };
      const out = guardFloorLamps(manualOnly, world.room, dims);
      expect(out.moved).toBe(0);
      expect(disturbed(manualOnly, out.scene)).toEqual([]);
    });
    it.fails('R21 gap: an AI-origin lamp that was in the scene BEFORE the run is moved (measured: moved = 1)', () => {
      const out = guardFloorLamps(before, world.room, dims);
      expect(out.moved).toBe(0);
      expect(disturbed(before, out.scene)).toEqual([]);
    });
  });
});
