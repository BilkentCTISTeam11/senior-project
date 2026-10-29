import { describe, expect, it } from 'vitest';
import { costOf } from '../costOf';
import { ALL_SELECTED, FINISHES_SLOT_ID } from './ai.types';
import { buildReview, initialSelection, isRowOn, keptItemCount, setGroupOn, setItemOn, setRowOn, setSwap } from './aiReview';
import { mergeAiProposal } from './mergeProposal';
import { clone, fixture, productsById, proposalOf } from './aiTestKit';

const current = fixture.request.scene;
const room = fixture.room;
const products = productsById();
const review = (proposal = proposalOf(), allowMove = false) => buildReview({ proposal, current, room, allowMove, products });
const rows = (r: ReturnType<typeof review>) => r.groups.flatMap((g) => g.rows);

describe('buildReview', () => {
  it('orders the layers like the owner list and derives the baseboard and light rows', () => {
    const r = review();
    expect(r.groups.map((g) => g.key)).toEqual(['floor', 'walls', 'baseboard', 'ceiling', 'openings', 'lighting', 'furniture', 'curtains']);
    expect(r.groups.find((g) => g.key === 'lighting')!.rows.map((x) => x.id)).toEqual(['s9', 's10', 'lightPreset']);
    expect(r.groups.find((g) => g.key === 'baseboard')!.rows[0]!.kind).toBe('baseboard');
  });

  it('labels walls and openings from the slot target, curtains are their own group', () => {
    const r = review();
    const walls = r.groups.find((g) => g.key === 'walls')!.rows;
    expect(walls.map((x) => x.wall)).toEqual(['all', 1]);
    const opening = r.groups.find((g) => g.key === 'openings')!.rows;
    expect(opening.map((x) => [x.openingType, x.openingWall])).toEqual([['WINDOW', 0], ['DOOR', 2]]);
    expect(r.groups.find((g) => g.key === 'curtains')!.rows.map((x) => x.id)).toEqual(['s11']);
  });

  it('a FINISH slot without target becomes one "Kaplamalar" row', () => {
    const r = review(proposalOf('withoutTarget'));
    const finishes = rows(r).filter((x) => x.kind === 'finishes');
    expect(finishes).toHaveLength(1);
    expect(finishes[0]!.id).toBe(FINISHES_SLOT_ID);
    expect(finishes[0]!.swappable).toBe(false);
    expect(r.groups.find((g) => g.key === 'floor')).toBeUndefined();
  });

  it('PICKED rows and unplaced rows are listed apart; pinned slots cannot be swapped', () => {
    const proposal = proposalOf();
    proposal.slots = proposal.slots.map((s) => (s.slotId === 's8' ? { ...s, status: 'PICKED' as const, itemIds: [] } : s.slotId === 's7' ? { ...s, slotId: 'p1' } : s));
    proposal.unplaced = [...proposal.unplaced, { slotId: 'moved', itemId: 'item-user-1', category: 'koltuk', reason: 'BLOCKED', issueCodes: [] }];
    const r = review(proposal);
    expect(r.picked.map((x) => x.id)).toEqual(['s8']);
    expect(rows(r).find((x) => x.id === 'p1')).toMatchObject({ pinned: true, swappable: false });
    expect(r.unplaced.map((u) => u.slotId)).toContain('moved');
  });

  it('the moved group exists only for PLACE_ONLY with consent', () => {
    const proposal = proposalOf();
    proposal.aiItemIds = [...proposal.aiItemIds, 'item-user-1'];
    expect(review(proposal, false).groups.some((g) => g.key === 'moved')).toBe(false);
    expect(review(proposal, true).groups.find((g) => g.key === 'moved')!.rows.map((x) => x.id)).toEqual(['moved:item-user-1']);
  });
});

describe('selection', () => {
  it('starts all on, except unavailable products and moved items the user changed since the request', () => {
    const proposal = proposalOf();
    proposal.aiItemIds = [...proposal.aiItemIds, 'item-user-1'];
    const unavailable = { ...products, ['00000000-0000-4000-8000-000000000002']: { ...products['00000000-0000-4000-8000-000000000002']!, available: false } };
    const r = buildReview({ proposal, current, room, allowMove: true, products: unavailable });
    const moved = clone(current);
    moved.items = moved.items.map((i) => (i.id === 'item-user-1' ? { ...i, position: { ...i.position, x: i.position.x + 1 } } : i));
    const selection = initialSelection(r, { current: moved, products: unavailable, baseline: current });
    expect([...selection.removedSlots]).toEqual(['s8']);
    expect([...selection.removedItems]).toEqual(['item-user-1']);
    expect(isRowOn(rows(r).find((x) => x.id === 's8')!, selection)).toBe(false);
  });

  it('toggles rows, items and groups; a swap resets the single-item removals', () => {
    const r = review();
    const sofa = rows(r).find((x) => x.id === 's7')!;
    let sel = setRowOn(ALL_SELECTED, sofa, false);
    expect(isRowOn(sofa, sel)).toBe(false);
    sel = setRowOn(sel, sofa, true);
    expect(isRowOn(sofa, sel)).toBe(true);
    sel = setItemOn(sel, sofa, 'item-ai-sofa', false);
    expect(isRowOn(sofa, sel)).toBe(false);
    expect(keptItemCount(sofa, sel)).toBe(0);
    sel = setSwap(sel, sofa, 'x');
    expect(sel.removedItems.size).toBe(0);
    expect(sel.swaps.s7).toEqual({ productId: 'x' });
    const group = r.groups.find((g) => g.key === 'furniture')!;
    expect(group.rows.every((x) => !isRowOn(x, setGroupOn(ALL_SELECTED, group.rows, false)))).toBe(true);
  });

  it('the added total follows every toggle and swap (cost of merged minus cost of current)', () => {
    const proposal = proposalOf();
    const added = (selection: typeof ALL_SELECTED) => {
      const merged = mergeAiProposal({ current, proposal, selection, room, products });
      return Math.round(costOf(merged, products, room).total - costOf(current, products, room).total);
    };
    const all = added(ALL_SELECTED);
    const sofa = rows(review(proposal)).find((x) => x.id === 's7')!;
    expect(added(setRowOn(ALL_SELECTED, sofa, false))).toBe(all - 12000);
    // swapping the 12 000 sofa for the 8 500 one saves 3 500
    expect(added(setSwap(ALL_SELECTED, sofa, '00000000-0000-4000-8000-000000000007'))).toBe(all - 3500);
  });
});
