import { emptyScene, RoomDocumentSchema, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeAi, FakeUsage, World, uuid, type Responder, type WorldProduct } from '../../../src/ai/propose/__fixtures__/world';
import { inlineLayoutRunner, ProposalPipeline, type PipelineInput } from '../../../src/ai/propose/pipeline';
import { DEFAULT_OPTIONS } from '../../../src/ai/propose/stage-runner';
import { finalProhibitionBreach } from '../../../src/ai/propose/prohibition-check';
import { PRODUCTS, SCENES } from './cases';

/** Dimensions by product id, as the world's catalogue builds them (`build()` ids: uuid(900 + n)). */
const dimsOf = () => new Map(Object.entries(PRODUCTS).map(([, p], n) => [uuid(900 + n), { width: p.dims[0], depth: p.dims[1], height: p.dims[2], categorySlug: p.category }])) as never;

/*
 * S1.2.1 W2: the user's prohibitions hold on EVERY path, whatever the flags. The objective enforces them only inside the experimental
 * selector pool (AI_HIERARCHICAL_LAYOUT=experimental); production runs the legacy path, so the pipeline measures the final scene itself
 * (prohibition-check.ts) and returns the start poses on a breach. Each case runs with the flag off (legacy) and experimental.
 * The scripted A5 answer puts the table beside the TV unit (it moves toward it) or centres it on z-right (control).
 */
const spec = SCENES.living;
function build() {
  const room = RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.7, floorPolygon: [[0, 0], [spec.room.w, 0], [spec.room.w, spec.room.d], [0, spec.room.d]],
    openings: [{ id: 'door', type: 'DOOR', wallIndex: 3, offset: 0.3, width: 0.9, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' }],
  });
  const world = new World(room);
  const ids: Record<string, string> = {};
  Object.entries(PRODUCTS).forEach(([key, p], n) => {
    const product: WorldProduct = { id: uuid(900 + n), name: key, category: p.category, kind: 'OBJECT', price: 1000, dims: p.dims, anchor: 'FLOOR', allowed: ['FLOOR'], assetVersion: 2, ...(p.fixtureType ? { fixtureType: p.fixtureType } : {}) };
    world.products.push(product); world.byId.set(product.id, product); ids[key] = product.id;
  });
  const scene: SceneDocument = { ...emptyScene(uuid(1)), items: spec.items.map((i) => ({ id: i.id, productId: ids[i.product]!, variantId: null, assetVersion: 2, position: { x: i.x, y: 0, z: i.z }, rotationY: i.rotationY ?? 0, anchor: 'FLOOR', origin: 'MANUAL' }) as PlacedItem) };
  return { world, scene };
}
const toZone: Responder = (request) => {
  const trusted = JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as { items: { alias: string }[] };
  return { relations: [{ item: trusted.items[0]!.alias, centeredOn: { type: 'zone', zoneId: 'z-right' }, zone: 'z-right' }] };
};
/** The model answers "beside the TV unit": a positional hint (no destination clause) that moves the table toward the TV unit. */
const besideTv: Responder = (request) => {
  const trusted = JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as { items: { alias: string }[]; fixed: { alias: string; category: string }[] };
  const tv = trusted.fixed.find((f) => f.category === 'tv-unitesi')!;
  return { relations: [{ item: trusted.items[0]!.alias, beside: { itemId: tv.alias, side: 'left', gapM: 0.1 } }] };
};

async function run(brief: string, experimental: boolean, answer: Responder = toZone) {
  const { world, scene } = build();
  vi.stubEnv('AI_TARGETED_MOVE', '1');
  vi.stubEnv('AI_GLOBAL_LAYOUT_SCORE', 'off');
  vi.stubEnv('AI_HIERARCHICAL_LAYOUT', experimental ? 'experimental' : 'off');
  const usage = new FakeUsage();
  const ai = new FakeAi(usage, { relations: answer });
  const pipeline = new ProposalPipeline({ ai, usage, candidates: world.candidates, products: world.productsPort as never, model: usage.model, layout: inlineLayoutRunner, catalog: world.catalog },
    { ...DEFAULT_OPTIONS, notes: false, existingSuggestions: false });
  const input: PipelineInput = {
    roomId: scene.roomId, userId: 'u1', designId: uuid(2), baseVersion: 3, operationId: 'prop-safetyFlags1', lease: ai.lease, startedAt: Date.now(), mode: 'PLACE_ONLY', brief, priceBand: null,
    allowMoveManual: true, pinned: [], room: world.room, working: scene, stored: scene, maxNewItems: 15, styles: [], moveItemIds: ['table-1'], moveReferenceItemId: 'tv-1',
  };
  const out = await pipeline.run(input);
  const same = out.scene.items.every((i) => JSON.stringify(i) === JSON.stringify(scene.items.find((s) => s.id === i.id)));
  return { out, same, start: scene, world };
}

describe.each([['legacy (flags off)', false], ['experimental selector', true]] as const)('prohibitions hold on the %s path', (_label, experimental) => {
  afterEach(() => vi.unstubAllEnvs());

  it('an A5 answer that breaks "not closer to the TV unit" never ships: the start poses return', async () => {
    const { out, same, start, world } = await run('Put the coffee table beside the TV unit, but not closer to it.', experimental, besideTv);
    // Whatever the path ships, the table is not closer to the TV unit than at the start (5 mm), measured independently of the pipeline.
    const { baseline } = { baseline: start };
    expect(finalProhibitionBreach({ baseline, final: out.scene, targetIds: ['table-1'], prohibitions: [{ kind: 'notCloser' }], referenceIds: ['tv-1'], products: dimsOf(), floorPolygon: world.room.floorPolygon as never })).toBeUndefined();
    // The legacy path has no selector pool: only the final check protects it, so it returns the start poses and says why.
    if (!experimental) {
      expect(same, 'every item keeps its start pose').toBe(true);
      expect(out.intentOutcome).toMatchObject({ status: 'recovery_needed', items: [], recovery: { reason: 'PROHIBITED_BY_USER' } });
      expect(out.warnings.map((w) => w.code)).toContain('LAYOUT_INTENT_RECOVERY_NEEDED');
    }
  });

  it('"leave it where it is" with a moving A5 answer keeps the start poses and is reported, never applied', async () => {
    const { out, same } = await run('Keep the coffee table exactly where it is.', experimental);
    expect(same).toBe(true);
    expect(out.intentOutcome).toMatchObject({ status: 'recovery_needed', recovery: { reason: 'PROHIBITED_BY_USER' } });
  });

  it('control: exact centring can apply; an approximate legacy pose cannot pass as centring', async () => {
    const { out, same } = await run('Put the coffee table in the middle of the right half of the room.', experimental);
    if (experimental) {
      expect(same).toBe(false);
      expect(out.intentOutcome).toMatchObject({ status: 'satisfied', requirements: [{ source: 'legacy_a5', status: 'satisfied' }] });
      const table = out.scene.items.find(item => item.id === 'table-1')!;
      expect(Math.hypot(table.position.x - 5.25, table.position.z - 2.5)).toBeLessThanOrEqual(0.01);
    } else {
      expect(same).toBe(true);
      expect(out.intentOutcome).toMatchObject({ status: 'unresolved', requirements: [{ source: 'legacy_a5', status: 'unmet' }] });
    }
  });
});
