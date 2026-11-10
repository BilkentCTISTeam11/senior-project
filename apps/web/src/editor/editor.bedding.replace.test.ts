import { beforeEach, describe, expect, it } from 'vitest';
import { computeReplacement } from './editor.store';
import { suggestionProblem } from './ai/mergeProposal';
import { guestsOf } from './guests';
import { cacheFamilyMembers, clearFamilyMembers } from './beddingFit';
import {
  bedItem, bedOf, bedProduct, duvetOf, greyOf, guestRoom, loadBedding, blue2, pillow1, pillow2, SEAT_Y, state,
} from './bedding.fixtures';

const guests = () => guestsOf(state().scene!, 'bed');
const productsOnBed = () => guests().map((g) => g.productId).sort();
const issues = (severity?: string) => state().validation!.issues.filter((i) => (severity ? i.severity === severity : true));

/** A 160 bed dressed through the real "Üstüne ekle": a duvet foot-aligned and a 2'li pillow at the head. */
const dressedBed = (width = 160) => {
  loadBedding([bedItem(width)]);
  expect(state().addOnTop('bed', duvetOf(width)).ok).toBe(true);
  expect(state().addOnTop('bed', pillow2).ok).toBe(true);
};

describe('task 66-D part 3: replacing the bed', () => {
  beforeEach(() => dressedBed(160));

  it('160 to 120: the duvet becomes the 120, the 2\'li becomes the 1 adet, one undo entry', () => {
    const past = state().past.length;
    expect(productsOnBed()).toEqual(['duvet-160', 'pillow-2']);
    expect(state().replaceItem('bed', bedProduct(120))).toEqual({ ok: true, value: undefined });
    expect(productsOnBed()).toEqual(['duvet-120', 'pillow-1']);
    expect(state().past.length).toBe(past + 1);
    const duvet = guests().find((g) => g.productId === 'duvet-120')!;
    const pillow = guests().find((g) => g.productId === 'pillow-1')!;
    expect(duvet.position.z).toBeCloseTo(3 + 2.05 / 2 - 1.32 / 2, 6); // still foot-aligned on the new bed
    expect(pillow.position.z).toBeCloseTo(3 - 2.05 / 2 + 0.1 + 0.25, 6);
    expect(duvet.position.y).toBeCloseTo(SEAT_Y, 6);
    expect(issues('BLOCK')).toEqual([]);
    expect(issues().filter((i) => i.code === 'ITEM_OVERLAP')).toEqual([]);
    state().undo();
    expect(productsOnBed()).toEqual(['duvet-160', 'pillow-2']);
    expect(state().scene!.items.find((i) => i.id === 'bed')!.productId).toBe('bed-160');
  });

  it('widening the bed again takes the matching duvet, but the pillow is not restored to the 2\'li (documented)', () => {
    state().replaceItem('bed', bedProduct(120));
    state().replaceItem('bed', bedProduct(180));
    expect(productsOnBed()).toEqual(['duvet-180', 'pillow-1']);
  });

  it('the family swap of the bed (Model seçenekleri) swaps the guests the same way', () => {
    const result = state().swapFamilyMember('bed', bedProduct(100), bedProduct(160));
    expect(result.ok).toBe(true);
    expect(productsOnBed()).toEqual(['duvet-100', 'pillow-1']);
    expect(issues('BLOCK')).toEqual([]);
  });

  it('the pure core returns the member products for the cache and shares the swap with the AI trial', () => {
    const result = computeReplacement(guestRoom, state().scene!, state().products, 'bed', bedProduct(120));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.products?.map((p) => p.id).sort()).toEqual(['duvet-120', 'pillow-1']);
    expect(result.value.items.filter((i) => i.parentItemId === 'bed').map((i) => i.productId).sort()).toEqual(['duvet-120', 'pillow-1']);
  });

  it('refuses the whole replacement when no member of a guest family fits, and changes nothing', () => {
    cacheFamilyMembers('duvet-fam', [duvetOf(140), duvetOf(160)]);
    const before = state().scene;
    expect(state().replaceItem('bed', bedProduct(90))).toEqual({ ok: false, reason: 'editor.bedding.noSize' });
    expect(state().scene).toBe(before);
    expect(state().past).toHaveLength(2);
  });

  it('an uncached guest family is today\'s rigid carry: a narrower bed refuses the whole replacement, nothing changes', () => {
    clearFamilyMembers();
    const before = state().scene;
    expect(state().replaceItem('bed', bedProduct(120))).toEqual({ ok: false, reason: 'editor.surface.replaceRefused' });
    expect(state().scene).toBe(before);
  });

  it('an uncached family still allows a bed of the same width and another length (the category spot is re-derived)', () => {
    clearFamilyMembers();
    expect(state().replaceItem('bed', bedOf(160, { id: 'bed-160-short', depth: 1.95, familyId: undefined }))).toEqual({ ok: true, value: undefined });
    const duvet = guests().find((g) => g.productId === 'duvet-160')!;
    expect(duvet.position.z).toBeCloseTo(3 + 1.95 / 2 - 1.32 / 2, 6);
    expect(issues('BLOCK')).toEqual([]);
  });

  it('a duvet that already is the matching member stays where it is', () => {
    const duvet = guests().find((g) => g.productId === 'duvet-160')!;
    state().replaceItem('bed', bedOf(160, { id: 'bed-160-b', familyId: undefined }));
    expect(guests().find((g) => g.productId === 'duvet-160')!.position).toEqual(duvet.position);
  });
});

describe('task 66-D part 3: replacing a bedding guest', () => {
  it('another-colour duvet replacing the placed one lands as the member that fits the bed, at its spot', () => {
    loadBedding([bedItem(120)]);
    state().addOnTop('bed', duvetOf(120));
    const id = guests()[0]!.id;
    expect(state().replaceItem(id, greyOf(160))).toEqual({ ok: true, value: undefined });
    const duvet = guests()[0]!;
    expect(duvet.id).toBe(id);
    expect(duvet.productId).toBe('grey-120');
    expect(duvet.position.z).toBeCloseTo(3 + 2.05 / 2 - 1.32 / 2, 6);
  });

  it('a replacement with no fitting member is refused (no size); an uncached one is checked by the support rule only', () => {
    loadBedding([bedItem(120)]);
    state().addOnTop('bed', duvetOf(120));
    const id = guests()[0]!.id;
    cacheFamilyMembers('grey-fam', [greyOf(160), greyOf(180)]);
    expect(state().replaceItem(id, greyOf(160))).toEqual({ ok: false, reason: 'editor.bedding.noSize' });
    clearFamilyMembers();
    expect(state().replaceItem(id, greyOf(160))).toEqual({ ok: false, reason: 'editor.surface.replaceRefused' });
    expect(state().replaceItem(id, greyOf(120))).toEqual({ ok: true, value: undefined });
    expect(guests()[0]!.productId).toBe('grey-120');
  });

  it('an explicit size choice inside the product\'s own family (Model seçenekleri) keeps the chosen member', () => {
    loadBedding([bedItem(160)]);
    state().addOnTop('bed', duvetOf(160));
    const id = guests()[0]!.id;
    expect(state().swapFamilyMember(id, duvetOf(140), duvetOf(160)).ok).toBe(true);
    const duvet = guests()[0]!;
    expect(duvet.productId).toBe('duvet-140'); // not snapped back to the 160 the bed matches
    expect(duvet.position.z).toBeCloseTo(3 + 2.05 / 2 - 1.32 / 2, 6);
    expect(issues('BLOCK')).toEqual([]);
  });

  it('a pillow replaced by another pillow family\'s 2\'li becomes its 1 adet on a narrow bed, and keeps the 2\'li on a wide one', () => {
    loadBedding([bedItem(120)]);
    state().addOnTop('bed', pillow1);
    const id = guests()[0]!.id;
    expect(state().replaceItem(id, blue2)).toEqual({ ok: true, value: undefined });
    expect(guests()[0]).toMatchObject({ id, productId: 'blue-1' });
    loadBedding([bedItem(160)]);
    state().addOnTop('bed', pillow1);
    const second = guests()[0]!.id;
    expect(state().replaceItem(second, blue2)).toEqual({ ok: true, value: undefined });
    expect(guests()[0]!.productId).toBe('blue-2');
    expect(guests()[0]!.position.z).toBeCloseTo(3 - 2.05 / 2 + 0.1 + 0.25, 6);
  });

  it('a size swap inside the pillow\'s own family is explicit: the 2\'li is refused on a 120 bed, not silently shrunk', () => {
    loadBedding([bedItem(120)]);
    state().addOnTop('bed', pillow1);
    expect(state().replaceItem(guests()[0]!.id, pillow2)).toEqual({ ok: false, reason: 'editor.surface.replaceRefused' });
  });
});

describe('task 66-D part 3: re-aligning on the new bed, and the AI trial swap', () => {
  it('replacing the bed by a longer one of the same width re-aligns the kept duvet and pillow (not through the refusal fallback)', () => {
    dressedBed(160);
    const duvet = guests().find((g) => g.productId === 'duvet-160')!;
    expect(state().replaceItem('bed', bedOf(160, { id: 'bed-long', depth: 2.25, familyId: undefined }))).toEqual({ ok: true, value: undefined });
    // the carried pose would still be supported (it hangs 10 cm short of the new foot): only the category spot gives the foot edge
    expect(duvet.position.z).toBeCloseTo(3 + 2.05 / 2 - 1.32 / 2, 6);
    const after = guests().find((g) => g.productId === 'duvet-160')!;
    expect(after.position.z).toBeCloseTo(3 + 2.25 / 2 - 1.32 / 2, 6);
    expect(guests().find((g) => g.productId === 'pillow-2')!.position.z).toBeCloseTo(3 - 2.25 / 2 + 0.1 + 0.25, 6);
    expect(issues().filter((i) => i.code === 'ITEM_OVERLAP')).toEqual([]);
  });

  it('two pillows on the bed keep apart after a bed replace', () => {
    loadBedding([bedItem(160)]);
    state().addOnTop('bed', pillow1);
    state().addOnTop('bed', pillow1);
    state().replaceItem('bed', bedOf(160, { id: 'bed-other', familyId: undefined }));
    expect(issues().filter((i) => i.code === 'ITEM_OVERLAP')).toEqual([]);
  });

  it('the AI trial swap of a bedding guest takes the same pick as "Değiştir" (suggestionProblem and computeReplacement)', () => {
    loadBedding([bedItem(120)]);
    state().addOnTop('bed', pillow1);
    const pillow = guests()[0]!;
    const suggestion = {
      id: 's', itemId: pillow.id, action: 'SWAP', reason: 'FLOW', note: null, priceDeltaTry: 0,
      from: { productId: pillow.productId, position: { ...pillow.position }, rotationY: pillow.rotationY },
      swap: { productId: blue2.id, variantId: null, unitPrice: 1 },
    } as unknown as Parameters<typeof suggestionProblem>[0];
    expect(suggestionProblem(suggestion, state().scene!, guestRoom, state().products)).toBeNull();
    const result = computeReplacement(guestRoom, state().scene!, state().products, pillow.id, blue2);
    expect(result.ok && result.products?.map((p) => p.id)).toEqual(['blue-1']);
    expect(result.ok && result.value.items.find((i) => i.id === pillow.id)!.productId).toBe('blue-1');
    cacheFamilyMembers('blue-fam', [blue2]);
    expect(suggestionProblem(suggestion, state().scene!, guestRoom, state().products)).toBe('editor.ai.suggestions.disabled.swap');
  });
});
