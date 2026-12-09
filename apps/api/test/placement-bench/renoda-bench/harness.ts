import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RoomDocumentSchema, emptyScene, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { vi } from 'vitest';
import { FakeAi, FakeUsage, World, uuid, type Responder, type WorldProduct } from '../../../src/ai/propose/__fixtures__/world';
import { inlineLayoutRunner, ProposalPipeline, type LayoutCapture, type LayoutRunner, type PipelineInput } from '../../../src/ai/propose/pipeline';
import type { ProposalTrace } from '../../../src/ai/propose/proposal-trace';
import { DEFAULT_OPTIONS } from '../../../src/ai/propose/stage-runner';
import { PRODUCTS, SCENES, type A5Helpers, type Measure } from './cases';
import { footprintGap, poseOfItem, type Pose, type Size, type Vec2 } from './geometry';

/** RenodaBench harness: scenes, the scripted pipeline run and the independent measurements (shared by the targeted-intent and executor specs). */
// -- harness -----------------------------------------------------------------------------------------------------------------------------
const placed = (spec: { id: string; product: string; x: number; z: number; rotationY?: number }, productIds: Record<string, string>): PlacedItem =>
  ({ id: spec.id, productId: productIds[spec.product]!, variantId: null, assetVersion: 2, position: { x: spec.x, y: 0, z: spec.z }, rotationY: spec.rotationY ?? 0,
    anchor: 'FLOOR', origin: 'MANUAL' }) as PlacedItem;

export interface Run {
  out?: Awaited<ReturnType<ProposalPipeline['run']>>; thrown?: string;
  captures: LayoutCapture[]; events: ProposalTrace[]; aiCalls: string[]; ms: number;
}

export async function execute(opts: {
  world: World; scene: SceneDocument; brief: string; moveItemIds: string[]; reference?: string; references?: readonly string[]; viewHeadingRad?: number;
  relations: Responder; catalog?: World['catalog']['catalogForProductIds'];
  /** S1.4: the canonical destination the chat tool would send, and the extra constraints / user words that go with it. */
  canonical?: readonly object[]; extraConstraints?: readonly string[]; userRequest?: string;
  /** S1.4: AI_TARGETED_EXECUTOR (default `on` when a canonical destination is given, else unset = off) and AI_HIERARCHICAL_LAYOUT (default experimental). */
  executor?: 'off' | 'shadow' | 'on'; hierarchical?: 'off' | 'shadow' | 'experimental';
  /** Scripted answer of the paid repair stage (absent: the stage has no responder and is skipped). */
  repair?: Responder;
  layout?: LayoutRunner;
  /** Products added by the same request (a move-plus-add request): pinned instances that the solver places or leaves unplaced. */
  pinned?: PipelineInput['pinned'];
}): Promise<Run> {
  if (opts.catalog) opts.world.catalog.catalogForProductIds = opts.catalog;
  const usage = new FakeUsage();
  const ai = new FakeAi(usage, { relations: opts.relations, ...(opts.repair ? { 'layout-repair': opts.repair } : {}) });
  const run: Run = { captures: [], events: [], aiCalls: [], ms: 0 };
  vi.stubEnv('AI_TARGETED_MOVE', '1');
  vi.stubEnv('AI_HIERARCHICAL_LAYOUT', opts.hierarchical ?? 'experimental');
  const executor = opts.executor ?? (opts.canonical ? 'on' : undefined);
  if (executor) vi.stubEnv('AI_TARGETED_EXECUTOR', executor);
  vi.stubEnv('AI_GLOBAL_LAYOUT_SCORE', 'off');
  const pipeline = new ProposalPipeline({
    ai, usage, candidates: opts.world.candidates, products: opts.world.productsPort as never, model: usage.model,
    layout: opts.layout ?? inlineLayoutRunner, catalog: opts.world.catalog,
    observe: { layout: c => run.captures.push(c), proposal: e => run.events.push(e) },
  }, { ...DEFAULT_OPTIONS, notes: false, existingSuggestions: false });
  const input: PipelineInput = {
    roomId: opts.scene.roomId, userId: 'u1', designId: uuid(2), baseVersion: 3, operationId: 'prop-renodabench01', lease: ai.lease, startedAt: Date.now(),
    mode: 'PLACE_ONLY', brief: opts.brief, priceBand: null, allowMoveManual: true, pinned: opts.pinned ?? [], room: opts.world.room, working: opts.scene, stored: opts.scene,
    maxNewItems: 15, styles: [], moveItemIds: opts.moveItemIds, ...(opts.reference ? { moveReferenceItemId: opts.reference } : {}),
    ...(opts.references ? { moveReferenceItemId: opts.references[0]!, moveReferenceItemIds: [...opts.references] } : {}),
    ...(opts.viewHeadingRad !== undefined ? { viewHeadingRad: opts.viewHeadingRad } : {}),
    ...(opts.canonical ? { canonicalDestination: opts.canonical as never, userRequest: opts.userRequest ?? opts.brief } : opts.userRequest ? { userRequest: opts.userRequest } : {}),
    ...(opts.extraConstraints ? { extraConstraints: opts.extraConstraints } : {}),
  };
  const t0 = performance.now();
  try { run.out = await pipeline.run(input); } catch (error) {
    run.thrown = `${(error as { code?: string }).code ?? (error as Error).constructor.name}:${JSON.stringify((error as { details?: unknown }).details ?? {}).slice(0, 200)}`;
  }
  run.ms = Math.round((performance.now() - t0) * 100) / 100;
  run.aiCalls = ai.calls.map(c => c.feature);
  return run;
}

/** Reported outcome from the response: warnings win in the order infeasible > unsupported > partial > unresolved. */
export function outcomeOf(run: Run): string {
  if (!run.out) return `rejected(${run.thrown})`;
  const codes = run.out.warnings.map(w => w.code);
  for (const [code, outcome] of [['LAYOUT_INTENT_RECOVERY_NEEDED', 'recovery_needed'], ['LAYOUT_INTENT_INFEASIBLE', 'infeasible'], ['LAYOUT_INTENT_UNSUPPORTED', 'unsupported'], ['LAYOUT_INTENT_PARTIAL', 'partial'], ['LAYOUT_INTENT_UNRESOLVED', 'unresolved'], ['LAYOUT_INTENT_REDUCED', 'reduced']] as const) {
    if (codes.includes(code)) return outcome;
  }
  return 'satisfied';
}

export function helpersFor(request: Parameters<Responder>[0], scene: SceneDocument): A5Helpers {
  const trusted = JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as {
    items: { alias: string }[]; fixed: { alias: string; centreM: number[] }[]; zones?: { id: string }[];
  };
  return {
    moved: trusted.items[0]!.alias,
    zoneIds: (trusted.zones ?? []).map(z => z.id),
    fixed: id => {
      const item = scene.items.find(i => i.id === id)!;
      const row = trusted.fixed.find(f => Math.abs(f.centreM[0]! - item.position.x) < 0.006 && Math.abs(f.centreM[1]! - item.position.z) < 0.006);
      if (!row) throw new Error(`no fixed alias for ${id}`);
      return row.alias;
    },
  };
}

export interface Built { world: World; scene: SceneDocument; sizes: Record<string, Size> }
/** FIX-02: the REAL seeded living room (T-shaped plan, door wall 4, window wall 0) exported from the live evaluation; products keep their live ids and dims. */
export function buildReal(): Built {
  const fixture = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'living-real.json'), 'utf8')) as {
    room: object; products: Record<string, { id: string; width: number; depth: number; height: number }>; scene: { items: PlacedItem[] };
  };
  const room = RoomDocumentSchema.parse(fixture.room);
  const world = new World(room);
  const byProduct = new Map<string, { width: number; depth: number }>();
  for (const [category, p] of Object.entries(fixture.products)) {
    const product: WorldProduct = {
      id: p.id, name: category, category, kind: 'OBJECT', price: 1000, dims: [p.width, p.depth, p.height], anchor: 'FLOOR', allowed: ['FLOOR'], assetVersion: 2,
      ...(category === 'lambader' ? { fixtureType: 'FLOOR_LAMP' as const } : {}),
    };
    world.products.push(product);
    world.byId.set(product.id, product);
    byProduct.set(p.id, p);
  }
  const scene: SceneDocument = { ...emptyScene(uuid(1)), items: fixture.scene.items.map((i) => ({ ...i })) };
  const sizes: Record<string, Size> = {};
  for (const i of scene.items) { const p = byProduct.get(i.productId)!; sizes[i.id] = { width: p.width, depth: p.depth }; }
  return { world, scene, sizes };
}
export function build(sceneName: keyof typeof SCENES): Built {
  const spec = SCENES[sceneName];
  const room = RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.7,
    floorPolygon: [[0, 0], [spec.room.w, 0], [spec.room.w, spec.room.d], [0, spec.room.d]],
    openings: [
      { id: 'door', type: 'DOOR', wallIndex: 3, offset: 0.3, width: 0.9, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' },
      { id: 'window', type: 'WINDOW', wallIndex: 2, offset: 3.2, width: 1.4, height: 1.2, sillHeight: 0.9, swing: 'NONE' },
    ],
  });
  const world = new World(room);
  const productIds: Record<string, string> = {};
  Object.entries(PRODUCTS).forEach(([key, p], n) => {
    const product: WorldProduct = {
      id: uuid(900 + n), name: key, category: p.category, kind: 'OBJECT', price: 1000, dims: p.dims, anchor: 'FLOOR', allowed: ['FLOOR'], assetVersion: 2,
      ...(p.fixtureType ? { fixtureType: p.fixtureType } : {}),
    };
    world.products.push(product);
    world.byId.set(product.id, product);
    productIds[key] = product.id;
  });
  const scene: SceneDocument = { ...emptyScene(uuid(1)), items: spec.items.map(i => placed(i, productIds)) };
  const sizes: Record<string, Size> = {};
  for (const i of spec.items) sizes[i.id] = { width: PRODUCTS[i.product]!.dims[0], depth: PRODUCTS[i.product]!.dims[1] };
  return { world, scene, sizes };
}

export function measureOf(args: {
  moved: string; reference?: string; scene: SceneDocument; final: SceneDocument; sizes: Record<string, Size>; room: Vec2[];
  zones: { id: string; polygon: Vec2[] }[];
}): Measure {
  const poses = (s: SceneDocument) => Object.fromEntries(s.items.map(i => [i.id, poseOfItem(i)])) as Record<string, Pose>;
  const start = poses(args.scene), final = poses(args.final);
  return {
    moved: args.moved, ...(args.reference ? { reference: args.reference } : {}), start, final, size: args.sizes, room: args.room, zones: args.zones,
    gap: (a, b, when) => { const p = when === 'start' ? start : final; return footprintGap(p[a]!, args.sizes[a]!, p[b]!, args.sizes[b]!); },
  };
}

export const norm = <T extends object>(o: T) => JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)))));

export function clausesOf(capture: LayoutCapture | undefined, id: string) {
  const relation = ((capture?.input.relations as { items?: { item: string }[] } | undefined)?.items ?? []).find(r => r.item === id) as
    { destination?: object[]; centeredOn?: unknown; zone?: string } | undefined;
  return { clauses: (relation?.destination ?? []).map(d => norm(d as object)), centeredOn: relation?.centeredOn, zone: relation?.zone };
}

