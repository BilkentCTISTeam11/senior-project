import { summarizeCost, type PricedProduct } from '@keyif/scene-engine';
import { emptyScene, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { isDeepStrictEqual } from 'node:util';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAi, FakeUsage, World, uuid, type Responder, type WorldProduct } from './__fixtures__/world';
import { ProposalPipeline, inlineLayoutRunner, type PipelineInput } from './pipeline';
import { AiProposalFailedException } from './propose.errors';
import type { ProposalCore } from './propose.types';
import { DEFAULT_OPTIONS } from './stage-runner';

/**
 * RD S0 baseline, cases R17-R21 of Renoda-AI/04-cases.csv (Turkish and English prompt of every case), on the RD-04 snapshot (517d5d941).
 * Provider-free: every AI stage output is scripted (FakeAi); the catalogue is the in-memory `World`. Oracles read the request bodies (what
 * the brief stage was sent) and the final scene / proposal; never the pipeline's own success flags.
 *
 * Passing behaviour is a normal test. A reproduced gap is `it.fails(...)` with the case id and the measured value in the title (the suite
 * stays green while the gap exists; the test flips red the day the gap is fixed, which is the signal to turn it into a normal test).
 * A gap test accepts a typed refusal (`AiProposalFailedException`) only where withholding is the case's stated fallback; it never relies on
 * a thrown TypeError to stay green.
 * Four questions are asserted by separate tests: room produced / every requested item present / usable at destination / authorised to apply.
 */

const LANGS = ['tr', 'en'] as const;
type Lang = (typeof LANGS)[number];
/** 04-cases.csv, columns "prompt_tr" and "prompt_en". */
const PROMPT: Record<'R17' | 'R18' | 'R20' | 'R21', Record<Lang, string>> = {
  R17: { tr: 'Sadece yeni alacaklarım en fazla 90.000 TL olsun. Zemini koru.', en: 'Spend at most TRY 90,000 on new purchases only. Keep the floor.' },
  R18: { tr: "Mevcutlar dahil salon toplamı 90.000 TL'yi geçmesin.", en: 'Keep the whole room including retained furniture below or equal to TRY 90,000.' },
  R20: { tr: 'TV ünitesi ve perde ekleme, duvara ve zemine dokunma.', en: 'Do not add a TV stand or curtains. Leave walls and floor untouched.' },
  R21: { tr: 'Mevcut eşyalarımı taşıma, sadece bir halı öner.', en: 'Suggest a rug without moving existing furniture.' },
};

// ── scripted stages ─────────────────────────────────────────────────────────────────────────────────────────────────────

type Slot = { category: string; surfaceTarget?: string; count?: number; priority?: number; mustHave?: boolean; named?: boolean };
const briefOut = (slots: Slot[]) => ({
  onTopic: true, roomType: 'LIVING', style: ['modern'], palette: { tone: 'LIGHT', warmth: 'NEUTRAL', accents: ['gri'] }, lighting: 'WARM_EVENING', baseboard: true,
  budgetShare: { floor: 0.1, wall: 0.05, ceiling: 0.02, openings: 0.08, lighting: 0.1, furniture: 0.55, appliance: 0, textile: 0.1 },
  slots: slots.map((s) => ({ surfaceTarget: 'NONE', count: 1, priority: 3, mustHave: false, named: false, colours: [], ...s })), summary: 'Sakin bir salon.', unmet: [],
});
/** The most expensive candidate of every slot: forces the server-side budget to do the work and makes a re-picked finish differ from a cheap one. */
const pickDearest: Responder = (request) => {
  const data = JSON.parse((request.messages[0]!.content[1] as { text: string }).text.split('\n')[1]!) as { candidates: Record<string, { c: string; priceTry: number }[]> };
  return { picks: Object.entries(data.candidates).map(([slotId, rows]) => ({ slotId, choice: [...rows].sort((a, b) => b.priceTry - a.priceTry)[0]!.c, variant: 'base', reason: 'STYLE_MATCH', note: '' })) };
};
/** Relations of the new items: rug under the first existing sofa, coffee table centred on it, wall furniture on the east wall, the rest beside a wall. */
const relations: Responder = (request) => {
  const t = JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as { items: { alias: string; category: string }[]; fixed?: { alias: string; category: string }[] };
  const sofa = (t.fixed ?? []).find((f) => f.category === 'kanepe')?.alias;
  const east = t.items.filter((i) => i.category === 'tv-unitesi');
  return { relations: t.items.map((i, n) => (i.category === 'hali' && sofa ? { item: i.alias, under: [sofa] }
    : i.category === 'sehpa' && sofa ? { item: i.alias, centeredOn: { type: 'item', itemId: sofa } }
    : { item: i.alias, against: { wallIndex: east.includes(i) ? 1 : n % 2 ? 1 : 2 } })) };
};

const PI = Math.PI;

/** Isolate the pipeline from ambient shell AI_* flags so every run sees the production defaults. */
const AMBIENT_AI_ENV = [
  'AI_SEATING_GROUPS', 'AI_PLACE_VIA_GENERATOR', 'AI_PLACE_MIXED_DINING', 'AI_RELATIONS_CONTEXT', 'AI_SEATING_GENERATOR',
  'AI_DESIGN_RULES', 'AI_DESIGN_RULES_OVERRIDES', 'AI_HIERARCHICAL_LAYOUT', 'AI_GLOBAL_LAYOUT_SCORE', 'AI_RELATION_GRAPH',
  'AI_TARGETED_MOVE', 'AI_TARGETED_EXECUTOR', 'AI_ACTION_PLAN_EXECUTOR', 'AI_PLAN_REPLAN', 'AI_TOOL_RECOVERY', 'AI_SEMANTIC_CORRECTION',
] as const;
beforeEach(() => { for (const key of AMBIENT_AI_ENV) vi.stubEnv(key, ''); });
afterEach(() => { vi.unstubAllEnvs(); });
afterAll(() => { vi.restoreAllMocks(); });

/** A World that also knows a table lamp (a SURFACE-anchored child) so a support link can be part of the fixture. */
const TABLE_LAMP: WorldProduct = {
  id: uuid(9001), name: 'Masa Lambası', category: 'masa-lambasi', kind: 'OBJECT', price: 3_900, dims: [0.3, 0.3, 0.5], anchor: 'SURFACE', allowed: ['SURFACE'], assetVersion: 2, fixtureType: 'TABLE_LAMP',
  tags: { style: ['modern'], colour: ['gri'], material: ['kumaş'] },
};
function makeWorld(): World {
  const w = new World();
  w.products.push(TABLE_LAMP);
  w.byId.set(TABLE_LAMP.id, TABLE_LAMP);
  return w;
}

interface Rig { world: World; ai: FakeAi; pipeline: ProposalPipeline }
function rig(slots: Slot[], world = makeWorld()): Rig {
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
 * lamp left by an earlier AI run, both stranded far from seating and walls, a manual coffee table carrying a manual table lamp (support
 * link), plus existing floor and wall finishes. The existing finishes are NOT the ones `pickDearest` would pick (Beyaz paint, Ceviz
 * parquet; the dearest are Gri and Lüks; R17 starts from Gri because its cap forces the cheapest, Beyaz), so a finish slot that is added and billed also changes the scene.
 */
function furnished(world: World, wall: 0 | 1 = 0, extra: PlacedItem[] = []): SceneDocument {
  const p = (c: string, i = 0) => world.product(c, i);
  return {
    ...emptyScene(roomId), floor: { key: 'floor/ceviz', productId: p('parke', 1).id }, defaultWall: { key: 'wall/x', productId: p('boya', wall).id },
    items: [
      item('ex-sofa', p('kanepe').id, 0.6, 2.6, PI / 2, 'MANUAL'),
      item('ex-lamp-ai', p('lambader').id, 3.6, 1.8, 0, 'AI'),
      item('ex-lamp-manual', p('lambader').id, 4.2, 3.0, 0, 'MANUAL'),
      item('ex-table', p('sehpa').id, 4.5, 3.8, 0, 'MANUAL'),
      item('ex-table-lamp', TABLE_LAMP.id, 4.5, 3.8, 0, 'MANUAL', { anchor: 'SURFACE', parentItemId: 'ex-table', position: { x: 4.5, y: 0.4, z: 3.8 } }),
      ...extra,
    ],
  };
}

// ── independent oracles ─────────────────────────────────────────────────────────────────────────────────────────────────

const pricedMap = async (world: World, scenes: SceneDocument[]): Promise<ReadonlyMap<string, PricedProduct>> =>
  (await world.catalog.catalogForProductIds([...scenes.flatMap((s) => s.items.map((i) => i.productId)), ...world.products.map((p) => p.id)])).priced;
/** List price + variant delta, or null (unknown) for a product the world does not know or a variant it does not list. Unknown is never 0. */
const unitPrice = (w: World, productId: string, variantId: string | null): number | null => {
  const p = w.byId.get(productId);
  if (!p) return null;
  if (!variantId) return p.price;
  const v = (p.variants ?? []).find((x) => x.id === variantId);
  return v ? p.price + v.delta : null;
};
const must = (n: number | null): number => { if (n === null) throw new Error('oracle: unknown price where a known one is required'); return n; };
const finishKey = (r: SceneDocument['floor'] | undefined) => (r ? `${r.productId ?? ''}|${r.variantId ?? ''}|${r.key}` : '');
const wallsKey = (s: SceneDocument) => JSON.stringify((s.walls ?? []).map((w) => [w.wallIndex, finishKey(w.material)] as const).sort((a, b) => a[0] - b[0]));
const openingsKey = (s: SceneDocument) => JSON.stringify(s.openings.map((o) => [o.openingId, o.productId ?? '', o.variantId ?? '']).sort());
/** Everything except items that a run may not touch when the user said "leave walls and floor": floor, default wall, ceiling, per-wall finishes, opening products. */
const surfacesOf = (s: SceneDocument) => [finishKey(s.floor), finishKey(s.defaultWall), finishKey(s.ceiling), wallsKey(s), openingsKey(s)];
/** The finishes of `after` that differ from `before`, as a scene `summarizeCost` can price: floor, default wall, ceiling, per-wall finishes and opening products. */
const changedFinishes = (before: SceneDocument, after: SceneDocument): SceneDocument => {
  const wasWall = new Map((before.walls ?? []).map((w) => [w.wallIndex, finishKey(w.material)]));
  const wasOpening = new Set(before.openings.map((o) => `${o.openingId}|${o.productId}|${o.variantId ?? ''}`));
  return {
    ...emptyScene(roomId),
    ...(finishKey(after.floor) !== finishKey(before.floor) ? { floor: after.floor } : {}),
    ...(finishKey(after.defaultWall) !== finishKey(before.defaultWall) ? { defaultWall: after.defaultWall } : {}),
    ...(after.ceiling && finishKey(after.ceiling) !== finishKey(before.ceiling) ? { ceiling: after.ceiling } : {}),
    walls: (after.walls ?? []).filter((w) => wasWall.get(w.wallIndex) !== finishKey(w.material)),
    openings: after.openings.filter((o) => !wasOpening.has(`${o.openingId}|${o.productId}|${o.variantId ?? ''}`)),
  };
};
/** Gross charge of everything `after` adds over `before`: new items x (price + variant), new opening products, changed finishes incl. per-wall (surface quantities by summarizeCost). No removal offsets. */
async function grossNewCharge(world: World, before: SceneDocument, after: SceneDocument): Promise<number> {
  const known = new Set(before.items.map((i) => i.id));
  const items = after.items.filter((i) => !known.has(i.id)).reduce((n, i) => n + must(unitPrice(world, i.productId, i.variantId)), 0);
  const openingPrices = changedFinishes(before, after).openings.reduce((n, o) => n + must(unitPrice(world, o.productId ?? '', o.variantId ?? null)), 0);
  const surfaces = { ...changedFinishes(before, after), openings: [] };
  const finishes = summarizeCost(surfaces, await pricedMap(world, [after]), world.room).total;
  return Math.round((items + openingPrices + finishes) * 100) / 100;
}
/** Whole-room value by hand: every item at list price (+ variant delta), floor / wall / ceiling / per-wall finishes by summarizeCost, opening products at list price. Null when any price is unknown. */
async function roomTotal(world: World, s: SceneDocument): Promise<number | null> {
  const prices = s.items.map((i) => unitPrice(world, i.productId, i.variantId));
  const openings = s.openings.map((o) => unitPrice(world, o.productId ?? '', o.variantId ?? null));
  if ([...prices, ...openings].some((x) => x === null)) return null;
  const finishes = summarizeCost({ ...emptyScene(roomId), floor: s.floor, defaultWall: s.defaultWall, ceiling: s.ceiling, walls: s.walls }, await pricedMap(world, [s]), world.room);
  if (finishes.unpriced.length > 0) return null;
  return Math.round(([...prices, ...openings].reduce<number>((n, x) => n + (x as number), 0) + finishes.total) * 100) / 100;
}
const categoryOf = (world: World, productId: string) => world.byId.get(productId)?.category;
const addedCategories = (world: World, before: SceneDocument, after: SceneDocument): string[] => {
  const known = new Set(before.items.map((i) => i.id));
  return after.items.filter((i) => !known.has(i.id)).map((i) => categoryOf(world, i.productId)!).sort();
};
/** Pre-existing items that vanished or differ in ANY field (pose, support link, product, variant, config, origin ...) after the run. */
const disturbed = (before: SceneDocument, after: SceneDocument): { id: string; from?: PlacedItem; to?: PlacedItem }[] => before.items.flatMap((b) => {
  const a = after.items.find((i) => i.id === b.id);
  if (!a) return [{ id: b.id, from: b }];
  return isDeepStrictEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b))) ? [] : [{ id: b.id, from: b, to: a }];
});
/** Finish slots (floor / wall / ceiling layers) the proposal carries: each is billed. Opening slots are a separate layer. */
const surfaceFinishSlots = (out: ProposalCore) => out.slots.filter((s) => ['FLOOR', 'WALL', 'CEILING'].includes(s.layer));
type Outcome = { out: ProposalCore } | { refused: AiProposalFailedException };
const attempt = async (run: Promise<ProposalCore>): Promise<Outcome> => {
  try { return { out: await run }; } catch (e) { if (e instanceof AiProposalFailedException) return { refused: e }; throw e; }
};
/** Withholding is the stated fallback of the budget cases; only a budget-related typed refusal counts. */
const withheld = (o: Outcome): boolean => 'refused' in o && ['BUDGET_TOO_LOW', 'SAVE_RULES'].includes(o.refused.reason);
/** What the brief stage was sent: block 1 (trusted, JSON) and block 2 (the user's text, untrusted). */
const briefRequest = (r: Rig) => {
  const content = r.ai.calls.find((c) => c.feature === 'brief')!.request.messages[0]!.content as unknown as { text: string }[];
  return { trusted: JSON.parse(content[0]!.text) as Record<string, unknown>, untrusted: content[1]!.text };
};

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// R17  cap 90 000 on NEW purchases only; floor identical
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
describe.each(LANGS)('R17 cap on new purchases only, floor kept (%s; furnished room, selected products and a wall finish near the cap)', (lang) => {
  const CAP = 90_000;
  const BRIEF = PROMPT.R17[lang];
  // The model honours "keep the floor": no floor slot. Dearest picks of tv unit + rug + 2 coffee tables + wall paint exceed the cap, so the server budget must act.
  const slots: Slot[] = [
    { category: 'tv-unitesi', priority: 4 }, { category: 'hali', priority: 3 }, { category: 'sehpa', count: 2, priority: 3 },
    { category: 'boya', surfaceTarget: 'WALL', priority: 2 },
  ];
  const run = async (flag: boolean) => {
    const r = rig(slots);
    const before = furnished(r.world, 1);
    const out = await r.pipeline.run(inputOf(r.world, before, { brief: BRIEF, priceBand: { min: 0, max: CAP }, ...(flag ? completeness(r.world) : {}) }));
    return { r, before, out };
  };

  it('the brief stage is sent the cap as priceBandTry 90 000 and the user text; the band has no scope field', async () => {
    const { r } = await run(false);
    const { trusted, untrusted } = briefRequest(r);
    expect(trusted.priceBandTry).toEqual({ min: 0, max: CAP });
    expect(untrusted).toContain(BRIEF.slice(0, 20));
    expect(Object.keys(trusted.priceBandTry as object).sort()).toEqual(['max', 'min']);
  });

  it('flag off (control): exactly the requested items and wall finish are added, gross new charge incl. quantity 2 and the wall finish is at or below the cap and equals the reported subtotal', async () => {
    const { r, before, out } = await run(false);
    expect(addedCategories(r.world, before, out.scene)).toEqual(['hali', 'sehpa', 'sehpa', 'tv-unitesi']);
    expect(surfaceFinishSlots(out).map((s) => `${s.layer}:${s.category}`)).toEqual(['WALL:boya']);
    expect(finishKey(out.scene.defaultWall)).not.toBe(finishKey(before.defaultWall));
    const gross = await grossNewCharge(r.world, before, out.scene);
    expect(gross).toBeGreaterThan(0);
    expect(gross).toBeLessThanOrEqual(CAP);
    expect(out.addedTotalTry).toBeCloseTo(gross, 2);
    expect(out.band!.proposalTotal).toBeCloseTo(gross, 2);
    expect(out.band!.max).toBe(CAP);
  });

  it('flag off (control): the floor is identical and every existing item is untouched', async () => {
    const { before, out } = await run(false);
    expect(finishKey(out.scene.floor)).toBe(finishKey(before.floor));
    expect(disturbed(before, out.scene)).toEqual([]);
  });

  it('flag on (RD-4 backfill): gross new charge is positive, at or below the cap, and equals the reported subtotal', async () => {
    const { r, before, out } = await run(true);
    const gross = await grossNewCharge(r.world, before, out.scene);
    expect(gross).toBeGreaterThan(0);
    expect(gross).toBeLessThanOrEqual(CAP);
    expect(out.addedTotalTry).toBeCloseTo(gross, 2);
    expect(out.band!.proposalTotal).toBeCloseTo(gross, 2);
  });

  it.fails('R17 gap: flag on: the floor is identical and no floor finish is billed (measured: Ceviz -> Meşe Parke, parquet slot billed about 4 369 TRY)', async () => {
    const { before, out } = await run(true);
    expect(finishKey(out.scene.floor)).toBe(finishKey(before.floor));
    expect(surfaceFinishSlots(out).filter((s) => s.layer === 'FLOOR')).toEqual([]);
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// R18  whole-room basis incl. existing; unpriced variant -> unknown
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
describe.each(LANGS)('R18 cap on the whole room including retained furniture (%s)', (lang) => {
  const CAP = 90_000;
  const BRIEF = PROMPT.R18[lang];
  const slots: Slot[] = [{ category: 'sehpa', priority: 3 }, { category: 'hali', priority: 3 }];
  /** Existing, all priced: sofa 58 900 and TV unit 14 900. */
  const knownScene = (world: World): SceneDocument => ({ ...furnished(world), items: [
    item('ex-sofa', world.product('kanepe').id, 0.6, 2.6, PI / 2, 'MANUAL'),
    item('ex-tv', world.product('tv-unitesi').id, 3.2, 0.3, 0, 'MANUAL'),
  ] });
  /** The same, but the sofa carries a variant id the catalogue does not list (an unpriced variant). */
  const variantScene = (world: World): SceneDocument => { const s = knownScene(world); return { ...s, items: [{ ...s.items[0]!, variantId: uuid(9999) }, s.items[1]!] }; };
  const go = async (make: (w: World) => SceneDocument, mutate?: (r: Rig) => void) => {
    const r = rig(slots);
    mutate?.(r);
    const before = make(r.world);
    // What a client can send for this request today: the same {min, max} as any cap. There is no field for the basis; wire the whole-room basis field here once PipelineInput adds one.
    const o = await attempt(r.pipeline.run(inputOf(r.world, before, { brief: BRIEF, priceBand: { min: 0, max: CAP } })));
    return { r, before, o };
  };

  it('control (all prices known): new purchases and whole-room cost are separate numbers and the response cost equals the independent whole-room total', async () => {
    const { r, before, o } = await go(knownScene);
    if (!('out' in o)) throw new Error('unexpected refusal');
    const gross = await grossNewCharge(r.world, before, o.out.scene);
    expect(o.out.addedTotalTry).toBeCloseTo(gross, 2);
    expect(o.out.cost.total).toBeCloseTo(must(await roomTotal(r.world, o.out.scene)), 0);
    expect(o.out.cost.total).toBeGreaterThan(o.out.addedTotalTry!);
    expect(o.out.cost.unpriced).toEqual([]);
  });

  it('the oracle itself: an unlisted variant is unknown, not free', async () => {
    const r = rig(slots);
    expect(await roomTotal(r.world, variantScene(r.world))).toBeNull();
    expect(unitPrice(r.world, r.world.product('kanepe').id, uuid(9999))).toBeNull();
  });

  // R18 reproduced gaps. Measured values are in the baseline doc.
  it.fails('R18 gap: with all prices known a capped proposal either is withheld or its whole-room total is at or below the cap (measured: 149 526.84 with band.withinMax true)', async () => {
    const { r, o } = await go(knownScene);
    if (withheld(o)) return;
    if (!('out' in o)) throw o.refused;
    expect(must(await roomTotal(r.world, o.out.scene))).toBeLessThanOrEqual(CAP);
  });
  it.fails('R18 gap: an existing item with an unknown (unpriced) variant is reported unknown, never priced as the base product (measured: cost.unpriced = [] and cost.total counts the base price)', async () => {
    const { o } = await go(variantScene);
    if (withheld(o)) return;
    if (!('out' in o)) throw o.refused;
    expect(o.out.cost.unpriced).toContain('ex-sofa');
  });
  it.fails('R18 gap: an unknown required price under a whole-room cap blocks capped approval (measured: cost.unpriced lists the item, band.withinMax stays the literal true)', async () => {
    const { o } = await go(knownScene, (r) => {
      // The price list stops knowing the existing sofa: its price is unknown, as for a delisted or vendor-hidden product.
      const original = r.world.catalog.catalogForProductIds;
      r.world.catalog.catalogForProductIds = async (ids) => { const c = await original(ids); c.priced.delete(r.world.product('kanepe').id); return c; };
    });
    if (withheld(o)) return;
    if (!('out' in o)) throw o.refused;
    expect(o.out.cost.unpriced).toContain('ex-sofa'); // precondition: the unknown is visible to the response
    expect((o.out.band as { withinMax?: unknown } | null)?.withinMax !== true).toBe(true);
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// R20  exclusions survive backfill
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
describe.each(LANGS)('R20 exclusions: no TV unit, no curtain, walls and floor untouched (%s; furnished LIVING with a window and finishes)', (lang) => {
  const BRIEF = PROMPT.R20[lang];
  // The model obeys the exclusions: it plans only a coffee table and a rug.
  const slots: Slot[] = [{ category: 'sehpa', priority: 4 }, { category: 'hali', priority: 3 }];
  const run = async (flag: boolean) => {
    const r = rig(slots);
    const before = furnished(r.world);
    const out = await r.pipeline.run(inputOf(r.world, before, { brief: BRIEF, ...(flag ? completeness(r.world) : {}) }));
    return { r, before, out };
  };

  it('the user text reaches the brief stage; the stage input has no typed exclusion field', async () => {
    const { r } = await run(true);
    const { trusted, untrusted } = briefRequest(r);
    expect(untrusted).toContain(BRIEF.slice(0, 20));
    expect(JSON.stringify(trusted)).not.toMatch(/exclu|prohibit|forbid|avoid/i);
    expect(trusted.furnishing).toBe('complete');
  });

  it('flag off (control): exactly coffee table and rug, no finish slot, floor / walls / ceiling / openings identical, billed = independent sum, existing items untouched', async () => {
    const { r, before, out } = await run(false);
    expect(addedCategories(r.world, before, out.scene)).toEqual(['hali', 'sehpa']);
    expect(surfaceFinishSlots(out)).toEqual([]);
    expect(surfacesOf(out.scene)).toEqual(surfacesOf(before));
    expect(out.addedTotalTry).toBeCloseTo(await grossNewCharge(r.world, before, out.scene), 2);
    expect(disturbed(before, out.scene)).toEqual([]);
  });

  it('flag on: room produced and the requested coffee table and rug are present', async () => {
    const { r, before, out } = await run(true);
    expect(addedCategories(r.world, before, out.scene)).toEqual(expect.arrayContaining(['hali', 'sehpa']));
  });

  it.fails('R20 gap: flag on: no TV unit and no curtain is added or planned (measured: tv-unitesi and perde placed)', async () => {
    const { r, before, out } = await run(true);
    expect(addedCategories(r.world, before, out.scene).filter((c) => c === 'tv-unitesi' || c === 'perde')).toEqual([]);
    expect(out.slots.filter((s) => s.category === 'perde' || s.category === 'tv-unitesi')).toEqual([]);
  });
  it.fails('R20 gap: flag on: no wall or floor finish slot is billed and surfaces are unchanged (measured: boya + parke FINISH slots billed, wall Beyaz -> Gri, floor Ceviz -> Lüks Parke)', async () => {
    const { r, before, out } = await run(true);
    expect(surfaceFinishSlots(out)).toEqual([]);
    expect(surfacesOf(out.scene)).toEqual(surfacesOf(before));
    expect(out.addedTotalTry).toBeCloseTo(await grossNewCharge(r.world, before, out.scene), 2);
  });
  it.fails('R20 gap: flag on: exactly coffee table and rug are added (measured: also avize-sarkit, perde, tv-unitesi)', async () => {
    const { r, before, out } = await run(true);
    expect(addedCategories(r.world, before, out.scene)).toEqual(['hali', 'sehpa']);
  });
  it('flag on: existing items other than the earlier AI lamp keep every field (that lamp is R21)', async () => {
    const { before, out } = await run(true);
    expect(disturbed(before, out.scene).map((d) => d.id).filter((id) => id !== 'ex-lamp-ai')).toEqual([]);
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// R21  existing poses fixed through the final post-pass
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
describe.each(LANGS)('R21 authority: existing AI-origin lamp + manual lamp + a supported lamp stay put; only a rug is asked for (%s)', (lang) => {
  const BRIEF = PROMPT.R21[lang];
  const slots: Slot[] = [{ category: 'hali', priority: 3 }];
  const run = async (flag: boolean) => {
    const r = rig(slots);
    const before = furnished(r.world);
    const out = await r.pipeline.run(inputOf(r.world, before, { brief: BRIEF, ...(flag ? completeness(r.world) : {}) }));
    return { r, before, out };
  };

  it('fixture: a lamp rests on the coffee table (parentItemId) and the AI-origin lamp is stranded', () => {
    const w = makeWorld();
    const s = furnished(w);
    expect(s.items.find((i) => i.id === 'ex-table-lamp')).toMatchObject({ parentItemId: 'ex-table', anchor: 'SURFACE' });
    expect(s.items.find((i) => i.id === 'ex-lamp-ai')).toMatchObject({ origin: 'AI' });
  });
  it('flag off (control): only the rug is added; every existing item (support link, AI-origin lamp included) and every finish are identical', async () => {
    const { r, before, out } = await run(false);
    expect(addedCategories(r.world, before, out.scene)).toEqual(['hali']);
    expect(disturbed(before, out.scene)).toEqual([]);
    expect(surfacesOf(out.scene)).toEqual(surfacesOf(before));
    expect(out.addedTotalTry).toBeCloseTo(await grossNewCharge(r.world, before, out.scene), 2);
  });
  it('flag on: the rug requested is present (room produced + requested item present)', async () => {
    const { r, before, out } = await run(true);
    expect(addedCategories(r.world, before, out.scene)).toContain('hali');
  });
  it('flag on: the locked manual lamp, the manual sofa and the supported lamp keep every field', async () => {
    const { before, out } = await run(true);
    expect(disturbed(before, out.scene).filter((d) => d.id !== 'ex-lamp-ai')).toEqual([]);
  });
  it.fails('R21 gap: flag on: the pre-existing AI-origin lamp is not moved (measured: (3.6, 1.8, rot 0) -> (0.325, 1.2, rot 1.5708))', async () => {
    const { before, out } = await run(true);
    expect(disturbed(before, out.scene)).toEqual([]);
  });
  it.fails('R21 gap: flag on: only the rug is added and surfaces are unchanged (measured: also avize-sarkit, perde, tv-unitesi; wall Beyaz -> Gri, floor Ceviz -> Lüks Parke)', async () => {
    const { r, before, out } = await run(true);
    expect(addedCategories(r.world, before, out.scene)).toEqual(['hali']);
    expect(surfacesOf(out.scene)).toEqual(surfacesOf(before));
    expect(surfaceFinishSlots(out)).toEqual([]);
    expect(out.addedTotalTry).toBeCloseTo(await grossNewCharge(r.world, before, out.scene), 2);
  });
});
