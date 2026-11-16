import { describe, expect, it } from 'vitest';
import { type SceneDocument } from '@keyif/scene-schema';
import { parseProposal } from './ai.api';
import { type AiProposal, type AiSuggestion } from './ai.types';
import { acceptedSuggestionItems, buildReview, initialSelection, isRowOn, rowTotal, setGroupOn, setRowOn } from './aiReview';
import { mergeAiProposal, suggestionProblem } from './mergeProposal';
import { clone, fixture, productsById, selectionOf } from './aiTestKit';

/** AI-20b: existing-item suggestions on the contract fixture's one user item (`item-user-1`, an "Orta Sehpa" at 4.6 / 3.4). */
const USER = 'item-user-1';
const SEHPA = '00000000-0000-4000-8000-000000000073';
const MERMER = '00000000-0000-4000-8000-000000000074';
const from = { productId: SEHPA, position: { x: 4.6, y: 0, z: 3.4 }, rotationY: 0 };
const remove: AiSuggestion = { id: 'x1', itemId: USER, action: 'REMOVE', reason: 'FLOW', note: 'Geçişi daraltıyor.', from, priceDeltaTry: -17_500 };
const swap: AiSuggestion = { id: 'x2', itemId: USER, action: 'SWAP', reason: 'STYLE', note: null, from, swap: { productId: MERMER, variantId: null, unitPrice: 28_900 }, priceDeltaTry: 11_400 };
const move: AiSuggestion = { id: 'x3', itemId: USER, action: 'MOVE', reason: 'FLOW', note: null, from, to: { position: { x: 1.0, y: 0, z: 3.6 }, rotationY: 0 }, priceDeltaTry: 0 };

const room = fixture.room;
const current = fixture.request.scene as SceneDocument;
const products = productsById();
const proposalWith = (list: AiSuggestion[]): AiProposal => parseProposal({ ...clone(fixture.response), existingSuggestions: list })!;
const review = (list: AiSuggestion[], scene = current, drift = false) =>
  buildReview({ proposal: proposalWith(list), current: scene, room, allowMove: false, products, drift });
const rowsOf = (model: ReturnType<typeof review>) => model.groups.find((g) => g.key === 'suggestions')?.rows ?? [];
const accept = (...ids: string[]) => ({ ...selectionOf(), acceptedSuggestions: new Set(ids) });

describe('AI-20b response guard', () => {
  it('keeps well-formed suggestions, drops malformed ones and a malformed list without failing the proposal', () => {
    expect(proposalWith([remove, swap, move]).existingSuggestions).toHaveLength(3);
    const broken = parseProposal({ ...clone(fixture.response), existingSuggestions: [{ ...swap, swap: undefined }, { ...move, to: undefined }, remove] })!;
    expect(broken.existingSuggestions!.map((s) => s.id)).toEqual(['x1']);
    expect(parseProposal({ ...clone(fixture.response), existingSuggestions: 'x' })!.existingSuggestions).toBeUndefined();
    expect(parseProposal(clone(fixture.response))!.existingSuggestions).toBeUndefined();
  });
});

describe('AI-20b review rows', () => {
  it('one row per suggestion in its own group, every row off by default (initialSelection never accepts one)', () => {
    const model = review([remove, swap]);
    expect(model.groups.map((g) => g.key)).toContain('suggestions');
    const rows = rowsOf(model);
    expect(rows.map((r) => [r.id, r.kind, r.disabledReason])).toEqual([['x1', 'suggestion', undefined], ['x2', 'suggestion', undefined]]);
    const selection = initialSelection(model, { current, products });
    expect(selection.acceptedSuggestions.size).toBe(0);
    expect(rows.every((r) => !isRowOn(r, selection))).toBe(true);
  });
  it('toggling one row accepts only it; its row total is the signed delta; MOVE costs nothing', () => {
    const rows = rowsOf(review([remove, swap, move]));
    let selection = initialSelection(review([remove, swap, move]), { current, products });
    selection = setRowOn(selection, rows[0]!, true);
    expect([...selection.acceptedSuggestions]).toEqual(['x1']);
    expect(rowTotal(rows[0]!, selection)).toBe(-17_500);
    expect(rowTotal(rows[1]!, selection)).toBe(0);
    expect(rowTotal(rows[2]!, setRowOn(selection, rows[2]!, true))).toBe(0);
    expect(rowTotal(rows[1]!, setRowOn(selection, rows[1]!, true))).toBe(11_400);
  });
  it('a row whose item moved, changed product or disappeared since the request is disabled and cannot be turned on', () => {
    const moved = { ...current, items: current.items.map((i) => (i.id === USER ? { ...i, position: { ...i.position, x: 4.0 } } : i)) };
    const gone = { ...current, items: current.items.filter((i) => i.id !== USER) };
    for (const scene of [moved, gone]) {
      const row = rowsOf(review([remove], scene))[0]!;
      expect(row.disabledReason).toBe('editor.ai.suggestions.disabled.changed');
      const selection = setRowOn(accept(), row, true);
      expect(selection.acceptedSuggestions.size).toBe(0);
    }
  });
  it('architect review 4: with global drift every suggestion row is disabled', () => {
    expect(rowsOf(review([remove, move], current, true)).every((r) => r.disabledReason === 'editor.ai.suggestions.disabled.drift')).toBe(true);
  });
  it('a SWAP whose product is not loaded or unavailable is disabled (only that row)', () => {
    const { [MERMER]: _gone, ...without } = products;
    expect(suggestionProblem(swap, current, room, without)).toBe('editor.ai.suggestions.disabled.product');
    expect(suggestionProblem(swap, current, room, { ...products, [MERMER]: { ...products[MERMER]!, available: false } })).toBe('editor.ai.suggestions.disabled.product');
    expect(suggestionProblem(remove, current, room, without)).toBeNull();
  });
  it('the group toggle turns on only enabled rows; acceptedSuggestionItems lists their items', () => {
    const model = review([remove]);
    const selection = setGroupOn(initialSelection(model, { current, products }), rowsOf(model), true);
    expect([...acceptedSuggestionItems(model, selection)]).toEqual([USER]);
  });
});

describe('AI-20b merge', () => {
  const merge = (list: AiSuggestion[], selection = accept()) => mergeAiProposal({ current, proposal: proposalWith(list), selection, room, products });
  it('unaccepted suggestions change nothing (the merge equals the plain merge)', () => {
    expect(merge([remove, swap, move])).toEqual(merge([]));
  });
  it('REMOVE drops the item; SWAP swaps the product in place; MOVE sets the pose', () => {
    expect(merge([remove], accept('x1')).items.some((i) => i.id === USER)).toBe(false);
    const swapped = merge([swap], accept('x2')).items.find((i) => i.id === USER)!;
    expect(swapped.productId).toBe(MERMER);
    expect(swapped.position.x).toBeCloseTo(4.6);
    const moved = merge([move], accept('x3')).items.find((i) => i.id === USER)!;
    expect(moved.position).toEqual({ x: 1.0, y: 0, z: 3.6 });
  });
  it('LV-8f-4: REMOVE goes through the one removal path: the rail and the box hidden by the item go with it', () => {
    const scene = {
      ...current,
      curtainRails: [{ id: 'r1', wallIndex: 3, offset: 0.2, length: 0.5, height: 2.4, mount: 'WALL' as const, createdByItemId: USER }],
      capturedEdits: [{ capturedId: 'c-hidden', hidden: true, hiddenByItemId: USER }],
    } as SceneDocument;
    const out = mergeAiProposal({ current: scene, proposal: proposalWith([remove]), selection: accept('x1'), room, products });
    expect(out.items.some((i) => i.id === USER)).toBe(false);
    expect((out.curtainRails ?? []).some((r) => r.id === 'r1')).toBe(false);
    expect((out.capturedEdits ?? []).some((e) => e.hidden)).toBe(false);
  });
  it('a drifted suggestion is never applied even when accepted', () => {
    const shifted = { ...current, items: current.items.map((i) => (i.id === USER ? { ...i, rotationY: 1 } : i)) };
    const out = mergeAiProposal({ current: shifted, proposal: proposalWith([remove]), selection: accept('x1'), room, products });
    expect(out.items.some((i) => i.id === USER)).toBe(true);
  });
  it('only suggestions accepted (and none of the new items) is still a change', () => {
    const none = { ...selectionOf({ removedSlots: fixture.response.slots.map((s) => s.slotId) }), skipBaseboard: true, skipLightPreset: true };
    const proposal = proposalWith([remove]);
    const plain = mergeAiProposal({ current, proposal, selection: { ...none, acceptedSuggestions: new Set() }, room, products });
    const withRemove = mergeAiProposal({ current, proposal, selection: { ...none, acceptedSuggestions: new Set(['x1']) }, room, products });
    expect(withRemove).not.toBe(plain);
    expect(withRemove.items.some((i) => i.id === USER)).toBe(false);
  });
});
