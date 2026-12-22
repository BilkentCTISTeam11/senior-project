import { describe, expect, it } from 'vitest';
import en from '../../i18n/locales/en.json';
import tr from '../../i18n/locales/tr.json';
import { costOf } from '../costOf';
import { ALL_SELECTED, FINISHES_SLOT_ID } from './ai.types';
import type { AiProposal } from './ai.types';
import { buildReview, finishCosts, initialSelection, isRowOn, keptItemCount, rowTotal, setGroupOn, setItemOn, setRowOn, setSwap } from './aiReview';
import { mergeAiProposal } from './mergeProposal';
import { chosenProductOf, clone, fixture, itemIdOf, otherProductOf, productsById, proposalOf, slotIdOf, unitPriceOf } from './aiTestKit';

const current = fixture.request.scene;
const room = fixture.room;
const products = productsById();
const review = (proposal = proposalOf(), allowMove = false) => buildReview({ proposal, current, room, allowMove, products });
const rows = (r: ReturnType<typeof review>) => r.groups.flatMap((g) => g.rows);

const shifted = (proposal: AiProposal) => {
  proposal.scene = { ...proposal.scene, items: proposal.scene.items.map((i) => (i.id === 'item-user-1' ? { ...i, position: { ...i.position, x: i.position.x + 0.5 } } : i)) };
  return proposal;
};

describe('buildReview', () => {
  it('orders the layers like the owner list and derives the baseboard and light rows', () => {
    const r = review();
    expect(r.groups.map((g) => g.key)).toEqual(['floor', 'walls', 'baseboard', 'ceiling', 'openings', 'lighting', 'furniture', 'textiles', 'curtains']);
    expect(r.groups.find((g) => g.key === 'lighting')!.rows.map((x) => x.id)).toEqual([slotIdOf('lambader'), 'lightPreset']);
    expect(r.groups.find((g) => g.key === 'baseboard')!.rows[0]!.kind).toBe('baseboard');
  });

  it('CV2-25 AI guard: no baseboard row when the current baseboard holds skirting-v1 content or a skirting/* key', () => {
    const rowsOf = (baseboard: object) =>
      buildReview({ proposal: proposalOf(), current: { ...clone(current), baseboard } as typeof current, room, allowMove: false, products })
        .groups.find((g) => g.key === 'baseboard');
    for (const baseboard of [{ key: 'wall/paint-sage', height: 0.08, profile: 'bullnose' }, { key: 'skirting/oak', height: 0.08 }])
      expect(rowsOf(baseboard)).toBeUndefined();
    expect(rowsOf({ key: 'wall/paint-sage', height: 0.08 })?.rows[0]?.kind).toBe('baseboard');
  });

  it('labels walls and openings from the slot target, curtains are their own group', () => {
    const r = review();
    const walls = r.groups.find((g) => g.key === 'walls')!.rows;
    expect(walls.map((x) => x.wall)).toEqual(['all', 1]);
    const opening = r.groups.find((g) => g.key === 'openings')!.rows;
    expect(opening.map((x) => [x.openingType, x.openingWall])).toEqual([['WINDOW', 2], ['DOOR', 0]]);
    expect(r.groups.find((g) => g.key === 'curtains')!.rows.map((x) => x.id)).toEqual([slotIdOf('perde')]);
  });

  it('the "all walls" row counts the walls the user finished one by one that it replaces; an accent row does not', () => {
    const walls = review().groups.find((g) => g.key === 'walls')!.rows;
    expect(current.walls.length).toBeGreaterThan(0);
    expect(walls.find((x) => x.wall === 'all')!.replacesWalls).toBe(current.walls.length);
    expect(walls.find((x) => x.wall === 1)!.replacesWalls).toBeUndefined();
    const bare = buildReview({ proposal: proposalOf(), current: { ...current, walls: [] }, room, allowMove: false, products });
    expect(rows(bare).find((x) => x.wall === 'all')!.replacesWalls).toBeUndefined();
  });

  it('every locale has the replaced-walls notice', () => {
    for (const locale of [en, tr]) {
      const rowsText = (locale as { editor: { ai: { rows: Record<string, string> } } }).editor.ai.rows;
      expect(rowsText.replacesWalls_one).toContain('{{count}}');
      expect(rowsText.replacesWalls_other).toContain('{{count}}');
    }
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
    proposal.slots = proposal.slots.map((s) =>
      s.slotId === slotIdOf('sehpa') ? { ...s, status: 'PICKED' as const, itemIds: [] } : s.slotId === slotIdOf('kanepe') ? { ...s, slotId: 'p1' } : s,
    );
    proposal.unplaced = [...proposal.unplaced, { slotId: 'moved', itemId: 'item-user-1', category: 'koltuk', reason: 'BLOCKED', issueCodes: [] }];
    const r = review(proposal);
    expect(r.picked.map((x) => x.id)).toEqual([slotIdOf('sehpa')]);
    expect(rows(r).find((x) => x.id === 'p1')).toMatchObject({ pinned: true, swappable: false });
    expect(r.unplaced.map((u) => u.slotId)).toContain('moved');
  });

  it('the moved group exists only for PLACE_ONLY with consent', () => {
    const proposal = shifted(proposalOf());
    proposal.aiItemIds = [...proposal.aiItemIds, 'item-user-1'];
    expect(review(proposal, false).groups.some((g) => g.key === 'moved')).toBe(false);
    expect(review(proposal, true).groups.find((g) => g.key === 'moved')!.rows.map((x) => x.id)).toEqual(['moved:item-user-1']);
  });

  it('an item the proposal leaves exactly where it is gets no moved row', () => {
    const proposal = proposalOf();
    proposal.aiItemIds = [...proposal.aiItemIds, 'item-user-1'];
    expect(review(proposal, true).groups.some((g) => g.key === 'moved')).toBe(false);
  });
});

describe('selection', () => {
  it('starts all on, except unavailable products and moved items the user changed since the request', () => {
    const proposal = shifted(proposalOf());
    proposal.aiItemIds = [...proposal.aiItemIds, 'item-user-1'];
    const table = chosenProductOf('sehpa');
    const unavailable = { ...products, [table]: { ...products[table]!, available: false } };
    const r = buildReview({ proposal, current, room, allowMove: true, products: unavailable });
    const moved = clone(current);
    moved.items = moved.items.map((i) => (i.id === 'item-user-1' ? { ...i, position: { ...i.position, x: i.position.x + 1 } } : i));
    const selection = initialSelection(r, { current: moved, products: unavailable, baseline: current });
    expect([...selection.removedSlots]).toEqual([slotIdOf('sehpa')]);
    expect([...selection.removedItems]).toEqual(['item-user-1']);
    expect(isRowOn(rows(r).find((x) => x.id === slotIdOf('sehpa'))!, selection)).toBe(false);
  });

  it('toggles rows, items and groups; a swap resets the single-item removals', () => {
    const r = review();
    const sofa = rows(r).find((x) => x.id === slotIdOf('kanepe'))!;
    let sel = setRowOn(ALL_SELECTED, sofa, false);
    expect(isRowOn(sofa, sel)).toBe(false);
    sel = setRowOn(sel, sofa, true);
    expect(isRowOn(sofa, sel)).toBe(true);
    sel = setItemOn(sel, sofa, itemIdOf('kanepe'), false);
    expect(isRowOn(sofa, sel)).toBe(false);
    expect(keptItemCount(sofa, sel)).toBe(0);
    sel = setSwap(sel, sofa, 'x');
    expect(sel.removedItems.size).toBe(0);
    expect(sel.swaps[slotIdOf('kanepe')]).toEqual({ productId: 'x' });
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
    const sofa = rows(review(proposal)).find((x) => x.id === slotIdOf('kanepe'))!;
    expect(added(setRowOn(ALL_SELECTED, sofa, false))).toBe(all - unitPriceOf('kanepe'));
    // swapping in another sofa adds exactly the price difference
    const dearer = otherProductOf('kanepe');
    const alt = fixture.products.find((p) => p.id === dearer)!;
    expect(added(setSwap(ALL_SELECTED, sofa, dearer))).toBe(all - unitPriceOf('kanepe') + alt.price);
  });
});

describe('finish area totals (AI-14 F11)', () => {
  const figures = (selection = ALL_SELECTED, proposal = proposalOf()) => {
    const r = review(proposal);
    const merged = mergeAiProposal({ current, proposal, selection, room, products });
    const before = costOf(current, products, room);
    const after = costOf(merged, products, room);
    const finishes = finishCosts({ rows: rows(r), selection, merged, room, current: before, next: after, products });
    const key = (target: string) => (l: { target: string }) => l.target === target;
    const delta = (target: string) =>
      Math.round(((after.surfaceLines.filter(key(target)).reduce((s, l) => s + l.total, 0)) -
        before.surfaceLines.filter(key(target)).reduce((s, l) => s + l.total, 0)) * 100) / 100;
    const header = (group: string) =>
      r.groups.find((g) => g.key === group)!.rows.reduce((sum, row) => sum + (rowTotal(row, selection, finishes) ?? 0), 0);
    return { r, finishes, delta, header };
  };

  it('a floor row takes the added surface line; the layer header equals that line total', () => {
    const { finishes, delta, header } = figures();
    const floor = finishes.get(slotIdOf('parke'))!;
    expect(floor.unit).toBe('M2');
    expect(floor.unitPrice).toBe(unitPriceOf('parke'));
    expect(floor.quantity).toBeGreaterThan(0);
    expect(floor.total).toBeCloseTo(floor.unitPrice * floor.quantity, 2);
    expect(floor.total).toBe(delta('FLOOR'));
    expect(header('floor')).toBe(floor.total);
    expect(finishes.get(slotIdOf('parke'))!.total).not.toBe(unitPriceOf('parke'));
  });

  it('the default wall and an accent wall in the same paint split one wall line by area; the header equals the line', () => {
    const { finishes, delta, header } = figures();
    const walls = fixture.response.slots.filter((s) => s.category === 'boya').map((s) => s.slotId);
    const all = finishes.get(walls[0]!)!;
    const accent = finishes.get(walls[1]!)!;
    expect(all.unit).toBe('LITRE');
    expect(all.total).toBeGreaterThan(0);
    expect(accent.total).toBeGreaterThan(0);
    expect(all.total).toBeGreaterThan(accent.total);
    expect(Math.round((all.total + accent.total) * 100) / 100).toBe(delta('WALL'));
    expect(Math.round(header('walls') * 100) / 100).toBe(delta('WALL'));
    expect(finishes.get(walls[2]!)!.total).toBe(delta('CEILING'));
  });

  it('an unselected row gives 0 and has no area cost', () => {
    const base = figures();
    const floorRow = rows(base.r).find((x) => x.id === slotIdOf('parke'))!;
    const off = setRowOn(ALL_SELECTED, floorRow, false);
    const { finishes, header } = figures(off);
    expect(finishes.has(floorRow.id)).toBe(false);
    expect(rowTotal(floorRow, off, finishes)).toBe(0);
    expect(header('floor')).toBe(0);
  });

  it('an accent row whose paint line shrinks (the default wall had it) shows its rate only and adds 0', () => {
    const proposal = proposalOf();
    const before = clone(current);
    before.defaultWall = clone(proposal.scene.defaultWall); // the room already has the proposal's paint P on every wall
    const r = buildReview({ proposal, current: before, room, allowMove: false, products });
    const [allId, accentId] = fixture.response.slots.filter((x) => x.category === 'boya').map((x) => x.slotId);
    const allRow = rows(r).find((x) => x.id === allId)!;
    const accentRow = rows(r).find((x) => x.id === accentId)!;
    // The default wall gets another paint Q; the accent wall keeps P, so P's wall line shrinks.
    const selection = setSwap(ALL_SELECTED, allRow, otherProductOf('boya', 'SURFACE'));
    const merged = mergeAiProposal({ current: before, proposal, selection, room, products });
    const finishes = finishCosts({
      rows: rows(r), selection, merged, room, current: costOf(before, products, room), next: costOf(merged, products, room), products,
    });
    expect(finishes.has(accentRow.id)).toBe(false);
    expect(rowTotal(accentRow, selection, finishes)).toBeNull();
    expect(finishes.get(allRow.id)!.total).toBeGreaterThan(0);
    const header = r.groups.find((g) => g.key === 'walls')!.rows.reduce((sum, row) => sum + (rowTotal(row, selection, finishes) ?? 0), 0);
    expect(header).toBe(finishes.get(allRow.id)!.total);
  });

  it('a swapped object row is totalled at the swapped product price', () => {
    const sofa = rows(review()).find((x) => x.id === slotIdOf('kanepe'))!;
    const dearer = fixture.products.find((p) => p.id === otherProductOf('kanepe'))!;
    const selection = setSwap(ALL_SELECTED, sofa, dearer.id);
    expect(rowTotal(sofa, selection)).toBe(unitPriceOf('kanepe') * sofa.itemIds.length);
    expect(rowTotal(sofa, selection, undefined, dearer.price)).toBe(dearer.price * sofa.itemIds.length);
  });

  it('a swapped floor product is priced from its own line', () => {
    const base = figures();
    const floorRow = rows(base.r).find((x) => x.id === slotIdOf('parke'))!;
    const other = otherProductOf('parke', 'SURFACE');
    const { finishes, delta } = figures(setSwap(ALL_SELECTED, floorRow, other));
    const cost = finishes.get(floorRow.id)!;
    expect(cost.unitPrice).toBe(fixture.products.find((p) => p.id === other)!.price);
    expect(cost.total).toBe(delta('FLOOR'));
  });
});

describe('AI-17: QUOTA_ITEMS names the item limit, not only the plan (the AI ceiling can cause it too)', () => {
  it('reads "Ürün sınırı…" / "…the item limit"', () => {
    expect(tr.editor.ai.unplaced.QUOTA_ITEMS).toBe('Ürün sınırı nedeniyle çıkarıldı');
    expect(en.editor.ai.unplaced.QUOTA_ITEMS).toBe('Left out because of the item limit');
  });
});
