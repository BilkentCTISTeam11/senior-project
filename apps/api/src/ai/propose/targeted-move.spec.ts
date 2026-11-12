import { emptyScene, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAi, FakeUsage, World, uuid, type Responder, type WorldProduct } from './__fixtures__/world';
import { inlineLayoutRunner, ProposalPipeline, type PipelineInput } from './pipeline';
import * as seating from './seating-group';
import { DEFAULT_OPTIONS } from './stage-runner';
import { targetedBriefNote, targetedMoveIds } from './targeted-move';

vi.mock('./seating-group', async (importOriginal) => {
  const real = await importOriginal<typeof import('./seating-group')>();
  return { ...real, planSeatingGroup: vi.fn(real.planSeatingGroup) };
});

const item = (id: string, productId: string, x: number, z: number, rotationY = 0, extra: Partial<PlacedItem> = {}): PlacedItem =>
  ({ id, productId, variantId: null, assetVersion: 2, position: { x, y: 0, z }, rotationY, anchor: 'FLOOR', origin: 'MANUAL', ...extra }) as PlacedItem;

function setup() {
  const world = new World();
  const armchair: WorldProduct = { id: uuid(910), name: 'Berjer Krem', category: 'berjer', kind: 'OBJECT', price: 12_000, dims: [0.8, 0.8, 0.9], anchor: 'FLOOR', allowed: ['FLOOR'], assetVersion: 2, tags: { style: ['modern'], colour: ['gri'], material: ['kumaş'] } };
  world.products.push(armchair);
  world.byId.set(armchair.id, armchair);
  const sofa = world.product('kanepe');
  const table = world.product('sehpa');
  const usage = new FakeUsage();
  const relations: Responder = (request) => {
    const trusted = JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as { items: { alias: string }[] };
    return { relations: trusted.items.map((i) => ({ item: i.alias })) };
  };
  const ai = new FakeAi(usage, { relations });
  const pipeline = new ProposalPipeline({
    ai, usage, candidates: world.candidates, products: world.productsPort as never, layout: inlineLayoutRunner, model: usage.model, catalog: world.catalog,
  }, { ...DEFAULT_OPTIONS, notes: false, existingSuggestions: false });
  const lease = { subject: 'user:u1', renew: async () => undefined, release: async () => undefined };
  const scene: SceneDocument = {
    ...emptyScene(uuid(1)),
    items: [
      item('sofa-1', sofa.id, 4.9, 2.1, -Math.PI / 2),
      item('chair-a', armchair.id, 2.2, 3.5, Math.PI),
      item('chair-b', armchair.id, 2.2, 0.7, 0),
      item('table-1', table.id, 3.6, 2.1),
    ],
  };
  const input = (over: Partial<PipelineInput> = {}): PipelineInput => ({
    roomId: uuid(1), userId: 'u1', designId: uuid(2), baseVersion: 3, operationId: 'prop-0123456789ab', lease, startedAt: Date.now(),
    mode: 'PLACE_ONLY', brief: 'Move the armchair near the door next to the other armchair', priceBand: null, allowMoveManual: true, pinned: [],
    room: world.room, working: scene, stored: scene, maxNewItems: 15, styles: ['modern'], ...over,
  });
  const relationItems = () => ai.calls.filter((c) => c.feature === 'relations')
    .map((c) => ({
      ...(JSON.parse((c.request.messages[0]!.content[0] as { text: string }).text) as { items: { alias: string; category: string }[]; fixed: unknown[] }),
      brief: (JSON.parse((c.request.messages[0]!.content[1] as { text: string }).text.split('\n')[1]!) as { brief: string }).brief,
    }));
  return { pipeline, input, scene, relationItems, world };
}

describe('targetedMoveIds', () => {
  const items = [{ id: 'a' }, { id: 'b', parentItemId: 'a' }, { id: 'c', parentItemId: 'b' }, { id: 'd' }] as PlacedItem[];
  it('is null without ids (the whole room moves as before)', () => {
    expect(targetedMoveIds(items, undefined)).toBeNull();
    expect(targetedMoveIds(items, [])).toBeNull();
  });
  it('adds everything resting on a moved item and ignores unknown ids', () => {
    expect([...targetedMoveIds(items, ['a', 'nope'])!].sort()).toEqual(['a', 'b', 'c']);
    expect([...targetedMoveIds(items, ['d'])!]).toEqual(['d']);
  });
  it('appends a server-made targeted note after the brief', () => {
    const note = targetedBriefNote('next to the other armchair', ['a1']);
    expect(note.startsWith('next to the other armchair\n')).toBe(true);
    expect(note).toContain('only a1 may move');
  });
});

describe('ProposalPipeline targeted move (PLACE_ONLY + moveItemIds)', () => {
  const before = process.env.AI_SEATING_GROUPS;
  beforeEach(() => { vi.mocked(seating.planSeatingGroup).mockClear(); });
  afterEach(() => { if (before === undefined) delete process.env.AI_SEATING_GROUPS; else process.env.AI_SEATING_GROUPS = before; });
  const poseOf = (scene: SceneDocument, id: string) => JSON.stringify(scene.items.find((i) => i.id === id));

  for (const flag of ['1', undefined] as const) {
    it(`moves only the named item, keeps every other pose identical and skips the generator (flag ${flag ?? 'off'})`, async () => {
      if (flag) process.env.AI_SEATING_GROUPS = flag; else delete process.env.AI_SEATING_GROUPS;
      const { pipeline, input, scene, relationItems } = setup();
      const out = await pipeline.run(input({ moveItemIds: ['chair-a'] }));
      for (const id of ['sofa-1', 'chair-b', 'table-1']) expect(poseOf(out.scene, id)).toBe(poseOf(scene, id));
      expect(out.scene.items.map((i) => i.id).sort()).toEqual(scene.items.map((i) => i.id).sort());
      expect(vi.mocked(seating.planSeatingGroup)).not.toHaveBeenCalled();
      const [call] = relationItems();
      expect(call!.items.map((i) => i.category)).toEqual(['berjer']);
      expect(call!.fixed).toHaveLength(3);
      expect(call!.brief).toContain('next to the other armchair');
      expect(call!.brief).toContain('only a1 may move');
    });
  }

  it('without moveItemIds the whole room is requested and the generator may run (flag on)', async () => {
    process.env.AI_SEATING_GROUPS = '1';
    const { pipeline, input, relationItems } = setup();
    await pipeline.run(input()).catch(() => undefined);
    expect(vi.mocked(seating.planSeatingGroup)).toHaveBeenCalled();
    expect(relationItems()[0]?.items.length ?? 0).toBeGreaterThan(1);
    expect(relationItems()[0]?.brief ?? '').not.toContain('Targeted move');
  });

  it('reports the unlocked and fixed ids in the trace start event', async () => {
    const { pipeline, input, scene } = setup();
    const events: { phase: string; permissions?: { fixedIds: string[]; lockedIds: string[] } }[] = [];
    (pipeline as unknown as { ports: { observe: Record<string, unknown> } }).ports.observe = { proposal: (e: (typeof events)[number]) => events.push(e) };
    await pipeline.run(input({ moveItemIds: ['chair-a'] })).catch(() => undefined);
    const start = events.find((e) => e.phase === 'start')!;
    expect(start.permissions!.fixedIds.sort()).toEqual(scene.items.filter((i) => i.id !== 'chair-a').map((i) => i.id).sort());
    expect(start.permissions!.lockedIds).toEqual(start.permissions!.fixedIds);
  });
});
