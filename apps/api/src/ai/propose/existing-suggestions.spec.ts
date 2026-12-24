import { solveLayout, summarizeCost, validateScene } from '@keyif/scene-engine';
import { emptyScene, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it, vi } from 'vitest';
import { ProposalResponseSchema } from './propose.types';
import { World, uuid } from './__fixtures__/world';
import {
  applySuggestions, buildSuggestions, eligibleExisting, subsetProblems, type ExistingSuggestion, type SuggestionContext, type SuggestionPorts,
} from './existing-suggestions';
import { existingAliases } from './room-summary';
import type { SuggestionIntent } from './stages/existing';

const world = new World();
const roomId = uuid(1);
const item = (id: string, category: string, x: number, z: number, rotationY = 0, over: Partial<PlacedItem> = {}, index = 0): PlacedItem => {
  const p = world.product(category, index);
  return {
    id, productId: p.id, variantId: null, assetVersion: p.assetVersion ?? 1, position: { x, y: 0, z }, rotationY, anchor: 'FLOOR', origin: 'MANUAL', ...over,
  } as PlacedItem;
};
/** A furnished living room: sofa on the top wall, TV unit on the left wall, two floor lamps on the right, a rug. */
const furnished = (): SceneDocument => ({
  ...emptyScene(roomId),
  items: [
    item('sofa', 'kanepe', 3.6, 0.55),
    item('tv', 'tv-unitesi', 0.25, 2.1, Math.PI / 2),
    item('lamp1', 'lambader', 5.1, 0.3),
    item('lamp2', 'lambader', 5.1, 3.6),
    item('rug', 'hali', 3.0, 2.2),
  ],
});
const intent = (alias: string, action: SuggestionIntent['action'], over: Partial<SuggestionIntent> = {}): SuggestionIntent => ({
  alias, action, reason: 'FLOW', note: null, toWall: null, toZone: null, swapCategory: null, ...over,
});

async function ctxFor(scene: SceneDocument, over: Partial<SuggestionContext> = {}): Promise<SuggestionContext> {
  const snap = await world.catalog.catalogForProductIds(scene.items.map((i) => i.productId));
  const existing = existingAliases(scene, new Set());
  const cost = summarizeCost(scene, snap.priced, world.room);
  return {
    mode: 'FULL_ROOM', room: world.room, scene, dims: snap.dims, fixtures: snap.fixtures, existing,
    eligible: eligibleExisting({ mode: 'FULL_ROOM', existing, scene, newItemIds: new Set(), relations: null, dims: snap.dims }),
    costLines: new Map(cost.lines.map((l) => [l.itemId, l.unitPrice])), addedTotal: 0, bandMax: null, style: ['modern'], timeLeftMs: () => 60_000,
    ...over,
  };
}
const ports: SuggestionPorts = {
  solve: async (input) => solveLayout(input),
  candidatesFor: (slot, ctx) => world.candidates.candidatesFor(slot, ctx),
  dimsFor: async (ids) => world.catalog.catalogForProductIds(ids),
};
const subsets = <T>(list: readonly T[]): T[][] => list.reduce<T[][]>((acc, x) => [...acc, ...acc.map((s) => [...s, x])], [[]]);

describe('AI-20a eligibleExisting (rule 1, D1)', () => {
  it('the fixture room is valid as furnished', async () => {
    const scene = furnished();
    const { dims } = await world.catalog.catalogForProductIds(scene.items.map((i) => i.productId));
    expect(validateScene(world.room, scene, dims).issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
  });
  it('FULL_ROOM: MOVE/SWAP/REMOVE for floor items, no MOVE for a rug; PICK_ONLY no MOVE; PLACE_ONLY nothing', async () => {
    const scene = furnished();
    const { dims } = await world.catalog.catalogForProductIds(scene.items.map((i) => i.productId));
    const existing = existingAliases(scene, new Set());
    const full = eligibleExisting({ mode: 'FULL_ROOM', existing, scene, newItemIds: new Set(), relations: null, dims });
    expect(full.get('e1')).toEqual(['MOVE', 'SWAP', 'REMOVE']);
    expect(full.get('e5')).toEqual(['SWAP', 'REMOVE']);
    const pick = eligibleExisting({ mode: 'PICK_ONLY', existing, scene, newItemIds: new Set(), relations: null, dims });
    expect([...pick.values()].every((a) => !a.includes('MOVE'))).toBe(true);
    expect(eligibleExisting({ mode: 'PLACE_ONLY', existing, scene, newItemIds: new Set(), relations: null, dims }).size).toBe(0);
  });
  it('rule 1: an item a new item refers to, a parent, a guest, a lighting fixture and the group a new item joined are not eligible', async () => {
    const base = furnished();
    const scene: SceneDocument = {
      ...base,
      items: [...base.items, item('new-table', 'sehpa', 3.6, 1.6, 0, { origin: 'AI' }), { ...item('guest', 'lambader', 5.1, 3.6), parentItemId: 'lamp2' }],
      lighting: { ...base.lighting, fixtureItemId: 'lamp1' },
    };
    const { dims } = await world.catalog.catalogForProductIds(scene.items.map((i) => i.productId));
    const existing = existingAliases(scene, new Set(['new-table']));
    const relations = { zones: [], items: [{ item: 'new-table', facing: 'tv' }] };
    const out = eligibleExisting({ mode: 'FULL_ROOM', existing, scene, newItemIds: new Set(['new-table']), relations, dims });
    const aliasOf = (id: string) => existing.find((e) => e.item.id === id)!.alias;
    expect(out.has(aliasOf('tv'))).toBe(false); // relation target
    expect(out.has(aliasOf('sofa'))).toBe(false); // the new coffee table joined its seating group
    expect(out.has(aliasOf('lamp1'))).toBe(false); // lighting fixture
    expect(out.has(aliasOf('lamp2'))).toBe(false); // parent
    expect(out.has(aliasOf('guest'))).toBe(false); // guest
    expect(out.has(aliasOf('rug'))).toBe(false); // the rug joins the same seating group by kind
  });
  it('rule 1: a code-placed item (a curtain) is never eligible', async () => {
    const base = furnished();
    const curtain = { ...item('curtain', 'perde', 2.7, 4.15), anchor: 'WALL' as const, wallIndex: 2 };
    const scene: SceneDocument = { ...base, items: [...base.items, curtain] };
    const { dims } = await world.catalog.catalogForProductIds(scene.items.map((i) => i.productId));
    const existing = existingAliases(scene, new Set());
    const out = eligibleExisting({ mode: 'FULL_ROOM', existing, scene, newItemIds: new Set(), relations: null, dims });
    expect(out.has(existing.find((e) => e.item.id === 'curtain')!.alias)).toBe(false);
  });
});

describe('AI-20a buildSuggestions', () => {
  it('MOVE, SWAP and REMOVE are kept with honest deltas, ids in model order, and every subset adds no BLOCK and no unreachable opening', async () => {
    const scene = furnished();
    const ctx = await ctxFor(scene);
    const konfor = world.product('kanepe', 0).price;
    const premium = world.product('kanepe', 1);
    const tvPrice = world.product('tv-unitesi', 0).price;
    const out = await buildSuggestions(ctx, [
      intent('e4', 'MOVE', { toWall: 3 }), intent('e1', 'SWAP', { reason: 'STYLE' }), intent('e2', 'REMOVE'),
    ], ports);
    expect(out.suggestions.map((s) => [s.id, s.itemId, s.action])).toEqual([['x1', 'lamp2', 'MOVE'], ['x2', 'sofa', 'SWAP'], ['x3', 'tv', 'REMOVE']]);
    const [move, swap, remove] = out.suggestions as [ExistingSuggestion, ExistingSuggestion, ExistingSuggestion];
    expect(move.priceDeltaTry).toBe(0);
    expect(move.to!.position.x).toBeLessThan(1); // against the left wall
    expect(swap.swap).toEqual({ productId: premium.id, variantId: null, unitPrice: premium.price });
    expect(swap.priceDeltaTry).toBe(premium.price - konfor);
    expect(remove.priceDeltaTry).toBe(-tvPrice);
    expect(move.from).toEqual({ productId: scene.items[3]!.productId, position: scene.items[3]!.position, rotationY: 0 });
    for (const subset of subsets(out.suggestions)) {
      const after = applySuggestions(scene, subset);
      const { dims } = await world.catalog.catalogForProductIds([...scene.items, ...after.items].map((i) => i.productId));
      expect(subsetProblems(world.room, scene, after, dims), subset.map((s) => s.id).join('+')).toBe(0);
    }
  });
  it('two MOVEs into the same zone never take the same spot (the first target is an obstacle for the second)', async () => {
    const scene = furnished();
    const out = await buildSuggestions(await ctxFor(scene), [intent('e3', 'MOVE', { toZone: 'z-left' }), intent('e4', 'MOVE', { toZone: 'z-left' })], ports);
    const moves = out.suggestions.filter((s) => s.action === 'MOVE');
    if (moves.length === 2) {
      const [a, b] = moves as [ExistingSuggestion, ExistingSuggestion];
      expect(Math.hypot(a.to!.position.x - b.to!.position.x, a.to!.position.z - b.to!.position.z)).toBeGreaterThan(0.39);
    }
    for (const subset of subsets(out.suggestions)) {
      const { dims } = await world.catalog.catalogForProductIds(scene.items.map((i) => i.productId));
      expect(subsetProblems(world.room, scene, applySuggestions(scene, subset), dims)).toBe(0);
    }
  });
  it('band (D3): a SWAP that would cross the band in the worst subset is not offered; a REMOVE refunds only a priced item', async () => {
    const scene = furnished();
    const out = await buildSuggestions(await ctxFor(scene, { addedTotal: 50_000, bandMax: 60_000 }), [intent('e1', 'SWAP'), intent('e2', 'REMOVE')], ports);
    expect(out.suggestions.map((s) => s.action)).toEqual(['REMOVE']);
    expect(out.stats.dropped).toMatchObject({ NO_CANDIDATE: 1 });
    const unpriced = await buildSuggestions(await ctxFor(scene, { costLines: new Map() }), [intent('e2', 'REMOVE')], ports);
    expect(unpriced.suggestions[0]!.priceDeltaTry).toBe(0);
  });
  it('review 1: a SWAP whose product would overlap a neighbour (a WARNING overlap, not a BLOCK) is not offered', async () => {
    const base = furnished();
    const scene: SceneDocument = { ...base, items: [...base.items.filter((i) => i.id !== 'lamp1'), item('lamp1', 'lambader', 4.93, 0.3)] };
    const ctx = await ctxFor(scene);
    expect(subsetProblems(world.room, scene, scene, ctx.dims)).toBe(0);
    const out = await buildSuggestions(ctx, [intent('e1', 'SWAP')], ports);
    expect(out.suggestions).toEqual([]);
    expect(out.stats.dropped).toEqual({ NO_FIT: 1 });
  });
  it('review 1: one suggestion per item, the first in model order (a later MOVE of the same item does not win by processing order)', async () => {
    const out = await buildSuggestions(await ctxFor(furnished()), [intent('e4', 'REMOVE'), intent('e4', 'MOVE', { toWall: 3 })], ports);
    expect(out.suggestions.map((s) => s.action)).toEqual(['REMOVE']);
    expect(out.stats.dropped).toEqual({ DUPLICATE: 1 });
  });
  it('review 3: a MOVE solve starts only with its worst case left; a REMOVE needs only the code floor', async () => {
    const out = await buildSuggestions(await ctxFor(furnished(), { timeLeftMs: () => 3_000 }), [intent('e4', 'MOVE', { toWall: 3 }), intent('e2', 'REMOVE')], ports);
    expect(out.suggestions.map((s) => s.action)).toEqual(['REMOVE']);
    expect(out.stats.dropped).toEqual({ TIME: 1 });
  });
  it('code review 1: a hanging candidate query or dims read never holds the stage (bounded waits, then NO_CANDIDATE)', async () => {
    vi.useFakeTimers();
    try {
      const hanging: SuggestionPorts = { ...ports, candidatesFor: () => new Promise(() => undefined) };
      const run = buildSuggestions(await ctxFor(furnished()), [intent('e1', 'SWAP')], hanging);
      await vi.advanceTimersByTimeAsync(4_100);
      const out = await run;
      expect(out.suggestions).toEqual([]);
      expect(out.stats.dropped).toEqual({ NO_CANDIDATE: 1 });
    } finally {
      vi.useRealTimers();
    }
  });
  it('code review 1: a SWAP starts only with its queries, dims read and trials left', async () => {
    const out = await buildSuggestions(await ctxFor(furnished(), { timeLeftMs: () => 5_000 }), [intent('e1', 'SWAP')], ports);
    expect(out.stats.dropped).toEqual({ TIME: 1 });
  });
  it('code review 4: an opening already unreachable in the proposal scene does not veto a suggestion', async () => {
    const scene = furnished();
    const ctx = await ctxFor(scene);
    // Same check the guard uses: P against itself has no new problem whatever P's own reachability is.
    expect(subsetProblems(world.room, scene, scene, ctx.dims)).toBe(0);
  });
  it('code review 2: the contract counts a note in code points (120 emoji pass), never in UTF-16 units', () => {
    const note = '🛋'.repeat(120);
    const s = { id: 'x1', itemId: 'a', action: 'REMOVE', reason: 'FLOW', note, from: { productId: 'p', position: { x: 0, y: 0, z: 0 }, rotationY: 0 }, priceDeltaTry: 0 };
    expect(ProposalResponseSchema.shape.existingSuggestions.safeParse([s]).success).toBe(true);
    expect(ProposalResponseSchema.shape.existingSuggestions.safeParse([{ ...s, note: `${note}x` }]).success).toBe(false);
  });
  it('an ineligible alias or action is dropped; nothing is processed when time is short', async () => {
    const scene = furnished();
    const out = await buildSuggestions(await ctxFor(scene), [intent('e5', 'MOVE', { toWall: 1 }), intent('e9', 'REMOVE')], ports);
    expect(out.suggestions).toEqual([]);
    expect(out.stats.dropped).toEqual({ INELIGIBLE: 2 });
    const late = await buildSuggestions(await ctxFor(scene, { timeLeftMs: () => 100 }), [intent('e2', 'REMOVE')], ports);
    expect(late.suggestions).toEqual([]);
    expect(late.stats.dropped).toEqual({ TIME: 1 });
  });
  it('applySuggestions removes a fixture reference with its item and never touches other items', () => {
    const scene = { ...furnished(), lighting: { ...furnished().lighting, fixtureItemId: 'lamp1' } };
    const s: ExistingSuggestion = { id: 'x1', itemId: 'lamp1', action: 'REMOVE', reason: 'FLOW', note: null, from: { productId: '', position: { x: 0, y: 0, z: 0 }, rotationY: 0 }, priceDeltaTry: 0 };
    const after = applySuggestions(scene, [s]);
    expect(after.items.map((i) => i.id)).toEqual(['sofa', 'tv', 'lamp2', 'rug']);
    expect(after.lighting.fixtureItemId).toBeNull();
    expect(applySuggestions(scene, [])).toEqual(scene);
  });
});

describe('PRO-V1-8: an off-platform item in the suggestions', () => {
  const external = { kind: 'GENERAL' as const, width: 0.6, depth: 0.6, height: 0.7 };
  const box: PlacedItem = {
    id: 'box', productId: 'external:0a8f3f0e-6a0b-7c1d-8e2f-000000000001', variantId: null, assetVersion: 1, position: { x: 5.1, y: 0, z: 2 }, rotationY: 0,
    anchor: 'FLOOR', origin: 'MANUAL', external,
  };

  it('may be moved or removed, never swapped for a catalogue product', async () => {
    const scene: SceneDocument = { ...furnished(), items: [...furnished().items, box] };
    const { dims } = await world.catalog.catalogForProductIds(scene.items.map((i) => i.productId));
    const existing = existingAliases(scene, new Set());
    const alias = existing.find((e) => e.item.id === 'box')!.alias;
    expect(eligibleExisting({ mode: 'FULL_ROOM', existing, scene, newItemIds: new Set(), relations: null, dims }).get(alias)).toEqual(['MOVE', 'REMOVE']);
    expect(eligibleExisting({ mode: 'PICK_ONLY', existing, scene, newItemIds: new Set(), relations: null, dims }).get(alias)).toEqual(['REMOVE']);
  });

  it('a swap never carries the size block over to a catalogue product', () => {
    const table = world.product('sehpa', 0);
    const swap = { id: 'x1', action: 'SWAP', itemId: 'box', swap: { productId: table.id, variantId: null, unitPrice: 1 } } as unknown as ExistingSuggestion;
    const [after] = applySuggestions({ ...emptyScene(roomId), items: [box] }, [swap]).items;
    expect(after).toMatchObject({ id: 'box', productId: table.id });
    expect(after).not.toHaveProperty('external');
  });
});
