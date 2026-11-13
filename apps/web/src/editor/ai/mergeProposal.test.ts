import { SceneDocumentSchema, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { emptyFurnitureBaseline, validateEditorScene } from '../editor.store';
import { previousAnchorsOf, previousSurfaceBindingsOf, wallsOf } from '@keyif/scene-engine';
import { ALL_SELECTED, FINISHES_SLOT_ID } from './ai.types';
import { AiMergeError, mergeAiProposal, suggestionProblem } from './mergeProposal';
import {
  chosenProductOf, clone, deepFreezeForTest, fixture, itemIdOf, otherProductOf, productsById, proposalOf, type SelectionPatch, selectionOf, slotIdOf,
} from './aiTestKit';

const room = fixture.room;
const current = fixture.request.scene;
const products = productsById();
const selection = selectionOf;
const merge = (patch: SelectionPatch = {}, proposal = proposalOf(), extra: { allowMove?: boolean; baseline?: SceneDocument } = {}) =>
  mergeAiProposal({ current, proposal, selection: selection(patch), room, products, ...extra });
const ids = (scene: SceneDocument) => scene.items.map((i) => i.id);

describe('contract property (S1)', () => {
  it('merging everything onto the request scene equals the server scene, except walls', () => {
    const proposal = proposalOf();
    const { walls: mergedWalls, ...merged } = merge({}, proposal);
    const { walls: serverWalls, ...server } = proposal.scene;
    expect(merged).toEqual(server);
    // The server paints the default wall and so clears `walls`, leaving only the accent walls it chose. The merge does the same:
    // a wall the user finished one by one would otherwise hide the proposed colour, so only the accent walls are left.
    expect(serverWalls.map((w) => w.wallIndex)).toEqual([1]);
    expect(current.walls.map((w) => w.wallIndex)).toEqual([3]);
    expect(mergedWalls).toEqual(serverWalls);
  });

  it('the merged scene has no BLOCK and parses as a scene document', () => {
    const merged = merge();
    const result = validateEditorScene(room, merged, products, previousAnchorsOf(current), previousSurfaceBindingsOf(current), emptyFurnitureBaseline());
    expect(result.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    expect(SceneDocumentSchema.safeParse(merged).success).toBe(true);
  });

  it('a receipt without slots[].target copies what differs from the request scene', () => {
    const proposal = proposalOf('withoutTarget');
    const merged = merge({}, proposal, { baseline: current });
    expect(merged.floor).toEqual(proposal.scene.floor);
    expect(merged.defaultWall).toEqual(proposal.scene.defaultWall);
    expect(merged.ceiling).toEqual(proposal.scene.ceiling);
    expect(merged.openings).toEqual(proposal.scene.openings);
    expect(merged.walls.find((w) => w.wallIndex === 1)).toEqual(proposal.scene.walls.find((w) => w.wallIndex === 1));
    expect(merged.walls.find((w) => w.wallIndex === 3)).toEqual(current.walls[0]);
    const off = merge({ removedSlots: [FINISHES_SLOT_ID] }, proposal, { baseline: current });
    expect(off.floor).toEqual(current.floor);
    expect(off.openings).toEqual(current.openings);
  });
});

describe('mergeAiProposal', () => {
  it('keeps cap:<objectId> fixture overrides and capturedLightsOn of the current scene', () => {
    const lit = { ...current, lighting: { ...current.lighting, capturedLightsOn: false, fixtures: [{ itemId: 'cap:scan-1', on: false, intensity: 1 }, { itemId: 'gone-item', on: false, intensity: 1 }] } };
    const merged = mergeAiProposal({ current: lit, proposal: proposalOf(), selection: selection(), room, products });
    expect(merged.lighting.fixtures).toEqual([{ itemId: 'cap:scan-1', on: false, intensity: 1 }]);
    expect(merged.lighting.capturedLightsOn).toBe(false);
  });

  it('is pure: frozen inputs are not mutated', () => {
    const frozen = deepFreezeForTest(clone(current));
    const proposal = deepFreezeForTest(proposalOf());
    expect(() => mergeAiProposal({ current: frozen, proposal, selection: ALL_SELECTED, room, products })).not.toThrow();
  });

  it('returns the current scene by identity when nothing is selected', () => {
    const proposal = proposalOf();
    const everything = proposal.slots.map((s) => s.slotId);
    const result = merge({ removedSlots: everything, skipBaseboard: true, skipLightPreset: true }, proposal);
    expect(result).toBe(current);
  });

  it('marks new items origin AI and leaves the user items alone', () => {
    const merged = merge();
    expect(merged.items.find((i) => i.id === 'item-user-1')).toBe(current.items[0]);
    for (const id of proposalOf().aiItemIds) expect(merged.items.find((i) => i.id === id)?.origin).toBe('AI');
  });

  it('a removed slot drops its items; a removed item drops only itself', () => {
    const [sofa, table] = [itemIdOf('kanepe'), itemIdOf('sehpa')];
    expect(ids(merge({ removedSlots: [slotIdOf('kanepe')] }))).not.toContain(sofa);
    expect(ids(merge({ removedItems: [table] }))).not.toContain(table);
    expect(ids(merge({ removedItems: [table] }))).toContain(sofa);
  });

  it('the new curtain rail stays only while its curtain does; an existing rail is never removed', () => {
    expect(merge().curtainRails).toHaveLength(1);
    expect(merge({ removedSlots: ['s11'] }).curtainRails).toBeUndefined();
    const withRail = clone(current);
    withRail.curtainRails = [{ id: 'old-rail', wallIndex: 2, offset: 0.2, length: 1, height: 2.2 }];
    const proposal = proposalOf();
    proposal.scene.curtainRails = [...withRail.curtainRails, ...(proposal.scene.curtainRails ?? [])];
    const merged = mergeAiProposal({ current: withRail, proposal, selection: selection({ removedSlots: ['s11'] }), room, products });
    expect(merged.curtainRails?.map((r) => r.id)).toEqual(['old-rail']);
  });

  it('CV2-21 R10: on an existing layered rail a kept AI curtain keeps the solver\'s free-layer slot and hangs on that line; a removed one leaves no slot', () => {
    const curtainId = 'ai-0123456789-s11';
    const existing = { id: 'old-rail', wallIndex: 2, offset: 1.35, length: 2.7, height: 2.4, mount: 'WALL' as const, layers: [{ itemId: 'user-tul' }, {}] };
    const withRail = clone(current);
    const proposal = proposalOf();
    const aiCurtain = proposal.scene.items.find((i) => i.id === curtainId)!;
    withRail.items = [...withRail.items, { ...aiCurtain, id: 'user-tul', origin: 'MANUAL' }];
    withRail.curtainRails = [existing];
    proposal.scene.curtainRails = [{ ...existing, layers: [{ itemId: 'user-tul' }, { itemId: curtainId }] }];
    // Flag off: the solver's slot is not merged (the AI never writes layers then).
    const off = mergeAiProposal({ current: withRail, proposal, selection: selection(), room, products });
    expect(off.curtainRails![0]!.layers).toEqual([{ itemId: 'user-tul' }, {}]);
    const merged = mergeAiProposal({ current: withRail, proposal, selection: selection(), room, products, curtainLayersEnabled: true });
    expect(merged.curtainRails).toHaveLength(1);
    expect(merged.curtainRails![0]!.layers).toEqual([{ itemId: 'user-tul' }, { itemId: curtainId }]);
    const curtain = merged.items.find((i) => i.id === curtainId)!;
    const wall = wallsOf(room.floorPolygon)[2]!;
    expect((curtain.position.x - wall.start[0]) * wall.inwardNormal[0] + (curtain.position.z - wall.start[1]) * wall.inwardNormal[1]).toBeCloseTo(0.32, 9);
    // The existing slot is never taken over, and a removed curtain leaves its slot free.
    const stolen = clone(proposal);
    stolen.scene.curtainRails = [{ ...existing, layers: [{ itemId: curtainId }, {}] }];
    expect(mergeAiProposal({ current: withRail, proposal: stolen, selection: selection(), room, products, curtainLayersEnabled: true }).curtainRails![0]!.layers).toEqual([{ itemId: 'user-tul' }, {}]);
    const removed = mergeAiProposal({ current: withRail, proposal, selection: selection({ removedSlots: ['s11'] }), room, products, curtainLayersEnabled: true });
    expect(removed.curtainRails![0]!.layers).toEqual([{ itemId: 'user-tul' }, {}]);
  });

  it('finishes: a kept default-wall finish repaints the walls the user finished one by one; an opening keeps its style and colour', () => {
    const merged = merge();
    expect(merged.walls.find((w) => w.wallIndex === 3)).toBeUndefined();
    expect(merged.walls.find((w) => w.wallIndex === 1)?.material.productId).toBeDefined();
    expect(merged.openings.find((o) => o.openingId === 'window-main')).toMatchObject({ style: 'DOUBLE', color: 'white' });
    const noFloor = merge({ removedSlots: proposalOf().slots.filter((s) => s.status === 'FINISH').map((s) => s.slotId) });
    expect(noFloor.floor).toEqual(current.floor);
    expect(noFloor.defaultWall).toEqual(current.defaultWall);
    expect(noFloor.walls).toEqual(current.walls);
    expect(noFloor.openings).toEqual(current.openings);
  });

  it('a removed default-wall slot leaves the user walls alone', () => {
    const wallSlot = proposalOf().slots.find(
      (s) => s.status === 'FINISH' && s.target?.surfaceTarget === 'WALL' && s.target.accentWallIndex === undefined,
    );
    expect(wallSlot).toBeDefined();
    const merged = merge({ removedSlots: [wallSlot!.slotId] });
    expect(merged.defaultWall).toEqual(current.defaultWall);
    expect(merged.walls.find((w) => w.wallIndex === 3)).toEqual(current.walls[0]);
  });

  it('skipBaseboard and skipLightPreset are honoured', () => {
    expect(merge({ skipBaseboard: true }).baseboard).toBeUndefined();
    expect(merge({ skipLightPreset: true }).lighting.preset).toBe(current.lighting.preset);
    expect(merge().baseboard).toBeDefined();
  });

  it('CV2-25 AI guard: a skirting-v1 baseboard or a skirting/* key in the current scene is never replaced by the proposal', () => {
    const proposal = proposalOf();
    expect(proposal.scene.baseboard).toBeDefined();
    for (const baseboard of [
      { key: 'wall/paint-sage', height: 0.08, profile: 'chamfered' },
      { key: 'wall/paint-sage', height: 0.08, matchFloor: true as const },
      { key: 'skirting/oak', height: 0.08 },
    ]) {
      const own = { ...clone(current), baseboard };
      const merged = mergeAiProposal({ current: own, proposal, selection: selection(), room, products });
      expect(merged.baseboard).toEqual(baseboard);
    }
    // A legacy baseboard still takes the proposal (unchanged behaviour).
    const legacy = { ...clone(current), baseboard: { key: 'wall/paint-sage', height: 0.08 } };
    expect(mergeAiProposal({ current: legacy, proposal, selection: selection(), room, products }).baseboard).toEqual(proposal.scene.baseboard);
  });

  it('fixtureItemId is the proposal value only for a kept new AI item, else the current value', () => {
    expect(merge().lighting.fixtureItemId).toBe(itemIdOf('lambader'));
    const dropped = merge({ removedSlots: [slotIdOf('lambader')] });
    expect(dropped.lighting.fixtureItemId).toBeNull();
    const withLamp = clone(current);
    withLamp.lighting = { ...withLamp.lighting, fixtureItemId: 'item-user-1' };
    const kept = mergeAiProposal({ current: withLamp, proposal: proposalOf(), selection: selection({ removedSlots: [slotIdOf('lambader')] }), room, products });
    expect(kept.lighting.fixtureItemId).toBe('item-user-1');
  });

  it('a swapped floor and a swapped door leave no variantId key and still parse', () => {
    const proposal = proposalOf();
    proposal.scene.floor = { ...proposal.scene.floor, variantId: '00000000-0000-4000-8000-0000000000aa' };
    proposal.scene.openings = proposal.scene.openings.map((o) => (o.openingId === 'door-main' ? { ...o, variantId: '00000000-0000-4000-8000-0000000000bb' } : o));
    const swaps = {
      [slotIdOf('parke')]: { productId: otherProductOf('parke', 'SURFACE') },
      [slotIdOf('kapi')]: { productId: otherProductOf('kapi') },
    };
    const merged = mergeAiProposal({ current, proposal, selection: selection({ swaps }), room, products });
    expect('variantId' in merged.floor).toBe(false);
    expect(merged.floor.productId).toBe(swaps[slotIdOf('parke')]!.productId);
    expect(merged.openings.find((o) => o.openingId === 'door-main')?.productId).toBe(swaps[slotIdOf('kapi')]!.productId);
    expect('variantId' in merged.openings.find((o) => o.openingId === 'door-main')!).toBe(false);
    expect(SceneDocumentSchema.safeParse(merged).success).toBe(true);
  });

  it('an object swap goes through computeReplacement (variant reset, id kept); a refused swap throws', () => {
    const sofaSlot = slotIdOf('kanepe');
    const swap = { [sofaSlot]: { productId: otherProductOf('kanepe') } };
    const merged = merge({ swaps: swap });
    const sofa = merged.items.find((i) => i.id === itemIdOf('kanepe'))!;
    expect(sofa.productId).toBe(swap[sofaSlot]!.productId);
    expect(sofa.variantId).toBeNull();
    expect(sofa.origin).toBe('AI');
    expect(() => merge({ swaps: { [sofaSlot]: { productId: chosenProductOf('perde') } } })).toThrow(AiMergeError);
  });

  it('throws PRODUCT_MISSING for a kept item without a product', () => {
    const slim = { ...products };
    delete slim[chosenProductOf('kanepe')];
    expect(() => mergeAiProposal({ current, proposal: proposalOf(), selection: ALL_SELECTED, room, products: slim })).toThrow(
      expect.objectContaining({ code: 'PRODUCT_MISSING' }),
    );
  });
});

/** A small proposal over a user scene with hosted guests, to exercise the parent fixpoint and moved items. */
function hosted() {
  const proposal = proposalOf();
  const user = (id: string, extra: Partial<PlacedItem> = {}): PlacedItem => ({
    ...current.items[0]!, id, origin: 'MANUAL', ...extra,
  });
  return { proposal, user };
}

describe('hosts, guests and moved items', () => {
  it('dropping a host drops the AI guests on it, to a fixpoint', () => {
    const { proposal } = hosted();
    const guest = (id: string, parentItemId: string): PlacedItem => ({ ...proposal.scene.items.find((i) => i.id === itemIdOf('lambader'))!, id, parentItemId });
    proposal.scene.items = [...proposal.scene.items, guest('g1', itemIdOf('sehpa')), guest('g2', 'g1')];
    proposal.aiItemIds = [...proposal.aiItemIds, 'g1', 'g2'];
    proposal.slots = proposal.slots.map((s) => (s.slotId === slotIdOf('sehpa') ? { ...s, itemIds: [...s.itemIds, 'g1', 'g2'] } : s));
    const merged = mergeAiProposal({ current, proposal, selection: selection({ removedItems: [itemIdOf('sehpa')] }), room, products });
    expect(ids(merged)).not.toContain('g1');
    expect(ids(merged)).not.toContain('g2');
    expect(ids(merged)).toContain(itemIdOf('kanepe'));
  });

  it('PLACE_ONLY moved items: kept = new pose and origin AI, reverted = old pose and MANUAL; guests follow', () => {
    const { proposal, user } = hosted();
    const host = user('u-host', { position: { x: 1, y: 0, z: 1 } });
    const guestItem = user('u-guest', { position: { x: 1, y: 0.4, z: 1 }, parentItemId: 'u-host' });
    const base = { ...clone(current), items: [host, guestItem] };
    const movedHost = { ...host, position: { x: 3, y: 0, z: 3 }, origin: 'AI' as const };
    const movedGuest = { ...guestItem, position: { x: 3, y: 0.4, z: 3 }, origin: 'AI' as const };
    proposal.scene = { ...proposal.scene, items: [movedHost, movedGuest] };
    proposal.aiItemIds = ['u-host', 'u-guest'];
    proposal.slots = [];
    const kept = mergeAiProposal({ current: base, proposal, selection: ALL_SELECTED, room, products, allowMove: true });
    expect(kept.items.map((i) => [i.id, i.position.x, i.origin])).toEqual([['u-host', 3, 'AI'], ['u-guest', 3, 'AI']]);
    const reverted = mergeAiProposal({ current: base, proposal, selection: selection({ removedItems: ['u-host'] }), room, products, allowMove: true });
    expect(reverted.items.map((i) => [i.id, i.position.x, i.origin])).toEqual([['u-host', 1, 'MANUAL'], ['u-guest', 1, 'MANUAL']]);
    // Without the PLACE_ONLY consent those ids are ignored.
    const ignored = mergeAiProposal({ current: base, proposal, selection: ALL_SELECTED, room, products, allowMove: false });
    expect(ignored.items).toEqual(base.items);
  });
});

describe('MOD-3b: an AI proposal never touches a composition member', () => {
  const member = (id: string, extra: Partial<PlacedItem> = {}): PlacedItem => ({
    ...current.items[0]!, id, origin: 'MANUAL', compositionId: 'comp-1', ...extra,
  });

  it('a proposed move of a member is ignored, the member stays exactly where it is', () => {
    const proposal = proposalOf();
    const m = member('m1', { position: { x: 1, y: 0, z: 1 } });
    const base = { ...clone(current), items: [m] };
    proposal.scene = { ...proposal.scene, items: [{ ...m, position: { x: 3, y: 0, z: 3 }, origin: 'AI' as const }] };
    proposal.aiItemIds = ['m1'];
    proposal.slots = [];
    const merged = mergeAiProposal({ current: base, proposal, selection: ALL_SELECTED, room, products, allowMove: true });
    expect(merged.items).toEqual(base.items);
  });

  it('a new AI item that claims a compositionId is dropped', () => {
    const proposal = proposalOf();
    const sofa = itemIdOf('kanepe');
    proposal.scene = {
      ...proposal.scene,
      items: proposal.scene.items.map((i) => (i.id === sofa ? { ...i, compositionId: 'comp-1' } : i)),
    };
    const merged = merge({}, proposal);
    expect(ids(merged)).not.toContain(sofa);
    expect(merged.items.every((i) => i.compositionId === undefined)).toBe(true);
  });

  it('a suggestion on a member is disabled, so REMOVE / SWAP / MOVE never apply to it', () => {
    const m = member('m1');
    const base = { ...clone(current), items: [m] };
    const from = { productId: m.productId, position: { ...m.position }, rotationY: m.rotationY };
    for (const action of ['REMOVE', 'MOVE', 'SWAP'] as const) {
      const s = {
        id: `s-${action}`, itemId: 'm1', action, reason: 'FLOW', note: null, from, priceDeltaTry: 0,
        to: { position: { x: 2, y: 0, z: 2 }, rotationY: 0 },
        swap: { productId: chosenProductOf('kanepe'), variantId: null, unitPrice: 1 },
      } as unknown as Parameters<typeof suggestionProblem>[0];
      expect(suggestionProblem(s, base, room, products)).toBe('editor.ai.suggestions.disabled.changed');
    }
    // The same item without a group is a valid target.
    const free = { ...clone(current), items: [{ ...m, compositionId: undefined }] };
    const removeFree = { id: 'r', itemId: 'm1', action: 'REMOVE', reason: 'FLOW', note: null, from, priceDeltaTry: 0 } as unknown as Parameters<typeof suggestionProblem>[0];
    expect(suggestionProblem(removeFree, free, room, products)).toBeNull();
  });

  it('applyAiProposal leaves the group unchanged when the proposal moves a member', async () => {
    const { useEditorStore } = await import('../editor.store');
    const { loadFixture } = await import('./aiTestKit');
    const m = member('m1', { position: { x: 1, y: 0, z: 1 } });
    loadFixture({ ...clone(current), items: [m] });
    const proposal = proposalOf();
    proposal.designId = fixture.designId;
    proposal.scene = { ...proposal.scene, items: [{ ...m, position: { x: 3, y: 0, z: 3 }, origin: 'AI' as const }] };
    proposal.aiItemIds = ['m1'];
    proposal.slots = [];
    const before = useEditorStore.getState().scene!.items.find((i) => i.id === 'm1')!;
    useEditorStore.getState().applyAiProposal(proposal, ALL_SELECTED, { allowMove: true });
    expect(useEditorStore.getState().scene!.items.find((i) => i.id === 'm1')).toEqual(before);
  });
});
