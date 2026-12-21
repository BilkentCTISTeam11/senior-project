import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { QUALITY_RULE_IDS, templateById, type ProductDims } from '@keyif/scene-engine';
import { arrangeIntentOf } from './arrange-intent';
import { FakeAi, FakeUsage, World, uuid, type Responder } from './__fixtures__/world';
import { inlineLayoutRunner, ProposalPipeline, type PipelineInput } from './pipeline';
import { captureSafe, type ProposalTrace } from './proposal-trace';
import { GRAPH_TRACE_CAPS, graphEntitiesOf, RelationGraphRun, relationGraphMode, type GraphTrace } from './relation-graph';
import { DEFAULT_OPTIONS } from './stage-runner';

/*
 * AI-33 Phase 2 (design 7, 8.1): the relation graph shadow. Flag reader; the run in isolation (trace shape, capture-safe, never throws);
 * the pipeline wiring: off -> never built and no `graph` key, shadow without an observer -> not built, shadow with an observer -> the
 * 'hard-check' event carries the trace while the response and every other trace stay byte-identical (I5, I10).
 */
const state = vi.hoisted(() => ({ builds: 0, throwBuild: false }));
vi.mock('@keyif/scene-engine', async (importOriginal) => {
  const real = await importOriginal<typeof import('@keyif/scene-engine')>();
  return {
    ...real,
    buildRelationGraph: (...a: Parameters<typeof real.buildRelationGraph>) => {
      state.builds++;
      if (state.throwBuild) throw new Error('boom');
      return real.buildRelationGraph(...a);
    },
  };
});
afterEach(() => { vi.unstubAllEnvs(); state.builds = 0; state.throwBuild = false; });

describe('relationGraphMode', () => {
  it('off by default; shadow only for "shadow" (trimmed, any case); everything else, including active, is off', () => {
    expect(relationGraphMode({})).toBe('off');
    expect(relationGraphMode({ AI_RELATION_GRAPH: 'shadow' })).toBe('shadow');
    expect(relationGraphMode({ AI_RELATION_GRAPH: ' Shadow ' })).toBe('shadow');
    for (const v of ['', 'off', 'active', 'on', '1', 'true']) expect(relationGraphMode({ AI_RELATION_GRAPH: v })).toBe('off');
  });
});

// -- the run in isolation -----------------------------------------------------------------------------------------------------------------
const PI = Math.PI;
const room = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]], ceilingHeight: 2.7,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [] });
const dims = (productId: string, width: number, depth: number, height: number, categorySlug: string, anchorType: ProductDims['anchorType'] = 'FLOOR'): ProductDims =>
  ({ productId, width, depth, height, anchorType, allowedAnchors: [anchorType], categorySlug, name: `Product name ${productId} hello@example.com` } as ProductDims);
const products = new Map<string, ProductDims>([['sofa', dims('sofa', 2.0, 0.9, 0.85, 'kanepe')], ['unit', { ...dims('unit', 1.6, 0.4, 0.5, 'tv-unitesi'), carriesItems: true }],
  ['tv', dims('tv', 1.2, 0.08, 0.7, 'televizyon', 'SURFACE')], ['coffee', dims('coffee', 1.0, 0.6, 0.4, 'sehpa')]]);
const item = (id: string, productId: string, x: number, z: number, rotationY = 0, extra: Partial<PlacedItem> = {}): PlacedItem =>
  ({ id, productId, variantId: null, assetVersion: 1, anchor: 'FLOOR', origin: 'MANUAL', position: { x, y: 0, z }, rotationY, ...extra }) as PlacedItem;
const living = (sofaRot = PI): PlacedItem[] => [item('sofa', 'sofa', 3, 4.4, sofaRot), item('unit', 'unit', 3, 0.4, 0),
  item('tv', 'tv', 3, 0.4, 0, { anchor: 'SURFACE', parentItemId: 'unit', position: { x: 3, y: 0.5, z: 0.4 } }), item('coffee', 'coffee', 3, 3.2)];
const working: SceneDocument = { ...emptyScene('00000000-0000-4000-8000-000000000001'), items: living(PI / 2) };
const instances = working.items.map((i) => ({ requestId: i.id, productId: i.productId, primaryAnchor: i.anchor, moved: i }));
const runOf = () => new RelationGraphRun(arrangeIntentOf({ mode: 'PLACE_ONLY', allowMoveManual: true, working }, instances), room, products, graphEntitiesOf(working, instances));
const finalScene: SceneDocument = { ...working, items: living() };

describe('RelationGraphRun', () => {
  it('graphEntitiesOf: every working item once (moved instances are their item), plus new instances by request id', () => {
    const entities = graphEntitiesOf(working, [...instances, { requestId: 'ai-x-s1', productId: 'coffee', primaryAnchor: 'FLOOR' }]);
    expect(entities.map((e) => e.id)).toEqual(['sofa', 'unit', 'tv', 'coffee', 'ai-x-s1']);
    expect(entities.find((e) => e.id === 'tv')!.parentItemId).toBe('unit');
  });

  it('finish: the trace has the graph (nodes / roles / edges / groups / unresolved), the unsatisfied edges, the diff and the timings', () => {
    const t = runOf().finish(finalScene, { items: [{ item: 'sofa', facing: 'unit' }] }, undefined, false) as GraphTrace;
    expect(t).toMatchObject({ v: 1, mode: 'shadow' });
    expect('error' in t).toBe(false);
    expect(t.hash).toMatch(/^[0-9a-f]{8}$/);
    expect(t.counts.nodes).toBe(4);
    expect(t.nodes.map((n) => n.id).sort()).toEqual(['coffee', 'sofa', 'tv', 'unit']);
    expect(t.groups).toEqual([expect.objectContaining({ kind: 'seating', anchors: ['sofa'] })]);
    expect(t.edges.length).toBeGreaterThan(0);
    expect(t.edges.every((e) => typeof e.t === 'string' && typeof e.p === 'string')).toBe(true);
    expect(t.diff.unexplained).toEqual([]);
    expect(Object.keys(t.ms).sort()).toEqual(['build', 'evalBaseline', 'evalFinal']);
    // The baseline (sofa facing a side wall) has a floor violation; the final does not.
    expect(t.baseline.floorCount).toBeGreaterThan(0);
    expect(t.final).toMatchObject({ ok: true, floorCount: 0 });
  });

  it('the trace is capture-safe (captureSafe leaves it unchanged) and carries no product name', () => {
    const t = runOf().finish({ ...working, items: living(0) }, null, undefined, false);
    expect(captureSafe(t)).toEqual(t);
    expect(JSON.stringify(t)).not.toContain('Product name');
    expect(JSON.stringify(t)).not.toContain('@');
    expect((t as GraphTrace).unsatisfied.length).toBeGreaterThan(0);
  });

  it('Phase 3 decision 1: unsatisfied entries are discriminated (legacy: a real QualityRuleId; graph: template id only, no rule)', () => {
    const t = runOf().finish({ ...working, items: living(0) }, null, undefined, false) as GraphTrace;
    expect(t.unsatisfied.length).toBeGreaterThan(0);
    for (const u of t.unsatisfied) {
      const legacy = templateById(u.t).legacy;
      if (legacy) expect(u).toMatchObject({ k: 'legacy', rule: legacy.ruleId });
      else { expect(u.k).toBe('graph'); expect('rule' in u).toBe(false); }
      if (u.k === 'legacy') expect(QUALITY_RULE_IDS).toContain(u.rule);
    }
    expect(t.unsatisfied.some((u) => u.k === 'legacy')).toBe(true);
    // The extras count is the graph-only evaluation extras (kind 'graph', no ruleId).
    expect(t.counts.extras).toBeGreaterThanOrEqual(0);
  });

  it('never throws: a failing build returns { error: GRAPH_FAILED }', () => {
    state.throwBuild = true;
    expect(runOf().finish(finalScene, null, undefined, false)).toEqual({ v: 1, mode: 'shadow', error: 'GRAPH_FAILED', stage: 'build' });
  });

  it('caps the trace lists', () => {
    expect(GRAPH_TRACE_CAPS).toEqual({ nodes: 128, edges: 200, unsatisfied: 100 });
  });
});

// -- pipeline wiring ----------------------------------------------------------------------------------------------------------------------
const withColours = <T extends { slots: unknown }>(brief: T): T => ({ ...brief, slots: (brief.slots as Record<string, unknown>[]).map((slot) => ({ colours: [], named: false, ...slot })) });
const briefOut = () => withColours({
  onTopic: true, roomType: 'LIVING', style: ['modern'], palette: { tone: 'LIGHT', warmth: 'NEUTRAL', accents: ['gri'] }, lighting: 'WARM_EVENING', baseboard: true,
  budgetShare: { floor: 0.1, wall: 0.05, ceiling: 0.02, openings: 0.08, lighting: 0.1, furniture: 0.55, appliance: 0, textile: 0.1 },
  slots: [{ category: 'kanepe', surfaceTarget: 'NONE', count: 1, priority: 5, mustHave: true }, { category: 'tv-unitesi', surfaceTarget: 'NONE', count: 1, priority: 4, mustHave: true }],
  summary: 'Salon.', unmet: [],
});
const selection: Responder = (request) => {
  const block2 = (request.messages[0]!.content[1] as { text: string }).text;
  const data = JSON.parse(block2.split('\n')[1]!) as { candidates: Record<string, { c: string; priceTry: number }[]> };
  return { picks: Object.entries(data.candidates).map(([slotId, rows]) => ({ slotId, choice: [...rows].sort((a, b) => b.priceTry - a.priceTry)[0]!.c, variant: 'base', reason: 'STYLE_MATCH', note: '' })) };
};
const relations: Responder = (request) => {
  const trusted = JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as { items: { alias: string; category: string }[] };
  const unit = trusted.items.find((i) => i.category === 'tv-unitesi')?.alias;
  return { relations: trusted.items.map((i) => (i.category === 'kanepe' ? { item: i.alias, against: { wallIndex: 1 }, ...(unit ? { facing: unit } : {}) } : i.category === 'tv-unitesi' ? { item: i.alias, against: { wallIndex: 3 } } : { item: i.alias })) };
};

async function propose(withObserver: boolean) {
  const world = new World(), usage = new FakeUsage();
  const events: ProposalTrace[] = [];
  const pipeline = new ProposalPipeline({
    ai: new FakeAi(usage, { brief: () => briefOut(), selection, relations }), usage, candidates: world.candidates, products: world.productsPort as never,
    layout: inlineLayoutRunner, model: usage.model, catalog: world.catalog, ...(withObserver ? { observe: { proposal: (e: ProposalTrace) => events.push(e) } } : {}),
  }, { ...DEFAULT_OPTIONS, notes: false, existingSuggestions: false });
  const scene = emptyScene(uuid(1));
  const input: PipelineInput = {
    roomId: uuid(1), userId: 'u1', designId: uuid(2), baseVersion: 3, operationId: 'prop-0123456789ab', startedAt: Date.now(),
    lease: { subject: 'user:u1', renew: async () => undefined, release: async () => undefined },
    mode: 'FULL_ROOM', brief: 'Sakin bir salon', priceBand: { min: 30_000, max: 90_000 }, allowMoveManual: false, pinned: [],
    room: world.room, working: scene, stored: scene, maxNewItems: 15, styles: ['modern'],
  } as PipelineInput;
  const out = await pipeline.run(input);
  return { out, events };
}
const hardCheck = (events: ProposalTrace[]) => events.find((e) => e.phase === 'hard-check')!;
const strip = (events: ProposalTrace[]) => JSON.stringify(events.map(({ graph: _g, ...e }) => e));

describe('pipeline: AI_RELATION_GRAPH', () => {
  it('off (default): never built, no graph key on any event', async () => {
    const { events } = await propose(true);
    expect(state.builds).toBe(0);
    expect(events.some((e) => 'graph' in e)).toBe(false);
  });

  it('shadow without a proposal observer: not built', async () => {
    vi.stubEnv('AI_RELATION_GRAPH', 'shadow');
    await propose(false);
    expect(state.builds).toBe(0);
  });

  it('shadow with an observer: built once, the hard-check event carries the trace; response and other traces unchanged', async () => {
    const off = await propose(true);
    vi.stubEnv('AI_RELATION_GRAPH', 'shadow');
    const on = await propose(true);
    expect(state.builds).toBe(1);
    const t = hardCheck(on.events).graph as GraphTrace;
    expect(t).toMatchObject({ v: 1, mode: 'shadow' });
    expect(t.counts.nodes).toBeGreaterThan(0);
    expect(captureSafe(t)).toEqual(t);
    const noTime = (o: unknown) => JSON.stringify(o, (k, v) => (k === 'startedAt' || k === 'ms' || k === 'elapsedMs' ? undefined : v));
    expect(noTime(on.out)).toBe(noTime(off.out));
    expect(on.events.filter((e) => e.phase !== 'hard-check').length).toBe(off.events.filter((e) => e.phase !== 'hard-check').length);
    expect(noTime(JSON.parse(strip(on.events)))).toBe(noTime(JSON.parse(strip(off.events))));
  });

  it('shadow: a failing graph never fails the proposal (GRAPH_FAILED on the trace, same response)', async () => {
    const off = await propose(true);
    vi.stubEnv('AI_RELATION_GRAPH', 'shadow');
    state.throwBuild = true;
    const on = await propose(true);
    expect(hardCheck(on.events).graph).toMatchObject({ error: 'GRAPH_FAILED' });
    expect(on.out.scene).toEqual(off.out.scene);
  });
});
