import { footprintCorners, footprintOf, itemDims, polygonDistance, type PricedProduct } from '@keyif/scene-engine';
import { canonicalFromSlots, openingRef, type SlotResolver } from './targeted-move';
import { emptyScene, RoomDocumentSchema, SceneDocumentSchema, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAi, FakeUsage, World, uuid, type Responder, type WorldProduct } from './__fixtures__/world';
import { inlineLayoutRunner, ProposalPipeline, type LayoutCapture, type PipelineInput } from './pipeline';
import type { SerialisedLayoutInput } from './layout-capture-serialise';
import type { ProposalTrace } from './proposal-trace';
import * as seating from './seating-group';
import { DEFAULT_OPTIONS } from './stage-runner';
import { intentSafetyOf } from './intent-safety';
import { comparativeMoveOf, enforceTargetedLock, intentFallbackOf, targetedBriefNote, targetedMoveEnabled, targetedMoveIds } from './targeted-move';

vi.mock('./seating-group', async (importOriginal) => {
  const real = await importOriginal<typeof import('./seating-group')>();
  return { ...real, planSeatingGroup: vi.fn(real.planSeatingGroup) };
});

const item = (id: string, productId: string, x: number, z: number, rotationY = 0, extra: Partial<PlacedItem> = {}): PlacedItem =>
  ({ id, productId, variantId: null, assetVersion: 2, position: { x, y: 0, z }, rotationY, anchor: 'FLOOR', origin: 'MANUAL', ...extra }) as PlacedItem;

/** An A5 answer for the armchair `a1`: closer to the fixed item standing at (x, z); any other item is left bare. */
const closerTo = (x: number, z: number): Responder => (request) => {
  const trusted = JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as { items: { alias: string }[]; fixed: { alias: string; centreM: number[] }[] };
  const target = trusted.fixed.find((f) => Math.abs(f.centreM[0]! - x) < 0.01 && Math.abs(f.centreM[1]! - z) < 0.01)!;
  return { relations: trusted.items.map((i) => (i.alias === 'a1' ? { item: i.alias, destination: [{ kind: 'closer', referenceId: target.alias }] } : { item: i.alias })) };
};

function setup(options: { world?: World; relations?: Responder; notes?: boolean } = {}) {
  const world = options.world ?? new World();
  const armchair: WorldProduct = { id: uuid(910), name: 'Berjer Krem', category: 'berjer', kind: 'OBJECT', price: 12_000, dims: [0.8, 0.8, 0.9], anchor: 'FLOOR', allowed: ['FLOOR'], assetVersion: 2, tags: { style: ['modern'], colour: ['gri'], material: ['kumaş'] } };
  world.products.push(armchair);
  world.byId.set(armchair.id, armchair);
  const sofa = world.product('kanepe');
  const table = world.product('sehpa');
  const usage = new FakeUsage();
  const relations: Responder = options.relations ?? ((request) => {
    const trusted = JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as { items: { alias: string }[] };
    return { relations: trusted.items.map((i) => ({ item: i.alias })) };
  });
  const ai = new FakeAi(usage, { relations });
  const pipeline = new ProposalPipeline({
    ai, usage, candidates: world.candidates, products: world.productsPort as never, layout: inlineLayoutRunner, model: usage.model, catalog: world.catalog,
  }, { ...DEFAULT_OPTIONS, notes: options.notes ?? false, existingSuggestions: false });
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
  return { pipeline, input, scene, relationItems, world, ai };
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
    expect(note).not.toContain('next to e');
  });
  it('names the reference item explicitly when one is resolved', () => {
    const note = targetedBriefNote('Kapının yanındaki berjeri diğer berjerin yanına taşı', ['a1'], { alias: 'e3', category: 'berjer', sameCategory: true });
    expect(note).toContain('fixed item e3 (the other berjer)');
    expect(note).not.toContain('next to e3');
    expect(targetedBriefNote('x', ['a1'], { alias: 'e2', category: 'sehpa', sameCategory: false })).toContain('fixed item e2 (sehpa)');
  });
});

describe('comparativeMoveOf', () => {
  it.each([
    ['Move the chair closer to the desk', 'closer'],
    ['Berjeri kanepeye biraz daha yakına taşı', 'closer'],
    ['Sehpayı televizyona YAKLAŞTIR', 'closer'],
    ['Move the table farther from the chair', 'farther'],
    ['Move the table further away from the chair', 'farther'],
    ['Berjeri kanepeden uzaklaştırır mısın?', 'farther'],
    ['Move the chair next to the sofa', undefined],
    ['Move it 0.5 m closer', undefined],
    ['Move it closer to the sofa and farther from the door', undefined],
  ])('reads a simple comparative brief (%s)', (brief, expected) => {
    expect(comparativeMoveOf(brief!)).toBe(expected);
  });
});

describe('intentFallbackOf (S1.2)', () => {
  it.each([
    // amounts (TR + EN)
    ['Sehpayı TV ünitesine çok az yaklaştır', { kind: 'closer', amount: 'slight' }],
    ['Sehpayı hafifçe yaklaştır', { kind: 'closer', amount: 'slight' }],
    ['Sehpayı azıcık uzaklaştır', { kind: 'farther', amount: 'slight' }],
    ['Sehpayı TV ünitesine biraz daha yaklaştır', { kind: 'closer', amount: 'little' }],
    ['Sehpayı TV ünitesine yaklaştır', { kind: 'closer', amount: 'default' }],
    ['Sehpayı TV ünitesine çok daha yaklaştır', { kind: 'closer', amount: 'significant' }],
    ['Sehpayı epey uzaklaştır', { kind: 'farther', amount: 'significant' }],
    ['Sehpayı iyice yaklaştır', { kind: 'closer', amount: 'significant' }],
    ['Move the table very slightly closer to the TV', { kind: 'closer', amount: 'slight' }],
    ['Move the table a tiny bit closer to the TV', { kind: 'closer', amount: 'slight' }],
    ['Move the table a little closer to the TV', { kind: 'closer', amount: 'little' }],
    ['Move the table slightly farther from the TV', { kind: 'farther', amount: 'little' }],
    ['Move the table closer to the TV', { kind: 'closer', amount: 'default' }],
    ['Move the table much closer to the TV', { kind: 'closer', amount: 'significant' }],
    ['Move the table significantly farther from the TV', { kind: 'farther', amount: 'significant' }],
    // directions without a number
    ['Sehpayı sola kaydır', { kind: 'displacement', direction: 'left', amount: 'default' }],
    ['Sehpayı biraz sağa kaydır', { kind: 'displacement', direction: 'right', amount: 'little' }],
    ['Sehpayı çok az ileri kaydır', { kind: 'displacement', direction: 'forward', amount: 'slight' }],
    ['Sehpayı geri çek', { kind: 'displacement', direction: 'backward', amount: 'default' }],
    ['Move the table a bit to the left', { kind: 'displacement', direction: 'left', amount: 'little' }],
    ['Move the table a bit to the left side', undefined],
    ['Shift the sofa slightly to the right', { kind: 'displacement', direction: 'right', amount: 'little' }],
    ['Move the table forward', { kind: 'displacement', direction: 'forward', amount: 'default' }],
    ['Push the table back a lot', { kind: 'displacement', direction: 'backward', amount: 'significant' }],
    // never: negation, numbers, side-of-room, conflicts
    ['Sehpayı yaklaştırma', undefined],
    ['Sehpayı TV ünitesine yaklaştırmayın', undefined],
    ['Sehpayı TV ünitesine daha yakın olmasın', undefined],
    ['Sehpayı uzaklaştırma', undefined],
    ['Sehpayı sola kaydırma', undefined],
    ['Don\'t move it closer to the TV', undefined],
    ['Move it, but not closer to the TV', undefined],
    ['The table should be no closer than now', undefined],
    ['Do not move the table farther from the sofa', undefined],
    ['Don\'t move it left', undefined],
    ['Sehpayı 10 cm sola kaydır', undefined],
    ['Move it 20 cm to the left', undefined],
    ['Put the table on the left side of the room', undefined],
    ['Sehpayı sağ tarafa al', undefined],
    ['Move the table closer to the TV and a bit to the left', undefined],
  ] as const)('%s', (brief, expected) => {
    expect(intentFallbackOf(brief)).toEqual(expected);
  });
});

describe('enforceTargetedLock (final invariant)', () => {
  const base: SceneDocument = { ...emptyScene(uuid(1)), items: [item('a', 'p', 1, 1), item('b', 'p', 2, 2, 0, { parentItemId: 'a', anchor: 'SURFACE' }), item('c', 'p', 3, 3), item('d', 'p', 4, 4)] };
  const moved = new Set(['a', 'b']);
  const withItems = (items: PlacedItem[]): SceneDocument => ({ ...base, items });
  it('changes nothing when only the targets (and what rests on them) differ', () => {
    const out = withItems([item('a', 'p', 9, 9), item('b', 'p', 9, 9, 1, { parentItemId: 'a', anchor: 'SURFACE' }), base.items[2]!, base.items[3]!]);
    const lock = enforceTargetedLock(base, out, moved);
    expect(lock.restored).toEqual([]);
    expect(lock.scene).toBe(out);
  });
  it('puts back a non-target item whose position, rotation, anchor, wall or parent changed', () => {
    const out = withItems([item('a', 'p', 9, 9), base.items[1]!,
      item('c', 'p', 3.3, 3), item('d', 'p', 4, 4, 0.2)]);
    const lock = enforceTargetedLock(base, out, moved);
    expect(lock.restored.sort()).toEqual(['c', 'd']);
    expect(lock.scene.items.find((i) => i.id === 'c')).toEqual(base.items[2]);
    expect(lock.scene.items.find((i) => i.id === 'd')).toEqual(base.items[3]);
    expect(lock.scene.items.find((i) => i.id === 'a')!.position.x).toBe(9);
    for (const change of [{ position: { x: 3, y: 0.5, z: 3 } }, { anchor: 'WALL' }, { wallIndex: 2 }, { parentItemId: 'a' }] as Partial<PlacedItem>[]) {
      expect(enforceTargetedLock(base, withItems([base.items[0]!, base.items[1]!, { ...base.items[2]!, ...change } as PlacedItem, base.items[3]!]), moved).restored).toEqual(['c']);
    }
  });
  it('brings back missing targeted and non-targeted items in their input positions', () => {
    const lock = enforceTargetedLock(base, withItems([base.items[0]!, base.items[3]!]), moved);
    expect(lock.restored).toEqual(['b', 'c']);
    expect(lock.scene.items).toEqual(base.items);
  });
});

describe('targetedMoveEnabled (AI-30 Y2)', () => {
  it('is ON unless AI_TARGETED_MOVE is 0/false/off (owner decision 2026-12-09), and ignores AI_SEATING_GROUPS', () => {
    expect(targetedMoveEnabled({})).toBe(true);
    expect(targetedMoveEnabled({ AI_SEATING_GROUPS: '1' })).toBe(true);
    for (const on of ['1', 'true', 'on', ' ON ']) expect(targetedMoveEnabled({ AI_TARGETED_MOVE: on })).toBe(true);
    for (const off of ['0', 'false', 'off', ' OFF ']) expect(targetedMoveEnabled({ AI_TARGETED_MOVE: off })).toBe(false);
    expect(targetedMoveEnabled({ AI_TARGETED_MOVE: '' })).toBe(true); // empty = unset
  });
});

describe('ProposalPipeline targeted move (PLACE_ONLY + moveItemIds)', () => {
  const before = { seating: process.env.AI_SEATING_GROUPS, targeted: process.env.AI_TARGETED_MOVE };
  beforeEach(() => { vi.mocked(seating.planSeatingGroup).mockClear(); });
  afterEach(() => {
    if (before.seating === undefined) delete process.env.AI_SEATING_GROUPS; else process.env.AI_SEATING_GROUPS = before.seating;
    if (before.targeted === undefined) delete process.env.AI_TARGETED_MOVE; else process.env.AI_TARGETED_MOVE = before.targeted;
  });
  const poseOf = (scene: SceneDocument, id: string) => JSON.stringify(scene.items.find((i) => i.id === id));

  // AI-30 Y2: the targeted move and its lock run with AI_TARGETED_MOVE alone; AI_SEATING_GROUPS (on or off) changes nothing about them.
  for (const flag of ['1', undefined] as const) {
    it(`moves only the named item, keeps every other pose identical and skips the generator (AI_TARGETED_MOVE on, AI_SEATING_GROUPS ${flag ?? 'off'})`, async () => {
      process.env.AI_TARGETED_MOVE = '1';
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

  it('centres only the targeted manual table along the window wall', async () => {
    process.env.AI_TARGETED_MOVE = '1';
    const window = { id: 'front-window', type: 'WINDOW', wallIndex: 0, offset: 1.4, width: 1.4, height: 1.2, sillHeight: 0.8 };
    const room = RoomDocumentSchema.parse({
      schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.7,
      floorPolygon: [[0, 0], [4.5, 0], [4.5, 3.8], [0, 3.8]], openings: [window],
    });
    const world = new World(room);
    const table: WorldProduct = { ...world.product('sehpa'), id: uuid(911), category: 'yemek-masasi', dims: [1.6, 0.9, 0.75] };
    const shelf: WorldProduct = { ...table, id: uuid(912), category: 'kitaplik', dims: [0.7, 0.35, 1.6] };
    for (const product of [table, shelf]) {
      world.products.push(product);
      world.byId.set(product.id, product);
    }
    const scene = {
      ...emptyScene(uuid(1)),
      items: [
        item('table', table.id, 2.65, 1.9),
        item('sofa', world.product('kanepe').id, 2.2, 3.3, Math.PI),
        item('shelf', shelf.id, 4.25, 2.15, -Math.PI / 2),
      ],
    };
    const { pipeline, input, relationItems } = setup({
      world,
      relations: () => ({ relations: [{ item: 'a1', centeredOn: { type: 'opening', openingId: 'o1' }, against: { wallIndex: 0 } }] }),
    });
    const brief = 'table in line with the window';
    const out = await pipeline.run(input({
      mode: 'PLACE_ONLY', allowMoveManual: true, moveItemIds: ['table'], brief, working: scene, stored: scene,
    }));
    const moved = out.scene.items.find((entry) => entry.id === 'table')!;
    expect(moved.position.x).toBeCloseTo(window.offset + window.width / 2, 6);
    expect(moved.position.z).toBeCloseTo(0.45, 2);
    expect(poseOf(out.scene, 'sofa')).toBe(poseOf(scene, 'sofa'));
    expect(poseOf(out.scene, 'shelf')).toBe(poseOf(scene, 'shelf'));
    expect(relationItems()[0]!.brief).toContain(brief);
  });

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

  it('a whole-room rearrange (no moveItemIds) locks nothing in the trace start event; a moveItemIds request locks the rest', async () => {
    for (const named of [undefined, ['chair-a']]) {
      const { pipeline, input } = setup();
      const events: { phase: string; permissions?: { fixedIds: string[]; lockedIds: string[] } }[] = [];
      (pipeline as unknown as { ports: { observe: Record<string, unknown> } }).ports.observe = { proposal: (e: (typeof events)[number]) => events.push(e) };
      await pipeline.run(input(named ? { moveItemIds: named } : {})).catch(() => undefined);
      const start = events.find((e) => e.phase === 'start')!;
      expect(start.permissions!.fixedIds).toHaveLength(named ? 3 : 0);
      expect(start.permissions!.lockedIds).toEqual(start.permissions!.fixedIds);
    }
  });

  it('names the reference item (its fixed alias) in the A5 brief', async () => {
    const { pipeline, input, relationItems } = setup();
    await pipeline.run(input({ moveItemIds: ['chair-a'], moveReferenceItemId: 'chair-b' }));
    const [call] = relationItems();
    const fixed = call!.fixed as { alias: string; category: string; centreM: number[] }[];
    const reference = fixed.find((f) => f.centreM[0] === 2.2 && f.centreM[1] === 0.7)!;
    expect(call!.brief).toContain(`fixed item ${reference.alias} (the other berjer)`);
  });

  it('translates both between aliases and keeps model-supplied clauses and zones', async () => {
    const { pipeline, input } = setup({
      relations: () => ({ relations: [{ item: 'a1', zone: 'z-centre', centeredOn: { type: 'zone', zoneId: 'z-centre' },
        destination: [{ kind: 'between', referenceId: 'e1', otherReferenceId: 'e3' }] }] }),
    });
    const captures: LayoutCapture[] = [];
    (pipeline as unknown as { ports: { observe: object } }).ports.observe = { layout: (c: LayoutCapture) => captures.push(c) };
    await pipeline.run(input({ moveItemIds: ['chair-a'], moveReferenceItemId: 'chair-b', brief: 'Move the chair closer to the other one' }));
    expect(captures[0]!.input.relations).toMatchObject({
      zones: [{ id: 'z-centre' }],
      items: [{ item: 'chair-a', zone: 'z-centre', centeredOn: { type: 'zone', zoneId: 'z-centre' },
        destination: [{ kind: 'between', referenceId: 'sofa-1', otherReferenceId: 'chair-b' }] }],
    });
  });

  it('restores a non-target item that the solver moved anyway (final invariant) and logs it content-free', async () => {
    const { pipeline, input, scene } = setup();
    const runner = (pipeline as unknown as { ports: { layout: { run: (i: unknown) => Promise<{ scene: SceneDocument }> } } }).ports;
    const real = runner.layout.run.bind(runner.layout);
    runner.layout.run = async (layoutInput) => {
      const result = await real(layoutInput);
      return { ...result, scene: { ...result.scene, items: result.scene.items.map((i) => (i.id === 'sofa-1' ? { ...i, position: { ...i.position, x: i.position.x - 0.3 } } : i)) } };
    };
    const out = await pipeline.run(input({ moveItemIds: ['chair-a'] }));
    expect(JSON.stringify(out.scene.items.find((i) => i.id === 'sofa-1'))).toBe(JSON.stringify(scene.items.find((i) => i.id === 'sofa-1')));
  });

  // AI-32 Phase 1 (design D2 section 4): a targeted move is judged only on violations it creates or worsens. The input already has an unrelated
  // floor violation (chair-b, not moved, faces away from the sofa group); the enforced gate must neither reject the move nor warn about it.
  it('with the quality gate active, an unrelated pre-existing floor violation neither blocks the move nor raises LAYOUT_QUALITY_FLOOR', async () => {
    process.env.AI_TARGETED_MOVE = '1';
    vi.stubEnv('AI_DESIGN_RULES', 'active');
    vi.stubEnv('AI_DESIGN_RULES_OVERRIDES', 'quality.floor:active');
    try {
      // S1.3: the model must say where the armchair goes (a bare answer is MISSING_DESTINATION): closer to the table.
      const { pipeline, input, scene } = setup({ relations: closerTo(3.6, 2.1) });
      const turned = { ...scene, items: scene.items.map((i) => (i.id === 'chair-b' ? { ...i, rotationY: Math.PI } : i)) };
      const events: { phase: string; quality?: { mode: string; intent: string; functional: { ok: boolean; violations: { itemIds: string[]; status?: string }[]; ignored: { severity: string; itemIds: string[]; status?: string }[] } } }[] = [];
      (pipeline as unknown as { ports: { observe: Record<string, unknown> } }).ports.observe = { proposal: (e: (typeof events)[number]) => events.push(e) };
      const out = await pipeline.run(input({ moveItemIds: ['chair-a'], working: turned, stored: turned }));
      const quality = events.find((e) => e.phase === 'hard-check')!.quality!;
      expect(quality).toMatchObject({ mode: 'active', intent: 'targeted' });
      // The input's own defect is there, but out of scope / preexisting, so it is ignored.
      expect(quality.functional.ignored.some((v) => v.severity === 'floor' && v.itemIds.includes('chair-b') && !v.itemIds.includes('chair-a'))).toBe(true);
      expect(quality.functional.violations.every((v) => v.itemIds.includes('chair-a'))).toBe(true);
      expect(out.warnings.some((w) => w.code === 'LAYOUT_QUALITY_FLOOR')).toBe(quality.functional.ok === false);
      expect(quality.functional.ok).toBe(true);
      expect(JSON.stringify(out.scene.items.find((i) => i.id === 'chair-a'))).not.toBe(JSON.stringify(turned.items.find((i) => i.id === 'chair-a')));
    } finally { vi.unstubAllEnvs(); }
  });
});

describe('S1.2.1 semantic safety through the pipeline (experimental selector: prohibitions are L2 restrictions)', () => {
  const before = { targeted: process.env.AI_TARGETED_MOVE, hier: process.env.AI_HIERARCHICAL_LAYOUT, global: process.env.AI_GLOBAL_LAYOUT_SCORE };
  beforeEach(() => { process.env.AI_TARGETED_MOVE = '1'; process.env.AI_HIERARCHICAL_LAYOUT = 'experimental'; process.env.AI_GLOBAL_LAYOUT_SCORE = 'off'; });
  afterEach(() => {
    for (const [key, value] of [['AI_TARGETED_MOVE', before.targeted], ['AI_HIERARCHICAL_LAYOUT', before.hier], ['AI_GLOBAL_LAYOUT_SCORE', before.global]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const poseOf = (scene: SceneDocument, id: string) => JSON.stringify(scene.items.find((i) => i.id === id));
  /** A5 answers for the armchair `a1`: bare, or a closer clause to the fixed alias standing at the table's centre. */
  const answer = (kind: 'bare' | 'closer'): Responder => (request) => {
    const trusted = JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as { items: { alias: string }[]; fixed: { alias: string; centreM: number[] }[] };
    const table = trusted.fixed.find((f) => Math.abs(f.centreM[0]! - 3.6) < 0.01 && Math.abs(f.centreM[1]! - 2.1) < 0.01)!;
    return { relations: trusted.items.map((i) => (kind === 'closer' && i.alias === 'a1' ? { item: i.alias, destination: [{ kind: 'closer', referenceId: table.alias }] } : { item: i.alias })) };
  };
  const run = async (brief: string, kind: 'bare' | 'closer') => {
    const { pipeline, input, scene } = setup({ relations: answer(kind) });
    const request = input({ moveItemIds: ['chair-a'], moveReferenceItemId: 'table-1', brief });
    const out = await pipeline.run(request);
    return { out, scene, safety: intentSafetyOf(request) };
  };

  it('"do not move it closer; leave it where it is" with a bare answer: no closer clause is invented, the armchair stays, no question', async () => {
    const { out, scene, safety } = await run("Don't move the armchair closer to the table; leave it where it is.", 'bare');
    expect(poseOf(out.scene, 'chair-a')).toBe(poseOf(scene, 'chair-a'));
    expect(safety.prohibitions.map((p) => p.kind).sort()).toEqual(['noMove', 'notCloser']);
    expect(safety.recovery).toBeUndefined();
  });

  it('the model answers closer although the brief forbids it: a PROHIBITED_BY_USER recovery is recorded for the response and the armchair stays', async () => {
    const { out, scene, safety } = await run("Don't move the armchair closer to the table; leave it where it is.", 'closer');
    expect(safety.recovery).toMatchObject({ reason: 'PROHIBITED_BY_USER' });
    expect(poseOf(out.scene, 'chair-a')).toBe(poseOf(scene, 'chair-a'));
  });

  it('a contradictory brief records CONTRADICTORY and moves nothing; a plain closer request needs the model\'s clause (a bare answer is MISSING_DESTINATION)', async () => {
    const bad = await run('Move the armchair closer to the table but do not move it closer.', 'bare');
    expect(bad.safety.recovery).toMatchObject({ reason: 'CONTRADICTORY' });
    expect(poseOf(bad.out.scene, 'chair-a')).toBe(poseOf(bad.scene, 'chair-a'));
    // S1.3: a plain closer request needs the model's own closer clause; a bare answer is MISSING_DESTINATION (nothing moves)
    const plain = await run('Move the armchair closer to the table.', 'closer');
    expect(plain.safety.recovery).toBeUndefined();
    expect(plain.safety.prohibitions).toEqual([]);
    const silent = await run('Move the armchair closer to the table.', 'bare');
    expect(silent.safety.recovery).toMatchObject({ reason: 'MISSING_DESTINATION' });
    expect(poseOf(silent.out.scene, 'chair-a')).toBe(poseOf(silent.scene, 'chair-a'));
  });
});

describe('S1.3: structured destinationHint, keepItemIds and no fallback movement', () => {
  const before = { targeted: process.env.AI_TARGETED_MOVE, hier: process.env.AI_HIERARCHICAL_LAYOUT, global: process.env.AI_GLOBAL_LAYOUT_SCORE };
  beforeEach(() => { process.env.AI_TARGETED_MOVE = '1'; process.env.AI_HIERARCHICAL_LAYOUT = 'experimental'; process.env.AI_GLOBAL_LAYOUT_SCORE = 'off'; });
  afterEach(() => {
    for (const [key, value] of [['AI_TARGETED_MOVE', before.targeted], ['AI_HIERARCHICAL_LAYOUT', before.hier], ['AI_GLOBAL_LAYOUT_SCORE', before.global]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const poseOf = (scene: SceneDocument, id: string) => JSON.stringify(scene.items.find((i) => i.id === id));
  const at = (scene: SceneDocument, id: string) => scene.items.find((i) => i.id === id)!.position;
  const dist = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z);
  const go = async (over: Partial<PipelineInput>, relations?: Responder) => {
    const { pipeline, input, scene, relationItems } = setup(relations ? { relations } : {});
    const request = input({ moveItemIds: ['chair-a'], ...over });
    const out = await pipeline.run(request);
    return { out, scene, safety: intentSafetyOf(request), relationItems };
  };

  it('NO FALLBACK MOVEMENT: a bare answer to "move it closer" is MISSING_DESTINATION, the scene is returned unchanged and nothing is suggested to the solver', async () => {
    const { out, scene, safety } = await go({ moveReferenceItemId: 'table-1', brief: 'Move the armchair closer to the table.' });
    expect(safety.recovery).toMatchObject({ reason: 'MISSING_DESTINATION' });
    expect(out.intentOutcome).toMatchObject({ status: 'recovery_needed', recovery: { reason: 'MISSING_DESTINATION' } });
    for (const item of scene.items) expect(poseOf(out.scene, item.id)).toBe(poseOf(scene, item.id));
  });

  it('a structured closer hint is an explicit destination: a bare answer still moves the armchair closer, no recovery', async () => {
    const { out, scene, safety } = await go({ brief: 'A bit more.', moveReferenceItemId: 'table-1', destinationHint: { kind: 'closer', referenceId: 'table-1', amount: 'little' } });
    expect(safety.recovery).toBeUndefined();
    expect(out.intentOutcome?.status).not.toBe('recovery_needed');
    const table = at(scene, 'table-1');
    expect(dist(at(out.scene, 'chair-a'), table)).toBeLessThan(dist(at(scene, 'chair-a'), table) - 0.02);
    for (const id of ['sofa-1', 'chair-b', 'table-1']) expect(poseOf(out.scene, id)).toBe(poseOf(scene, id));
  });

  it('a structured view-displacement hint moves the armchair along the camera direction (heading needed), without any phrase', async () => {
    const { out, scene, safety } = await go({ brief: 'Again.', viewHeadingRad: 0, destinationHint: { kind: 'displacement', direction: 'left', frame: 'view', amount: 'little' } });
    expect(safety.recovery).toBeUndefined();
    // heading 0: the viewer looks along +z, so left is +x
    expect(at(out.scene, 'chair-a').x).toBeGreaterThan(at(scene, 'chair-a').x + 0.05);
    expect(Math.abs(at(out.scene, 'chair-a').z - at(scene, 'chair-a').z)).toBeLessThan(0.02);
  });

  it('the hint replaces the model\'s own positional hint (zone centring) instead of adding to it', async () => {
    const zoneAnswer: Responder = (request) => {
      const trusted = JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as { items: { alias: string }[]; zones: { id: string }[] };
      return { relations: trusted.items.map((i) => ({ item: i.alias, ...(trusted.zones[0] ? { centeredOn: { type: 'zone', zoneId: trusted.zones[0].id }, zone: trusted.zones[0].id } : {}) })) };
    };
    const { out, scene, safety } = await go({ brief: 'A bit more.', viewHeadingRad: 0, destinationHint: { kind: 'displacement', direction: 'left', frame: 'view', amount: 'little' } }, zoneAnswer);
    expect(safety.recovery).toBeUndefined();
    expect(at(out.scene, 'chair-a').x).toBeGreaterThan(at(scene, 'chair-a').x + 0.05);
  });

  it('a hint that does what the brief forbids is PROHIBITED_BY_USER (never obeyed), the armchair stays', async () => {
    const { out, scene, safety } = await go({ brief: "No, don't move it closer.", moveReferenceItemId: 'table-1', destinationHint: { kind: 'closer', referenceId: 'table-1', amount: 'little' } });
    expect(safety.recovery).toMatchObject({ reason: 'PROHIBITED_BY_USER' });
    expect(poseOf(out.scene, 'chair-a')).toBe(poseOf(scene, 'chair-a'));
  });

  it('a hint whose reference is not a fixed item of the design is MISSING_REFERENCE, nothing moves', async () => {
    const { out, scene, safety } = await go({ brief: 'More.', destinationHint: { kind: 'closer', referenceId: 'ghost', amount: 'little' } });
    expect(safety.recovery).toMatchObject({ reason: 'MISSING_REFERENCE' });
    expect(poseOf(out.scene, 'chair-a')).toBe(poseOf(scene, 'chair-a'));
  });

  it('a brief with a number and unit keeps the model\'s own clause: the hint (no quantity) does not override it', async () => {
    const { safety, out, scene } = await go({ brief: '10 cm more.', moveReferenceItemId: 'table-1', destinationHint: { kind: 'closer', referenceId: 'table-1', amount: 'little' } });
    expect(safety.recovery?.reason).toBe('MISSING_DESTINATION');
    expect(poseOf(out.scene, 'chair-a')).toBe(poseOf(scene, 'chair-a'));
  });

  it('keepItemIds: "Don\'t move the sofa; move the armchair closer" is valid for the armchair; without keepItemIds it is CONTRADICTORY', async () => {
    const brief = "Don't move the sofa, move the armchair closer to the table.";
    const kept = await go({ brief, moveReferenceItemId: 'table-1', keepItemIds: ['sofa-1'] }, closerTo(3.6, 2.1));
    expect(kept.safety.recovery).toBeUndefined();
    expect(kept.safety.prohibitions.map((p) => p.kind)).not.toContain('noMove');
    const table = at(kept.scene, 'table-1');
    expect(dist(at(kept.out.scene, 'chair-a'), table)).toBeLessThan(dist(at(kept.scene, 'chair-a'), table) - 0.02);
    for (const id of ['sofa-1', 'chair-b', 'table-1']) expect(poseOf(kept.out.scene, id)).toBe(poseOf(kept.scene, id));
    const plain = await go({ brief, moveReferenceItemId: 'table-1' }, closerTo(3.6, 2.1));
    expect(plain.safety.recovery).toMatchObject({ reason: 'CONTRADICTORY' });
    expect(poseOf(plain.out.scene, 'chair-a')).toBe(poseOf(plain.scene, 'chair-a'));
  });

  it('keepItemIds with a bare answer still moves nothing: the negation of the kept object is not a movement clause for the target', async () => {
    const { out, scene, safety } = await go({ brief: "Don't move the sofa.", keepItemIds: ['sofa-1'] });
    expect(safety.recovery).toMatchObject({ reason: 'MISSING_DESTINATION' });
    for (const item of scene.items) expect(poseOf(out.scene, item.id)).toBe(poseOf(scene, item.id));
  });
});

describe('archived targeted A5 replay', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('replays the archived response, moves closer to the resolved TV unit and keeps all 24 locks', async () => {
    // proposal-193068e6de467e60 retains the scene, catalogue and exact A5 JSON. The brief is redacted.
    const archive = JSON.parse(readFileSync(join(__dirname, '__fixtures__/targeted-closer-capture.json'), 'utf8')) as
      Pick<SerialisedLayoutInput, 'room' | 'products' | 'fixtures'> & {
        initialScene: SceneDocument; a5: unknown; movedId: string; referenceId: string;
      };
    const scene = SceneDocumentSchema.parse(archive.initialScene);
    const room = RoomDocumentSchema.parse(archive.room);
    const dims = new Map(archive.products);
    const fixtures = new Map(archive.fixtures);
    const world = new World(room);
    const priced = new Map<string, PricedProduct>(archive.products.map(([id, product]) => [id, {
      productId: id, name: product.categorySlug ?? id, price: 1, currency: 'TRY', variants: [],
      vendor: { id: 'fixture-vendor', slug: 'fixture-vendor', companyName: 'Fixture vendor' },
    }]));
    world.catalog.catalogForProductIds = async () => ({ dims, fixtures, priced, recess: new Map() });
    const usage = new FakeUsage();
    const ai = new FakeAi(usage, { relations: () => archive.a5 });
    const captures: LayoutCapture[] = [];
    const events: ProposalTrace[] = [];
    vi.stubEnv('AI_TARGETED_MOVE', '1');
    vi.stubEnv('AI_HIERARCHICAL_LAYOUT', 'experimental');
    vi.stubEnv('AI_GLOBAL_LAYOUT_SCORE', 'off');
    const pipeline = new ProposalPipeline({
      ai, usage, candidates: world.candidates, products: world.productsPort as never, model: usage.model,
      layout: inlineLayoutRunner, catalog: world.catalog,
      observe: { layout: c => captures.push(c), proposal: e => events.push(e) },
    }, { ...DEFAULT_OPTIONS, notes: false, existingSuggestions: false });
    const out = await pipeline.run({
      roomId: scene.roomId, userId: 'u1', designId: uuid(2), baseVersion: 3, operationId: 'prop-capture-replay',
      lease: ai.lease, startedAt: Date.now(), mode: 'PLACE_ONLY', brief: 'Sehpayı koltukla TV ünitesinin arasında tut ve TV ünitesine biraz daha yaklaştır.',
      priceBand: null, allowMoveManual: true, pinned: [], room, working: scene, stored: scene, maxNewItems: 15, styles: [],
      moveItemIds: [archive.movedId], moveReferenceItemId: archive.referenceId,
    });

    // S1.3 (documented change): the archived A5 answer is `centeredOn: zone z-right` and NO destination clause. The deterministic fallback
    // used to read "biraz daha yaklaştır" out of the brief and move the table 0.10 m closer; that made movement out of a phrase. Now the
    // answer is a MISSING_DESTINATION recovery: the zone hint is not obeyed, nothing is invented, the table stays and the user is asked.
    expect(ai.calls.map(c => c.feature)).toEqual(['relations']);
    expect(captures[0]!.input.relations).toEqual({ zones: [], items: [{ item: archive.movedId }] });
    expect(events.find(e => e.phase === 'start')?.permissions?.lockedIds).toHaveLength(24);
    const returned = new Map(out.scene.items.map(i => [i.id, i]));
    expect(returned.size).toBe(25);
    for (const original of scene.items) expect(returned.get(original.id)).toEqual(original);
    expect(out.intentOutcome).toMatchObject({ status: 'recovery_needed', recovery: { reason: 'MISSING_DESTINATION' } });
    expect(out.warnings.map(w => w.code)).toEqual(['LAYOUT_INTENT_RECOVERY_NEEDED']);
    // what the old fallback would have added is traced as a diagnostic only
    expect(events.find(e => e.phase === 'hard-check')).toMatchObject({ suggestedIntent: [{ itemId: archive.movedId, kind: 'closer', amount: 'little' }] });
    expect(events.find(e => e.phase === 'finish')?.hardCheck).toMatchObject({ passed: true, saveRulesPassed: true });
  });
});

describe('FIX-01: notes stage skipped for a targeted move; intentOutcome.unchanged for an already-true request', () => {
  const before = { targeted: process.env.AI_TARGETED_MOVE };
  beforeEach(() => { process.env.AI_TARGETED_MOVE = '1'; });
  afterEach(() => { if (before.targeted === undefined) delete process.env.AI_TARGETED_MOVE; else process.env.AI_TARGETED_MOVE = before.targeted; });

  it('R5: a targeted PLACE_ONLY move makes no notes call and returns no notes', async () => {
    const { pipeline, input, ai } = setup({ notes: true });
    const out = await pipeline.run(input({ moveItemIds: ['chair-a'] }));
    expect(ai.calls.some((c) => c.feature === 'notes')).toBe(false);
    expect(out.notes).toBeUndefined();
  });

  it('R5 control: without moveItemIds (whole-room PLACE_ONLY) the notes stage still runs', async () => {
    const { pipeline, input, ai } = setup({ notes: true });
    await pipeline.run(input());
    expect(ai.calls.some((c) => c.feature === 'notes')).toBe(true);
  });

  it('R4: an already-true "near" request is satisfied, nothing moves, and intentOutcome.unchanged is true', async () => {
    const base = setup();
    // The table already stands where "near the sofa" would put it (its pose is the solved position of the same request).
    const scene = { ...base.scene, items: base.scene.items.map((i) => (i.id === 'table-1' ? { ...i, position: { ...i.position, x: 3.825 }, rotationY: Math.PI / 2 } : i)) };
    const out = await base.pipeline.run(base.input({ moveItemIds: ['table-1'], canonicalDestination: [{ kind: 'near', referenceId: 'sofa-1' }], working: scene, stored: scene }));
    expect(out.intentOutcome).toMatchObject({ status: 'satisfied', unchanged: true });
    const pose = (doc: SceneDocument) => { const t = doc.items.find((i) => i.id === 'table-1')!; return [t.position, t.rotationY]; };
    expect(pose(out.scene)).toEqual(pose(scene));
  });

  it('R4: a request that really moves the item is not marked unchanged', async () => {
    const { pipeline, input } = setup();
    const out = await pipeline.run(input({ moveItemIds: ['chair-a'], canonicalDestination: [{ kind: 'near', referenceId: 'sofa-1' }] }));
    expect(out.intentOutcome?.unchanged).toBeUndefined();
  });
});

describe('FIX-01 live run 2: slot resolution', () => {
  const resolver = (over: Partial<SlotResolver> = {}): SlotResolver => ({ side: () => 'right', wall: (which) => (which === 'opposite-window' ? 2 : 0), wallCount: 4, ...over });
  it('against_wall opposite-window is resolved to the wall facing the window; without a resolvable wall it is refused', () => {
    expect(canonicalFromSlots([{ kind: 'against_wall', arg: 'opposite-window' }], [], resolver())).toEqual({ ok: true, destination: [{ kind: 'against_wall', wallIndex: 2 }] });
    expect(canonicalFromSlots([{ kind: 'against_wall', arg: 'opposite-door' }], [], resolver({ wall: () => undefined }))).toMatchObject({ ok: false, error: 'DESTINATION_INVALID' });
  });
  it('beside with no side: exactly two moved items mean both; one item gets the resolved side; three are asked', () => {
    expect(canonicalFromSlots([{ kind: 'beside', ref: 'ref1' }], ['sofa'], resolver({ several: true, count: 2 }))).toEqual({ ok: true, destination: [{ kind: 'beside', referenceId: 'sofa', side: 'both' }] });
    expect(canonicalFromSlots([{ kind: 'beside', ref: 'ref1' }], ['sofa'], resolver({ several: false, count: 1 }))).toEqual({ ok: true, destination: [{ kind: 'beside', referenceId: 'sofa', side: 'right' }] });
    expect(canonicalFromSlots([{ kind: 'beside', ref: 'ref1' }], ['sofa'], resolver({ several: true, count: 3, side: () => undefined }))).toMatchObject({ ok: false });
  });
  it('forward / backward with no reference keep the VIEW frame (unchanged); away_from_wall needs a distance and carries nothing else', () => {
    expect(canonicalFromSlots([{ kind: 'displacement', direction: 'forward', distanceM: 0.2 }], [])).toEqual({ ok: true, destination: [{ kind: 'displacement', direction: 'forward', frame: 'view', distanceM: 0.2 }] });
    expect(canonicalFromSlots([{ kind: 'away_from_wall', distanceM: 0.2 }], [])).toEqual({ ok: true, destination: [{ kind: 'away_from_wall', distanceM: 0.2 }] });
    expect(canonicalFromSlots([{ kind: 'away_from_wall' }], [])).toMatchObject({ ok: false, error: 'DESTINATION_INVALID' });
    expect(canonicalFromSlots([{ kind: 'away_from_wall', distanceM: 0.2, amount: 'little' }], [])).toMatchObject({ ok: false });
  });

  it('facing a door / window reference carries openingId (FIX-02, B3)', () => {
    expect(canonicalFromSlots([{ kind: 'facing', ref: 'ref1' }], [openingRef('win-1')])).toEqual({ ok: true, destination: [{ kind: 'facing', openingId: 'win-1' }] });
    expect(canonicalFromSlots([{ kind: 'facing', ref: 'ref1' }], ['tv'])).toEqual({ ok: true, destination: [{ kind: 'facing', referenceId: 'tv' }] });
  });
});
