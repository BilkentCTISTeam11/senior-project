import type { PlacedItem, SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { clone, fixture, productsById, selectionOf } from './ai/aiTestKit';
import { mergeAiProposal, unmergeablePlanItemIds } from './ai/mergeProposal';
import type { AiProposal } from './ai/ai.types';

/*
 * S2.4 preflight W5, item 4 (web side): the scene the editor merges for a PLAN proposal (`mergeAiProposal` over `aiItemIds`, slots = [])
 * versus the server scene. A probe named `DEFECT:` asserted the defective behaviour; S3.1 flips it to `FIXED (S3.1):` and asserts the fix.
 */
const room = fixture.room;
const base: SceneDocument = fixture.request.scene;
// the fixture holds one item: add a second one (same product, different id and place) so a plan can move two
const current: SceneDocument = { ...base, items: [...base.items, { ...clone(base.items[0]!), id: 'item-second', position: { ...base.items[0]!.position, z: base.items[0]!.position.z + 0.5 } }] };
const products = productsById();
const planProposalOf = (serverScene: SceneDocument, aiItemIds: string[]): AiProposal => ({
  proposalId: 'p', replayed: false, designId: fixture.designId, baseVersion: fixture.request.baseVersion, mode: 'PLACE_ONLY',
  summary: { roomType: null, style: [], title: 'plan' }, scene: serverScene, aiItemIds, band: null, slots: [], unplaced: [], warnings: [], unlitFixtureItemIds: [],
  plan: { outcome: 'satisfied', applicable: true, requiresApproval: false, baseVersion: fixture.request.baseVersion, sceneDigest: 'd', actions: [] },
} as unknown as AiProposal);
const moved = (item: PlacedItem, dx: number): PlacedItem => ({ ...item, position: { ...item.position, x: item.position.x + dx } });
const merge = (proposal: AiProposal, allowMove = true) => mergeAiProposal({ current, proposal, selection: selectionOf(), room, products, allowMove });

describe('S2.4 preflight W5 item 4: editor merge equals the server scene for plan proposals', () => {
  it('moved items listed in aiItemIds are copied verbatim (no snapping, no re-layout): merged scene equals the server scene exactly', () => {
    const [a, b] = current.items;
    expect(a && b).toBeTruthy();
    const server: SceneDocument = { ...clone(current), items: current.items.map((i) => (i.id === a!.id ? moved(i, 0.4137) : i.id === b!.id ? moved(i, -0.2) : i)) };
    const merged = merge(planProposalOf(server, [a!.id, b!.id]));
    expect(merged).toEqual(server);
    expect(merged.items.find((i) => i.id === a!.id)!.position.x).toBe(a!.position.x + 0.4137);
  });

  it('an item NOT listed in aiItemIds is never taken from the server scene (listed ids are the whole contract)', () => {
    const [a, b] = current.items;
    const server: SceneDocument = { ...clone(current), items: current.items.map((i) => (i.id === a!.id ? moved(i, 0.5) : i.id === b!.id ? moved(i, 0.5) : i)) };
    const merged = merge(planProposalOf(server, [a!.id]));
    expect(merged.items.find((i) => i.id === b!.id)).toEqual(b);
  });

  it('without allowMove the plan merge applies nothing (returns the current scene by identity): the editor sends allowMoveManual so a plan is never silently dropped', () => {
    const a = current.items[0]!;
    const server: SceneDocument = { ...clone(current), items: current.items.map((i) => (i.id === a.id ? moved(i, 0.4) : i)) };
    expect(merge(planProposalOf(server, [a.id]), false)).toBe(current);
  });

  it('FIXED (S3.1): a moved composition (modular group) member is still never merged (the merge returns the current scene), but the editor now KNOWS it: unmergeablePlanItemIds flags it and ai.store refuses the whole apply; the server refuses such a plan up front (EDITOR_MERGE_UNSUPPORTED, s31-integrity.spec)', () => {
    const a = current.items[0]!;
    const grouped: SceneDocument = { ...clone(current), items: current.items.map((i) => (i.id === a.id ? { ...i, compositionId: 'comp-1' } : i)) } as SceneDocument;
    const server: SceneDocument = { ...clone(grouped), items: grouped.items.map((i) => (i.id === a.id ? moved(i, 0.6) : i)) };
    const proposal = planProposalOf(server, [a.id]);
    const merged = mergeAiProposal({ current: grouped, proposal, selection: selectionOf(), room, products, allowMove: true });
    expect(merged).toBe(grouped);
    expect(unmergeablePlanItemIds(proposal, grouped)).toEqual([a.id]);
    // ordinary items and ids the returned scene does not hold: only the latter is flagged
    expect(unmergeablePlanItemIds(planProposalOf(server, [current.items[1]!.id]), grouped)).toEqual([]);
    expect(unmergeablePlanItemIds(planProposalOf(server, ['ghost']), grouped)).toEqual(['ghost']);
  });
});
