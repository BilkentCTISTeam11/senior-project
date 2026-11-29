import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as slots from './beddingSlots';
import * as merge from './ai/mergeProposal';
import type { EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';
import { guestsOf } from './guests';
import { BEDDING_LEAVES, bedItem, placed, bedOf, duvetOf, greyOf, pillow1, spreadOf, throwBig, allBeddingProducts, guestRoom, guestScene, state } from './bedding.fixtures';
import { slotLabelKey } from './beddingSlots';
import type { SceneDocument } from '@keyif/scene-schema';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';

vi.mock('./beddingSlots', async (orig: () => Promise<typeof slots>) => {
  const actual = await orig();
  return { ...actual, replaceExclusiveSlots: vi.fn(actual.replaceExclusiveSlots) };
});
// 66-E E6b (web): the exclusive top and sheet slots, replaced in one commit; pillows and throws stay additive; flag off is today's behaviour.
const sheetOf = (id: string): EditorProduct => ({
  ...duvetOf(160), id, slug: id, name: `Çarşaf ${id}`, categorySlug: 'carsaf', familyId: undefined, familyAxis: undefined, familyMemberCount: undefined,
  width: 1.65, depth: 2.0, height: 0.02,
});
const sheetA = sheetOf('sheet-a'), sheetB = sheetOf('sheet-b');
const bed = bedOf(160, { softHostGuests: [...BEDDING_LEAVES, 'carsaf'] });
const loadAll = () => {
  state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: guestRoom, scene: guestScene([bedItem(160)]), products: [...allBeddingProducts, bed, sheetA, sheetB] });
  useEditorStore.setState({ placementLimit: null, sheet: null, cameraMode: 'ORBIT' });
};
const guests = () => guestsOf(state().scene!, 'bed');
const ids = () => guests().map((g) => g.productId).sort();
const add = (p: EditorProduct) => expect(state().addOnTop('bed', p).ok).toBe(true);

describe('66-E E6b: exclusive slots (flag on)', () => {
  beforeEach(() => { vi.stubEnv('VITE_DECLARE_BEDDING_DRAPE', '1'); loadAll(); });
  afterEach(() => vi.unstubAllEnvs());

  it('a bedspread replaces the duvet in one undo entry, with a notice naming the replaced product; and the reverse', () => {
    add(duvetOf(160));
    const past = state().past.length;
    add(spreadOf(160));
    expect(ids()).toEqual(['spread-160']);
    expect(state().past.length).toBe(past + 1);
    expect(state().placementNotice).toBe('editor.bedding.topReplaced');
    expect(state().placementNoticeParams).toEqual({ key: 'editor.bedding.topReplaced', values: { name: 'Yorgan 160' } });
    state().undo();
    expect(ids()).toEqual(['duvet-160']);
    add(spreadOf(160)); // spread replaces the duvet again; now the reverse
    state().clearPlacementNotice();
    add(duvetOf(160));
    expect(ids()).toEqual(['duvet-160']);
    expect(state().placementNotice).toBe('editor.bedding.topReplaced');
    expect(state().validation!.issues.filter((i) => i.code === 'ITEM_OVERLAP')).toEqual([]);
  });

  it('two duvets: the new one replaces the old', () => {
    add(duvetOf(160));
    add(greyOf(160));
    expect(ids()).toEqual(['grey-160']);
  });

  it('pillows and throws stay additive and survive; a throw lying over a removed duvet comes down in the same commit', () => {
    add(duvetOf(160));
    add(throwBig);
    add(pillow1);
    add(pillow1);
    const throwOn = () => guests().find((g) => g.productId === 'throw-big')!;
    const lifted = throwOn().position.y;
    expect(lifted).toBeGreaterThan(1.1 * 0.45); // over the 5 cm duvet
    add(spreadOf(160));
    expect(ids()).toEqual(['pillow-1', 'pillow-1', 'spread-160', 'throw-big']);
    expect(throwOn().position.y).toBeLessThan(lifted);
    expect(state().validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
  });

  it('a throw over a duvet stays allowed (not exclusive with the top slot)', () => {
    add(duvetOf(160));
    add(throwBig);
    expect(ids()).toEqual(['duvet-160', 'throw-big']);
    expect(state().placementNotice).toBeNull();
  });

  it('a second sheet replaces the first; the sheet and the duvet coexist', () => {
    add(sheetA);
    add(duvetOf(160));
    expect(ids()).toEqual(['duvet-160', 'sheet-a']);
    add(sheetB);
    expect(ids()).toEqual(['duvet-160', 'sheet-b']);
    expect(state().placementNotice).toBe('editor.bedding.sheetReplaced');
    expect(state().validation!.issues.filter((i) => i.code === 'ITEM_OVERLAP')).toEqual([]);
  });

  it('replacing a guest by a product of the exclusive slot pushes the other one out (replace flow)', () => {
    add(duvetOf(160));
    add(throwBig);
    const throwId = guests().find((g) => g.productId === 'throw-big')!.id;
    // Swap the throw for a bedspread: it takes the top slot, the duvet goes.
    expect(state().replaceItem(throwId, spreadOf(160)).ok).toBe(true);
    expect(ids()).toEqual(['spread-160']);
  });

  it('the surface-pick drop replaces too', () => {
    add(duvetOf(160));
    expect(state().addItem(spreadOf(160)).ok).toBe(true);
    state().previewSurface({ x: 3, y: 4, z: 3.3 }, { x: 0, y: -1, z: 0 });
    expect(state().placeSurface()).toBe(true);
    expect(ids()).toEqual(['spread-160']);
  });

  it('the guest list row labels the slot', () => {
    expect(slotLabelKey('yastik')).toBe('editor.bedding.slot.pillow');
    expect(slotLabelKey('carsaf')).toBe('editor.bedding.slot.sheet');
    expect(slotLabelKey('yorgan-nevresim')).toBe('editor.bedding.slot.top');
    expect(slotLabelKey('yatak-ortusu')).toBe('editor.bedding.slot.top');
    expect(slotLabelKey('battaniye')).toBe('editor.bedding.slot.throw');
    expect(slotLabelKey('kanepe')).toBeNull();
    for (const [loc, texts] of [[tr, ['Yastık', 'Çarşaf', 'Üst örtü', 'Battaniye', 'Üst örtü değiştirildi']], [en, ['Pillow', 'Fitted sheet', 'Top cover', 'Throw', 'Top cover replaced']]] as const) {
      const b = (loc as typeof en).editor.bedding;
      expect([b.slot.pillow, b.slot.sheet, b.slot.top, b.slot.throw, b.topReplaced]).toEqual(texts);
    }
  });
});

describe('66-E E6b: flag off is today', () => {
  beforeEach(() => loadAll());
  it('a bedspread does not replace a duvet and the label is hidden', () => {
    add(duvetOf(160));
    state().addOnTop('bed', spreadOf(160));
    expect(ids()).toContain('duvet-160');
    expect(state().placementNotice).not.toBe('editor.bedding.topReplaced');
    expect(slotLabelKey('yastik')).toBeNull();
  });
});


describe('66-E E6b review fixes 2 (flag on)', () => {
  beforeEach(() => { vi.stubEnv('VITE_DECLARE_BEDDING_DRAPE', '1'); loadAll(); });
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
  const withSecondBed = () => {
    const s = state().scene!;
    useEditorStore.setState({ scene: { ...s, items: [...s.items, placed('bed2', 'bed-160', { position: { x: 6, y: 0, z: 3 } })] } });
  };
  const on = (bedId: string) => guestsOf(state().scene!, bedId).map((g) => g.productId).sort();

  it('redo after a top-slot replacement lands on the replaced state and clears the notice', () => {
    add(duvetOf(160));
    add(spreadOf(160));
    expect(state().placementNotice).toBe('editor.bedding.topReplaced');
    state().undo();
    expect(state().placementNotice).toBeNull();
    expect(ids()).toEqual(['duvet-160']);
    state().redo();
    expect(ids()).toEqual(['spread-160']);
    expect(state().placementNotice).toBeNull();
    expect(state().past.length).toBeGreaterThan(0);
  });

  it('undo clears the sheet-replaced notice as well', () => {
    add(sheetA);
    add(sheetB);
    expect(state().placementNotice).toBe('editor.bedding.sheetReplaced');
    state().undo();
    expect(state().placementNotice).toBeNull();
  });

  it('two sheets arriving in ONE commit (a bundle) are both kept; nothing is replaced', () => {
    const before = state().scene!;
    const guestsOnBed = (id: string, productId: string) => ({ ...placed(id, productId, { parentItemId: 'bed', anchor: 'SURFACE', position: { x: 3, y: 0.5, z: 3 } }) });
    const past = state().past.length;
    state().commit((sc) => ({ ...sc, items: [...sc.items, guestsOnBed('s1', 'sheet-a'), guestsOnBed('s2', 'sheet-b')] }));
    expect(state().past.length).toBe(past + 1);
    expect(state().scene!.items.filter((i) => i.id === 's1' || i.id === 's2')).toHaveLength(2);
    expect(state().placementNotice).not.toBe('editor.bedding.sheetReplaced');
    expect(state().scene).not.toBe(before);
  });

  it('a dressed-bed bundle (bed + duvet + pillow) produces no replacement', () => {
    loadAll();
    const bundleBed = bedOf(160, { id: 'set-bed', familyId: undefined, softHostGuests: [...BEDDING_LEAVES] });
    state().addProducts([bundleBed]);
    const member = (product: EditorProduct, offsetZ: number) => ({ offsetX: 0, offsetY: 0, offsetZ, rotationDelta: 0, product });
    const bundle: EditorProduct = {
      ...bedOf(160), id: 'set', slug: 'set', name: 'Set', isBundle: true, anchorType: 'FLOOR',
      bundleMembers: [member(bundleBed, 0), member(duvetOf(160), 2.05 / 2 - 0.66), member(pillow1, -2.05 / 2 + 0.35)],
    };
    vi.mocked(slots.replaceExclusiveSlots).mockClear();
    const result = state().addBundle(bundle);
    expect(result.ok).toBe(true);
    expect(state().placementNotice).not.toBe('editor.bedding.topReplaced');
    if (result.ok) expect(guestsOf(state().scene!, result.value[0]!).map((g) => g.productId).sort()).toEqual(['duvet-160', 'pillow-1']);
  });

  it('moving a duvet onto another bed that holds a top cover replaces it there: one commit, one undo, with the notice', () => {
    withSecondBed();
    add(duvetOf(160));
    expect(state().addOnTop('bed2', spreadOf(160)).ok).toBe(true);
    state().clearPlacementNotice();
    const duvet = guests().find((g) => g.productId === 'duvet-160')!;
    const spread = guestsOf(state().scene!, 'bed2')[0]!;
    const past = state().past.length;
    state().commit((sc) => ({ ...sc, items: sc.items.map((i) => (i.id === duvet.id ? { ...i, parentItemId: 'bed2', position: spread.position } : i)) }));
    expect(on('bed2')).toEqual(['duvet-160']);
    expect(on('bed')).toEqual([]);
    expect(state().past.length).toBe(past + 1);
    expect(state().placementNotice).toBe('editor.bedding.topReplaced');
    expect(state().placementNoticeParams).toEqual({ key: 'editor.bedding.topReplaced', values: { name: 'Örtü 160' } });
    state().undo();
    expect(on('bed2')).toEqual(['spread-160']);
    expect(on('bed')).toEqual(['duvet-160']);
  });

  it('the replaced guest does not stay selected, hovered or marked, and its lighting entry goes (like a delete)', () => {
    add(duvetOf(160));
    const old = guests()[0]!;
    useEditorStore.setState({ selectedId: old.id, hoveredItemId: old.id, guestMarkId: old.id });
    state().commit((sc) => ({ ...sc, lighting: { ...sc.lighting, fixtures: [{ itemId: old.id, intensity: 1, on: true }] } }));
    useEditorStore.setState({ selectedId: old.id, hoveredItemId: old.id, guestMarkId: old.id });
    add(spreadOf(160));
    expect(ids()).toEqual(['spread-160']);
    expect(state().selectedId).not.toBe(old.id);
    expect(state().hoveredItemId).toBeNull();
    expect(state().guestMarkId).not.toBe(old.id);
    expect(state().scene!.lighting.fixtures?.some((f) => f.itemId === old.id) ?? false).toBe(false);
    const sel = state().selectedId;
    expect(sel === null || state().scene!.items.some((i) => i.id === sel)).toBe(true);
  });

  it('the AI apply path never removes the existing duvet: the validated scene is the committed one', () => {
    add(duvetOf(160));
    const duvet = guests()[0]!;
    const ai = { ...placed('ai-spread', 'spread-160', { parentItemId: 'bed', anchor: 'SURFACE', origin: 'AI', position: { x: 3, y: 0.5, z: 3.0 } }) };
    const merged: SceneDocument = { ...state().scene!, items: [...state().scene!.items, ai] };
    const mergeSpy = vi.spyOn(merge, 'mergeAiProposal').mockReturnValueOnce(merged);
    const proposal = { designId: 'd', aiItemIds: ['ai-spread'], scene: merged, slots: [] } as never;
    const result = state().applyAiProposal(proposal, { removedSlots: new Set(), skipBaseboard: false, skipLightPreset: false } as never);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(mergeSpy).toHaveBeenCalled();
    if (result.ok) {
      expect(state().scene!.items.some((i) => i.id === duvet.id)).toBe(true);
      expect(state().scene!.items.some((i) => i.id === 'ai-spread')).toBe(true);
    } else {
      // Refused by validation: still nothing was committed or removed.
      expect(state().scene!.items.some((i) => i.id === duvet.id)).toBe(true);
    }
  });
});

describe('66-E E6b review fixes 2: flag off does no bedding work', () => {
  beforeEach(() => loadAll());
  afterEach(() => vi.unstubAllEnvs());
  it('commit never calls replaceExclusiveSlots (flag off), and does with the flag on', () => {
    const spy = vi.mocked(slots.replaceExclusiveSlots);
    spy.mockClear();
    add(duvetOf(160));
    expect(spy).not.toHaveBeenCalled();
    vi.stubEnv('VITE_DECLARE_BEDDING_DRAPE', '1');
    add(throwBig);
    expect(spy).toHaveBeenCalled();
  });
});
